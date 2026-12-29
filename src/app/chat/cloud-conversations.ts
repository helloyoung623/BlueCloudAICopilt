import { RevisionReceipt } from "./revision-receipt.ts";
import type { HistoryItem } from "./types";
import { getModelToken } from "../model-store.ts";
import { currentToastDismissal, toast } from "../toast.ts";

type Page = { ok: true; revision: number; conversations: HistoryItem[]; next: number | null };
type Snapshot = { revision: number; conversations: HistoryItem[] };
const MAX_BATCH_BYTES = 2_800_000;
const MAX_ROW_BYTES = 700 * 1024;
const bytes = (s: string) => new TextEncoder().encode(s).length;

// Login selection is read only to decide whether to use the cloud UI.
// The API independently derives the owner from the verified signed token.
export function cloudConversationAccount(): string | null {
  try {
    const v = window.localStorage.getItem("wb:login-session");
    if (!v?.startsWith("google:")) return null;
    if (v === "google:test" && getModelToken() === "browser-test-token") return null;
    return v.slice(7) || null;
  } catch { return null; }
}

export function diffConversations(base: Map<number, string>, desired: HistoryItem[]) {
  const next = new Map(desired.map(item => [item.id, JSON.stringify(item)]));
  return {
    upserts: desired.filter(item => base.get(item.id) !== next.get(item.id)),
    deletes: [...base.keys()].filter(id => !next.has(id)),
  };
}

export async function readCloudSnapshot(token: string, request = fetch): Promise<Snapshot> {
  // A paged read must belong to one revision; never combine two different snapshots.
  for (let attempt = 0; attempt < 3; attempt++) {
    let revision: number | null = null;
    let after = 0;
    const conversations: HistoryItem[] = [];
    let consistent = true;
    do {
      const res = await request("/api/conversations?after=" + after, {
        headers: { Authorization: "Bearer " + token }, cache: "no-store",
      });
      if (!res.ok) throw new Error("聊天记录加载失败");
      const page = await res.json() as Page;
      if (!page.ok || !Number.isSafeInteger(page.revision) || !Array.isArray(page.conversations)) throw new Error("聊天记录响应无效");
      if (revision !== null && revision !== page.revision) { consistent = false; break; }
      revision = page.revision;
      conversations.push(...page.conversations);
      if (page.next === null) return { revision, conversations: conversations.sort((a, b) => b.id - a.id) };
      if (!Number.isSafeInteger(page.next) || page.next <= after) throw new Error("聊天记录分页无效");
      after = page.next;
    } while (consistent);
  }
  throw new Error("其他设备正在更新对话，请重试加载");
}

export class CloudConversationSession {
  readonly owner: string;
  private token: string;
  private revision: number;
  private base: Map<number, string>;
  private desired: HistoryItem[] | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<boolean> | null = null;
  private conflict = false;
  private receipt = new RevisionReceipt<number>();
  private dismissSaveError?: () => void;
  private request: typeof fetch;

  constructor(owner: string, token: string, snapshot: Snapshot, request = fetch) {
    this.owner = owner; this.token = token; this.revision = snapshot.revision;
    this.base = new Map(snapshot.conversations.map(c => [c.id, JSON.stringify(c)]));
    this.request = (...args) => request(...args);
  }
  initial(): HistoryItem[] { return [...this.base.values()].map(v => JSON.parse(v) as HistoryItem).sort((a,b) => b.id - a.id); }
  confirmedConversation(id: number): HistoryItem | undefined {
    const json = this.base.get(id);
    return json === undefined ? undefined : JSON.parse(json) as HistoryItem;
  }
  pending(): boolean { return this.desired !== null || this.running !== null; }
  revisionNumber(): number { return this.revision; }
  hasOperation(conversationId: number, operationId: string): boolean {
    const json = this.base.get(conversationId);
    return Boolean(json && (JSON.parse(json) as HistoryItem).messages?.some(message =>
      message.role === "user" && message.operationId === operationId));
  }
  canAdopt(expected: number): boolean { return !this.pending() && !this.conflict && this.revision === expected; }
  adopt(snapshot: Snapshot) {
    this.revision = snapshot.revision;
    this.base = new Map(snapshot.conversations.map(c => [c.id, JSON.stringify(c)]));
  }
  async freshSnapshot(): Promise<Snapshot> { return readCloudSnapshot(this.token, this.request); }

  queue(history: HistoryItem[], notify = true) {
    this.desired = history;
    if (this.conflict) {
      if (notify) this.notify("另一设备已更新聊天记录，当前更改未同步；请先复制重要内容再刷新。", false);
      return;
    }
    // 合并流式更新，减少数据库写入；结束、切页和退出可主动 flush。
    if (!this.timer) this.timer = setTimeout(() => { this.timer = undefined; void this.flush(notify); }, 1000);
  }
  private notify(message: string, retryable = true) {
    toast.error(message, {
      id: "cloud-chat-save", duration: Infinity,
      ...(retryable ? { action: { label: "重试保存", onClick: (e: React.MouseEvent<HTMLButtonElement>) => { e.preventDefault(); void this.flush(); } } } : {}),
    });
    this.dismissSaveError = currentToastDismissal();
  }
  async flush(notify = true): Promise<boolean> {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    if (this.running) return this.running.then(ok => ok && this.desired !== null ? this.flush(notify) : ok);
    if (!this.desired) return true;
    if (this.conflict) return false;
    this.running = this.drain(notify);
    try { return await this.running; } finally { this.running = null; }
  }
  private async reconcileWrite() {
    const outcome = await this.receipt.reconcile(this.base, async () => {
      const snapshot = await this.freshSnapshot();
      return { revision: snapshot.revision, rows: snapshot.conversations };
    });
    if (outcome === "conflict") {
      this.conflict = true;
      throw new Error("另一设备已更新聊天记录，当前更改未同步；请先复制重要内容再刷新。");
    }
    if (typeof outcome !== "number") return false;
    this.revision = outcome;
    return true;
  }
  private async drain(notify: boolean): Promise<boolean> {
    while (this.desired) {
      const desired = this.desired;
      this.desired = null;
      try {
        await this.reconcileWrite();
        const changes = diffConversations(this.base, desired);
        // Never silently truncate a long conversation; a clear error leaves the in-memory copy intact.
        for (const item of changes.upserts) if (bytes(JSON.stringify(item)) > MAX_ROW_BYTES) throw new Error("单个对话记录过大，未同步。请先复制重要内容。");
        let upserts = changes.upserts;
        let deletes = changes.deletes;
        while (upserts.length || deletes.length) {
          const batch: HistoryItem[] = [];
          let size = 100;
          while (upserts.length) {
            const value = upserts[0];
            const n = bytes(JSON.stringify(value)) + 1;
            if (batch.length && size + n > MAX_BATCH_BYTES) break;
            batch.push(value); size += n; upserts = upserts.slice(1);
          }
          const removed = deletes.slice(0, 1000); deletes = deletes.slice(1000);
          this.receipt.begin(this.revision, batch, removed);
          try {
            const response = await this.request("/api/conversations", {
              method: "PUT", headers: { Authorization: "Bearer " + this.token, "Content-Type": "application/json" },
              body: JSON.stringify({ revision: this.revision, upserts: batch, deletes: removed }),
            });
            if (response.status === 409) this.receipt.rejectConflict();
            if (!response.ok) throw new Error("聊天记录未保存到云端，请重试。");
            const result = await response.json();
            if (result.ok !== true || result.revision !== this.revision + 1) throw new Error("聊天记录保存结果不明确，请先复制重要内容。");
            this.revision = this.receipt.confirm(this.base);
          } catch (error) {
            // 读回失败时保留未决批次。后续 flush 必须先核验，不直接重放。
            if (!await this.reconcileWrite()) throw error;
          }
        }
      } catch (error) {
        this.desired ??= desired;
        if (notify) this.notify(error instanceof Error ? error.message : "聊天云端保存失败", !this.conflict);
        return false;
      }
    }
    this.dismissSaveError?.();
    this.dismissSaveError = undefined;
    return true;
  }
}

let session: CloudConversationSession | null = null;
let loading: Promise<void> | null = null;
let loadingOwner: string | null = null;
export function loadCloudConversations(): Promise<void> {
  const owner = cloudConversationAccount();
  if (!owner) return Promise.resolve();
  if (session?.owner === owner) return Promise.resolve();
  if (loading && loadingOwner === owner) return loading;
  const token = getModelToken();
  if (!token) return Promise.reject(new Error("请重新登录 Google 账号"));
  loadingOwner = owner;
  const task = readCloudSnapshot(token).then(snapshot => {
    if (cloudConversationAccount() !== owner) throw new Error("账号已变更");
    session = new CloudConversationSession(owner, token, snapshot);
  });
  loading = task;
  void task.finally(() => { if (loading === task) { loading = null; loadingOwner = null; } }).catch(() => {});
  return task;
}
export function currentCloudSession(): CloudConversationSession | null {
  const owner = cloudConversationAccount();
  return session?.owner === owner ? session : null;
}
export function cloudHistoryForLoad(): HistoryItem[] | null {
  return currentCloudSession()?.initial() ?? null;
}
export function queueCloudHistory(history: HistoryItem[]) {
  currentCloudSession()?.queue(history);
}
export function flushCloudHistory(): Promise<boolean> {
  return currentCloudSession()?.flush() ?? Promise.resolve(true);
}
export function cloudHistoryPending(): boolean {
  return currentCloudSession()?.pending() ?? false;
}
export async function saveCloudHistoryNow(history: HistoryItem[]): Promise<boolean> {
  const active = currentCloudSession();
  if (!active) return false;
  active.queue(history);
  return active.flush();
}

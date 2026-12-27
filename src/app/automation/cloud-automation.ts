import { RevisionReceipt } from "../chat/revision-receipt.ts";
import type { AutomationTask, RunRecord } from "../components/automation/types";
import { cloudConversationAccount, flushCloudHistory } from "../chat/cloud-conversations";
import { getDemoMode } from "../mode-data";
import { getModelToken } from "../model-store";
import { currentToastDismissal, toast } from "../toast";

type Page = { ok: true; revision: number; tasks: AutomationTask[]; next: string | null };
type Snapshot = { revision: number; tasks: AutomationTask[] };
const MAX_BATCH_BYTES = 2_800_000;
const MAX_ROW_BYTES = 700 * 1024;
const bytes = (s: string) => new TextEncoder().encode(s).length;

export function sanitizeAutomationTasks(tasks: AutomationTask[]): AutomationTask[] {
  return tasks.map(task => ({
    ...task,
    ...(task.attachments ? { attachments: task.attachments.map(({file: _file, previewUrl: _previewUrl, ...rest}) => rest as unknown as NonNullable<AutomationTask["attachments"]>[number]) } : {}),
  }));
}
export function notifyAutomationChange(message: string, options?: Parameters<typeof toast.success>[1]) {
  if (!cloudConversationAccount() || getDemoMode()) toast.success(message, options);
}

export function diffAutomationTasks(base: Map<string, string>, desired: AutomationTask[]) {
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
    let after = "";
    const tasks: AutomationTask[] = [];
    let consistent = true;
    do {
      const res = await request("/api/automation?after=" + encodeURIComponent(after), {
        headers: { Authorization: "Bearer " + token }, cache: "no-store",
      });
      if (!res.ok) throw new Error("自动化任务加载失败");
      const page = await res.json() as Page;
      if (!page.ok || !Number.isSafeInteger(page.revision) || !Array.isArray(page.tasks)) throw new Error("自动化任务响应无效");
      if (revision !== null && revision !== page.revision) { consistent = false; break; }
      revision = page.revision;
      tasks.push(...page.tasks);
      if (page.next === null) return { revision, tasks: tasks.sort((a, b) => b.id.localeCompare(a.id)) };
      if (typeof page.next !== "string" || page.next <= after) throw new Error("自动化任务分页无效");
      after = page.next;
    } while (consistent);
  }
  throw new Error("其他设备正在更新自动化任务，请重试加载");
}

export class CloudAutomationSession {
  readonly owner: string;
  private token: string;
  private revision: number;
  private base: Map<string, string>;
  private desired: AutomationTask[] | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<boolean> | null = null;
  private conflict = false;
  private receipt = new RevisionReceipt<string>();
  private dismissSaveError?: () => void;
  private request: typeof fetch;

  constructor(owner: string, token: string, snapshot: Snapshot, request = fetch) {
    this.owner = owner; this.token = token; this.revision = snapshot.revision;
    this.base = new Map(snapshot.tasks.map(c => [c.id, JSON.stringify(c)]));
    this.request = (...args) => request(...args);
  }
  initial(): AutomationTask[] { return [...this.base.values()].map(v => JSON.parse(v) as AutomationTask).sort((a,b) => b.id.localeCompare(a.id)); }
  confirmedRunRecord(taskId: string, recordId: string): RunRecord | undefined {
    const json = this.base.get(taskId);
    return json === undefined ? undefined : (JSON.parse(json) as AutomationTask).records?.find(record => record.id === recordId);
  }
  pending(): boolean { return this.desired !== null || this.running !== null; }
  revisionNumber(): number { return this.revision; }
  hasConfirmedTask(task: AutomationTask): boolean {
    const canonical = (value: unknown): string => JSON.stringify(value, (_, v) =>
      v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
    const saved = this.base.get(task.id);
    return saved !== undefined && canonical(JSON.parse(saved)) === canonical(task);
  }
  canAdopt(expected: number): boolean { return !this.pending() && !this.conflict && this.revision === expected; }
  adopt(snapshot: Snapshot) {
    this.revision = snapshot.revision;
    this.base = new Map(snapshot.tasks.map(c => [c.id, JSON.stringify(c)]));
  }
  async remoteRevision(): Promise<number> {
    const res = await this.request("/api/automation?after=" + "z".repeat(128), { headers: { Authorization: "Bearer " + this.token }, cache: "no-store" });
    if (!res.ok) throw new Error("自动化任务读取失败");
    const data = await res.json();
    if (!data.ok || !Number.isSafeInteger(data.revision)) throw new Error("自动化任务响应无效");
    return data.revision;
  }
  async freshSnapshot(): Promise<Snapshot> { return readCloudSnapshot(this.token, this.request); }

  queue(history: AutomationTask[], notify = true) {
    this.desired = history;
    if (this.conflict) {
      if (notify) this.notify("另一设备已更新自动化任务，当前更改未同步；请先复制重要内容再刷新。", false);
      return;
    }
    // 合并一轮连续的设置和记录变更；离开页面或退出时主动 flush。
    if (!this.timer) this.timer = setTimeout(() => { this.timer = undefined; void this.flush(notify); }, 1000);
  }
  private notify(message: string, retryable = true) {
    toast.error(message, {
      id: "cloud-automation-save", duration: Infinity,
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
      return { revision: snapshot.revision, rows: snapshot.tasks };
    });
    if (outcome === "conflict") {
      this.conflict = true;
      throw new Error("另一设备已更新自动化任务，当前更改未同步；请先复制重要内容再刷新。");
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
        if (!(await flushCloudHistory())) throw new Error("关联对话尚未同步，自动化任务未保存，请重试。");
        await this.reconcileWrite();
        const changes = diffAutomationTasks(this.base, desired);
        // Never silently truncate a long automation history; a clear error leaves the in-memory copy intact.
        for (const item of changes.upserts) if (bytes(JSON.stringify(item)) > MAX_ROW_BYTES) throw new Error("单个自动化任务记录过大，未同步。请先复制重要内容。");
        let upserts = changes.upserts;
        let deletes = changes.deletes;
        while (upserts.length || deletes.length) {
          const batch: AutomationTask[] = [];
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
            const response = await this.request("/api/automation", {
              method: "PUT", headers: { Authorization: "Bearer " + this.token, "Content-Type": "application/json" },
              body: JSON.stringify({ revision: this.revision, upserts: batch, deletes: removed }),
            });
            if (response.status === 409) this.receipt.rejectConflict();
            if (!response.ok) throw new Error("自动化任务未保存到云端，请重试。");
            const result = await response.json();
            if (result.ok !== true || result.revision !== this.revision + 1) throw new Error("自动化任务保存结果不明确，请先复制重要内容。");
            this.revision = this.receipt.confirm(this.base);
          } catch (error) {
            // 读回失败时保留未决批次。后续 flush 必须先核验，不直接重放。
            if (!await this.reconcileWrite()) throw error;
          }
        }
      } catch (error) {
        this.desired ??= desired;
        if (notify) this.notify(error instanceof Error ? error.message : "自动化任务云端保存失败", !this.conflict);
        return false;
      }
    }
    this.dismissSaveError?.();
    this.dismissSaveError = undefined;
    return true;
  }
}

let session: CloudAutomationSession | null = null;
let loading: Promise<void> | null = null;
let loadingOwner: string | null = null;
export function loadCloudAutomationTasks(): Promise<void> {
  const owner = cloudConversationAccount();
  if (!owner) return Promise.resolve();
  if (session?.owner === owner) return Promise.resolve();
  if (loading && loadingOwner === owner) return loading;
  const token = getModelToken();
  if (!token) return Promise.reject(new Error("请重新登录 Google 账号"));
  loadingOwner = owner;
  const task = readCloudSnapshot(token).then(snapshot => {
    if (cloudConversationAccount() !== owner) throw new Error("账号已变更");
    session = new CloudAutomationSession(owner, token, snapshot);
  });
  loading = task;
  void task.finally(() => { if (loading === task) { loading = null; loadingOwner = null; } }).catch(() => {});
  return task;
}
export function currentCloudSession(): CloudAutomationSession | null {
  const owner = cloudConversationAccount();
  return session?.owner === owner ? session : null;
}
export function cloudAutomationForLoad(): AutomationTask[] | null {
  return currentCloudSession()?.initial() ?? null;
}
export function queueCloudAutomation(history: AutomationTask[]) {
  currentCloudSession()?.queue(sanitizeAutomationTasks(history));
}
export function flushCloudAutomation(): Promise<boolean> {
  return currentCloudSession()?.flush() ?? Promise.resolve(true);
}
export function cloudAutomationPending(): boolean {
  return currentCloudSession()?.pending() ?? false;
}

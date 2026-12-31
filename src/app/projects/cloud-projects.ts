import type { ProjectItem } from "./types";
import { type StoredProjectItem, fromStoredProjects, toCloudStoredProjects } from "./project-file-persistence";
import { cloudConversationAccount } from "../chat/cloud-conversations";
import { getModelToken } from "../model-store";
import { currentToastDismissal, toast } from "../toast";

type Page = { ok: true; revision: number; projects: StoredProjectItem[]; next: number | null };
type Snapshot = { revision: number; projects: StoredProjectItem[] };
const MAX_BATCH_BYTES = 2_800_000;
const MAX_ROW_BYTES = 700 * 1024;
const bytes = (s: string) => new TextEncoder().encode(s).length;

export function diffProjects(base: Map<number, string>, desired: StoredProjectItem[]) {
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
    const projects: StoredProjectItem[] = [];
    let consistent = true;
    do {
      const res = await request("/api/projects?after=" + after, {
        headers: { Authorization: "Bearer " + token }, cache: "no-store",
      });
      if (!res.ok) throw new Error("项目数据加载失败");
      const page = await res.json() as Page;
      if (!page.ok || !Number.isSafeInteger(page.revision) || !Array.isArray(page.projects)) throw new Error("项目数据响应无效");
      if (revision !== null && revision !== page.revision) { consistent = false; break; }
      revision = page.revision;
      projects.push(...page.projects);
      if (page.next === null) return { revision, projects: projects.sort((a, b) => a.id - b.id) };
      if (!Number.isSafeInteger(page.next) || page.next <= after) throw new Error("项目数据分页无效");
      after = page.next;
    } while (consistent);
  }
  throw new Error("其他设备正在更新项目，请重试加载");
}

export class CloudProjectSession {
  readonly owner: string;
  private token: string;
  private revision: number;
  private base: Map<number, string>;
  private desired: StoredProjectItem[] | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<boolean> | null = null;
  private conflict = false;
  private dismissSaveError?: () => void;
  private request: typeof fetch;

  constructor(owner: string, token: string, snapshot: Snapshot, request = fetch) {
    this.owner = owner; this.token = token; this.revision = snapshot.revision;
    this.base = new Map(snapshot.projects.map(c => [c.id, JSON.stringify(c)]));
    this.request = (...args) => request(...args);
  }
  initial(): StoredProjectItem[] { return [...this.base.values()].map(v => JSON.parse(v) as StoredProjectItem).sort((a,b) => a.id - b.id); }
  pending(): boolean { return this.desired !== null || this.running !== null; }
  queue(projects: StoredProjectItem[], notify = true) {
    if (!this.running && !this.conflict) {
      const changes=diffProjects(this.base,projects);
      if (!changes.upserts.length && !changes.deletes.length) {
        this.desired=null;
        if(this.timer) { clearTimeout(this.timer); this.timer=undefined; }
        return;
      }
    }
    this.desired = projects;
    if (this.conflict) {
      if (notify) this.notify("另一设备已更新项目数据，当前更改未同步；请先复制重要内容再刷新。", false);
      return;
    }
    // 合并流式更新，减少数据库写入；结束、切页和退出可主动 flush。
    if (!this.timer) this.timer = setTimeout(() => { this.timer = undefined; void this.flush(notify); }, 1000);
  }
  private notify(message: string, retryable = true) {
    toast.error(message, {
      id: "cloud-project-save", duration: Infinity,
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
  private async drain(notify: boolean): Promise<boolean> {
    while (this.desired) {
      const desired = this.desired;
      this.desired = null;
      try {
        const changes = diffProjects(this.base, desired);
        // Never silently truncate a long conversation; a clear error leaves the in-memory copy intact.
        for (const item of changes.upserts) if (bytes(JSON.stringify(item)) > MAX_ROW_BYTES) throw new Error("单个项目数据过大，未同步。请先复制重要内容。");
        let upserts = changes.upserts;
        let deletes = changes.deletes;
        while (upserts.length || deletes.length) {
          const batch: StoredProjectItem[] = [];
          let size = 100;
          while (upserts.length) {
            const value = upserts[0];
            const n = bytes(JSON.stringify(value)) + 1;
            if (batch.length && size + n > MAX_BATCH_BYTES) break;
            batch.push(value); size += n; upserts = upserts.slice(1);
          }
          const removed = deletes.slice(0, 1000); deletes = deletes.slice(1000);
          const response = await this.request("/api/projects", {
            method: "PUT", headers: { Authorization: "Bearer " + this.token, "Content-Type": "application/json" },
            body: JSON.stringify({ revision: this.revision, upserts: batch, deletes: removed }),
          });
          if (response.status === 409) { this.conflict = true; throw new Error("另一设备已更新项目数据，当前更改未同步；请先复制重要内容再刷新。"); }
          if (!response.ok) throw new Error("项目数据未保存到云端，请重试。");
          const result = await response.json();
          if (result.ok !== true || result.revision !== this.revision + 1) throw new Error("项目数据保存结果不明确，请先复制重要内容。");
          this.revision = result.revision;
          batch.forEach(c => this.base.set(c.id, JSON.stringify(c)));
          removed.forEach(id => this.base.delete(id));
        }
      } catch (error) {
        this.desired ??= desired;
        if (notify) this.notify(error instanceof Error ? error.message : "项目云端保存失败", !this.conflict);
        return false;
      }
    }
    this.dismissSaveError?.();
    this.dismissSaveError = undefined;
    return true;
  }
}

let session: CloudProjectSession | null = null;
let loading: Promise<void> | null = null;
let loadingOwner: string | null = null;
export function loadCloudProjects(): Promise<void> {
  const owner = cloudConversationAccount();
  if (!owner) return Promise.resolve();
  if (session?.owner === owner) return Promise.resolve();
  if (loading && loadingOwner === owner) return loading;
  const token = getModelToken();
  if (!token) return Promise.reject(new Error("请重新登录 Google 账号"));
  loadingOwner = owner;
  const task = readCloudSnapshot(token).then(snapshot => {
    if (cloudConversationAccount() !== owner) throw new Error("账号已变更");
    session = new CloudProjectSession(owner, token, snapshot);
  });
  loading = task;
  void task.finally(() => { if (loading === task) { loading = null; loadingOwner = null; } }).catch(() => {});
  return task;
}
export function currentCloudProjectSession(): CloudProjectSession | null {
  const owner = cloudConversationAccount();
  return session?.owner === owner ? session : null;
}
export function cloudProjectsForLoad(): ProjectItem[] | null {
  const stored = currentCloudProjectSession()?.initial();
  return stored ? fromStoredProjects(stored) : null;
}
export function queueCloudProjects(projects: ProjectItem[], notify = true): boolean {
  const active=currentCloudProjectSession();
  if (!active) return false;
  active.queue(toCloudStoredProjects(projects), notify);
  return true;
}
export function flushCloudProjects(notify = true): Promise<boolean> {
  return currentCloudProjectSession()?.flush(notify) ?? Promise.resolve(true);
}
export function cloudProjectsPending(): boolean {
  return currentCloudProjectSession()?.pending() ?? false;
}
export async function saveCloudProjectsNow(projects: ProjectItem[], notify = true): Promise<boolean> {
  const active = currentCloudProjectSession();
  if (!active) return false;
  active.queue(toCloudStoredProjects(projects), notify);
  return active.flush(notify);
}

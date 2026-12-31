// 真实文件内容的本地仓库（IndexedDB）。
//
// 为什么不用 localStorage 存内容：配额通常只有 5MB，且只能存字符串。
// 一张 3MB 的附件就会把整个项目数据写崩，这也是之前「>512KB 文件刷新后内容丢失」的根因。
// IndexedDB 直接存 Blob，几百 MB 也不会有配额压力，因此这里不设大小上限。
//
// 约定：
// ・键就是 ProjectFile.id（crypto.randomUUID），项目数据只记「内容在这个键下」；
// ・「写成功」= 事务 oncomplete（真正提交）。请求的 onsuccess 早于提交，单看它会把
//   配额失败 / 被其它标签页打断 / 提交阶段异常全部误判成「已保存」；
// ・任何失败都返回 false / null，绝不抛出，让上层决定提示什么；
// ・环境没有 IndexedDB（老浏览器 / 隐私模式）时同样安静降级。

import { getDemoMode, subscribeDemoMode } from "../mode-data.ts";

const DB_NAME = "bluecloud-file-content";
const STORE_NAME = "blobs";
const DB_VERSION = 1;

// 演示模式的文件内容不落 IndexedDB：操作当下要能读回（上传/预览照常生效），
// 但刷新或重新进入演示模式必须清空，回到最初的 mock。用模块级内存表承载，
// 键仍是 ProjectFile.id，与真实模式共用同一套调用点；真实模式完全不走这里。
const demoBlobs = new Map<string, Blob>();
subscribeDemoMode(() => {
  if (isDemoNoPersist()) demoBlobs.clear();
});

// 只有在浏览器里才谈得上「演示模式不落盘」：Node 单测没有 window，getDemoMode()
// 按 mode-data 的约定默认为 true，但那里没有真实存储可落，必须走下面的 IndexedDB
// 路径（拿不到就如实失败），否则会绕过项目文件持久化测试里的失败兜底场景。
function isDemoNoPersist(): boolean {
  return getDemoMode() && typeof window !== "undefined";
}

let databasePromise: Promise<IDBDatabase | null> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise<IDBDatabase | null>(resolve => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    // 另一个标签页还占着旧版本：本页直接降级，不让写盘卡住。
    request.onblocked = () => resolve(null);
  });
  return databasePromise;
}

/** 一次事务的结果：committed 为真才代表数据真的落盘。 */
type StoreOutcome<T> = { committed: boolean; value: T | null };

// 事务既不 complete 也不 abort（页面被冻结、实现异常）时的兜底时限：
// 宁可报「没保存」让用户重试，也不能让导入流程无限挂住。
const COMMIT_TIMEOUT_MS = 15000;

function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<StoreOutcome<T>> {
  return openDatabase().then(database => new Promise<StoreOutcome<T>>(resolve => {
    const fail = { committed: false, value: null };
    if (!database) {
      resolve(fail);
      return;
    }
    let transaction: IDBTransaction;
    try {
      transaction = database.transaction(STORE_NAME, mode);
    } catch {
      resolve(fail);
      return;
    }
    let settled = false;
    let value: T | null = null;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const settle = (committed: boolean) => {
      if (settled) return;
      settled = true;
      if (watchdog !== undefined) clearTimeout(watchdog);
      resolve(committed ? { committed: true, value } : fail);
    };
    // 只有 oncomplete 代表事务真正提交：读到/写入的数据此刻才不可回退。
    transaction.oncomplete = () => settle(true);
    transaction.onabort = () => settle(false);
    // 请求失败（含提交阶段被拒）时事务会 abort；这里兜底，避免个别实现只发 error 不 abort。
    transaction.onerror = () => settle(false);
    try {
      const request = run(transaction.objectStore(STORE_NAME));
      request.onsuccess = () => { value = (request.result ?? null) as T; };
      request.onerror = () => settle(false);
    } catch {
      try {
        transaction.abort();
      } catch {
        // 事务可能已经结束，忽略
      }
      settle(false);
      return;
    }
    watchdog = setTimeout(() => settle(false), COMMIT_TIMEOUT_MS);
  })).catch(() => ({ committed: false, value: null }));
}

/** 写入文件内容；返回事务是否真的提交成功（调用方据此决定要不要提示保存失败）。 */
export async function putFileContent(id: string, blob: Blob): Promise<boolean> {
  if (!id || !blob) return false;
  if (isDemoNoPersist()) {
    demoBlobs.set(id, blob);
    return true;
  }
  const outcome = await withStore<IDBValidKey>("readwrite", store => store.put(blob, id));
  return outcome.committed;
}

/**
 * 只写演示模式的内存表：永远不落 IndexedDB。
 * 演示文件字节用它写入，即使模式在写入前一刻切走，也不会污染真实账号的文件库。
 */
export async function putDemoFileContent(id: string, blob: Blob): Promise<boolean> {
  if (!id || !blob) return false;
  demoBlobs.set(id, blob);
  return true;
}

/** 读回文件内容；没有记录或读取失败都返回 null。 */
export async function getFileContent(id: string): Promise<Blob | null> {
  if (!id) return null;
  if (isDemoNoPersist()) return demoBlobs.get(id) ?? null;
  const outcome = await withStore<Blob>("readonly", store => store.get(id));
  if (!outcome.committed) return null;
  return outcome.value instanceof Blob ? outcome.value : null;
}

/** 删除文件内容（文件从项目里删掉时调用，避免仓库无限膨胀）。 */
export async function deleteFileContentChecked(id: string): Promise<boolean> {
  if (!id) return false;
  if (isDemoNoPersist()) { demoBlobs.delete(id); return true; }
  return (await withStore("readwrite", store => store.delete(id))).committed;
}
export async function deleteFileContent(id: string): Promise<void> {
  await deleteFileContentChecked(id);
}

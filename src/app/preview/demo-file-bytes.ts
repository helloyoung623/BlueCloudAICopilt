// 演示模式「原有示例文件」的真实字节按需取回。
//
// 三条约定：
// ・只在演示模式可读：真实模式一律拿不到演示文件的字节（跨账号、跨模式都不串）；
// ・写入前核验模式：迟到的请求（用户已经切走）不写进任何账号的文件库，
//   更不会碰 Supabase；
// ・缓存遵守模式生命周期：模式一变就丢缓存，重新进入演示模式时按需重取。
//
// 字节只落在演示模式的内存表（putDemoFileContent），永远不落 IndexedDB。

import { getDemoMode, subscribeDemoMode } from "../mode-data";
import { getFileContent, putDemoFileContent, deleteFileContent } from "../projects/file-content-store";
import { demoFileAssetUrl, demoFileByArtifactId } from "./demo-files";

const cache = new Map<string, Blob>();
const deleted = new Set<string>();
export const isDemoArtifactDeleted = (id:string) => getDemoMode() && deleted.has(id);
export async function deleteDemoArtifact(id:string) {
  if(!getDemoMode() || !demoFileByArtifactId(id)) return false;
  deleted.add(id); cache.delete(id);
  await deleteFileContent(id); return true;
}

// 模式一变就丢掉缓存：演示字节不跨模式存活。
subscribeDemoMode(() => { cache.clear(); deleted.clear(); });

/**
 * 取回某个演示文件产物的真实字节，并登记进演示模式的文件库。
 * 取不到就返回 null，由调用方如实降级（不假装能预览）。
 */
export async function ensureDemoFileBytes(artifactId: string): Promise<Blob | null> {
  const file = demoFileByArtifactId(artifactId);
  if (!file) return null;
  // 真实模式读不到演示文件：账号之间的数据不串。
  if (!getDemoMode() || deleted.has(artifactId)) return null;
  const stored = await getFileContent(artifactId);
  if (!getDemoMode() || deleted.has(artifactId)) return null;
  if (stored?.size) return stored;
  let blob = cache.get(artifactId);
  if (!blob) {
    const response = await fetch(demoFileAssetUrl(file));
    if (!response.ok) return null;
    blob = await response.blob();
    if (!blob.size) return null;
    if (!getDemoMode() || deleted.has(artifactId)) return null;
    cache.set(artifactId, blob);
  }
  // 写入前再核验一次模式：用户已经切走时，这份字节不落任何账号的文件库。
  if (!getDemoMode() || deleted.has(artifactId)) return null;
  await putDemoFileContent(artifactId, blob);
  return isDemoArtifactDeleted(artifactId) ? null : blob;
}
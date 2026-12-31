// File metadata is independent of the task that produced it. Demo mode uses
// the existing ephemeral store; anonymous local mode uses its scoped browser
// store. Never upload these local files or adopt them into a Google account.
import { getDemoMode, loadStoredList, saveJSON, scopedKeyFor, subscribeDemoMode } from "../mode-data";
import { cloudConversationAccount } from "./cloud-conversations";
import type { TaskArtifact } from "../components/task-artifacts";

export type LocalReportRecord = { artifact: TaskArtifact; conversationId: number; createdAt: number };
const KEY = "bluecloud.local-reports.v1";
const EMPTY: LocalReportRecord[] = [];
const activeCloud = () => !getDemoMode() && Boolean(cloudConversationAccount());
const snapshots = new Map<boolean, LocalReportRecord[]>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
subscribeDemoMode(() => { snapshots.delete(true); notify(); });

export function subscribeLocalReports(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function localReportCatalog(): LocalReportRecord[] {
  if (activeCloud()) return EMPTY;
  const demo = getDemoMode();
  let items = snapshots.get(demo);
  if (!items) {
    items = (loadStoredList<LocalReportRecord>(scopedKeyFor(demo, KEY)) ?? []).filter(item =>
      item?.artifact?.source === "report" && typeof item.artifact.id === "string" &&
      typeof item.artifact.name === "string" && typeof item.conversationId === "number");
    snapshots.set(demo, items);
  }
  return items;
}
export function localReportRecord(id: string) {
  return localReportCatalog().find(item => item.artifact.id === id);
}
export const isLocalReportDeleted = (id: string) => Boolean(localReportRecord(id)?.artifact.deleted);
function write(items: LocalReportRecord[]) {
  if (activeCloud()) return false;
  const demo = getDemoMode();
  if (!saveJSON(scopedKeyFor(demo, KEY), items)) return false;
  snapshots.set(demo, items); notify(); return true;
}
export function registerLocalReport(artifact: TaskArtifact, conversationId: number, createdAt = Date.now()) {
  if (activeCloud() || artifact.deleted || artifact.source !== "report") return false;
  const existing = localReportRecord(artifact.id);
  if (existing) return !existing.artifact.deleted;
  return write([...localReportCatalog(), { artifact, conversationId, createdAt }]);
}
export function markLocalReportDeleted(id: string) {
  if (!localReportRecord(id) || isLocalReportDeleted(id)) return false;
  return write(localReportCatalog().map(item => item.artifact.id === id
    ? { ...item, artifact: { ...item.artifact, deleted: true } } : item));
}

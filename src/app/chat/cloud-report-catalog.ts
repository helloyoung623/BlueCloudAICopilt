// Account-owned ready-file metadata, loaded at the existing history gate.
// This is in-memory projection data, never browser-local persisted reports.
import { useEffect, useSyncExternalStore } from "react";
import { cloudConversationAccount } from "./cloud-conversations";
import { getDemoMode } from "../mode-data";
import { listCloudReports, type CloudReportEntry } from "./report-file";

type Catalog = { owner: string; files: CloudReportEntry[] };
let catalog: Catalog | null = null;
let loading: { owner: string; promise: Promise<void> } | null = null;
let generation = 0;
const listeners = new Set<() => void>();
const emit = () => { listeners.forEach(listener => listener()); };
const empty: CloudReportEntry[] = [];
const subscribe = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); };
const snapshot = () => catalog;
export function currentCloudReportCatalog(owner: string) {
  return catalog?.owner === owner ? catalog.files : empty;
}
export async function loadCloudReportCatalog(owner: string, force = false): Promise<void> {
  if (getDemoMode() || cloudConversationAccount() !== owner) return;
  if (loading?.owner === owner) return loading.promise;
  if (!force && catalog?.owner === owner) return;
  const version = ++generation;
  if (catalog && catalog.owner !== owner) { catalog = null; emit(); }
  const promise = listCloudReports(owner).then(files => {
    if (generation !== version || getDemoMode() || cloudConversationAccount() !== owner) return;
    catalog = { owner, files }; emit();
  }).finally(() => { if (loading?.promise === promise) loading = null; });
  loading = { owner, promise };
  return promise;
}
export function markCloudReportCatalogDeleted(owner: string, id: string) {
  if (getDemoMode() || cloudConversationAccount() !== owner) return;
  // Discard listings begun before the confirmed deletion.
  generation++; loading = null;
  if (catalog?.owner === owner) {
    catalog = { owner, files: catalog.files.map(file=>file.file_id===id?{...file,deleted_at:new Date().toISOString()}:file) };
    emit();
  }
  void loadCloudReportCatalog(owner, true).catch(() => {});
}
export function markCloudReportCatalogRenamed(owner: string, id: string, name: string) {
  if (getDemoMode() || cloudConversationAccount() !== owner) return;
  // Discard a pre-rename in-flight listing so it cannot restore the old name.
  generation++; loading = null;
  if (catalog?.owner === owner) {
    catalog = { owner, files: catalog.files.map(file => file.file_id === id && !file.deleted_at ? {...file, name} : file) };
    emit();
  }
  void loadCloudReportCatalog(owner, true).catch(() => {});
}
export function forgetCloudReportCatalog() {
  if (catalog || loading) { generation++; catalog = null; loading = null; emit(); }
}
export function useCloudReportCatalog(owner: string | null) {
  const value = useSyncExternalStore(subscribe, snapshot);
  useEffect(() => {
    if (!owner) { if (!cloudConversationAccount()) forgetCloudReportCatalog(); return; }
    void loadCloudReportCatalog(owner).catch(()=>{});
    const refresh = () => { void loadCloudReportCatalog(owner, true).catch(() => {}); };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [owner]);
  return value?.owner === owner ? value.files : empty;
}

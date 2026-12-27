import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cloudConversationAccount } from "../chat/cloud-conversations";
import { getDemoMode } from "../mode-data";
import { toast } from "../toast";
import type { ArtifactStore, Artifact } from "./artifact";
import { createCatalogRefresh } from "./catalog-refresh";

const scopeKey = () => getDemoMode() ? "demo" : cloudConversationAccount() ? `cloud:${cloudConversationAccount()}` : "local";
const EMPTY: Artifact[] = [];

export function useWorkbenchCatalog(store: ArtifactStore) {
  const scope = scopeKey();
  const [recent, setRecent] = useState<{ scope: string; items: Artifact[] } | null>(null);
  const controller = useRef<ReturnType<typeof createCatalogRefresh<Artifact[]>> | null>(null);
  if (!controller.current) controller.current = createCatalogRefresh({
    currentScope: scopeKey,
    load: () => store.list(),
    publish: (scope, items) => setRecent({ scope, items }),
    onError: () => {
      if (!getDemoMode() && cloudConversationAccount()) toast.error("工作台资料库加载失败，请重新打开或刷新重试", { id: "cloud-workbench-load" });
    },
  });
  useLayoutEffect(() => {
    const catalog = controller.current!;
    catalog.reset(scope);
    setRecent(null);
    return () => catalog.reset(null);
  }, [scope]);
  const reloadRecentArtifacts = useCallback(() => controller.current!.refresh(), []);
  const refreshRecentArtifacts = useCallback(() => controller.current!.refresh(true), []);
  useEffect(() => {
    reloadRecentArtifacts();
    // A return to the app may observe workbench changes made on another device.
    if (!scope.startsWith("cloud:")) return;
    window.addEventListener("focus", refreshRecentArtifacts);
    return () => window.removeEventListener("focus", refreshRecentArtifacts);
  }, [scope, reloadRecentArtifacts, refreshRecentArtifacts]);
  return { recentArtifacts: recent?.scope === scope ? recent.items : EMPTY, refreshRecentArtifacts };
}

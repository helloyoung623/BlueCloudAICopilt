import { loadCloudNavigation } from "../workbench/navigation-store";
import { loadCloudProjects } from "../projects/cloud-projects";
import { loadCloudAutomationTasks } from "../automation/cloud-automation";
import { useEffect, useState, type ReactNode } from "react";
import { cloudConversationAccount, loadCloudConversations } from "./cloud-conversations";
import { loadCloudReportCatalog } from "./cloud-report-catalog";
import LogoSplash from "../components/logo-splash";
import { Button } from "../components/ui/button";
import { logout } from "../login-session";

export function CloudHistoryGate({ children }: { children: ReactNode }) {
  const owner = cloudConversationAccount();
  const [ready, setReady] = useState<string | null>(null);
  const [animatedOwner, setAnimatedOwner] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!owner) return;
    let active = true;
    setError("");
    Promise.all([loadCloudConversations(), loadCloudAutomationTasks(), loadCloudProjects(), loadCloudReportCatalog(owner), loadCloudNavigation()]).then(() => { if (active) setReady(owner); })
      .catch(() => { if (active) setError("暂时无法读取云端聊天记录、自动化任务或项目，请重试。"); });
    return () => { active = false; };
  }, [owner, attempt]);
  // 等待真实数据和完整一次品牌动效，哪一个更慢就以哪一个为准。
  // WebGL / 减少动态由 LogoSplash 的 onDone 自然提前完成；加载失败不等待动画。
  if (!owner) return <>{children}</>;
  if (!error && ready === owner && animatedOwner === owner) return <>{children}</>;
  if (!error) return <LogoSplash key={owner + ":" + attempt} loadingLabel="正在加载云端数据…" onDone={() => setAnimatedOwner(owner)} />;
  return <main className="flex h-screen w-full flex-col items-center justify-center gap-[var(--bc-space-s3)] bg-background text-foreground" aria-live="polite">
    <p className="text-sm">{error}</p>
    {error && <div className="flex gap-[var(--bc-space-s2)]">
      <Button variant="outline" onClick={() => void logout()}>退出登录</Button>
      <Button onClick={() => { setAnimatedOwner(null); setError(""); retry(n => n + 1); }}>重试</Button>
    </div>}
  </main>;
}

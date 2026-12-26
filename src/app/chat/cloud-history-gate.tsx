import { loadCloudAutomationTasks } from "../automation/cloud-automation";
import { useEffect, useState, type ReactNode } from "react";
import { cloudConversationAccount, loadCloudConversations } from "./cloud-conversations";
import LogoSplash from "../components/logo-splash";
import { Button } from "../components/ui/button";
import { logout } from "../login-session";

export function CloudHistoryGate({ children }: { children: ReactNode }) {
  const owner = cloudConversationAccount();
  const [ready, setReady] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!owner) return;
    let active = true;
    setError("");
    Promise.all([loadCloudConversations(), loadCloudAutomationTasks()]).then(() => { if (active) setReady(owner); })
      .catch(() => { if (active) setError("暂时无法读取云端聊天记录或自动化任务，请重试。"); });
    return () => { active = false; };
  }, [owner, attempt]);
  if (!owner || ready === owner) return <>{children}</>;
  if (!error) return <LogoSplash loadingLabel="正在加载云端聊天记录和自动化任务…" />;
  return <main className="flex h-screen w-full flex-col items-center justify-center gap-3 bg-background text-foreground" aria-live="polite">
    <p className="text-sm">{error}</p>
    {error && <div className="flex gap-2">
      <Button variant="outline" onClick={() => void logout()}>退出登录</Button>
      <Button onClick={() => retry(n => n + 1)}>重试</Button>
    </div>}
  </main>;
}

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { toast } from "./toast";
import { useLocale } from "./i18n";
import { setGlobalDemoMode } from "./mode-data.ts";
import { ModelPasswordDialog } from "./dialogs/model-password-dialog";
import { hasValidModelAccess, unlockRealMode } from "./model-store";
import "./demo-mode.css";

const STORAGE_KEY = "wb:demo-mode";

export type UsageNoticeState = "exhausted" | "expired";

type DemoModeContextValue = {
  isDemoMode: boolean;
  setDemoMode: (enabled: boolean) => void;
  demoUsageRemaining: number;
  usageNotice: UsageNoticeState | null;
  hasDemoUsage: () => boolean;
  consumeDemoUsage: () => boolean;
};

/** 本地验收可用 ?usage=expired / ?usage=exhausted 直接预览两种阻断状态 */
function readUsagePreview(): UsageNoticeState | null {
  try {
    const value = new URLSearchParams(window.location.search).get("usage");
    return value === "expired" || value === "exhausted" ? value : null;
  } catch {
    return null;
  }
}

const DemoModeContext = createContext<DemoModeContextValue | null>(null);

function readDemoMode() {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === null || stored === "on") return { enabled: true, error: false };
    if (stored === "off") {
      // 退出演示模式需要有效的服务端凭证：刷新时凭证已过期/缺失就回落到演示模式，
      // 让用户重新验证后才能再次进入非演示模式，避免卡在「没有可用模型」。
      if (hasValidModelAccess()) return { enabled: false, error: false };
      window.localStorage.setItem(STORAGE_KEY, "on");
      return { enabled: true, error: false };
    }
    console.error("Invalid demo mode setting:", stored);
  } catch (error) {
    console.error("Failed to read demo mode setting:", error);
  }
  return { enabled: true, error: true };
}

export function DemoModeProvider({ children }: { children: ReactNode }) {
  const { t } = useLocale();
  const [initial] = useState(readDemoMode);
  const [previewUsage] = useState(readUsagePreview);
  const [isDemoMode, setIsDemoMode] = useState(initial.enabled);
  const initialUsage = previewUsage === "exhausted" ? 0 : 100;
  const [demoUsageRemaining, setDemoUsageRemaining] = useState(initialUsage);
  const demoUsageRef = useRef(initialUsage);

  useEffect(() => {
    setGlobalDemoMode(isDemoMode);
  }, [isDemoMode]);

  useEffect(() => {
    if (initial.error) toast.error(t("无法读取演示模式设置"));
  }, [initial.error, t]);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.storageArea !== window.localStorage || (event.key !== STORAGE_KEY && event.key !== null)) return;
      const result = readDemoMode();
      if (result.error) {
        toast.error(t("无法读取演示模式设置"));
        return;
      }
      setGlobalDemoMode(result.enabled);
      setIsDemoMode(result.enabled);
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [t]);

  const setDemoMode = useCallback((enabled: boolean) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, enabled ? "on" : "off");
      setGlobalDemoMode(enabled);
      setIsDemoMode(enabled);
    } catch (error) {
      console.error("Failed to save demo mode setting:", error);
      toast.error(t("无法保存演示模式设置"));
    }
  }, [t]);

  const usageNotice: UsageNoticeState | null = previewUsage ?? (isDemoMode && demoUsageRemaining === 0 ? "exhausted" : null);
  const hasDemoUsage = useCallback(() => demoUsageRef.current > 0 && previewUsage !== "expired", [previewUsage]);
  const consumeDemoUsage = useCallback(() => {
    if (!hasDemoUsage()) return false;
    demoUsageRef.current -= 10;
    setDemoUsageRemaining(demoUsageRef.current);
    return true;
  }, [hasDemoUsage]);

  const value = useMemo(() => ({ isDemoMode, setDemoMode, demoUsageRemaining, usageNotice, hasDemoUsage, consumeDemoUsage }), [isDemoMode, setDemoMode, demoUsageRemaining, usageNotice, hasDemoUsage, consumeDemoUsage]);
  return <DemoModeContext.Provider value={value}>{children}</DemoModeContext.Provider>;
}

export function useDemoMode() {
  const value = useContext(DemoModeContext);
  if (!value) throw new Error("useDemoMode must be used within DemoModeProvider");
  return value;
}

export function DemoModePage({ children }: { children: ReactNode }) {
  const { isDemoMode } = useDemoMode();
  const pageRef = useRef<HTMLDivElement>(null);
  const previousMode = useRef(isDemoMode);

  useLayoutEffect(() => {
    if (previousMode.current === isDemoMode) return;
    previousMode.current = isDemoMode;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const animation = pageRef.current?.animate([
      { transform: "perspective(2000px) rotateY(0deg)", boxShadow: "0 0 0 transparent", offset: 0 },
      { transform: "perspective(2000px) rotateY(90deg)", boxShadow: "0 24px 70px rgba(0, 0, 0, 0.28)", offset: 0.5 },
      { transform: "perspective(2000px) rotateY(-90deg)", boxShadow: "0 24px 70px rgba(0, 0, 0, 0.28)", offset: 0.5001 },
      { transform: "perspective(2000px) rotateY(0deg)", boxShadow: "0 0 0 transparent", offset: 1 },
    ], { duration: 700, easing: "ease-in-out" });
    return () => animation?.cancel();
  }, [isDemoMode]);

  return (
    <div className="demo-mode-stage">
      <div ref={pageRef} className="demo-mode-page">{children}</div>
    </div>
  );
}

export function DemoModeBar() {
  const { isDemoMode, setDemoMode } = useDemoMode();
  const { t } = useLocale();
  const [visible, setVisible] = useState(false);
  const [unlockOpen, setUnlockOpen] = useState(false);
  const unlockControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      setVisible(event.clientY <= 60 && Math.abs(event.clientX - window.innerWidth / 2) <= 200);
    };
    const onWindowBlur = () => setVisible(false);
    const onPointerLeave = (event: PointerEvent) => {
      if (!event.relatedTarget) setVisible(false);
    };
    window.addEventListener("pointermove", onPointerMove);
    document.addEventListener("pointerout", onPointerLeave);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerout", onPointerLeave);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, []);

  const toggleDemoMode = () => {
    // 进入演示模式不需要密码；退出演示模式需要先验证（验证成功才切换）。
    if (!isDemoMode) {
      setDemoMode(true);
      return;
    }
    unlockControllerRef.current?.abort();
    unlockControllerRef.current = new AbortController();
    setUnlockOpen(true);
  };

  const closeUnlock = (open: boolean) => {
    if (!open) {
      // 取消 / 关闭弹窗：中断还在飞的验证请求，即使它随后返回成功也不落凭证、不切模式。
      unlockControllerRef.current?.abort();
      unlockControllerRef.current = null;
      setUnlockOpen(false);
    }
  };

  return (
    <div className={`demo-mode-bar${visible ? " demo-mode-bar--visible" : ""}`}>
      <img src="/assets/demo-mode-left.svg" alt="" width="16" height="16" />
      <button type="button" onClick={toggleDemoMode}>
        <img src="/assets/demo-mode-workbench.svg" alt="" width="20" height="20" />
        {t(isDemoMode ? "退出演示模式" : "进入演示模式")}
      </button>
      <img src="/assets/demo-mode-right.svg" alt="" width="16" height="16" />
      <ModelPasswordDialog
        open={unlockOpen}
        onOpenChange={closeUnlock}
        onUnlock={async code => {
          const controller = unlockControllerRef.current;
          const result = await unlockRealMode(code, { signal: controller?.signal });
          // 请求期间弹窗被关掉：丢弃结果，保持演示模式
          if (controller?.signal.aborted) return { ok: false, error: "已取消" };
          if (result.ok) return { ok: true };
          return { ok: false, error: result.error };
        }}
        // 弹窗真正消失后再切模式：翻转动效从这一刻开始
        onUnlocked={() => setDemoMode(false)}
      />
    </div>
  );
}

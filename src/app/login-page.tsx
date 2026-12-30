import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import ShapeWaves from "./components/shape-waves";
import { enterApp } from "./login-session";
import { startGoogleLogin, finishGoogleLogin } from "./model-store";
import { Checkbox } from "./components/ui/checkbox";
import { LoginAlternatives } from "./components/login-alternatives";
import { ModelPasswordDialog } from "./dialogs/model-password-dialog";
import { toast, currentToastDismissal } from "./toast";
import { Toaster } from "./components/ui/sonner";
import { useLocale } from "./i18n";
import "./login-page.css";

/**
 * 登录页。
 * 宽屏（≥800px）：Figma 572:153，居中玻璃卡片。
 * 窄屏（<800px）：Figma 244:216，品牌区在上、操作区贴底的两段式布局。
 * 背景由 ShapeWaves 生成：灰色三角点阵，鼠标划过亮成品牌蓝。
 */
export default function LoginPage() {
  const { locale, t } = useLocale();
  // 设计稿中协议勾选框为已选状态（CheckBox Icon · Status=Selected）
  const [agreed, setAgreed] = useState(true);
  // 窄屏（<800px）点阵用更浅的灰，与两段式布局的留白更搭
  const [narrow, setNarrow] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 799px)").matches,
  );
  const [loading, setLoading] = useState(false);
  // An OAuth callback returns to the same login screen already in progress.
  // Do not replay the initial delayed card entrance over its loading toast.
  const [skipCardEntrance] = useState(() => typeof window !== "undefined" && new URL(window.location.href).searchParams.has("code"));
  const [passwordOpen, setPasswordOpen] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const redirect = useRef("");
  const submitButton = useRef<HTMLButtonElement>(null);
  const [loadingBottom, setLoadingBottom] = useState(16);

  useEffect(() => {
    document.title = t("登录 · 世纪互联办公智能体");
    const url = new URL(window.location.href);
    const code = url.searchParams.get("code");
    const failed = url.searchParams.has("error") || url.hash.startsWith("#error=");
    if (code || failed) {
      // 立即移除 URL 中的一次性授权码，也避免 StrictMode 重复交换。
      history.replaceState(null, "", url.pathname);
      if (failed || !code) {
        window.setTimeout(() => toast.error(t("谷歌授权未完成，请重新登录")), 0);
      } else {
        setLoading(true);
        void finishGoogleLogin(code).then(result => {
          if (result.ok) enterApp(result.account);
          else {
            setLoading(false);
            toast.error(t(result.error));
          }
        });
      }
    }
    return () => controller.current?.abort();
  }, [t]);

  // The existing Loading Toast is anchored above the unchanged Microsoft
  // button; positioning uses the current button geometry rather than a new
  // visual treatment or layout spacer.
  useLayoutEffect(() => {
    if (!loading) return;
    const button = submitButton.current;
    if (!button) return;
    const card = button.closest(".login-card");
    const update = () => {
      const gap = Number.parseFloat(getComputedStyle(button).getPropertyValue("--bc-space-s2")) || 8;
      setLoadingBottom(Math.max(0, window.innerHeight - button.getBoundingClientRect().top + gap));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(button);
    if (card) observer.observe(card);
    window.addEventListener("resize", update);
    card?.addEventListener("animationend", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
      card?.removeEventListener("animationend", update);
    };
  }, [loading]);
  useEffect(() => {
    if (!loading) return;
    toast.loading(t("登录中"), { duration: Infinity });
    const dismiss = currentToastDismissal();
    return dismiss;
  }, [loading, t]);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 799px)");
    const onChange = () => setNarrow(mq.matches);
    onChange();
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  const handleLogin = useCallback(() => {
    if (loading || !agreed) return;
    toast.info(t("该登录方式在开发中"));
  }, [agreed, loading, t]);

  // idle：可点击；locked：登录进行中或未同意协议（既有禁用态）
  const state = loading || !agreed ? "locked" : "idle";

  return (
    <div className="login-page" data-skip-card-entrance={skipCardEntrance || undefined}>
      <div className="login-page__bg">
        <ShapeWaves
          text=""
          fontFamily={'"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", SimHei, "SF Pro", "Helvetica Neue", Helvetica, Arial, sans-serif'}
          fontWeight={500}
          textSize={0.6}
          shapes="triangles"
          cellSize={10}
          dotSize={0.75}
          color={narrow ? "#cacaca" : "#8a8a8a"}
          hoverColor="#1e63f5"
          backgroundColor="#ffffff"
          speed={1}
          scale={1}
          contrast={1}
          brightness={0.4}
          flow={0}
          direction={0}
          fade={0.25}
          interactive
          splashRadius={40}
          splashStrength={0.4}
          glow={0.35}
          intro
          introDuration={1.6}
          paused={false}
        />
      </div>

      <div className="login-card">
        <h1 className="login-card__title">{t("欢迎登录")}</h1>

        <div className="login-card__brand">
          <img className="login-card__mark" src="/assets/login/login-logo.svg" alt="" />
          <img
            className="login-card__wordmark"
            src={locale === "en" ? "/assets/21v-office-agent-en.svg" : "/assets/login/login-wordmark.svg"}
            alt={t("世纪互联办公智能体")}
          />
        </div>

        <div className="login-card__body">
          <button
            ref={submitButton}
            type="button"
            className="login-submit"
            data-state={state}
            onClick={handleLogin}
            disabled={loading || state !== "idle"}
            aria-busy={loading}
          >
            <img className="login-submit__icon" src="/assets/login/login-ms-icon.svg" alt="" />
            <span>{t("使用微软账号登录")}</span>
          </button>

          <div className="login-agreement">
            <Checkbox
              appearance="icon"
              className="login-check"
              checked={agreed}
              aria-label={t("同意用户协议和隐私政策")}
              onCheckedChange={(value) => setAgreed(value === true)}
            />

            <p className="login-agreement__text">
              {t("请阅读并同意")}
              <button type="button" className="login-agreement__link">
                {t("《用户协议》")}
              </button>
              {t("和")}
              <button type="button" className="login-agreement__link">
                {t("《隐私政策》")}
              </button>
            </p>
          </div>
        </div>
      </div>
      {!loading && <LoginAlternatives
        onDemo={() => enterApp()}
        onGoogle={() => {
          redirect.current = "";
          controller.current = new AbortController();
          setPasswordOpen(true);
        }}
      />}
      <ModelPasswordDialog
        open={passwordOpen}
        closeImmediatelyOnSuccess
        onOpenChange={open => {
          if (!open) {
            controller.current?.abort();
            if (redirect.current) setLoading(true);
          }
          setPasswordOpen(open);
        }}
        onUnlock={async code => {
          const signal = controller.current!.signal;
          const result = await startGoogleLogin(code, signal);
          if (!result.ok || !result.redirect || signal.aborted) return { ok: false, error: t(result.error || "网络异常，请重试") };
          redirect.current = result.redirect;
          return { ok: true };
        }}
        onUnlocked={() => { if (redirect.current) window.location.assign(redirect.current); }}
      />
      <Toaster position={loading ? "bottom-center" : "top-center"}
        {...(loading ? { offset: { bottom: loadingBottom }, mobileOffset: { bottom: loadingBottom } } : {})} />
    </div>
  );
}

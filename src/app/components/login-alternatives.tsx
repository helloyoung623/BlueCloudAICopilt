import { useEffect, useRef, useState } from "react";
import { useLocale } from "../i18n";

export function LoginAlternatives({ onGoogle, onDemo }: {
  onGoogle: () => void;
  onDemo: () => void;
}) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (root.current?.contains(document.activeElement)) trigger.current?.focus();
      setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div ref={root} className="login-alternatives"
      onPointerEnter={e => { if (e.pointerType === "mouse") setOpen(true); }}
      onPointerLeave={e => { if (e.pointerType === "mouse") setOpen(false); }}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <button type="button" ref={trigger} aria-expanded={open}
        onClick={() => setOpen(true)}>{t("其他登录方式")}</button>
      {open && (
        <div className="login-alternatives__panel">
          <div className="login-alternatives__items">
            <button type="button" onClick={() => { setOpen(false); onGoogle(); }}>
              <img src="/assets/login/login-google.svg" width="16" height="16" alt="" />
              {t("谷歌登录")}
            </button>
            <button type="button" onClick={() => { setOpen(false); onDemo(); }}>
              <img src="/assets/login/login-demo.svg" width="16" height="16" alt="" />
              {t("演示")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { SmallTip } from "../components/task-artifacts";
import "./preview-toolbar.css";
export function PreviewTool({ name, label, action, disabled = false }: { name: string; label: string; action: () => void; disabled?: boolean }) {
  return <SmallTip label={label} side="top"><button type="button" aria-label={label} disabled={disabled} onClick={action} className="preview-toolbar-tool"><img src={`/assets/image-viewer-${name}.svg`} alt="" /></button></SmallTip>;
}
export function PreviewDivider() { return <span className="preview-toolbar-divider"><img src="/assets/image-viewer-divider.svg" alt="" /></span>; }
export function PreviewToolbar({ children, className = "" }: { children: ReactNode; className?: string }) { return <div className={`preview-toolbar ${className}`}>{children}</div>; }

export function usePreviewHint() {
  const [hint, setHint] = useState("");
  const [visible, setVisible] = useState(false);
  const timer = useRef<number>();
  const hide = useCallback(() => { clearTimeout(timer.current); setVisible(false); }, []);
  const show = useCallback((text: string) => { clearTimeout(timer.current); setHint(text); setVisible(true); timer.current = window.setTimeout(() => setVisible(false), 2000); }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return { hint, visible, show, hide };
}
export function PreviewHint({ hint, visible, leftInset = 0 }: { hint: string; visible: boolean; leftInset?: number }) {
  return <div className={`image-viewer-zoom-hint ${visible ? "is-visible" : ""}`} aria-live="polite" style={leftInset ? { left: `calc(50% + ${leftInset / 2}px)` } : undefined}>{hint}</div>;
}

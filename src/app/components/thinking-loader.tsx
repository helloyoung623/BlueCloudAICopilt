import { useEffect, useId, useRef } from "react";
import { useLocale } from "../i18n";
import { THINKING_STROKE_WIDTH, thinkingPathAt } from "./thinking-motion.mjs";

/** Agent thinking between steps, not a general tool indicator. */
export function ThinkingLoader() {
  const { t } = useLocale();
  const gradient = useId();
  const path = useRef<SVGPathElement>(null);
  useEffect(() => {
    const element = path.current;
    if (!element) return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let start: number | undefined;
    const tick = (ms: number) => {
      start ??= ms;
      element.setAttribute("d", thinkingPathAt(ms - start));
      frame = requestAnimationFrame(tick);
    };
    const restart = () => {
      cancelAnimationFrame(frame);
      start = undefined;
      element.setAttribute("d", thinkingPathAt(0));
      if (!media.matches) frame = requestAnimationFrame(tick);
    };
    restart();
    media.addEventListener("change", restart);
    return () => {
      media.removeEventListener("change", restart);
      cancelAnimationFrame(frame);
    };
  }, []);
  return <span role="status" aria-label={t("正在思考")} data-thinking-loader className="inline-flex size-[24px] shrink-0 self-start">
    <svg aria-hidden="true" className="block size-full" viewBox="0 0 80 80" fill="none">
      <defs>
        <linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1="0" y1="12" x2="0" y2="67">
          <stop offset="0" stopColor="#1E63F5" />
          <stop offset="1" stopColor="#13C2C2" />
        </linearGradient>
      </defs>
      <path ref={path} d={thinkingPathAt(0)} stroke={`url(#${gradient})`} strokeWidth={THINKING_STROKE_WIDTH} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </span>;
}

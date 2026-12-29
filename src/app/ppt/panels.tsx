import { useState } from "react";
import svgPaths from "@/imports/默认首页-1/svg-4ly00k0kqz";
import svgPptToggle from "@/imports/Container/svg-ky29gei8j7";
import { useLocale } from "../i18n";

// ── gradient AI icon ──────────────────────────────────────────────────────────


function AIIcon({ uid }: { uid: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="shrink-0">
      <g clipPath={`url(#c-${uid})`}>
        <path d={svgPaths.p2b6e3f00} fill={`url(#g-${uid})`} />
      </g>
      <defs>
        <linearGradient id={`g-${uid}`} x1="0.222656" y1="7.99995" x2="15.1949" y2="7.99995" gradientUnits="userSpaceOnUse">
          <stop stopColor="#1E63F5" /><stop offset="1" stopColor="#13C2C2" />
        </linearGradient>
        <clipPath id={`c-${uid}`}><rect width="16" height="16" fill="white" /></clipPath>
      </defs>
    </svg>
  );
}

// ── memory management ─────────────────────────────────────────────────────────


function PptGenerationToggle({ selected, onChange, borderless = false }: { selected: boolean; onChange: (selected: boolean) => void; borderless?: boolean }) {
  const { t } = useLocale();
  const [hovered, setHovered] = useState(false);
  const showClose = selected && hovered;

  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={t(selected ? "取消 PPT 生成" : "启用 PPT 生成")}
      onClick={() => onChange(!selected)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`shrink-0 box-border flex items-center gap-[var(--bc-space-s1)] rounded-[var(--bc-radius-full)] px-[var(--bc-space-s2)] py-[var(--bc-space-s1)] cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[var(--bc-line-color-default)] focus-visible:ring-offset-2 ${borderless ? "border-0" : "border"} ${
        selected
          ? `${borderless ? "" : "border-transparent"} bg-[var(--bc-bg-color-low-selected)] text-[color:var(--bc-content-color-default)]`
          : `${borderless ? "" : "border-[var(--bc-line-gray-light)]"} text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]`
      }`}
    >
      <span className="relative size-[16px] shrink-0 overflow-hidden" aria-hidden>
        {showClose ? (
          <svg className="absolute inset-[8.33%]" fill="none" viewBox="0 0 13.3333 13.3333" preserveAspectRatio="none">
            <path d={svgPptToggle.p2186600} fill="#1E63F5" />
          </svg>
        ) : !selected ? (
          <img src="/assets/786f5.svg" alt="" className="absolute inset-0" />
        ) : (
          <svg className="absolute left-[2px] top-[1px] h-[13.333px] w-[12px]" fill="none" viewBox="0 0 12 13.3333" preserveAspectRatio="none">
            <path d={svgPaths.p10161080} fill={selected ? "#1E63F5" : "black"} fillOpacity={selected ? "1" : "0.88"} />
          </svg>
        )}
      </span>
      <span className="whitespace-nowrap text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] font-normal">{t("PPT生成")}</span>
    </button>
  );
}

// ── 构建工作台 toggle（与 PPT 生成同款样式，两者互斥由上层控制） ──────────────
function WorkbenchToggle({ selected, onChange, borderless = false }: { selected: boolean; onChange: (selected: boolean) => void; borderless?: boolean }) {
  const { t } = useLocale();
  const [hovered, setHovered] = useState(false);
  const showClose = selected && hovered;
  const iconColor = selected ? "#1E63F5" : "rgba(0,0,0,0.88)";

  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={t(selected ? "取消构建工作台" : "启用构建工作台")}
      onClick={() => onChange(!selected)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`shrink-0 box-border flex items-center gap-[var(--bc-space-s1)] rounded-[var(--bc-radius-full)] px-[var(--bc-space-s2)] py-[var(--bc-space-s1)] cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[var(--bc-line-color-default)] focus-visible:ring-offset-2 ${borderless ? "border-0" : "border"} ${
        selected
          ? `${borderless ? "" : "border-transparent"} bg-[var(--bc-bg-color-low-selected)] text-[color:var(--bc-content-color-default)]`
          : `${borderless ? "" : "border-[var(--bc-line-gray-light)]"} text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]`
      }`}
    >
      <span className="relative size-[16px] shrink-0 overflow-hidden" aria-hidden>
        {showClose ? (
          <svg className="absolute inset-[8.33%]" fill="none" viewBox="0 0 13.3333 13.3333" preserveAspectRatio="none">
            <path d={svgPptToggle.p2186600} fill="#1E63F5" />
          </svg>
        ) : (
          // 设计稿原始图标：组件 10300:59236「应用-线」，实心四宫格（两大两小错位）
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="absolute inset-0">
            <path d="M8.66667 14V7.33333H14V14H8.66667ZM2 8.66667V2H7.33333V8.66667H2ZM6 7.33333V3.33333H3.33333V7.33333H6ZM2 14V10H7.33333V14H2ZM3.33333 12.6667H6V11.3333H3.33333V12.6667ZM10 12.6667H12.6667V8.66667H10V12.6667ZM8.66667 2H14V6H8.66667V2ZM10 3.33333V4.66667H12.6667V3.33333H10Z" fill={iconColor} />
          </svg>
        )}
      </span>
      <span className="whitespace-nowrap text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] font-normal">{t("构建工作台")}</span>
    </button>
  );
}

export { AIIcon, PptGenerationToggle, WorkbenchToggle };

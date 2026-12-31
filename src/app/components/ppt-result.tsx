import { ArtifactCardLayout } from "./artifact-card-layout";
import type { ReactNode } from "react";
import svgPpt from "@/imports/Ppt/svg-51inp52nxe";

export const PPT_FILE_NAME = "文件名称.PPT";
// PPT 预览面板已拆到 ppt-panel.tsx（按需加载），这里保留页数常量供其复用。
export const SLIDE_COUNT = 17;
const PPT_RESULT_PARAGRAPHS = [
  "信息的分析报告 PPT 已经为您制作完成。",
  `这份 PPT 共 ${SLIDE_COUNT} 页，采用了专业、现代的商务风格，通过时间轴、图表和数据卡片等形式，清晰地梳理了历史、缴费趋势和核心权益`,
];
export const PPT_RESULT_TEXT = PPT_RESULT_PARAGRAPHS.join("\n");
export const PPT_RESULT_TEXT_LENGTH = PPT_RESULT_PARAGRAPHS.reduce((sum, line) => sum + line.length, 0);

// ── file card shown inside the completed AI message ───────────────────────────

function FileIcon() {
  return (
    <div className="overflow-clip relative shrink-0 size-[32px]">
      <div className="absolute inset-[6.52%_14.17%_6.52%_6.52%]">
        <svg className="absolute block inset-0 size-full" fill="none" preserveAspectRatio="none" viewBox="0 0 25.3786 27.8261">
          <path d={svgPpt.p2e94d500} fill="url(#pptFileGrad)" />
          <defs>
            <linearGradient gradientUnits="userSpaceOnUse" id="pptFileGrad" x1="12.6893" x2="12.6893" y1="0" y2="27.8261">
              <stop stopColor="#FF9C72" />
              <stop offset="1" stopColor="#FF7A42" />
            </linearGradient>
          </defs>
        </svg>
      </div>
      <div className="absolute inset-[28.16%_6.52%_6.52%_79.39%]">
        <svg className="absolute block inset-0 size-full" fill="none" preserveAspectRatio="none" viewBox="0 0 4.50896 20.9016"><path d={svgPpt.p39ca1c00} fill="#DA6437" /></svg>
      </div>
      <div className="absolute inset-[28.8%_37.15%_32.26%_23.91%]">
        <svg className="absolute block inset-0 size-full" fill="none" preserveAspectRatio="none" viewBox="0 0 12.4594 12.4594"><path d={svgPpt.p2c6e1680} fill="white" fillOpacity="0.8" /></svg>
      </div>
      <div className="absolute inset-[28.8%_36.96%_52.62%_44.47%]">
        <svg className="absolute block inset-0 size-full" fill="none" preserveAspectRatio="none" viewBox="0 0 5.94368 5.94368"><path d={svgPpt.p7238b80} fill="white" /></svg>
      </div>
    </div>
  );
}

function PptFileCard({ onOpen }: { onOpen: () => void }) {
  return (
    <div data-testid="ppt-result-file" className="w-full"><ArtifactCardLayout>
      <button onClick={onOpen} className="w-full h-[50px] bg-[var(--bc-bg-gray-default)] hover:bg-[var(--bc-bg-gray-hover)] transition-colors rounded-[var(--bc-radius-8)] flex items-center gap-[var(--bc-space-8)] px-[var(--bc-space-8)] text-left cursor-pointer">
        <FileIcon />
        <div className="flex-1 min-w-0 flex flex-col">
          <p className="text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] truncate font-normal">{PPT_FILE_NAME}</p>
          <p className="text-[length:var(--bc-font-size-default-s1)] leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-tertiary)] truncate font-normal">PPT · 36M</p>
        </div>
      </button>
    </ArtifactCardLayout></div>
  );
}

export function PptResultMessage({ onOpen, visibleChars = PPT_RESULT_TEXT_LENGTH, showFile = true, actions }: {
  onOpen: () => void; visibleChars?: number; showFile?: boolean; actions?: ReactNode;
}) {
  const [first, second] = PPT_RESULT_PARAGRAPHS;
  return (
    <div className="w-full flex flex-col gap-[var(--bc-space-12)]">
      <div className="w-full flex flex-col gap-[var(--bc-space-12)]">
        <div data-testid="ppt-result-answer" className="chat-html-body tracking-[0.16px] text-[color:var(--bc-content-primary)]">
          <p className="mb-[var(--bc-space-none)]">{first.slice(0, visibleChars)}</p>
          {visibleChars > first.length && <p>{second.slice(0, visibleChars - first.length)}</p>}
        </div>
        {showFile && <PptFileCard onOpen={onOpen} />}
      </div>
      {actions}
    </div>
  );
}


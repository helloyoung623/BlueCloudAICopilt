import { useState } from "react";
import svgPpt from "@/imports/Ppt/svg-51inp52nxe";
import { SLIDE_COUNT } from "./ppt-result";
import { useLocale } from "../i18n";
import { PptSlideThumb } from "./ppt-slide-thumb";

const imgSlideCover = "/assets/ppt-slide-cover.webp";
const imgSlideInner = "/assets/ppt-slide-inner.webp";

// slide thumbnails cycle through the two imported renders; page 4 onward is still blank
const slideImage = (index: number) => (index === 0 ? imgSlideCover : index < 3 ? imgSlideInner : null);

// ── right-hand PPT preview panel ──────────────────────────────────────────────

function SlideThumb({ index, active, onClick }: { index: number; active: boolean; onClick: () => void }) {
  const src = slideImage(index);
  return <PptSlideThumb index={index} active={active} onClick={onClick}>
    {src && <img alt="" className="absolute size-full max-w-none object-cover rounded-[var(--bc-radius-r3)]" src={src} />}
  </PptSlideThumb>;
}

function HeaderTextButton({ path, viewBox, inset, label, onClick }: {
  path: string; viewBox: string; inset: string; label: string; onClick?: () => void;
}) {
  return (
    <button onClick={onClick} className="shrink-0 rounded-[var(--bc-radius-r2)] flex items-center gap-[var(--bc-space-s2)] px-[var(--bc-space-s1)] py-[3px] hover:bg-[var(--bc-bg-gray-hover)] transition-colors cursor-pointer">
      <span className="relative size-[16px] overflow-clip shrink-0">
        <span className="absolute" style={{ inset }}>
          <svg className="absolute block inset-0 size-full" fill="none" preserveAspectRatio="none" viewBox={viewBox}><path d={path} fill="black" fillOpacity="0.88" /></svg>
        </span>
      </span>
      <span className="text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] text-center whitespace-nowrap">{label}</span>
    </button>
  );
}

export function PptPanel({ onClose }: { onClose: () => void }) {
  const { t, locale } = useLocale();
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(false);
  const src = slideImage(active);
  return (
    <div className="relative h-full shrink-0 w-[min(1000px,58%)] min-w-[420px] bg-white flex flex-col overflow-hidden">
      <div aria-hidden className="absolute inset-0 pointer-events-none border-l border-solid border-[var(--bc-line-gray-light)]" />
      {/* header */}
      <div className="relative shrink-0 h-[48px] flex items-center gap-[10px] px-[var(--bc-space-s4)] py-[var(--bc-space-s2)]">
        <div aria-hidden className="absolute inset-0 pointer-events-none border-b border-solid border-[var(--bc-line-gray-light)]" />
        <p className="flex-1 min-w-0 text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.16px] text-[color:var(--bc-content-primary)] truncate">{t("PPT文件名称")}</p>
        <HeaderTextButton label={t("放映")} onClick={() => setPlaying(true)} path={svgPpt.p2d4a9180} viewBox="0 0 13.3333 13.3333" inset="8.33%" />
        <HeaderTextButton label={t("下载")} path={svgPpt.p29d50f00} viewBox="0 0 14.6683 12.6681" inset="8.32% 4.16% 12.5% 4.17%" />
        <button aria-label={t("关闭")} onClick={onClose} className="relative size-[24px] shrink-0 rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)] transition-colors cursor-pointer">
          <span className="absolute overflow-clip" style={{ inset: "4px" }}>
            <span className="absolute inset-[17.59%]">
              <svg className="absolute block inset-0 size-full" fill="none" preserveAspectRatio="none" viewBox="0 0 10.371 10.371"><path d={svgPpt.p28244cc0} fill="black" fillOpacity="0.88" /></svg>
            </span>
          </span>
        </button>
      </div>
      {/* body */}
      <div className="flex-1 min-h-0 flex items-stretch">
        <div className="shrink-0 self-stretch overflow-y-auto bg-[rgba(255,255,255,0.5)] flex flex-col gap-[var(--bc-space-s3)] items-start p-[var(--bc-space-s3)]">
          {Array.from({ length: SLIDE_COUNT }, (_, i) => (
            <SlideThumb key={i} index={i} active={i === active} onClick={() => setActive(i)} />
          ))}
        </div>
        <div className="flex-1 min-w-0 bg-[var(--bc-bg-gray-default)] flex flex-col items-center justify-center px-[var(--bc-space-s4)] py-[var(--bc-space-s2)]">
          <div className="relative w-full max-h-full aspect-[85/48] rounded-[var(--bc-radius-r3)] shadow-[var(--shadow-l)]">
            <div aria-hidden className="absolute inset-0 pointer-events-none rounded-[var(--bc-radius-r3)] overflow-hidden">
              <div className="absolute inset-0 bg-white rounded-[var(--bc-radius-r3)]" />
              {src && <img alt="" className="absolute size-full max-w-none object-cover rounded-[var(--bc-radius-r3)]" src={src} />}
            </div>
            {!src && <div className="absolute inset-0 flex items-center justify-center text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-quaternary)]">{locale === "en" ? `Page ${active + 1}` : `第 ${active + 1} 页`}</div>}
          </div>
        </div>
      </div>
      {/* 放映 full-screen mode */}
      {playing && (
        <div className="fixed inset-0 z-[60] bg-black flex items-center justify-center" onClick={() => setPlaying(false)}>
          <div className="relative w-[92%] max-w-[1280px] aspect-[85/48] bg-white rounded-[var(--bc-radius-r2)] overflow-hidden">
            {src ? <img alt="" className="size-full object-cover" src={src} />
              : <div className="size-full flex items-center justify-center text-[length:var(--bc-font-size-default-s3)] text-[color:var(--bc-content-quaternary)]">{locale === "en" ? `Page ${active + 1}` : `第 ${active + 1} 页`}</div>}
          </div>
          <span className="absolute bottom-[24px] text-[length:var(--bc-font-size-default-s1)] text-[rgba(255,255,255,0.5)]">{t("点击任意处退出放映")}</span>
        </div>
      )}
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";
import { OperationMenu } from "../components/operation-menu";
import svgPanel from "@/imports/需求确认-1/svg-1yxmq1shfb";
import svgOutline from "@/imports/大纲/svg-fzbroqn38q";
import svgPresentation from "@/imports/Ppt-1/svg-b6redky6le";
import type { OutlinePage, PptPageCount, PptRequirementSelection } from "./types";
import { useLocale } from "../i18n";
import { mockOutlinePages } from "./mock-outline";

// ── slide-up panel shell ──────────────────────────────────────────────────────

// 弹层最大宽度（不更宽时的常态宽度）。
const PANEL_WIDTH = 800;
// 弹层左右两侧与对话区边缘之间至少留的间距。
const PANEL_VIEWPORT_GAP = 16;

function SlidePanel({ visible, onClose, children }: {
  visible: boolean; onClose: () => void; children: React.ReactNode;
}) {
  const [mounted, setMounted] = useState(false);
  const [animIn, setAnimIn] = useState(false);

  useEffect(() => {
    if (visible) {
      setMounted(true);
      requestAnimationFrame(() => requestAnimationFrame(() => setAnimIn(true)));
    } else {
      setAnimIn(false);
      const t = setTimeout(() => setMounted(false), 380);
      return () => clearTimeout(t);
    }
  }, [visible]);

  if (!mounted) return null;
  return (
    <div
      // @container：弹层宽度随对话区变化，内容按容器宽度换行（窄了改两列）
      className="@container fixed left-1/2 z-50 flex flex-col bg-white rounded-[var(--bc-radius-r5)]"
      style={{
        // 弹层贴在「对话区」（侧栏右边那块）里：
        //   --nav-width = 左侧导航占掉的宽度（收起时 0）
        //   居中位置 = 对话区中心，宽度 = 对话区宽 - 两侧留白（最多 800）
        // 对话区被侧栏挤窄时，弹层跟着收缩，左右边缘始终落在对话区内，
        // 不会盖住左侧导航，也不会跑到窗口外。窗口尺寸变化同样自动跟随。
        width: `min(${PANEL_WIDTH}px, calc(100% - var(--nav-width, 0px) - ${PANEL_VIEWPORT_GAP * 2}px))`,
        maxHeight: 560, bottom: 22,
        left: `calc(var(--nav-width, 0px) + (100% - var(--nav-width, 0px)) / 2)`,
        transform: `translateX(-50%) translateY(${animIn ? "0%" : "120%"})`,
        transition: "transform 0.35s cubic-bezier(0.32,0.72,0,1)",
        boxShadow: "0 0 12px rgba(0,0,0,0.08)", border: "1px solid #e6e6e6",
        overflow: "hidden",
      }}
    >
      {children}
    </div>
  );
}

// ── panel close button ────────────────────────────────────────────────────────

function CloseBtn({ onClick, label }: { onClick: () => void; label: string }) {
  const { t } = useLocale();
  return (
    <button onClick={onClick} aria-label={t(label)} className="w-[24px] h-[24px] flex items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)] shrink-0 cursor-pointer">
      <svg width="11" height="11" viewBox="0 0 10.371 10.371" fill="none">
        <path d={svgPanel.p28244cc0} fill="black" fillOpacity="0.88" />
      </svg>
    </button>
  );
}

// ── panel footer with manual confirmation ───────────────────────────────────────────────

function PanelFooter({ onConfirm }: {
  onConfirm: () => void;
}) {
  const { t } = useLocale();
  return (
    <div className="shrink-0 px-[var(--bc-space-s4)] py-[var(--bc-space-s4)] flex flex-wrap items-center gap-[var(--bc-space-s4)] bg-[rgba(255,255,255,0.92)] border-t border-[var(--bc-line-gray-light)]">
      <div aria-hidden className="min-w-[140px] flex-1" />
      <button onClick={onConfirm} className="bg-[var(--bc-bg-color-full-default)] text-[color:var(--bc-content-fixed-white-primary)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] font-normal px-[var(--bc-space-s4)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] rounded-[var(--bc-radius-r3)] cursor-pointer hover:opacity-90 transition-opacity">
        {t("确认")}
      </button>
    </div>
  );
}

// ── requirement panel ─────────────────────────────────────────────────────────

function OptionItem({ label, selected, onClick }: { label: string; selected: boolean; onClick: () => void }) {
  const { t } = useLocale();
  return (
    <div onClick={onClick} className="relative rounded-[var(--bc-radius-r3)] cursor-pointer min-w-0">
      <div aria-hidden className={`absolute inset-0 rounded-[var(--bc-radius-r3)] border pointer-events-none ${selected ? "border-[var(--bc-line-color-default)]" : "border-[var(--bc-line-gray-default)]"}`} />
      <div className="flex items-center px-[var(--bc-space-s3)] py-[var(--bc-space-s2)] gap-[10px]">
        <span className="text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] whitespace-nowrap">{t(label)}</span>
      </div>
    </div>
  );
}

function GridItem({ label, selected, onClick }: { label: string; selected: boolean; onClick: () => void }) {
  const { t } = useLocale();
  return (
    <div onClick={onClick} className="relative rounded-[var(--bc-radius-r3)] cursor-pointer">
      <div aria-hidden className={`absolute inset-0 rounded-[var(--bc-radius-r3)] border pointer-events-none ${selected ? "border-[var(--bc-line-color-default)]" : "border-[var(--bc-line-gray-default)]"}`} />
      <div className="px-[var(--bc-space-s3)] py-[var(--bc-space-s2)]">
        <span className="text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] whitespace-nowrap">{t(label)}</span>
      </div>
    </div>
  );
}

function RequirementPanel({ visible, onClose, onConfirm, initialPages, selection, onSelectionChange }: {
  visible: boolean;
  onClose: () => void;
  onConfirm: () => void;
  initialPages: PptPageCount;
  selection?: PptRequirementSelection;
  onSelectionChange: (patch: Partial<PptRequirementSelection>) => void;
}) {
  const { t } = useLocale();
  // 表单保存在当前会话的待确认记录中；退出动画保留最后一帧，不闪回默认值。
  const lastSelection = useRef<PptRequirementSelection>({ style: "科技现代", scenes: ["商业路演"], audience: ["投资人"], pages: initialPages === "智能匹配" ? "8～12页" : initialPages, notes: "" });
  if (selection) lastSelection.current = selection;
  const { style, scenes, audience, pages, notes } = lastSelection.current;
  const setStyle = (v: string) => onSelectionChange({ style: v });
  const setScenes = (v: string[]) => onSelectionChange({ scenes: v });
  const setAudience = (v: string[]) => onSelectionChange({ audience: v });
  const setPages = (v: PptRequirementSelection["pages"]) => onSelectionChange({ pages: v });
  const [moreStylesOpen, setMoreStylesOpen] = useState(false);
  const closeMoreStylesTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const moreStylesTriggerRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => { if (!visible) setMoreStylesOpen(false); }, [visible]);

  const openMoreStyles = () => {
    if (closeMoreStylesTimer.current) clearTimeout(closeMoreStylesTimer.current);
    setMoreStylesOpen(true);
  };
  const deferCloseMoreStyles = () => {
    if (closeMoreStylesTimer.current) clearTimeout(closeMoreStylesTimer.current);
    closeMoreStylesTimer.current = setTimeout(() => setMoreStylesOpen(false), 180);
  };

  const handleConfirm = useCallback(() => { onConfirm(); }, [onConfirm]);

  const toggle = (set: string[], val: string, setter: (v: string[]) => void) =>
    setter(set.includes(val) ? set.filter(x => x !== val) : [...set, val]);

  return (
    <SlidePanel visible={visible} onClose={onClose}>
      {/* header */}
      <div className="shrink-0 px-[var(--bc-space-s4)] pt-[var(--bc-space-s4)] pb-[var(--bc-space-s2)]">
        <div className="flex items-center justify-between">
          <span className="text-[length:var(--bc-font-size-default-s3)] font-medium leading-[var(--bc-line-height-default-h3)] text-[color:var(--bc-content-primary)]">{t("确认制作需求")}</span>
          <CloseBtn label="关闭需求确认" onClick={onClose} />
        </div>
        <p className="text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)] mt-[2px]">{t("确保 AI 生成的方向符合您的预期")}</p>
      </div>

      {/* body */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto min-h-0 px-[var(--bc-space-s4)] pb-[var(--bc-space-s4)] flex flex-col gap-[var(--bc-space-s4)]">
        {/* 视觉风格 */}
        <div className="flex flex-col gap-[var(--bc-space-s3)]">
          <span className="text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">{t("视觉风格")}</span>
          <div className="grid grid-cols-2 gap-[var(--bc-space-s3)] @min-[520px]:grid-cols-3">
            <OptionItem label="科技现代" selected={style === "科技现代"} onClick={() => setStyle("科技现代")} />
            <OptionItem label="商务风"   selected={style === "商务风"}   onClick={() => setStyle("商务风")} />
            <OptionItem label="XXX"      selected={style === "XXX"}      onClick={() => setStyle("XXX")} />
            <div
              className="relative col-span-1"
              onMouseEnter={openMoreStyles}
              onMouseLeave={deferCloseMoreStyles}
            >
              <button
                type="button"
                ref={moreStylesTriggerRef}
                onClick={openMoreStyles}
                className={`relative flex w-full items-center justify-between rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s3)] py-[var(--bc-space-s2)] text-left cursor-pointer ${moreStylesOpen ? "bg-[var(--bc-bg-gray-hover)]" : "bg-white"}`}
              >
                <span className="text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">{t("更多")}</span>
                <svg width="10" height="12" viewBox="0 0 5.30321 9.19243" fill="none" className="-scale-x-100"><path d={svgPanel.p5e65780} fill="black" fillOpacity="0.38" /></svg>
                <span aria-hidden className="absolute inset-0 rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] pointer-events-none" />
              </button>
              {moreStylesOpen && (
                <OperationMenu anchor={moreStylesTriggerRef.current}
                  className="w-[192px] rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] px-[var(--bc-space-s2)] py-[var(--bc-space-s2)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
                  onMouseEnter={openMoreStyles}
                  onMouseLeave={deferCloseMoreStyles}
                >
                  {["简约清新", "创意插画", "深色未来", "复古艺术", "品牌活力", "专业报告"].map(option => (
                    <button
                      key={option}
                      type="button"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={() => { setStyle(option); setMoreStylesOpen(false); }}
                      className={`flex w-full items-center justify-between rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[calc((44px_-_var(--bc-line-height-default-h2))_/_2)] text-left text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] transition-colors ${style === option ? "" : "hover:bg-[var(--bc-bg-gray-hover)]"}`}
                    >
                      <span>{t(option)}</span>
                      {style === option && <span aria-hidden className="text-[length:var(--bc-font-size-default-s3)] leading-[16px] text-[color:var(--bc-content-color-default)]">✓</span>}
                    </button>
                  ))}
                </OperationMenu>
              )}
            </div>
          </div>
        </div>

        {/* 演示场景 */}
        <div className="flex flex-col gap-[var(--bc-space-s3)]">
          <span className="text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">{t("演示场景（可多选）")}</span>
          <div className="grid grid-cols-2 gap-[var(--bc-space-s3)] @min-[520px]:grid-cols-3">
            {["商业路演", "内部汇报", "其他"].map(s => (
              <OptionItem key={s} label={s} selected={scenes.includes(s)} onClick={() => toggle(scenes, s, setScenes)} />
            ))}
          </div>
        </div>

        {/* 受众对象 */}
        <div className="flex flex-col gap-[var(--bc-space-s3)]">
          <span className="text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">{t("受众对象（可多选）")}</span>
          <div className="grid grid-cols-2 gap-[var(--bc-space-s3)] @min-[520px]:grid-cols-3">
            {["投资人", "管理层", "客户", "团队成员", "其他"].map(s => (
              <GridItem key={s} label={s} selected={audience.includes(s)} onClick={() => toggle(audience, s, setAudience)} />
            ))}
          </div>
        </div>

        {/* 页数 */}
        <div className="flex flex-col gap-[var(--bc-space-s3)]">
          <span className="text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">{t("页数")}</span>
          <div className="grid grid-cols-2 gap-[var(--bc-space-s3)] @min-[520px]:grid-cols-3">
            {(["5～8页", "8～12页", "12～18页"] as PptPageCount[]).map(s => (
              <OptionItem key={s} label={s} selected={pages === s} onClick={() => setPages(s as "5～8页" | "8～12页" | "12～18页")} />
            ))}
          </div>
        </div>

        {/* 补充说明 */}
        <div className="flex flex-col gap-[var(--bc-space-s3)]">
          <span className="text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">{t("其他需求")}</span>
          <div className="relative rounded-[var(--bc-radius-r3)] h-[40px]">
            <div aria-hidden className="absolute inset-0 rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] pointer-events-none" />
            <input className="w-full h-full px-[var(--bc-space-s3)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] placeholder:text-[color:var(--bc-content-quaternary)] bg-transparent outline-none" placeholder={t("请输入您想强调的关键数据、特定观点或特殊要求…")} value={notes} onChange={event => onSelectionChange({ notes: event.target.value })} />
          </div>
        </div>
      </div>

      <PanelFooter onConfirm={handleConfirm} />
    </SlidePanel>
  );
}

// ── outline panel ─────────────────────────────────────────────────────────────

type PresentationMode = "smart" | "visual";

function VisualizationSubmenu({ onSelect, anchor, onMouseEnter, onMouseLeave }: {
  onSelect: (style: string) => void;
  anchor: HTMLElement | null;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}) {
  const { t } = useLocale();
  const styles = ["智能匹配", "折线图", "柱状图", "饼图"];
  return (
    <OperationMenu submenu anchor={anchor} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave} className="w-[168px] rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] px-[var(--bc-space-s2)] py-[var(--bc-space-s2)] shadow-[0_0_12px_rgba(0,0,0,0.08)]">
      {styles.map((style, index) => (
        <button
          key={style}
          type="button"
          onClick={event => { event.stopPropagation(); onSelect(style); }}
          className="flex w-full items-center justify-between rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[7px] text-left hover:bg-[var(--bc-bg-gray-hover)]"
        >
          <span className="text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">{t(style)}</span>
          {index === 0 && <span className="text-[color:var(--bc-content-color-default)]">✓</span>}
        </button>
      ))}
    </OperationMenu>
  );
}

function PresentationMenu({ mode, onChange, onClose, anchor }: {
  anchor: HTMLElement | null;
  mode: PresentationMode;
  onChange: (mode: PresentationMode) => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const [visualHovered, setVisualHovered] = useState(false);
  const visualRef = useRef<HTMLDivElement>(null);
  const closeVisualTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openVisualMenu = () => {
    if (closeVisualTimer.current) clearTimeout(closeVisualTimer.current);
    setVisualHovered(true);
  };
  const deferCloseVisualMenu = () => {
    if (closeVisualTimer.current) clearTimeout(closeVisualTimer.current);
    closeVisualTimer.current = setTimeout(() => setVisualHovered(false), 140);
  };
  useEffect(() => () => {
    if (closeVisualTimer.current) clearTimeout(closeVisualTimer.current);
  }, []);
  return (
    <OperationMenu anchor={anchor} className="w-[304px] rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] px-[var(--bc-space-s2)] py-[var(--bc-space-s2)] shadow-[0_0_12px_rgba(0,0,0,0.08)]">
      <button
        type="button"
        onClick={event => { event.stopPropagation(); onChange("smart"); onClose(); }}
        className="flex w-full items-start gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] p-[var(--bc-space-s2)] text-left hover:bg-[var(--bc-bg-gray-hover)]"
      >
        <span className={`mt-[5px] flex size-[16px] shrink-0 items-center justify-center rounded-[var(--bc-radius-full)] border ${mode === "smart" ? "border-[var(--bc-line-color-default)]" : "border-[rgba(0,0,0,0.26)]"}`}>
          {mode === "smart" && <span className="size-[8px] rounded-[var(--bc-radius-full)] bg-[#1e63f5]" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">{t("智能呈现")}</span>
          <span className="block text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)] font-normal">{t("AI 综合内容，自动匹配最佳呈现方式")}</span>
        </span>
      </button>
      <div ref={visualRef} className="relative" onMouseEnter={openVisualMenu} onMouseLeave={deferCloseVisualMenu}>
        <button
          type="button"
          onClick={event => { event.stopPropagation(); onChange("visual"); onClose(); }}
          className="flex w-full items-start gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] p-[var(--bc-space-s2)] text-left hover:bg-[var(--bc-bg-gray-hover)]"
        >
          <span className={`mt-[5px] flex size-[16px] shrink-0 items-center justify-center rounded-[var(--bc-radius-full)] border ${mode === "visual" ? "border-[var(--bc-line-color-default)]" : "border-[rgba(0,0,0,0.26)]"}`}>
            {mode === "visual" && <span className="size-[8px] rounded-[var(--bc-radius-full)] bg-[#1e63f5]" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">{t("可视化呈现")}</span>
            <span className="block max-w-[220px] break-words pr-[var(--bc-space-s2)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)] font-normal">{t("把数据、流程和知识概念转成直观图表可视化")}</span>
          </span>
          <span className="mt-[5px] text-[color:var(--bc-content-quaternary)]">›</span>
        </button>
        {visualHovered && <VisualizationSubmenu anchor={visualRef.current?.querySelector("button") ?? null} onMouseEnter={openVisualMenu} onMouseLeave={deferCloseVisualMenu} onSelect={() => { onChange("visual"); onClose(); }} />}
      </div>
    </OperationMenu>
  );
}

function OutlinePageCard({ page, presentation, onPresentationChange }: {
  page: OutlinePage;
  presentation: PresentationMode;
  onPresentationChange: (mode: PresentationMode) => void;
}) {
  const { t, locale } = useLocale();
  const [hovered, setHovered] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const presentationTriggerRef = useRef<HTMLButtonElement>(null);
  const showControl = hovered || menuOpen || presentation === "visual";
  const label = t(presentation === "visual" ? "呈现形式：可视化呈现" : "呈现形式：智能呈现");

  return (
    <div
      className="bg-[var(--bc-bg-gray-default)] relative rounded-[var(--bc-radius-r3)] shrink-0 w-full"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => { setHovered(false); if (!menuOpen) setMenuOpen(false); }}
    >
      <div className="flex flex-col gap-[var(--bc-space-s2)] items-start p-[var(--bc-space-s2)]">
        <div className="relative w-full min-h-[20px]">
          <p className="font-normal leading-[var(--bc-line-height-default-h1)] text-[length:var(--bc-font-size-default-s1)] text-[color:var(--bc-content-tertiary)] tracking-[0.012px] whitespace-nowrap">{locale === "en" ? page.pageLabel.replace("第", "Page ").replace("页", "") : page.pageLabel}</p>
          {showControl && (
            <div className="absolute right-0 top-0 z-10">
              <button
                ref={presentationTriggerRef}
                type="button"
                onClick={event => { event.stopPropagation(); setMenuOpen(value => !value); }}
                className={`flex items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r2)] bg-white px-[var(--bc-space-s2)] py-px text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] transition-colors ${presentation === "visual" ? "text-[color:var(--bc-content-color-default)]" : "text-[color:var(--bc-content-primary)]"}`}
              >
                {presentation === "visual" && <span className="text-[color:var(--bc-content-color-default)]">▣</span>}
                <span className="font-normal">{label}</span>
                <svg className="size-[8px]" fill="none" viewBox="0 0 5.82064 4.69468" preserveAspectRatio="none">
                  <path d={svgPresentation.p35e26b00} fill={presentation === "visual" ? "#1E63F5" : "black"} fillOpacity={presentation === "visual" ? "1" : "0.88"} />
                </svg>
              </button>
              {menuOpen && <PresentationMenu anchor={presentationTriggerRef.current} mode={presentation} onChange={onPresentationChange} onClose={() => setMenuOpen(false)} />}
            </div>
          )}
        </div>
        <p className="font-medium leading-[var(--bc-line-height-default-h3)] text-[length:var(--bc-font-size-default-s3)] text-[color:var(--bc-content-primary)] w-full">{page.title}</p>
        {page.content.type === "text" ? (
          <p className="leading-[var(--bc-line-height-default-h2)] text-[length:var(--bc-font-size-default-s2)] text-[color:var(--bc-content-primary)] tracking-[0.014px] w-full">{page.content.text}</p>
        ) : (
          <ul className="list-disc leading-[var(--bc-line-height-default-h2)] text-[length:var(--bc-font-size-default-s2)] text-[color:var(--bc-content-primary)] tracking-[0.014px] w-full">
            {page.content.items.map((item, i) => (
              <li key={i} className="ms-[21px]">{item}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function OutlinePanel({ visible, onClose, onConfirm }: {
  visible: boolean; onClose: () => void; onConfirm: () => void;
}) {
  const { t } = useLocale();
  const [pages, setPages] = useState<OutlinePage[]>([]);
  const [showAiEdit, setShowAiEdit] = useState(false);
  const [aiEditText, setAiEditText] = useState("");
  const [isRegenerating, setIsRegenerating] = useState(false);
  const [presentations, setPresentations] = useState<Record<number, PresentationMode>>({});
  const scrollRef = useRef<HTMLDivElement>(null);
  const aiInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (visible) { setPages(mockOutlinePages()); setShowAiEdit(false); setPresentations({}); }
  }, [visible]);

  const handleConfirm = useCallback(() => onConfirm(), [onConfirm]);

  const handleAiEditClick = () => {
    setShowAiEdit(true);
    setTimeout(() => aiInputRef.current?.focus(), 50);
  };

  const handleAiSubmit = () => {
    if (!aiEditText.trim()) return;
    setIsRegenerating(true);
    setAiEditText("");
    setShowAiEdit(false);
    setTimeout(() => {
      setPages(mockOutlinePages().map((p, i) => ({
        ...p,
        content: i === 0
          ? { type: "text" as const, text: p.content.type === "text" ? p.content.text + t("（已根据您的需求调整）") : (p.content as unknown as { text: string }).text }
          : p.content,
      })));
      setIsRegenerating(false);
    }, 1500);
  };

  return (
    <SlidePanel visible={visible} onClose={onClose}>
      {/* header — matches Frame4 from design */}
      <div className="shrink-0 bg-[rgba(255,255,255,0.5)] px-[var(--bc-space-s4)] pt-[var(--bc-space-s4)] pb-[var(--bc-space-s3)]">
        <div className="flex items-center justify-between w-full">
          <p className="text-[length:var(--bc-font-size-default-s3)] font-medium leading-[var(--bc-line-height-default-h3)] text-[color:var(--bc-content-primary)] tracking-[0.016px]">{t("PPT大纲")}</p>
          <CloseBtn label="关闭大纲" onClick={onClose} />
        </div>
        <p className="text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)] tracking-[0.014px] mt-[2px] w-full">{t("AI将依据此大纲生成PPT，请核对")}</p>
      </div>

      {/* body — scrollable page cards, matches Frame7 */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto min-h-0 px-[var(--bc-space-s4)] py-[var(--bc-space-s3)] flex flex-col gap-[var(--bc-space-s3)]">
        {isRegenerating ? (
          <div className="flex items-center justify-center py-[40px] gap-[var(--bc-space-s2)] text-[length:var(--bc-font-size-default-s2)] text-[color:var(--bc-content-tertiary)]">
            <span className="animate-spin w-[16px] h-[16px] border-2 border-[var(--bc-line-color-default)] border-t-transparent rounded-[var(--bc-radius-full)] inline-block" />
            {t("AI 正在优化大纲…")}
          </div>
        ) : (
          pages.map(p => <OutlinePageCard
            key={p.id}
            page={p}
            presentation={presentations[p.id] ?? "smart"}
            onPresentationChange={mode => setPresentations(current => ({ ...current, [p.id]: mode }))}
          />)
        )}
      </div>

      {/* AI edit inline input (shown when AI编辑 clicked) */}
      {showAiEdit && (
        <div className="shrink-0 px-[var(--bc-space-s4)] py-[10px] border-t border-[var(--bc-line-gray-light)] flex items-center gap-[var(--bc-space-s2)] bg-[#fafafa]">
          <svg width="16" height="16" viewBox="0 0 14 14.6644" fill="none" className="shrink-0">
            <path d={svgOutline.p3fbfc4c0} fill="black" fillOpacity="0.6" />
          </svg>
          <input
            ref={aiInputRef}
            value={aiEditText}
            onChange={e => setAiEditText(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") handleAiSubmit(); if (e.key === "Escape") setShowAiEdit(false); }}
            className="flex-1 text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] placeholder:text-[color:var(--bc-content-quaternary)] outline-none bg-transparent"
            placeholder={t("描述你的修改需求，Enter 确认…")}
          />
          <button onClick={() => setShowAiEdit(false)}
            className="text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-tertiary)] px-[var(--bc-space-s2)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] cursor-pointer hover:text-[color:var(--bc-content-secondary)]">{t("取消")}</button>
          <button onClick={handleAiSubmit} disabled={!aiEditText.trim()}
            className={`text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] px-[var(--bc-space-s3)] py-[calc((26px_-_var(--bc-line-height-default-h2))_/_2)] rounded-[6px] transition-colors cursor-pointer ${aiEditText.trim() ? "bg-[var(--bc-bg-color-full-default)] text-[color:var(--bc-content-fixed-white-primary)]" : "bg-[var(--bc-bg-gray-disabled)] text-[color:var(--bc-content-quaternary)]"}`}
          >{t("生成")}</button>
        </div>
      )}

      {/* footer — AI编辑 | 确认 */}
      <div className="shrink-0 bg-[rgba(255,255,255,0.5)] border-t border-[var(--bc-line-gray-light)]">
        <div className="flex flex-wrap items-center gap-[var(--bc-space-s3)] px-[var(--bc-space-s4)] py-[var(--bc-space-s4)]">
          <div aria-hidden className="min-w-[140px] flex-1" />
          {/* AI编辑 button */}
          <button onClick={handleAiEditClick}
            className="relative flex items-center gap-[var(--bc-space-s2)] px-[var(--bc-space-s4)] py-[5px] rounded-[var(--bc-radius-r3)] cursor-pointer hover:bg-[var(--bc-bg-gray-hover)] transition-colors">
            <div aria-hidden className="absolute inset-0 rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] pointer-events-none" />
            <svg width="16" height="16" viewBox="0 0 14 14.6644" fill="none" className="shrink-0">
              <path d={svgOutline.p3fbfc4c0} fill="black" fillOpacity="0.88" />
            </svg>
            <span className="text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] font-normal text-[color:var(--bc-content-primary)] tracking-[0.014px] whitespace-nowrap">{t("AI编辑")}</span>
          </button>
          {/* 确认 button */}
          <button onClick={handleConfirm}
            className="bg-[var(--bc-bg-color-full-default)] text-[color:var(--bc-content-fixed-white-primary)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] px-[var(--bc-space-s4)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] rounded-[var(--bc-radius-r3)] cursor-pointer hover:opacity-90 transition-opacity">
            {t("确认")}
          </button>
        </div>
      </div>
    </SlidePanel>
  );
}

export { RequirementPanel, OutlinePanel };

import { Fragment, useEffect, useRef, useState } from "react";
import { OperationMenu } from "../operation-menu";
import type { AutomationEndConfig, AutomationRunTarget, CalendarDate, CustomUnit, Cycle, EndMode, ScheduleState } from "./types";
import type { ProjectItem } from "../../projects/types";
import { CreateProjectDialog } from "../../projects/ProjectViews";
import { CYCLE_DIVIDERS, CUSTOM_UNITS, CYCLES, DAYS, END_MODES, HOUR_OPTIONS, MINUTE_OPTIONS, TIMEZONES, WEEKDAYS, WHEEL_CENTER_TOP, WHEEL_ROW_H } from "./constants";
import { buildDefaultEndDate, buildDefaultOnceSchedule, joinChoices } from "./utils";
import { useDismissOnOutside, useUnlockScrollInDialog } from "./hooks";
import { useLocale } from "../../i18n";

// 下拉面板宽度：撑满触发框（anchor），但最大 360px（Figma _MenuCell：默认 168 / 最大 400，
// 这里按「运行于 / 项目 / 时区」输入框的观感取 360 上限）。trigger 是撑满整行的输入框，
// 取 trigger 宽度与 360 的较小值，窄容器（如详情栏）也不会溢出。
function anchoredMenuWidth(anchor: HTMLElement | null, max = 360): number {
  return Math.min(anchor?.getBoundingClientRect().width ?? max, max);
}

// Tag-2 组件 Size=L（与项目页/自动化页共用同一套 Figma 组件 9625:52202）
function TagTabs<T extends string>({ items, active, onChange, pbClass = "pb-[var(--bc-space-s4)]" }: {
  items: readonly T[];
  active: T;
  onChange: (item: T) => void;
  // tabs 与下方内容的间距：自动化任务页按 Figma 9937:57105 需要更小间距
  pbClass?: string;
}) {
  const { t } = useLocale();
  return (
    <div className={`flex shrink-0 items-center gap-[var(--bc-space-s4)] ${pbClass}`}>
      {items.map(item => (
        <button
          key={item}
          type="button"
          onClick={() => onChange(item)}
          aria-pressed={active === item}
          className={`flex h-[36px] shrink-0 cursor-pointer items-center px-[var(--bc-space-s4)] font-normal text-[length:var(--bc-font-size-default-s3)] leading-[var(--bc-line-height-default-h3)] tracking-[0.016px] transition-colors ${active === item ? "rounded-[var(--bc-radius-r3)] bg-[var(--bc-bg-gray-selected)] text-[color:var(--bc-content-primary)]" : "rounded-[var(--bc-radius-r2)] bg-transparent text-[color:var(--bc-content-secondary)] hover:rounded-[var(--bc-radius-r3)] hover:bg-[var(--bc-bg-gray-hover)]"}`}
        >
          {t(item)}
        </button>
      ))}
    </div>
  );
}

// 只读（已结束任务）/ 禁用态的统一样式（设计稿：禁用文字 rgba(0,0,0,0.26)、
// 控件底 #F7F7F7、描边 #E6E6E6，图标跟着退到 30% 不透明度）
const DISABLED_TEXT = "text-[color:var(--bc-content-quaternary)]";

// 通用下拉 chip：点击弹出 OperationMenu，选中项带蓝色对勾
function SelectChip({ options, value, onChange, disabled = false, width = 120, forceBelow = false, maxHeight, dividerAfter, arrow = true }: {
  options: readonly string[];
  value: string;
  onChange: (value: string) => void;
  // 只读（已结束任务）：整块禁用，不可展开菜单
  disabled?: boolean;
  width?: number;
  forceBelow?: boolean;
  maxHeight?: number;
  // 在这些选项后面渲染分隔线（如周期菜单：仅一次、每年之后）
  dividerAfter?: readonly string[];
  // chip 右侧显示 down-small 箭头（Figma 9698:62714：所有周期 chip 均带箭头）
  arrow?: boolean;
}) {
  const { t, locale } = useLocale();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  useDismissOnOutside(anchor, setAnchor);
  const unlockScroll = useUnlockScrollInDialog();
  return (
    <Fragment>
      <button
        type="button"
        disabled={disabled}
        aria-disabled={disabled || undefined}
        onClick={event => { const trigger = event.currentTarget; setAnchor(current => current ? null : trigger); }}
        className={`flex h-[32px] shrink-0 items-center justify-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-gray-default)] px-[var(--bc-space-s2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${disabled ? `cursor-not-allowed ${DISABLED_TEXT}` : "cursor-pointer text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]"}`}
      >
        <span className="whitespace-nowrap">{t(value)}</span>
        {arrow && <img src="/assets/automation-down-small.svg" alt="" className={`size-[16px] shrink-0 ${disabled ? "opacity-30" : ""}`} />}
      </button>
      {anchor && <OperationMenu
        anchor={anchor}
        gap={8}
        forceBelow={forceBelow}
        className="flex flex-col rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-s1)] px-[var(--bc-space-s2)] py-[var(--bc-space-s1)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        style={{ width: locale === "en" ? width + 32 : width }}
        onClick={event => event.stopPropagation()}
        onPointerDown={event => event.stopPropagation()}
      >
        {/* 长列表（如每月 31 天）在内层容器滚动：确定性的 max-height + overflow-y，
            与 OperationMenu 根节点解耦，避免 ResizeObserver 反馈循环导致滚动失效 */}
        <div
          ref={unlockScroll}
          className={`flex flex-col gap-[var(--bc-space-none)] py-[var(--bc-space-s1)] ${maxHeight != null ? "-mr-[var(--bc-space-s2)] pr-[var(--bc-space-s2)]" : ""}`}
          style={maxHeight != null ? { maxHeight, overflowY: "auto" } : undefined}
        >
          {options.map(option => (
            <Fragment key={option}>
              <button
                type="button"
                onClick={() => { onChange(option); setAnchor(null); }}
                className={`flex h-[44px] shrink-0 cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] text-left  text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] hover:bg-[var(--bc-bg-gray-hover)] ${option === value ? "bg-white text-[color:var(--bc-content-primary)]" : "text-[color:var(--bc-content-primary)]"}`}
                style={{ fontWeight: option === value ? 500 : 400 }}
              >
                <span className="min-w-0 flex-1 truncate">{t(option)}</span>
                {option === value && <img src="/assets/automation-check.svg" alt="" className="size-[16px] shrink-0" />}
              </button>
              {/* Figma 9773:69719：指定选项后的 #F2F2F2 分隔线（左右缩进 8px） */}
              {dividerAfter?.includes(option) && <div className="mx-[var(--bc-space-s2)] my-[var(--bc-space-s1)] h-px shrink-0 bg-[var(--bc-line-gray-light)]" />}
            </Fragment>
          ))}
        </div>
      </OperationMenu>}
    </Fragment>
  );
}

// 多选 chip：周几 / 日期用。样式与 SelectChip 一致（灰底 chip + 下拉白卡 + 蓝色对勾，
// 字重不改），唯一差别是最大宽度 268px：多选很多日期时不能撑出容器，超出省略，
// 完整内容走 title / aria-label。逻辑：点选项只切换勾选、面板不收起，可一次选多个；
// chip 文本按「、」拼接。
function MultiSelectChip({ options, values, onChange, ariaLabel, disabled = false, width = 120, forceBelow = false, maxHeight }: {
  options: readonly string[];
  values: string[];
  onChange: (values: string[]) => void;
  ariaLabel: string;
  disabled?: boolean;
  width?: number;
  forceBelow?: boolean;
  maxHeight?: number;
}) {
  const { t, locale } = useLocale();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  useDismissOnOutside(anchor, setAnchor);
  const unlockScroll = useUnlockScrollInDialog();
  const selected = values.filter(value => options.includes(value));
  const selectedLabel = selected.map(value => locale === "en" && value.endsWith("号") ? value.slice(0, -1) : t(value));
  const label = selected.length ? (locale === "en" ? selectedLabel.join(", ") : joinChoices(selected)) : t("请选择");
  const toggle = (option: string) => {
    if (selected.includes(option)) {
      // 至少保留一项，否则排期条件会变成空文案
      if (selected.length === 1) return;
      onChange(selected.filter(value => value !== option));
    } else {
      // 按 options 的顺序落库，保证「周一、周三」的展示顺序稳定
      onChange(options.filter(value => value === option || selected.includes(value)));
    }
  };
  return (
    <Fragment>
      <button
        type="button"
        disabled={disabled}
        aria-disabled={disabled || undefined}
        aria-label={`${t(ariaLabel)}: ${selected.length ? selectedLabel.join(locale === "en" ? ", " : "、") : t("未选择")}`}
        title={selected.length ? selectedLabel.join(locale === "en" ? ", " : "、") : undefined}
        onClick={event => { const trigger = event.currentTarget; setAnchor(current => current ? null : trigger); }}
        className={`flex h-[32px] max-w-[268px] shrink-0 items-center justify-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-gray-default)] px-[var(--bc-space-s2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${disabled ? `cursor-not-allowed ${DISABLED_TEXT}` : "cursor-pointer text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]"}`}
      >
        <span className="min-w-0 truncate whitespace-nowrap">{label}</span>
        <img src="/assets/automation-down-small.svg" alt="" className={`size-[16px] shrink-0 ${disabled ? "opacity-30" : ""}`} />
      </button>
      {anchor && <OperationMenu
        anchor={anchor}
        gap={8}
        forceBelow={forceBelow}
        className="flex flex-col rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-s1)] px-[var(--bc-space-s2)] py-[var(--bc-space-s1)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        style={{ width: locale === "en" ? width + 32 : width }}
        onClick={event => event.stopPropagation()}
        onPointerDown={event => event.stopPropagation()}
      >
        <div
          ref={unlockScroll}
          className={`flex flex-col gap-[var(--bc-space-none)] py-[var(--bc-space-s1)] ${maxHeight != null ? "-mr-[var(--bc-space-s2)] pr-[var(--bc-space-s2)]" : ""}`}
          style={maxHeight != null ? { maxHeight, overflowY: "auto" } : undefined}
        >
          {options.map(option => {
            const checked = selected.includes(option);
            return (
              <button
                key={option}
                type="button"
                role="checkbox"
                aria-checked={checked}
                onClick={() => toggle(option)}
                className={`flex h-[44px] shrink-0 cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] text-left  text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] hover:bg-[var(--bc-bg-gray-hover)] ${checked ? "bg-white text-[color:var(--bc-content-primary)]" : "text-[color:var(--bc-content-primary)]"}`}
                style={{ fontWeight: checked ? 500 : 400 }}
              >
                <span className="min-w-0 flex-1 truncate">{locale === "en" && option.endsWith("号") ? option.slice(0, -1) : t(option)}</span>
                {checked && <img src="/assets/automation-check.svg" alt="" className="size-[16px] shrink-0" />}
              </button>
            );
          })}
        </div>
      </OperationMenu>}
    </Fragment>
  );
}

// 时间选择器（Figma 9988:58658 Time picker，实例见 9783:70644）：
// 128×256 白底 r8、投影 0 0 8 rgba(0,0,0,.08)；内容左右各 16px，时/分两列各占 48；
// 行高 48、可见 5 行，选中值固定在中间槽位（上下各 1px rgba(0,0,0,.1) 细线），

function TimeWheelColumn({ options, value, onChange, align }: {
  options: readonly string[];
  value: string;
  onChange: (value: string) => void;
  align?: "left" | "right";
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const snapTimer = useRef<number | undefined>(undefined);
  const valueRef = useRef(value);
  valueRef.current = value;
  // 点选某一行后会平滑滚动经过中间行；滚动途中不把中间值写回，滚到点选目标或手动滚轮才恢复
  const clickTargetRef = useRef<string | null>(null);

  // 展开时把当前值滚到中间槽位
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = Math.max(0, options.indexOf(valueRef.current)) * WHEEL_ROW_H;
    return () => window.clearTimeout(snapTimer.current);
  }, [options]);

  // Radix Dialog 打开时会在 document 上锁滚动，portal 面板里即使有 overflow 也滚不动。
  // 在列自身上接管 wheel（只绑定一次、卸载时移除），手动滚 scrollTop。
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      clickTargetRef.current = null;
      const step = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1;
      el.scrollTop += event.deltaY * step;
    };
    el.addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () => el.removeEventListener("wheel", onWheel, true);
  }, []);

  const handleScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const index = Math.min(options.length - 1, Math.max(0, Math.round(el.scrollTop / WHEEL_ROW_H)));
    const next = options[index];
    if (clickTargetRef.current !== null && next === clickTargetRef.current) clickTargetRef.current = null;
    if (clickTargetRef.current === null && next !== valueRef.current) onChange(next);
    // 滚动静止后对齐到整行。不用 CSS scroll-snap：滚轮是手动改 scrollTop 的，
    // 强制吸附会把小幅滚动立刻弹回原处，滚轮就转不动了。
    window.clearTimeout(snapTimer.current);
    snapTimer.current = window.setTimeout(() => {
      const node = listRef.current;
      if (!node) return;
      const target = Math.round(node.scrollTop / WHEEL_ROW_H) * WHEEL_ROW_H;
      if (Math.abs(node.scrollTop - target) > 0.5) node.scrollTo({ top: target, behavior: "smooth" });
    }, 160);
  };

  return (
    <div
      ref={listRef}
      onScroll={handleScroll}
      className="wheel-scroll h-[256px] min-w-0 flex-1 overflow-y-auto overscroll-contain"
    >
      <div className="h-[104px] shrink-0" aria-hidden />
      {options.map(option => (
        <button
          key={option}
          type="button"
          onClick={() => {
            clickTargetRef.current = option;
            onChange(option);
            listRef.current?.scrollTo({ top: options.indexOf(option) * WHEEL_ROW_H, behavior: "smooth" });
          }}
          className={`flex h-[48px] w-full shrink-0 cursor-pointer items-center  text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${align === "right" ? "justify-end" : "justify-start"} ${option === value ? "text-[color:var(--bc-content-primary)]" : "text-[color:var(--bc-content-tertiary)] hover:text-[color:var(--bc-content-secondary)]"}`}
          style={{ fontWeight: option === value ? 500 : 400 }}
        >
          {option}
        </button>
      ))}
      <div className="h-[104px] shrink-0" aria-hidden />
    </div>
  );
}

// 时间 chip：点开双列滚轮（时 / 分），滚动或点选实时回写 HH:mm
// variant="field"：高级设置「指定时间」用的带描边方框（Figma 9904:38056 / 10031:61074），
// 白底 + #E6E6E6 描边 + r4，尺寸随内容（h32 / px8），与左侧日期框同一行同一高度。
function TimeChip({ value, onChange, variant = "chip", disabled = false }: { value: string; onChange: (value: string) => void; variant?: "chip" | "field"; disabled?: boolean }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  useDismissOnOutside(anchor, setAnchor);
  const [hour, minute] = value.split(":");
  return (
    <Fragment>
      <button
        type="button"
        disabled={disabled}
        aria-disabled={disabled || undefined}
        onClick={event => { const trigger = event.currentTarget; setAnchor(current => current ? null : trigger); }}
        className={`flex h-[32px] shrink-0 items-center justify-center rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${disabled
          ? `cursor-not-allowed ${DISABLED_TEXT} ${variant === "field" ? "border border-[var(--bc-line-gray-default)] bg-[var(--bc-bg-gray-disabled)]" : "bg-[var(--bc-bg-gray-disabled)]"}`
          : `cursor-pointer text-[color:var(--bc-content-primary)] ${variant === "field" ? "border border-[var(--bc-line-gray-default)] bg-white hover:border-[var(--bc-line-color-default)]" : "bg-[var(--bc-bg-gray-default)] hover:bg-[var(--bc-bg-gray-hover)]"}`}`}
      >
        <span className="whitespace-nowrap">{value}</span>
      </button>
      {anchor && <OperationMenu
        anchor={anchor}
        gap={8}
        className="relative overflow-hidden rounded-[var(--bc-radius-r3)] bg-white shadow-[0_0_8px_rgba(0,0,0,0.08)]"
        style={{ width: 128 }}
        onPointerDown={event => event.stopPropagation()}
      >
        <div className="flex h-[256px] w-full items-stretch px-[var(--bc-space-s4)]">
          <TimeWheelColumn options={HOUR_OPTIONS} value={hour ?? "00"} onChange={next => onChange(`${next}:${minute ?? "00"}`)} />
          <TimeWheelColumn options={MINUTE_OPTIONS} value={minute ?? "00"} onChange={next => onChange(`${hour ?? "00"}:${next}`)} align="right" />
        </div>
        <div className="pointer-events-none absolute left-[16px] right-[16px] top-[104px] h-px bg-[rgba(0,0,0,0.1)]" />
        <div className="pointer-events-none absolute left-[16px] right-[16px] top-[152px] h-px bg-[rgba(0,0,0,0.1)]" />
      </OperationMenu>}
    </Fragment>
  );
}

// 数字步进器（Figma 9891:71449 「常规」组件 9528:43362）：
// 宽 80、高 32、#F7F7F7 底 r4；左侧输入区与右侧 24px 步进按钮之间 1px #E6E6E6
// 竖直分割线（像素采样 x482-484），上下按钮间的横分割线已 baked 在图标里。
function NumberStepper({ value, onChange, min = 1, max = 999, width = 80, suffix, disabled = false }: {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  width?: number;
  // Figma 9904:38428：「重复 N 次后」——输入区右侧的后缀文案（Black 0.6）
  suffix?: string;
  disabled?: boolean;
}) {
  const { t } = useLocale();
  const clamp = (next: number) => Math.min(max, Math.max(min, next));
  return (
    <div className="flex h-[32px] shrink-0 items-stretch overflow-hidden rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-gray-default)]" style={{ width }}>
      <div className="flex min-w-0 flex-1 items-center gap-[var(--bc-space-s1)] border-r border-[var(--bc-line-gray-default)] px-[var(--bc-space-s2)]">
        <input
          type="text"
          inputMode="numeric"
          value={value}
          disabled={disabled}
          onChange={event => {
            const parsed = parseInt(event.target.value, 10);
            onChange(Number.isNaN(parsed) ? min : clamp(parsed));
          }}
          className={`min-w-0 flex-1 bg-transparent text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] outline-none ${disabled ? `cursor-not-allowed ${DISABLED_TEXT}` : "text-[color:var(--bc-content-primary)]"}`}
        />
        {suffix && (
          <span className={`shrink-0 whitespace-nowrap text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.014px] ${disabled ? DISABLED_TEXT : "text-[color:var(--bc-content-secondary)]"}`}>
            {suffix}
          </span>
        )}
      </div>
      <div className="flex w-[24px] shrink-0 flex-col">
        <button
          type="button"
          aria-label={t("增加")}
          disabled={disabled}
          onClick={() => onChange(clamp(value + 1))}
          className={`flex h-[16px] items-center justify-center ${disabled ? "cursor-not-allowed" : "cursor-pointer hover:bg-[var(--bc-bg-gray-hover)]"}`}
        >
          <img src="/assets/automation-step-up.svg" alt="" className={`h-[16px] w-[24px] ${disabled ? "opacity-30" : ""}`} />
        </button>
        <button
          type="button"
          aria-label={t("减少")}
          disabled={disabled || value <= min}
          onClick={() => onChange(clamp(value - 1))}
          className={`flex h-[16px] items-center justify-center ${disabled ? "cursor-not-allowed" : "cursor-pointer hover:bg-[var(--bc-bg-gray-hover)]"}`}
        >
          <img src="/assets/automation-step-down.svg" alt="" className={`h-[16px] w-[24px] ${disabled ? "opacity-30" : ""}`} />
        </button>
      </div>
    </div>
  );
}

// 时区下拉（Figma 9904:38026 / 9783:70644）：与「运行于 / 项目」同一套「常规」输入框，
// horizontal=fill 撑满整行、#E6E6E6 描边、r8、右侧 down-small
function TimezoneSelect({ value, onChange, disabled = false }: { value: string; onChange: (value: string) => void; disabled?: boolean }) {
  const { t } = useLocale();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  useDismissOnOutside(anchor, setAnchor);
  return (
    <Fragment>
      <button
        type="button"
        disabled={disabled}
        aria-disabled={disabled || undefined}
        onClick={event => { const trigger = event.currentTarget; setAnchor(current => current ? null : trigger); }}
        className={`flex h-[32px] w-full items-center justify-between gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] px-[var(--bc-space-s2)] text-left ${disabled ? `cursor-not-allowed bg-[var(--bc-bg-gray-disabled)] text-[color:var(--bc-content-quaternary)]` : "cursor-pointer bg-white hover:border-[var(--bc-line-color-default)]"}`}
      >
        <span className={`min-w-0 flex-1 truncate whitespace-nowrap text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${disabled ? DISABLED_TEXT : "text-[color:var(--bc-content-primary)]"}`}>{t(value)}</span>
        <img src="/assets/automation-down-small.svg" alt="" className={`size-[16px] shrink-0 ${disabled ? "opacity-30" : ""}`} />
      </button>
      {anchor && <OperationMenu
        anchor={anchor}
        gap={8}
        className="flex flex-col rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-s1)] px-[var(--bc-space-s2)] py-[var(--bc-space-s1)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        style={{ width: anchoredMenuWidth(anchor) }}
        onClick={event => event.stopPropagation()}
        onPointerDown={event => event.stopPropagation()}
      >
        <div className="flex flex-col gap-[var(--bc-space-none)] py-[var(--bc-space-s1)]">
          {TIMEZONES.map(option => (
            <button
              key={option}
              type="button"
              onClick={() => { onChange(option); setAnchor(null); }}
              className={`flex h-[44px] shrink-0 cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] text-left  text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]`}
              style={{ fontWeight: option === value ? 500 : 400 }}
            >
              <span className="min-w-0 flex-1 truncate">{t(option)}</span>
              {option === value && <img src="/assets/automation-check.svg" alt="" className="size-[16px] shrink-0" />}
            </button>
          ))}
        </div>
      </OperationMenu>}
    </Fragment>
  );
}

// ============================================================================
// 排期条件 chip 组（弹窗 9665:49114 与右侧详情栏 9787:71282 共用）
//   分/小时 → 自定义 每 1 小时（10000:58940，到单位 chip 为止）
//   天    → 自定义 每 1 天 于 18:00（9891:71448）
//   周    → 自定义 每 1 周 于 [周几（多选）] 的 18:00（9891:72000）
//   月    → 自定义 每 1 月 于 [日期（多选）] 的 18:00（9891:72961）
// 「每周 / 每月」后面的周几、日期以及「自定义」里的周/月均为多选；四个入口共用本节。
// ============================================================================
function ScheduleEditor({ schedule, onChange, disabled = false }: {
  schedule: ScheduleState;
  onChange: (patch: Partial<ScheduleState>) => void;
  // 只读（已结束任务）：所有 chip / 步进器禁用，文字退到禁用灰，不可改排期
  disabled?: boolean;
}) {
  const { t } = useLocale();
  const muted = `shrink-0 whitespace-nowrap text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${disabled ? DISABLED_TEXT : "text-[color:var(--bc-content-tertiary)]"}`;
  const cycle = schedule.cycle;
  const timeChip = <TimeChip value={schedule.time} onChange={time => onChange({ time })} disabled={disabled} />;
  // 「的 + 时间」不可拆成两组：320 宽的详情栏折行时不会把「的」单独留在上一行
  const tail = (withDe: boolean) => (
    <span className="flex shrink-0 items-center gap-[var(--bc-space-s2)]">
      {withDe && <span className={muted}>{t("的")}</span>}
      {timeChip}
    </span>
  );
  return (
    <>
      {/* 周期 chip 统一带 down-small 箭头（Figma 9665:49114 / 9698:62714） */}
      <SelectChip
        options={CYCLES}
        value={cycle}
        onChange={value => {
          // 切到「仅一次」时用默认规则：当前时间 + 60 秒向上取整到分钟
          // （新建弹窗切换、已结束任务从其他周期切回「仅一次」都走这里）
          if (value === "仅一次" && cycle !== "仅一次") {
            onChange({ cycle: value as Cycle, ...buildDefaultOnceSchedule() });
          } else {
            onChange({ cycle: value as Cycle, ...(cycle === "仅一次" ? { onceYear: undefined } : {}) });
          }
        }}
        disabled={disabled}
        width={120}
        dividerAfter={CYCLE_DIVIDERS}
        arrow
      />
      {/* 「自定义」的「于」跟在单位 chip 之后，其余周期「于」紧跟周期 chip */}
      {cycle !== "自定义" && <span className={muted}>{t("于")}</span>}

      {cycle === "每天" && timeChip}

      {cycle === "每周" && <>
        <MultiSelectChip options={WEEKDAYS} values={schedule.weekdays} onChange={weekdays => onChange({ weekdays })} ariaLabel="选择周几" disabled={disabled} />
        {tail(true)}
      </>}

      {cycle === "每月" && <>
        {/* 31 天单列长列表：固定在下方、最高 320px 可滚动，可勾选多天 */}
        <MultiSelectChip options={DAYS} values={schedule.monthDays} onChange={monthDays => onChange({ monthDays })} ariaLabel="选择日期" forceBelow maxHeight={320} disabled={disabled} />
        {tail(true)}
      </>}

      {(cycle === "每年" || cycle === "仅一次") && <>
        <YearDateChip
          month={schedule.yearMonth}
          day={schedule.yearDay}
          year={cycle === "仅一次" ? schedule.onceYear : undefined}
          onSelect={({ year, month, day }) => onChange({ yearMonth: month, yearDay: `${day}号`, ...(cycle === "仅一次" ? { onceYear: year } : {}) })}
          disabled={disabled}
        />
        {tail(true)}
      </>}

      {cycle === "自定义" && <>
        <span className={muted}>{t("每")}</span>
        <NumberStepper value={schedule.customInterval} onChange={customInterval => onChange({ customInterval })} disabled={disabled} />
        <SelectChip
          options={CUSTOM_UNITS}
          value={schedule.customUnit}
          onChange={value => onChange({ customUnit: value as CustomUnit })}
          width={88}
          arrow
          disabled={disabled}
        />
        {/* 分 / 小时：Figma 10000:58940 到单位 chip 就结束，不落到具体时刻；
            天 / 周 / 月才继续「于 [星期/日期] 的 18:00」 */}
        {schedule.customUnit !== "分" && schedule.customUnit !== "小时" && <>
          <span className={muted}>{t("于")}</span>
          {/* 周：追加星期 chip；月：追加日期 chip（31 天列表固定下方、最高 320 可滚动） */}
          {schedule.customUnit === "周" && <MultiSelectChip options={WEEKDAYS} values={schedule.weekdays} onChange={weekdays => onChange({ weekdays })} ariaLabel="选择周几" disabled={disabled} />}
          {schedule.customUnit === "月" && <MultiSelectChip options={DAYS} values={schedule.customMonthDays} onChange={customMonthDays => onChange({ customMonthDays })} ariaLabel="选择日期" forceBelow maxHeight={320} disabled={disabled} />}
          {tail(schedule.customUnit === "周" || schedule.customUnit === "月")}
        </>}
      </>}
    </>
  );
}

// ============================================================================
// 高级设置（Figma 9783:70644 / 10490:33968 / 10505:54454 / 10514:60104）
// 结束时间（三选一）+ 执行方式（复选框）+ 落点字段（运行于 / 项目）+ 时区下拉。
// 未勾选「每次执行都新建任务」→ 显示「运行于」：新建一个任务 / 已有任务；
// 勾选 → 显示「项目」：交互与新任务输入框的项目选择器一致（项目 / 新建项目 / 不选择项目）。
// 弹窗与详情栏共用这一套。
// ============================================================================

// 「运行于」：不勾选新会话时的落点。选「新建一个任务」= 就在创建这条自动化任务的那条
// 会话里执行（见 App 的 automationTargetFields），不再额外建一条空会话。
function RunInField({ value, onValueChange, conversations, hideCreateOption, disabled = false }: {
  value: number | "source";
  onValueChange: (value: number | "source") => void;
  conversations: { id: number; title: string }[];
  // 任务已经触发过：落点已经定在那条具体任务上，菜单里不再给「新建一个任务」
  // （连同它下面的分隔线一起去掉，否则顶部只剩一条孤立的横线）。
  hideCreateOption?: boolean;
  // 只读（已结束任务）：整块禁用
  disabled?: boolean;
}) {
  const { t } = useLocale();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  useDismissOnOutside(anchor, setAnchor);
  const selectedName = value === "source"
    ? t("新建一个任务")
    : conversations.find(item => item.id === value)?.title ?? t("新建一个任务");
  const pick = (next: number | "source") => { onValueChange(next); setAnchor(null); };

  return (
    <div className="flex w-full flex-col gap-[var(--bc-space-s2)] px-[var(--bc-space-s3)]">
      <span className="font-['TCloudNumber'] text-[length:var(--bc-font-size-number-s2)] font-normal leading-[var(--bc-line-height-number-h2)] text-[color:var(--bc-content-primary)]">{t("运行于")}</span>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={Boolean(anchor)}
        disabled={disabled}
        aria-disabled={disabled || undefined}
        onClick={event => { const trigger = event.currentTarget; setAnchor(current => current ? null : trigger); }}
        className={`flex h-[32px] w-full items-center justify-between gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] px-[var(--bc-space-s2)] text-left ${disabled ? "cursor-not-allowed bg-[var(--bc-bg-gray-disabled)]" : "cursor-pointer bg-white hover:border-[var(--bc-line-color-default)]"}`}
      >
        <span className={`min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${disabled ? DISABLED_TEXT : "text-[color:var(--bc-content-primary)]"}`}>{selectedName}</span>
        <img src="/assets/automation-down-small.svg" alt="" className={`size-[16px] shrink-0 ${disabled ? "opacity-30" : ""}`} />
      </button>
      {anchor && <OperationMenu anchor={anchor} gap={8} role="menu" aria-label={t("运行于")} className="flex flex-col overflow-y-auto rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-s2)] shadow-[0_0_12px_rgba(0,0,0,0.08)]" style={{ width: anchoredMenuWidth(anchor) }}>
        {!hideCreateOption && <>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={value === "source"}
            onClick={() => pick("source")}
            className="flex w-full shrink-0 cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[11px] text-left hover:bg-[var(--bc-bg-gray-hover)]"
          >
            <span className={`min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] ${value === "source" ? "font-medium" : "font-normal"}`}>{t("新建一个任务")}</span>
            {value === "source" && <img src="/assets/ecd73.svg" alt="" className="shrink-0" />}
          </button>
          {/* 没有已有任务时不画分隔线：只有「新建一个任务」一项，线是多余的 */}
          {conversations.length > 0 && <div className="my-[var(--bc-space-s1)] h-px shrink-0 bg-[var(--bc-line-gray-light)]" />}
        </>}
        {conversations.map(item => (
          <button
            key={item.id}
            type="button"
            role="menuitemradio"
            aria-checked={value === item.id}
            onClick={() => pick(item.id)}
            className="flex w-full shrink-0 cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[11px] text-left hover:bg-[var(--bc-bg-gray-hover)]"
          >
            <span className={`min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] ${value === item.id ? "font-medium" : "font-normal"}`}>{item.title}</span>
            {value === item.id && <img src="/assets/ecd73.svg" alt="" className="shrink-0" />}
          </button>
        ))}
      </OperationMenu>}
    </div>
  );
}

// 「项目」：与首页新任务输入框同一套项目菜单（项目列表 / 新建项目 / 不选择项目）。
function ProjectField({ value, onChange, projects, onCreateProject, disabled = false }: {
  value: number | null;
  onChange: (value: number | null) => void;
  projects: ProjectItem[];
  onCreateProject: (project: Omit<ProjectItem, "id">) => number;
  disabled?: boolean;
}) {
  const { t } = useLocale();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  useDismissOnOutside(anchor, setAnchor);
  const selected = projects.find(project => project.id === value) ?? null;

  return (
    <div className="flex w-full flex-col gap-[var(--bc-space-s2)] px-[var(--bc-space-s3)]">
      <span className="font-['TCloudNumber'] text-[length:var(--bc-font-size-number-s2)] font-normal leading-[var(--bc-line-height-number-h2)] text-[color:var(--bc-content-primary)]">{t("项目")}</span>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={Boolean(anchor)}
        aria-label={t("选择项目")}
        disabled={disabled}
        aria-disabled={disabled || undefined}
        onClick={event => { const trigger = event.currentTarget; setAnchor(current => current ? null : trigger); }}
        className={`flex h-[32px] w-full items-center justify-between gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] px-[var(--bc-space-s2)] text-left ${disabled ? "cursor-not-allowed bg-[var(--bc-bg-gray-disabled)]" : "cursor-pointer bg-white hover:border-[var(--bc-line-color-default)]"}`}
      >
        <span className={`min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${disabled ? DISABLED_TEXT : selected ? "text-[color:var(--bc-content-primary)]" : "text-[color:var(--bc-content-quaternary)]"}`}>
          {selected?.name ?? t("请选择")}
        </span>
        <img src="/assets/automation-down-small.svg" alt="" className={`size-[16px] shrink-0 ${disabled ? "opacity-30" : ""}`} />
      </button>
      {anchor && <OperationMenu anchor={anchor} gap={8} role="menu" aria-label={t("选择项目")} className="flex max-h-[480px] w-[232px] flex-col overflow-y-auto rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-s2)] shadow-[0_0_12px_rgba(0,0,0,0.08)]">
        {/* 与首页新任务输入框同一套空态：没有任何项目时给「暂无项目」占位，不留一条空白行 */}
        {projects.length === 0 && (
          <div className="shrink-0 rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[calc((44px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-tertiary)]">
            {t("暂无项目")}
          </div>
        )}
        {projects.map(project => {
          const isSelected = selected?.id === project.id;
          return (
            <button
              key={project.id}
              type="button"
              role="menuitemradio"
              aria-checked={isSelected}
              onClick={() => { onChange(project.id); setAnchor(null); }}
              className="flex w-full shrink-0 cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[11px] text-left hover:bg-[var(--bc-bg-gray-hover)]"
            >
              <img src="/assets/d95df.svg" alt="" className="shrink-0" />
              <span className={`min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] ${isSelected ? "font-medium" : "font-normal"}`}>{project.name}</span>
              {isSelected && <img src="/assets/ecd73.svg" alt="" className="shrink-0" />}
            </button>
          );
        })}
        <div className="relative h-0 w-full shrink-0">
          <img src="/assets/4b9c6.svg" alt="" className="absolute left-0 top-[-0.5px] max-w-none" />
        </div>
        <button
          type="button"
          role="menuitem"
          onClick={() => { setAnchor(null); setCreateOpen(true); }}
          className="flex w-full shrink-0 cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[11px] text-left hover:bg-[var(--bc-bg-gray-hover)]"
        >
          <img src="/assets/eede2.svg" alt="" className="shrink-0" />
          <span className="text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{t("新建项目")}</span>
        </button>
        {selected && (
          <button
            type="button"
            role="menuitem"
            onClick={() => { onChange(null); setAnchor(null); }}
            className="flex w-full shrink-0 cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[11px] text-left hover:bg-[var(--bc-bg-gray-hover)]"
          >
            <img src="/assets/92b7f.svg" alt="" className="shrink-0" />
            <span className="text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{t("不选择项目")}</span>
          </button>
        )}
      </OperationMenu>}
      <CreateProjectDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreate={project => { onChange(onCreateProject(project)); setCreateOpen(false); }}
      />
    </div>
  );
}

function AdvancedSettings({
  newSession,
  onNewSessionChange,
  newSessionLocked = false,
  disabled = false,
  executionTime,
  cycle,
  endConfig: endConfigProp,
  onEndConfigChange,
  timezone: timezoneProp,
  onTimezoneChange,
  endTimeExpired = false,
  // 「重复 N 次后结束」的运行进度：不传表示当前不是重复模式，不渲染 runs/N
  repeatRuns,
  runTarget,
  onRunTargetChange,
  conversations,
  projects,
  onCreateProject,
}: {
  // 「每次执行都新建任务」由外部（弹窗 / 详情栏）持有：弹窗创建时要带上，详情栏编辑时要回写任务
  newSession: boolean;
  onNewSessionChange: (value: boolean) => void;
  // 任务已经触发过：执行方式定格，复选框只读（灰掉、点不动）。
  // 只锁这个复选框，落点字段（运行于 / 项目）仍可编辑。
  newSessionLocked?: boolean;
  // 整块只读（已结束任务）：高级设置里的所有控件都进禁用态（文字 0.26、控件底 #F7F7F7），
  // 包括执行方式复选框 —— 与「触发过只锁复选框」叠加生效。
  disabled?: boolean;
  // 「当」的执行时刻：指定时间的截止时刻默认跟它一致（都是当前时间派生）
  executionTime: string;
  // 排期周期：「仅一次」本来就不会再跑，高级设置里不出现「结束时间」和「执行方式」
  cycle: Cycle;
  // 结束时间 / 时区：详情栏传受控值（能回显、进草稿、保存时判断是否改过）；
  // 新建弹窗不传，组件内部自己存。
  endConfig?: AutomationEndConfig;
  onEndConfigChange?: (patch: Partial<AutomationEndConfig>) => void;
  timezone?: string;
  onTimezoneChange?: (value: string) => void;
  // 「结束时间 = 指定时间」已过且用户点过保存：在结束时间下方出红字（详情栏传入；
  // 新建弹窗不校验过期，不传）
  endTimeExpired?: boolean;
  repeatRuns?: number;
  runTarget: AutomationRunTarget;
  onRunTargetChange: (patch: Partial<AutomationRunTarget>) => void;
  conversations: { id: number; title: string }[];
  projects: ProjectItem[];
  onCreateProject: (project: Omit<ProjectItem, "id">) => number;
}) {
  const { t, locale } = useLocale();
  const checkboxLocked = newSessionLocked || disabled;
  // 「仅一次」只有单次运行，没有结束时间与执行方式可言 —— 这两块整块不渲染
  const hideEndAndMode = cycle === "仅一次";
  const [localEndConfig, setLocalEndConfig] = useState<AutomationEndConfig>(() => ({
    mode: "永不",
    date: buildDefaultEndDate(),
    time: executionTime,
    repeatTimes: 10,
  }));
  const [localTimezone, setLocalTimezone] = useState<string>(TIMEZONES[0]);
  const endConfig = endConfigProp ?? localEndConfig;
  const timezone = timezoneProp ?? localTimezone;
  const { mode: endMode, date: endDate, time: endTime, repeatTimes } = endConfig;
  const patchEnd = (patch: Partial<AutomationEndConfig>) => {
    if (endConfigProp && onEndConfigChange) onEndConfigChange(patch);
    else setLocalEndConfig(current => ({ ...current, ...patch }));
  };
  const setEndMode = (mode: EndMode) => patchEnd({ mode });
  const setEndDate = (date: CalendarDate) => patchEnd({ date });
  const setEndTime = (time: string) => patchEnd({ time });
  const setRepeatTimes = (repeatTimes: number) => patchEnd({ repeatTimes });
  const setTimezone = onTimezoneChange ?? setLocalTimezone;
  const [endDateAnchor, setEndDateAnchor] = useState<HTMLButtonElement | null>(null);
  useDismissOnOutside(endDateAnchor, setEndDateAnchor);

  // 结束时间的两个控件抽成变量：中文沿用原绝对定位（x=89），英文文案（On a date /
  // After a number of runs）比中文长得多，绝对定位会压住文字，改为内联跟在单选项后面。
  const endDateField = (
    <button
      type="button"
      aria-label={t("选择结束日期")}
      disabled={disabled}
      aria-disabled={disabled || undefined}
      onClick={event => { const trigger = event.currentTarget; setEndDateAnchor(current => current ? null : trigger); }}
      className={`flex h-[32px] w-[136px] shrink-0 items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r2)] border border-[var(--bc-line-gray-default)] px-[var(--bc-space-s2)] text-left ${disabled ? "cursor-not-allowed bg-[var(--bc-bg-gray-disabled)]" : "cursor-pointer bg-white hover:border-[var(--bc-line-color-default)]"}`}
    >
      <img src="/assets/automation-date-range.svg" alt="" className={`size-[16px] shrink-0 ${disabled ? "opacity-30" : ""}`} />
      <span className={`min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${disabled ? DISABLED_TEXT : "text-[color:var(--bc-content-primary)]"}`}>
        {`${endDate.year}/${String(endDate.month).padStart(2, "0")}/${String(endDate.day).padStart(2, "0")}`}
      </span>
    </button>
  );
  const endTimeField = <TimeChip value={endTime} onChange={setEndTime} variant="field" disabled={disabled} />;
  // 「重复」模式的次数下限 = 已运行次数 + 1；进度文本按设计稿 10701:100392（x=217 / y=60）
  const repeatMin = (repeatRuns ?? 0) + 1;
  const repeatField = <NumberStepper value={repeatTimes} onChange={setRepeatTimes} width={120} suffix={t("次后")} min={repeatMin} max={99} disabled={disabled} />;
  const repeatProgress = repeatRuns === undefined ? null : (
    <span
      aria-label={t("运行进度")}
      className="shrink-0 whitespace-nowrap text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]"
    >
      {repeatRuns}/{repeatTimes}
    </span>
  );
  const calendarMenu = endDateAnchor && <CalendarMenu
    anchor={endDateAnchor}
    onClose={() => setEndDateAnchor(null)}
    selected={endDate}
    onSelect={setEndDate}
  />;
  return (
    <div className="flex w-full flex-col gap-[var(--bc-space-s6)]">
      {/* 结束时间：竖排单选（Figma 9904:38083 Radio-Group：Style=Vertical，行高 22、gap 8）。
          日期框 / 步进器在设计稿里都是「绝对定位」的子节点（x=89，y=25 / y=55，尺寸 136/120 × 32），
          不参与排版，所以切换选项时三行位置完全不动（无抖动），两者左边线严格同一条 x 轴。
          「仅一次」没有后续执行，整块不渲染 */}
      {!hideEndAndMode && (
      <div className="flex w-full flex-col gap-[var(--bc-space-s2)] px-[var(--bc-space-s3)]">
        <span className="font-['TCloudNumber'] text-[length:var(--bc-font-size-number-s2)] font-normal leading-[var(--bc-line-height-number-h2)] text-[color:var(--bc-content-primary)]">{t("结束时间")}</span>
        <div className={`flex flex-col gap-[var(--bc-space-s2)] ${locale === "en" ? "w-full" : "relative w-fit self-start"}`}>
          {END_MODES.map(mode => (
            <div key={mode} className={`flex items-center ${locale === "en" ? "min-h-[22px] flex-wrap gap-x-[var(--bc-space-s2)] gap-y-[var(--bc-space-s1)]" : "h-[22px]"}`}>
              <button
                type="button"
                role="radio"
                aria-checked={endMode === mode}
                aria-disabled={disabled || undefined}
                disabled={disabled}
                onClick={() => setEndMode(mode)}
                className={`flex h-[22px] shrink-0 items-center gap-[var(--bc-space-s2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${disabled ? `cursor-not-allowed ${DISABLED_TEXT}` : "cursor-pointer text-[color:var(--bc-content-primary)]"}`}
              >
                <img
                  src={endMode === mode
                    ? (disabled ? "/assets/automation-radio-disabled-on.svg" : "/assets/automation-radio-on.svg")
                    : (disabled ? "/assets/automation-radio-disabled-off.svg" : "/assets/automation-radio-off.svg")}
                  alt=""
                  className="size-[16px] shrink-0"
                />
                <span className="whitespace-nowrap">{t(mode)}</span>
              </button>
              {/* 英文：文案比中文长，控件内联跟在单选项后，窄栏可换行，绝不压住文字 */}
              {locale === "en" && endMode === mode && mode === "指定时间" && (
                <div className="flex flex-wrap items-center gap-[var(--bc-space-s2)]">{endDateField}{endTimeField}{calendarMenu}</div>
              )}
              {locale === "en" && endMode === mode && mode === "重复" && (
                <div className="flex flex-wrap items-center gap-[var(--bc-space-s2)]">{repeatField}{repeatProgress}</div>
              )}
            </div>
          ))}

          {/* 中文沿用原绝对定位（x=89 / y=25、55）：三行位置恒定、两控件左边线同一条 x 轴 */}
          {locale !== "en" && endMode === "指定时间" && (
            <Fragment>
              <div className="absolute left-[89px] top-[25px]">{endDateField}</div>
              {calendarMenu}
              <div className="absolute left-[233px] top-[25px]">{endTimeField}</div>
            </Fragment>
          )}
          {locale !== "en" && endMode === "重复" && (
            <Fragment>
              <div className="absolute left-[89px] top-[55px]">{repeatField}</div>
              {repeatProgress && <div className="absolute left-[217px] top-[60px]">{repeatProgress}</div>}
            </Fragment>
          )}
        </div>
        {/* 指定时间已过：与「当」同款红字（#FC5926 12/20px），点保存校验时才出现 */}
        {endTimeExpired && (
          <span className="text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.001em] text-[color:var(--bc-functional-error-default)]">
            {t("时间已过，请选择一个未来的时间")}
          </span>
        )}
      </div>
      )}

      {/* 执行方式：复选框「每次执行都新建任务」。
          任务触发过（newSessionLocked）就整行进禁用态、点不动：执行方式已经定格，不许中途改写。
          样式按设计稿（Figma 10701:103574）：禁用时文字 rgba(0,0,0,0.26)，方框用禁用态的
          描边框 + #E6E6E6 内填充（automation-checkbox-disabled-off.svg）；勾选态的禁用色
          沿用设计系统里「已选 + 禁用」的浅主色 #C2DDFF（同设计稿里禁用的已选单选）。
          「仅一次」不渲染 */}
      {!hideEndAndMode && (
      <div className="flex w-full flex-col gap-[var(--bc-space-s2)] px-[var(--bc-space-s3)]">
        <span className="font-['TCloudNumber'] text-[length:var(--bc-font-size-number-s2)] font-normal leading-[var(--bc-line-height-number-h2)] text-[color:var(--bc-content-primary)]">{t("执行方式")}</span>
        <button
          type="button"
          role="checkbox"
          aria-checked={newSession}
          aria-disabled={checkboxLocked || undefined}
          disabled={checkboxLocked}
          onClick={() => { if (!checkboxLocked) onNewSessionChange(!newSession); }}
          className={`flex w-fit items-center gap-[var(--bc-space-s2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${checkboxLocked
            ? "cursor-not-allowed text-[color:var(--bc-content-quaternary)]"
            : "cursor-pointer text-[color:var(--bc-content-primary)]"}`}
        >
          {newSession ? (
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="size-[16px] shrink-0" aria-hidden>
              <rect x="2" y="2" width="12" height="12" rx="3" fill={checkboxLocked ? "#C2DDFF" : "#1E63F5"} />
              <path d="M5 8.2L7.1 10.3L11 6.4" stroke="#FFFFFF" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : (
            <img
              src={checkboxLocked ? "/assets/automation-checkbox-disabled-off.svg" : "/assets/automation-checkbox-off.svg"}
              alt=""
              className="size-[16px] shrink-0"
            />
          )}
          <span className="whitespace-nowrap">{t("每次执行都新建任务")}</span>
        </button>
      </div>
      )}

      {/* 落点：勾新会话 → 项目；不勾 → 运行于（任务名 / 已有任务） */}
      {newSession ? (
        <ProjectField
          value={runTarget.projectId}
          onChange={projectId => onRunTargetChange({ projectId })}
          projects={projects}
          onCreateProject={onCreateProject}
          disabled={disabled}
        />
      ) : (
        <RunInField
          value={runTarget.conversationId}
          onValueChange={conversationId => onRunTargetChange({ conversationId })}
          conversations={conversations}
          hideCreateOption={checkboxLocked}
          disabled={disabled}
        />
      )}

      {/* 时区：256×32 下拉（#E6E6E6 描边） */}
      <div className="flex w-full flex-col gap-[var(--bc-space-s2)] px-[var(--bc-space-s3)]">
        <span className="font-['TCloudNumber'] text-[length:var(--bc-font-size-number-s2)] font-normal leading-[var(--bc-line-height-number-h2)] text-[color:var(--bc-content-primary)]">{t("时区")}</span>
        <TimezoneSelect value={timezone} onChange={setTimezone} disabled={disabled} />
      </div>
    </div>
  );
}

// ============================================================================
// 新建自动化任务弹窗（Figma 9665 / 9782 / 9783 / 9785 Modal 720px）
// ============================================================================

// 分隔线 1px #F2F2F2
// 星期表头 日 一 二 三 四 五 六（周日为一周首日）：12/18 black .26，7 等分列、列间距 4
// 日期网格：每行 7 格等分、行间距 16，数字固定在 28×28 内居中（Regular/T2，14/22，black .88）
// 今天（9421:108344）：数字变 #1E63F5；选中（9421:108343）：28px 胶囊 #1E63F5 / r32 / 文字 rgba(255,255,255,.9)
// 设计稿里日期是 1~31 顺序占位，这里按真实年月排布，月初偏移与月末补位留空以保持网格对齐。
// ============================================================================
function CalendarMenu({ anchor, onClose, selected, onSelect }: {
  anchor: HTMLElement;
  onClose: () => void;
  selected: CalendarDate;
  onSelect: (value: CalendarDate) => void;
}) {
  const { t, locale } = useLocale();
  const unlockScroll = useUnlockScrollInDialog();
  // 打开时定位到已选年月；翻页只改面板视图，点中日期才回写并关闭
  const [view, setView] = useState({ year: selected.year, month: selected.month });
  const today = new Date();
  const firstWeekday = new Date(view.year, view.month - 1, 1).getDay();
  const daysInMonth = new Date(view.year, view.month, 0).getDate();
  const cells: (number | null)[] = [
    ...Array.from({ length: firstWeekday }, () => null),
    ...Array.from({ length: daysInMonth }, (_, index) => index + 1),
  ];
  while (cells.length % 7) cells.push(null);
  const rows = Array.from({ length: cells.length / 7 }, (_, index) => cells.slice(index * 7, index * 7 + 7));
  const shiftMonth = (delta: number) => {
    const next = new Date(view.year, view.month - 1 + delta, 1);
    setView({ year: next.getFullYear(), month: next.getMonth() + 1 });
  };
  const inSelectedMonth = view.year === selected.year && view.month === selected.month;
  // 过期日期不可选：早于今天（0 点）的日期置灰、禁用；今天仍可选（可配未来时刻）
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  return (
    <OperationMenu anchor={anchor} gap={8} forceBelow className="rounded-[var(--bc-radius-r3)] bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-s4)] shadow-[0_0_12px_rgba(0,0,0,0.08)]" style={{ width: 288 }} onPointerDown={event => event.stopPropagation()}>
      <div className="flex flex-col gap-[var(--bc-space-s4)]">
        <div className="flex items-center gap-[var(--bc-space-s4)]">
          <button type="button" aria-label={t("上个月")} onClick={() => shiftMonth(-1)} className="flex size-[16px] shrink-0 cursor-pointer items-center justify-center">
            <img src="/assets/cal-left.svg" alt="" className="size-[16px]" />
          </button>
          <span className="flex-1 text-center text-[length:var(--bc-font-size-default-s3)] font-medium leading-[var(--bc-line-height-default-h3)] tracking-[0.016px] text-[color:var(--bc-content-primary)]">
            {locale === "en" ? new Intl.DateTimeFormat("en", { month: "long", year: "numeric" }).format(new Date(view.year, view.month - 1)) : `${view.year}年${view.month}月`}
          </span>
          <button type="button" aria-label={t("下个月")} onClick={() => shiftMonth(1)} className="flex size-[16px] shrink-0 cursor-pointer items-center justify-center">
            <img src="/assets/cal-right.svg" alt="" className="size-[16px]" />
          </button>
        </div>
        <div className="h-[1px] w-full bg-[var(--bc-line-gray-light)]" />
        <div ref={unlockScroll} className="flex flex-col gap-[var(--bc-space-s4)]">
          <div className="flex gap-[var(--bc-space-s1)]">
            {(locale === "en" ? ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] : ["日", "一", "二", "三", "四", "五", "六"]).map(label => (
              <span key={label} className="flex-1 text-center text-[length:var(--bc-font-size-default-s1)] leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-quaternary)]">
                {label}
              </span>
            ))}
          </div>
          {rows.map((row, rowIndex) => (
            <div key={rowIndex} className="flex">
              {row.map((item, index) => {
                if (item === null) return <span key={`pad-${index}`} className="h-[28px] flex-1" />;
                const isSelected = inSelectedMonth && item === selected.day;
                const isToday = view.year === today.getFullYear() && view.month === today.getMonth() + 1 && item === today.getDate();
                const isPast = new Date(view.year, view.month - 1, item).getTime() < todayStart;
                return (
                  <button
                    key={item}
                    type="button"
                    disabled={isPast}
                    aria-disabled={isPast || undefined}
                    aria-label={locale === "en" ? new Intl.DateTimeFormat("en", { dateStyle: "long" }).format(new Date(view.year, view.month - 1, item)) : `${view.year}年${view.month}月${item}日`}
                    onClick={() => {
                      if (isPast) return;
                      onSelect({ year: view.year, month: view.month, day: item });
                      onClose();
                    }}
                    className={`flex flex-1 justify-center ${isPast ? "cursor-not-allowed" : "cursor-pointer"}`}
                  >
                    <span className={`flex h-[28px] w-[28px] items-center justify-center rounded-[var(--bc-radius-full)]  text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${isPast
                      ? "text-[color:var(--bc-content-quaternary)]"
                      : isSelected
                        ? "bg-[#1e63f5] text-[rgba(255,255,255,0.9)]"
                        : `${isToday ? "text-[color:var(--bc-content-color-default)]" : "text-[color:var(--bc-content-primary)]"} hover:bg-[var(--bc-bg-gray-hover)]`}`}>
                      {item}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </OperationMenu>
  );
}

// 月日 chip：Figma 9783:70498「每年」弹窗里的「11月5号」，点击弹出上面共用的「选择日」面板。
// 每年只回写月日；仅一次保留选定运行年份，再打开定位到实际年份。
function YearDateChip({ month, day, year, onSelect, disabled = false }: {
  month: number;
  day: string;
  year?: number;
  onSelect: (date: CalendarDate) => void;
  disabled?: boolean;
}) {
  const { locale } = useLocale();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  useDismissOnOutside(anchor, setAnchor);
  return (
    <Fragment>
      <button
        type="button"
        disabled={disabled}
        aria-disabled={disabled || undefined}
        onClick={event => { const trigger = event.currentTarget; setAnchor(current => current ? null : trigger); }}
        className={`flex h-[32px] shrink-0 items-center justify-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-gray-default)] px-[var(--bc-space-s2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${disabled ? `cursor-not-allowed ${DISABLED_TEXT}` : "cursor-pointer text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]"}`}
      >
        <span className="whitespace-nowrap">{locale === "en" ? `${month}/${day.replace("号", "")}${year !== undefined && year !== new Date().getFullYear() ? `/${year}` : ""}` : `${year !== undefined && year !== new Date().getFullYear() ? `${year}年` : ""}${month}月${day}`}</span>
        {/* Figma 9785:71155：月日 chip 同样带 down-small 箭头（16×16） */}
        <img src="/assets/automation-down-small.svg" alt="" className={`size-[16px] shrink-0 ${disabled ? "opacity-30" : ""}`} />
      </button>
      {anchor && <CalendarMenu
        anchor={anchor}
        onClose={() => setAnchor(null)}
        selected={{ year: year ?? new Date().getFullYear(), month, day: parseInt(day) || 1 }}
        onSelect={onSelect}
      />}
    </Fragment>
  );
}

// ============================================================================
// 任务卡片（Figma 9625:49728 #9706:63239 / #9706:63243）
// h≈48，圆角 8px，32px 文档图标 + 标题 Medium/T2 + 副标题 Regular/T2(0.6)。
// hover：行背景 #F2F2F2，右侧浮现两个 32×32 图标按钮（暂停 / 更多）。
// 点「更多」：弹出 192px DropdownMenu（编辑 / 立即执行 / 执行记录 / 删除）。
// 点卡片本身：展开右侧自动化详情栏（Figma 9787:71282）。
// ============================================================================

export { TagTabs, SelectChip, MultiSelectChip, TimeWheelColumn, TimeChip, NumberStepper, TimezoneSelect, ScheduleEditor, AdvancedSettings, CalendarMenu, YearDateChip };

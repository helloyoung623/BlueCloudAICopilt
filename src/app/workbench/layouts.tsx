import { Children } from "react";
import type { ReactNode } from "react";

/**
 * 工作台的基础容器（G1：Page / Section / GridRow / Split）。
 *
 * 和旧的 ModuleCard 的关键差别：**这些容器自己不画卡片**。
 *   - Page 只统一页宽、密度与分区间距；
 *   - Section 是「无边框分区」（一行标题 + 内容），不是带边框的卡；
 *   - GridRow 用 span 造出通栏/半栏，形成主次；
 *   - Split 才是左右主从（左窄右宽），用于列表→详情这类任务。
 *
 * 今天"所有页面看起来一样"的元凶之一就是：每块内容都套了 border + rounded-10 + bg-white。
 * 所以这里只有 Section，没有 Card；需要"一组独立信息"时 G2 再补 Card。
 */

const TONE_TITLE: Record<string, string> = {
  normal: "text-[color:var(--bc-content-primary)]",
  muted: "text-[color:var(--bc-content-secondary)]",
  alert: "text-[#d93025]",
};

/** 页面根：密度 + 分区间距。标题不在这里重复画（面板头部已经有名字）。 */
export function Page({
  density = "normal",
  children,
}: {
  density?: "normal" | "compact";
  title?: string;
  purpose?: string;
  children?: ReactNode;
}) {
  // 上下分区间距与 GridRow 的左右列间距保持一致：normal 16px，compact 12px。
  const gap = density === "compact" ? "gap-[12px]" : "gap-[16px]";
  return (
    <div data-workbench-page data-density={density} className={`@container flex w-full min-w-0 flex-col ${gap}`}>
      {children}
    </div>
  );
}

/**
 * 无边框分区：标题 + 可选说明 + 内容。
 * `sample` 为真时标题旁挂「示例数据」——不许把编造的数字当成真实指标。
 */
export function Section({
  title,
  description,
  tone = "normal",
  divider = false,
  sample = false,
  children,
  actions,
}: {
  title?: string;
  description?: string;
  tone?: "normal" | "muted" | "alert";
  divider?: boolean;
  sample?: boolean;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  const hasHead = Boolean(title || description || actions);
  return (
    <section
      data-workbench-section
      data-tone={tone}
      className={`flex min-w-0 flex-col gap-[10px] ${divider ? "border-t border-[#f2f2f2] pt-[16px]" : ""}`}
    >
      {hasHead && (
        <div data-section-heading className="flex min-w-0 items-start justify-between gap-[12px]">
          <div className="flex min-w-0 flex-col gap-[2px]">
            <div className="flex min-w-0 items-center gap-[8px]">
              {title && (
                <h3 className={`min-w-0 truncate text-[14px] font-medium leading-[22px] ${TONE_TITLE[tone] ?? TONE_TITLE.normal}`}>
                  {title}
                </h3>
              )}
              {sample && (
                <span
                  data-workbench-sample
                  className="shrink-0 rounded-[6px] bg-[#fff7e6] px-[6px] py-[1px] text-[11px] font-normal leading-[16px] text-[#b26a00]"
                >
                  示例数据
                </span>
              )}
            </div>
            {description && (
              <p className="min-w-0 text-[12px] font-normal leading-[18px] text-[color:var(--bc-content-secondary)]">{description}</p>
            )}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-[8px]">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * 横向网格：cols 列 + 每个子节点按 span 跨列。
 * span 只能放在这里的 spans 属性上 —— 子节点自带 span 会被目录校验判成未声明 prop，
 * 整个 surface 都会被拒（实测），所以转换层会把子节点的 span 收到父节点。
 */
export function GridRow({
  cols = 1,
  spans,
  gap = 12,
  children,
}: {
  cols?: number;
  spans?: number[];
  gap?: number;
  children?: ReactNode;
}) {
  const list = Children.toArray(children);
  const columns = Math.max(1, Math.min(4, Math.round(Number(cols) || list.length || 1)));
  return (
    <div
      data-workbench-grid
      data-cols={columns}
      className="grid min-w-0 items-start"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: `${gap}px` }}
    >
      {list.map((child, index) => {
        const span = Math.max(1, Math.min(columns, Math.round(Number(spans?.[index]) || 1)));
        return (
          <div
            key={(child as { key?: string | null })?.key ?? index}
            data-workbench-grid-col
            data-span={span}
            className="min-w-0"
            style={{ gridColumn: `span ${span}` }}
          >
            {child}
          </div>
        );
      })}
    </div>
  );
}

/**
 * 左右主从：左窄右宽（或按 ratio 反过来）。
 * 永远横向排列（面板最窄 ~480px 时靠 min-w-0 + truncate 顶住，不横向溢出）。
 */
export function Split({
  ratio = "1:2",
  gap = 16,
  left,
  right,
}: {
  ratio?: string;
  gap?: number;
  left?: ReactNode;
  right?: ReactNode;
}) {
  const [leftRatio, rightRatio] = String(ratio || "1:2").split(":").map(part => {
    const value = Number(part);
    return Number.isFinite(value) && value > 0 ? value : 1;
  });
  if (left === undefined && right === undefined) return null;
  return (
    <div data-workbench-split data-ratio={`${leftRatio}:${rightRatio}`} className="flex min-w-0 items-start" style={{ gap: `${gap}px` }}>
      <div
        data-workbench-split-side="left"
        className="@container min-w-0"
        style={{ flexGrow: right === undefined ? 1 : leftRatio, flexBasis: 0 }}
      >
        {left}
      </div>
      {right !== undefined && (
        <div
          data-workbench-split-side="right"
          className="@container min-w-0"
          style={{ flexGrow: rightRatio, flexBasis: 0 }}
        >
          {right}
        </div>
      )}
    </div>
  );
}

import type { ReactNode } from "react";
import { useLocale } from "../i18n";
import { FieldsBlock } from "./blocks";

/**
 * 一张工作台模块卡：标题 + 指标 + 字段标签 + 数据来源。
 *
 * 单独一个文件是为了不把 CopilotKit 拖进主包：生成式 UI 的组件目录
 * （./catalog.tsx）和本地兜底渲染都用它，但它本身不带任何框架依赖。
 */
export type ModuleCardMetric = { label: string; value?: string | null; note?: string };

/**
 * 模块网格的列数：只有两个模块时硬上三列会留一列空白，所以列数跟着模块数走。
 * 生成式 UI（catalog）和本地兜底（workbench-panel）都走这里，两边排版不会分叉。
 */
export function workbenchGridClass(count: number) {
  const base = "grid auto-rows-min gap-[12px] grid-cols-1 @[440px]:grid-cols-2";
  return count <= 2 ? base : `${base} @[820px]:grid-cols-3`;
}

export function ModuleCard({
  title,
  index,
  items = [],
  metrics = [],
  source,
  children,
}: {
  title: string;
  /** 卡片序号（从 0 开始）：页面上显示成 1、2、3。不传就退成标题首字 */
  index?: number;
  items?: string[];
  metrics?: ModuleCardMetric[];
  source?: string;
  /** 模块的展示块（表格 / 清单 / 进度 / 时间线），由模型在 create_workbench 里挑 */
  children?: ReactNode;
}) {
  const { t } = useLocale();
  // 指标已经有名字了，字段里重复的那条（「深圳天气」既是指标又是字段）不再重复画一遍
  const chips = items.filter(item => !metrics.some(metric => metric.label === item));
  // 插槽没传内容时是 undefined，但生成式 UI 也可能给一个空数组——两种都退回字段标签
  const blocks = Array.isArray(children) ? (children.length ? children : null) : children;
  return (
    <section
      data-workbench-module
      className="flex min-w-0 flex-col gap-[10px] rounded-[10px] border border-[#f2f2f2] bg-white p-[12px]"
    >
      <div className="flex min-w-0 items-center gap-[8px]">
        <span
          aria-hidden
          className="flex size-[20px] shrink-0 items-center justify-center rounded-[6px] bg-[var(--bc-bg-gray-default)] text-[11px] font-medium leading-[16px] text-[color:var(--bc-content-secondary)]"
        >
          {index != null ? index + 1 : title.slice(0, 1)}
        </span>
        <span className="min-w-0 truncate text-[13px] font-medium leading-[20px] text-[color:var(--bc-content-primary)]">{title}</span>
      </div>
      {metrics.length > 0 && (
        <ul className="flex flex-col gap-[6px]" data-workbench-metrics>
          {metrics.map((metric, i) => {
            const showNote = Boolean(metric.note) && metric.note !== metrics[i - 1]?.note;
            return (
              <li key={`${metric.label}-${i}`} className="flex min-w-0 flex-col">
                <div className="flex min-w-0 items-baseline justify-between gap-[8px]">
                  <span className="min-w-0 truncate text-[12px] font-normal leading-[18px] text-[color:var(--bc-content-secondary)]">{metric.label}</span>
                  <span
                    data-workbench-metric-value
                    className={`shrink-0 text-[13px] font-medium leading-[20px] tabular-nums ${metric.value ? "text-[color:var(--bc-content-primary)]" : "text-[color:var(--bc-content-tertiary)]"}`}
                  >
                    {metric.value ?? "—"}
                  </span>
                </div>
                {showNote && (
                  <span className="truncate text-[11px] font-normal leading-[16px] text-[color:var(--bc-content-tertiary)]">{metric.note}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {blocks ?? <FieldsBlock items={chips} />}
      {source && (
        <span className="text-[11px] font-normal leading-[16px] text-[color:var(--bc-content-tertiary)]">
          {t("数据来源")}：{source}
        </span>
      )}
    </section>
  );
}

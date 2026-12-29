import type { WorkbenchBlock, WorkbenchModule } from "../chat/types";

/**
 * 工作台模块里的「展示块」：模型在 create_workbench 里挑了形态，这里只负责画。
 *
 * 和 module-card 一样不带任何框架依赖 —— 生成式 UI 的组件目录（./catalog.tsx）
 * 和本地兜底（workbench-panel 的 LegacyDoc）共用同一批组件，两边视觉不会分叉。
 */

const STATUS_DOT: Record<string, string> = {
  ok: "bg-[#34c759]",
  warn: "bg-[#f5a623]",
  risk: "bg-[#ff3b30]",
  todo: "bg-[#d0d0d0]",
};

/** 只有字段名的一排灰标签：没有数据时的兜底形态，也是旧结构的默认长相。 */
export function FieldsBlock({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <ul data-workbench-fields className="flex flex-wrap gap-[6px]">
      {items.map((item, index) => (
        <li
          key={`${item}-${index}`}
          className="max-w-full truncate rounded-[6px] bg-[var(--bc-bg-gray-default)] px-[8px] py-[3px] text-[12px] font-normal leading-[18px] text-[color:var(--bc-content-secondary)]"
        >
          {item}
        </li>
      ))}
    </ul>
  );
}

/** 多行同类数据：表头 + 数据行。卡片窄时横向滚动，不把表格压成竖排。 */
export function TableBlock({ columns, rows }: { columns: string[]; rows: string[][] }) {
  if (!columns.length || !rows.length) return null;
  return (
    <div className="min-w-0 overflow-x-auto rounded-[8px] border border-[#f2f2f2]" data-workbench-table>
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="bg-[#fafafa]">
            {columns.map((column, index) => (
              <th
                key={`${column}-${index}`}
                scope="col"
                className="whitespace-nowrap px-[8px] py-[6px] text-[11px] font-medium leading-[16px] text-[color:var(--bc-content-secondary)]"
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-t border-[#f2f2f2]">
              {row.map((cell, cellIndex) => (
                <td
                  key={cellIndex}
                  className="max-w-[160px] truncate px-[8px] py-[7px] text-[12px] font-normal leading-[18px] tabular-nums text-[color:var(--bc-content-primary)]"
                  title={cell || undefined}
                >
                  {cell || "—"}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 带状态的条目：左边一个状态点，右边标题 + 副信息。 */
export function ListBlock({ entries }: { entries: { title: string; meta?: string; status?: string }[] }) {
  if (!entries.length) return null;
  return (
    <ul className="flex flex-col gap-[6px]" data-workbench-list>
      {entries.map((entry, index) => (
        <li key={`${entry.title}-${index}`} className="flex min-w-0 items-start gap-[7px]">
          <span
            aria-hidden
            className={`mt-[6px] size-[6px] shrink-0 rounded-full ${STATUS_DOT[entry.status ?? ""] ?? "bg-[#d0d0d0]"}`}
          />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="min-w-0 truncate text-[12.5px] font-normal leading-[18px] text-[color:var(--bc-content-primary)]">{entry.title}</span>
            {entry.meta && (
              <span className="min-w-0 truncate text-[11px] font-normal leading-[16px] text-[color:var(--bc-content-tertiary)]">{entry.meta}</span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** 0~100 的占比：名称 + 数值 + 一条细进度条。 */
export function ProgressBlock({ bars }: { bars: { label: string; value: number }[] }) {
  if (!bars.length) return null;
  return (
    <ul className="flex flex-col gap-[8px]" data-workbench-progress>
      {bars.map((bar, index) => {
        const value = Math.max(0, Math.min(100, Math.round(bar.value)));
        return (
          <li key={`${bar.label}-${index}`} className="flex min-w-0 flex-col gap-[4px]">
            <div className="flex min-w-0 items-baseline justify-between gap-[8px]">
              <span className="min-w-0 truncate text-[12px] font-normal leading-[18px] text-[color:var(--bc-content-secondary)]">{bar.label}</span>
              <span className="shrink-0 text-[12px] font-medium leading-[18px] tabular-nums text-[color:var(--bc-content-primary)]">{value}%</span>
            </div>
            <div className="h-[4px] w-full overflow-hidden rounded-full bg-[#f2f2f2]">
              <div className="h-full rounded-full bg-[#1E63F5]" style={{ width: `${value}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** 按时间排的事件：一条竖线 + 节点，时间在左、事件在右。 */
export function TimelineBlock({ events }: { events: { time: string; title: string; detail?: string }[] }) {
  if (!events.length) return null;
  return (
    <ol className="relative flex flex-col gap-[10px] pl-[14px]" data-workbench-timeline>
      <span aria-hidden className="absolute bottom-[7px] left-[3px] top-[7px] w-px bg-[#ececec]" />
      {events.map((event, index) => (
        <li key={`${event.time}-${event.title}-${index}`} className="relative flex min-w-0 flex-col gap-[1px]">
          <span aria-hidden className="absolute -left-[14px] top-[6px] size-[7px] rounded-full border border-white bg-[#c8c8c8]" />
          <div className="flex min-w-0 items-baseline gap-[8px]">
            {event.time && (
              <span className="shrink-0 text-[11px] font-normal leading-[16px] tabular-nums text-[color:var(--bc-content-tertiary)]">{event.time}</span>
            )}
            <span className="min-w-0 truncate text-[12.5px] font-normal leading-[18px] text-[color:var(--bc-content-primary)]">{event.title}</span>
          </div>
          {event.detail && (
            <span className="min-w-0 truncate pl-[0] text-[11px] font-normal leading-[16px] text-[color:var(--bc-content-tertiary)]">{event.detail}</span>
          )}
        </li>
      ))}
    </ol>
  );
}

/** 一个块 → 组件。未知类型直接不画，不让脏数据把卡片撑坏。 */
export function WorkbenchBlockView({ block }: { block: WorkbenchBlock }) {
  switch (block.type) {
    case "table":
      return <TableBlock columns={block.columns} rows={block.rows} />;
    case "list":
      return <ListBlock entries={block.entries} />;
    case "progress":
      return <ProgressBlock bars={block.bars} />;
    case "timeline":
      return <TimelineBlock events={block.events} />;
    case "fields":
      return <FieldsBlock items={block.items} />;
    default:
      return null;
  }
}

/**
 * 模块要画哪些块。旧结构（只有 items）没有 blocks，这里补一个 fields 块，
 * 页面长相和改造前一致；指标名已经在卡里单独画过，不再从字段里重复一遍。
 */
export function moduleBlocks(module: WorkbenchModule): WorkbenchBlock[] {
  if (module.blocks?.length) return module.blocks;
  const metrics = module.metrics ?? [];
  const rest = module.items.filter(item => !metrics.some(metric => metric.label === item));
  return rest.length ? [{ type: "fields", items: rest }] : [];
}

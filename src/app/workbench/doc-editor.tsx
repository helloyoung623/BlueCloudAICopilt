import { workbenchGridClass } from "./module-card";
import type { WorkbenchBlock, WorkbenchDoc, WorkbenchMetric, WorkbenchModule } from "../chat/types";

/**
 * 工作台结构的可视化编辑层（P2-0）。
 *
 * 只在编辑态渲染；正常态仍由 WorkspaceRenderer 回放 Artifact 的 A2UI 操作。
 * 这里编辑的是一份草稿 doc（模块 / 字段 / 指标 / 表格单元格），保存时才归一化
 * 成新版本。刻意不做自由拖拽与任意布局：结构由 AI 生成，用户只维护内容。
 */

/** 输入框共用样式：无边框，hover / focus 才显形，看起来仍像正文。宽度由调用方决定。 */
const inputClass =
  "min-w-0 rounded-[4px] bg-transparent px-[4px] py-[2px] outline-none transition-colors hover:bg-[var(--bc-bg-gray-hover)] focus:bg-white focus:ring-1 focus:ring-[#1E63F5]";

/** 文字色分档，避免调用方再传 text-[...] 与基础样式打架。 */
const TONE = {
  strong: "text-[color:var(--bc-content-primary)]",
  muted: "text-[color:var(--bc-content-secondary)]",
  faint: "text-[color:var(--bc-content-tertiary)]",
} as const;
type Tone = keyof typeof TONE;

const miniButtonClass =
  "flex shrink-0 cursor-pointer items-center justify-center rounded-[4px] px-[4px] text-[12px] leading-[18px] text-[color:var(--bc-content-tertiary)] hover:bg-[var(--bc-bg-gray-hover)] hover:text-[color:var(--bc-content-primary)]";

const addButtonClass =
  "flex cursor-pointer items-center gap-[2px] self-start rounded-[4px] px-[4px] py-[2px] text-[11px] font-normal leading-[16px] text-[#1E63F5] hover:bg-[var(--bc-bg-gray-hover)]";

type DataAttrs = { [key: `data-${string}`]: string | undefined };

function TextInput({
  value,
  onChange,
  label,
  tone = "strong",
  className = "",
  ...rest
}: {
  value: string;
  onChange: (next: string) => void;
  label: string;
  tone?: Tone;
  className?: string;
} & DataAttrs) {
  return (
    <input
      type="text"
      aria-label={label}
      value={value}
      onChange={event => onChange(event.target.value)}
      className={`${inputClass} ${TONE[tone]} ${className}`}
      {...rest}
    />
  );
}

function RemoveButton({ label, onClick, ...rest }: { label: string; onClick: () => void } & DataAttrs) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className={miniButtonClass} {...rest}>
      ×
    </button>
  );
}

function AddButton({ label, onClick, ...rest }: { label: string; onClick: () => void } & DataAttrs) {
  return (
    <button type="button" onClick={onClick} className={addButtonClass} {...rest}>
      ＋ {label}
    </button>
  );
}

function TableEditor({ block, onChange }: {
  block: Extract<WorkbenchBlock, { type: "table" }>;
  onChange: (next: WorkbenchBlock) => void;
}) {
  const setColumn = (index: number, value: string) => {
    const columns = block.columns.map((column, i) => (i === index ? value : column));
    onChange({ ...block, columns });
  };
  const setCell = (rowIndex: number, cellIndex: number, value: string) => {
    const rows = block.rows.map((row, r) =>
      r === rowIndex ? block.columns.map((_, c) => (c === cellIndex ? value : row[c] ?? "")) : row,
    );
    onChange({ ...block, rows });
  };
  const addRow = () => onChange({ ...block, rows: [...block.rows, block.columns.map(() => "")].slice(0, 6) });
  const removeRow = (rowIndex: number) => onChange({ ...block, rows: block.rows.filter((_, index) => index !== rowIndex) });

  return (
    <div className="min-w-0 overflow-x-auto rounded-[8px] border border-[#f2f2f2]" data-workbench-table>
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="bg-[#fafafa]">
            {block.columns.map((column, index) => (
              <th key={index} scope="col" className="px-[4px] py-[2px]">
                <input
                  type="text"
                  aria-label={`第 ${index + 1} 列表头`}
                  data-workbench-edit-column={String(index)}
                  value={column}
                  onChange={event => setColumn(index, event.target.value)}
                  className={`${inputClass} min-w-[56px] w-full text-[11px] font-medium text-[color:var(--bc-content-secondary)]`}
                />
              </th>
            ))}
            <th aria-hidden className="w-[24px]" />
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-t border-[#f2f2f2]">
              {block.columns.map((_, cellIndex) => (
                <td key={cellIndex} className="px-[4px] py-[2px]">
                  <input
                    type="text"
                    aria-label={`第 ${rowIndex + 1} 行第 ${cellIndex + 1} 列`}
                    data-workbench-edit-cell={`${rowIndex}-${cellIndex}`}
                    value={row[cellIndex] ?? ""}
                    onChange={event => setCell(rowIndex, cellIndex, event.target.value)}
                    className={`${inputClass} min-w-[56px] w-full text-[12px] tabular-nums text-[color:var(--bc-content-primary)]`}
                  />
                </td>
              ))}
              <td className="px-[2px]">
                <RemoveButton label={`删除第 ${rowIndex + 1} 行`} data-workbench-edit-remove-row={String(rowIndex)} onClick={() => removeRow(rowIndex)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="border-t border-[#f2f2f2] px-[4px] py-[2px]">
        <AddButton label="添加一行" data-workbench-edit-add-row="" onClick={addRow} />
      </div>
    </div>
  );
}

function ListEditor({ block, onChange }: {
  block: Extract<WorkbenchBlock, { type: "list" }>;
  onChange: (next: WorkbenchBlock) => void;
}) {
  const setEntry = (index: number, patch: { title?: string; meta?: string }) => {
    const entries = block.entries.map((entry, i) => (i === index ? { ...entry, ...patch } : entry));
    onChange({ ...block, entries });
  };
  return (
    <ul className="flex flex-col gap-[4px]" data-workbench-list>
      {block.entries.map((entry, index) => (
        <li key={index} className="flex min-w-0 items-start gap-[4px]">
          <span aria-hidden className="mt-[7px] size-[6px] shrink-0 rounded-full bg-[#d0d0d0]" />
          <div className="flex min-w-0 flex-1 flex-col">
            <TextInput
              label={`第 ${index + 1} 条标题`}
              data-workbench-edit-entry-title={String(index)}
              value={entry.title}
              onChange={value => setEntry(index, { title: value })}
              className="w-full text-[12.5px]"
            />
            <TextInput
              label={`第 ${index + 1} 条补充信息`}
              data-workbench-edit-entry-meta={String(index)}
              tone="faint"
              value={entry.meta ?? ""}
              onChange={value => setEntry(index, { meta: value })}
              className="w-full text-[11px]"
            />
          </div>
          <RemoveButton label={`删除第 ${index + 1} 条`} data-workbench-edit-remove-entry={String(index)} onClick={() => onChange({ ...block, entries: block.entries.filter((_, i) => i !== index) })} />
        </li>
      ))}
      <li>
        <AddButton label="添加一条" data-workbench-edit-add-entry="" onClick={() => onChange({ ...block, entries: [...block.entries, { title: "" }] })} />
      </li>
    </ul>
  );
}

function ProgressEditor({ block, onChange }: {
  block: Extract<WorkbenchBlock, { type: "progress" }>;
  onChange: (next: WorkbenchBlock) => void;
}) {
  const setBar = (index: number, patch: { label?: string; value?: number }) => {
    onChange({ ...block, bars: block.bars.map((bar, i) => (i === index ? { ...bar, ...patch } : bar)) });
  };
  return (
    <ul className="flex flex-col gap-[8px]" data-workbench-progress>
      {block.bars.map((bar, index) => (
        <li key={index} className="flex min-w-0 items-center gap-[4px]">
          <TextInput
            label={`第 ${index + 1} 项名称`}
            data-workbench-edit-bar-label={String(index)}
            tone="muted"
            value={bar.label}
            onChange={value => setBar(index, { label: value })}
            className="flex-1 text-[12px]"
          />
          <input
            type="number"
            min={0}
            max={100}
            aria-label={`第 ${index + 1} 项百分比`}
            data-workbench-edit-bar-value={String(index)}
            value={bar.value}
            onChange={event => setBar(index, { value: Math.max(0, Math.min(100, Number(event.target.value) || 0)) })}
            className={`${inputClass} w-[56px] shrink-0 text-right text-[12px] font-medium tabular-nums text-[color:var(--bc-content-primary)]`}
          />
          <span className="shrink-0 text-[12px] text-[color:var(--bc-content-tertiary)]">%</span>
          <RemoveButton label={`删除第 ${index + 1} 项`} data-workbench-edit-remove-bar={String(index)} onClick={() => onChange({ ...block, bars: block.bars.filter((_, i) => i !== index) })} />
        </li>
      ))}
    </ul>
  );
}

function TimelineEditor({ block, onChange }: {
  block: Extract<WorkbenchBlock, { type: "timeline" }>;
  onChange: (next: WorkbenchBlock) => void;
}) {
  const setEvent = (index: number, patch: { time?: string; title?: string; detail?: string }) => {
    onChange({ ...block, events: block.events.map((event, i) => (i === index ? { ...event, ...patch } : event)) });
  };
  return (
    <ol className="flex flex-col gap-[8px]" data-workbench-timeline>
      {block.events.map((event, index) => (
        <li key={index} className="flex min-w-0 items-start gap-[4px]">
          <div className="flex min-w-0 flex-1 flex-col gap-[2px]">
            <div className="flex min-w-0 items-baseline gap-[4px]">
              <TextInput
                label={`第 ${index + 1} 条时间`}
                data-workbench-edit-event-time={String(index)}
                tone="faint"
                value={event.time}
                onChange={value => setEvent(index, { time: value })}
                className="w-[56px] shrink-0 text-[11px] tabular-nums"
              />
              <TextInput
                label={`第 ${index + 1} 条事件`}
                data-workbench-edit-event-title={String(index)}
                value={event.title}
                onChange={value => setEvent(index, { title: value })}
                className="flex-1 text-[12.5px]"
              />
            </div>
            <TextInput
              label={`第 ${index + 1} 条详情`}
              data-workbench-edit-event-detail={String(index)}
              tone="faint"
              value={event.detail ?? ""}
              onChange={value => setEvent(index, { detail: value })}
              className="w-full text-[11px]"
            />
          </div>
          <RemoveButton label={`删除第 ${index + 1} 条`} data-workbench-edit-remove-event={String(index)} onClick={() => onChange({ ...block, events: block.events.filter((_, i) => i !== index) })} />
        </li>
      ))}
    </ol>
  );
}

function FieldsEditor({ items, onChange }: { items: string[]; onChange: (next: string[]) => void }) {
  return (
    <div className="flex flex-col gap-[4px]">
      <ul className="flex flex-wrap gap-[6px]">
        {items.map((item, index) => (
          <li key={index} className="flex max-w-full items-center gap-[2px] rounded-[6px] bg-[var(--bc-bg-gray-default)] pl-[6px] pr-[2px]">
            <TextInput
              label={`第 ${index + 1} 个字段`}
              data-workbench-edit-item={String(index)}
              tone="muted"
              value={item}
              onChange={value => onChange(items.map((current, i) => (i === index ? value : current)))}
              className="w-[96px] text-[12px] hover:bg-transparent"
            />
            <RemoveButton label={`删除第 ${index + 1} 个字段`} data-workbench-edit-remove-item={String(index)} onClick={() => onChange(items.filter((_, i) => i !== index))} />
          </li>
        ))}
      </ul>
      <AddButton label="添加字段" data-workbench-edit-add-item="" onClick={() => onChange([...items, ""])} />
    </div>
  );
}

function BlockEditor({ block, onChange }: { block: WorkbenchBlock; onChange: (next: WorkbenchBlock) => void }) {
  switch (block.type) {
    case "table":
      return <TableEditor block={block} onChange={onChange} />;
    case "list":
      return <ListEditor block={block} onChange={onChange} />;
    case "progress":
      return <ProgressEditor block={block} onChange={onChange} />;
    case "timeline":
      return <TimelineEditor block={block} onChange={onChange} />;
    case "fields":
      return <FieldsEditor items={block.items} onChange={items => onChange({ ...block, items })} />;
    default:
      return null;
  }
}

function ModuleEditor({ module, index, onChange }: {
  module: WorkbenchModule;
  index: number;
  onChange: (next: WorkbenchModule) => void;
}) {
  const metrics = module.metrics ?? [];
  const blocks = module.blocks ?? [];
  const setMetrics = (next: WorkbenchMetric[]) => onChange({ ...module, metrics: next });
  return (
    <section
      data-workbench-module
      data-workbench-module-edit
      className="flex min-w-0 flex-col gap-[10px] rounded-[10px] border border-[#f2f2f2] bg-white p-[12px]"
    >
      <div className="flex min-w-0 items-center gap-[8px]">
        <span
          aria-hidden
          className="flex size-[20px] shrink-0 items-center justify-center rounded-[6px] bg-[var(--bc-bg-gray-default)] text-[11px] font-medium leading-[16px] text-[color:var(--bc-content-secondary)]"
        >
          {index + 1}
        </span>
        <TextInput
          label={`第 ${index + 1} 个模块标题`}
          data-workbench-edit-module-title={String(index)}
          value={module.title}
          onChange={title => onChange({ ...module, title })}
          className="flex-1 text-[13px] font-medium"
        />
      </div>

      {metrics.length > 0 && (
        <ul className="flex flex-col gap-[4px]" data-workbench-metrics>
          {metrics.map((metric, metricIndex) => (
            <li key={metricIndex} className="flex min-w-0 items-center gap-[4px]">
              <TextInput
                label={`第 ${metricIndex + 1} 个指标名称`}
                data-workbench-edit-metric-label={String(metricIndex)}
                tone="muted"
                value={metric.label}
                onChange={label => setMetrics(metrics.map((current, i) => (i === metricIndex ? { ...current, label } : current)))}
                className="flex-1 text-[12px]"
              />
              <TextInput
                label={`第 ${metricIndex + 1} 个指标数值`}
                data-workbench-edit-metric-value={String(metricIndex)}
                value={metric.value ?? ""}
                onChange={value => setMetrics(metrics.map((current, i) => (i === metricIndex ? { ...current, value } : current)))}
                className="w-[92px] shrink-0 text-right text-[13px] font-medium tabular-nums"
              />
              <RemoveButton
                label={`删除第 ${metricIndex + 1} 个指标`}
                data-workbench-edit-remove-metric={String(metricIndex)}
                onClick={() => setMetrics(metrics.filter((_, i) => i !== metricIndex))}
              />
            </li>
          ))}
        </ul>
      )}
      <AddButton
        label="添加指标"
        data-workbench-edit-add-metric=""
        onClick={() => setMetrics([...metrics, { label: "", value: "" }])}
      />

      {blocks.length > 0
        ? blocks.map((block, blockIndex) => (
            <BlockEditor
              key={blockIndex}
              block={block}
              onChange={next => onChange({ ...module, blocks: blocks.map((current, i) => (i === blockIndex ? next : current)) })}
            />
          ))
        : <FieldsEditor items={module.items} onChange={items => onChange({ ...module, items })} />}

      <div className="flex min-w-0 items-center gap-[4px]">
        <span className="shrink-0 text-[11px] font-normal leading-[16px] text-[color:var(--bc-content-tertiary)]">数据来源</span>
        <TextInput
          label={`第 ${index + 1} 个模块的数据来源`}
          data-workbench-edit-module-source={String(index)}
          tone="faint"
          value={module.source ?? ""}
          onChange={source => onChange({ ...module, source })}
          className="flex-1 text-[11px]"
        />
      </div>
    </section>
  );
}

export function WorkbenchDocEditor({ doc, onChange }: { doc: WorkbenchDoc; onChange: (next: WorkbenchDoc) => void }) {
  const patchModule = (index: number, next: WorkbenchModule) => {
    onChange({ ...doc, modules: doc.modules.map((module, i) => (i === index ? next : module)) });
  };
  return (
    <div className="@container flex min-w-0 flex-col" data-workbench-editor data-workbench-preview>
      <label className="mb-[12px] flex min-w-0 flex-col gap-[2px]">
        <span className="text-[11px] font-normal leading-[16px] text-[color:var(--bc-content-tertiary)]">用途</span>
        <textarea
          rows={2}
          aria-label="工作台用途"
          data-workbench-edit-purpose=""
          value={doc.purpose ?? ""}
          onChange={event => onChange({ ...doc, purpose: event.target.value })}
          className={`${inputClass} min-h-[44px] w-full resize-y text-[13px] leading-[20px] text-[color:var(--bc-content-secondary)]`}
        />
      </label>
      <div className={workbenchGridClass(doc.modules.length)}>
        {doc.modules.map((module, index) => (
          <ModuleEditor key={index} module={module} index={index} onChange={next => patchModule(index, next)} />
        ))}
      </div>
    </div>
  );
}

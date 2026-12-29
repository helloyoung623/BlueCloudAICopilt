import { Children } from "react";
import type { ReactNode } from "react";
import { z } from "zod";
import { createGenerativeUI } from "@copilotkit/react-core/v2/generative-ui";
import type { GenerativeUIComponentName } from "@copilotkit/react-core/v2/generative-ui";
import { ChartBlock } from "./ChartBlock";
import { ModuleCard, workbenchGridClass } from "./module-card";
import { FieldsBlock, ListBlock, ProgressBlock, TableBlock, TimelineBlock } from "./blocks";
import { GridRow, Page, Section, Split } from "./layouts";
import { WORKBENCH_CATALOG_ID } from "./operations";
import type { SpecCatalog } from "./spec-operations";

// 生成侧协议的单一实现放在无框架的 operations.ts，这里 re-export 保持调用方不变。
export { workbenchOperations, workbenchOperations as docToOperations, docFromOps } from "./operations";

/**
 * 工作台页面的组件目录（CopilotKit 生成式 UI）。
 *
 * 页面上的每一块都由 agent 决定「用哪个组件、给什么值」，这里只声明：
 * 组件是什么、能收哪些 props、有没有插槽。
 * 目录交给 <CopilotKitProvider generativeUI={{ ui: workbenchUI }}> 之后，
 * 页面用 <GenerativeUISurface id="workbench"> 渲染。
 *
 * 结构是两层：WorkbenchPage（根）→ ModuleCard（模块，children 插槽）→ 展示块
 * （表格 / 清单 / 进度 / 时间线 / 字段）。展示形态由模型在 create_workbench 里挑，
 * 前端不再替它决定「每个模块长什么样」。
 *
 * 这个文件会被单独打成一个异步 chunk（工作台页面出现时才加载），
 * 不要在别处 import 它，否则 CopilotKit 会进主包。
 */

const metricSchema = z.object({
  label: z.string().describe("指标名，2~10 字，如「上证指数」「深圳气温」"),
  value: z.string().optional().describe("已经取到的真实数值；取不到就不填，页面上显示「—」"),
  note: z.string().optional().describe("取数时间或口径，一句话"),
});

/** 页面根：一句用途 + 模块卡片网格（插槽 children） */
function WorkbenchPage({ purpose, children }: { purpose?: string; children?: ReactNode }) {
  return (
    <div className="@container flex min-w-0 flex-col" data-workbench-preview>
      {purpose && <p className="mb-[12px] text-[13px] font-normal leading-[20px] text-[color:var(--bc-content-secondary)]">{purpose}</p>}
      {/* 分栏够宽（≥440px）排两列；模块超过两个、且 ≥820px 才排三列 */}
      <div className={workbenchGridClass(Children.toArray(children).length)}>{children}</div>
    </div>
  );
}

export const workbenchUI = createGenerativeUI({
  id: WORKBENCH_CATALOG_ID,
  components: {
    // ── G1 的新骨架：模型直接产组件树（PageSpec）时用这一批 ──────────────────
    // 这一组只声明"能收什么"，形状完全由模型决定：Page 下可以挂 Section、
    // 也可以直接挂内容组件（单栏长页就是这么来的）。
    Page: {
      component: Page,
      description: "页面根。统一密度与分区间距，本身不画卡片。它的 children 是任意容器或内容组件。",
      props: z.object({
        title: z.string().optional().describe("页名，仅供语义参考"),
        purpose: z.string().optional().describe("一句话用途，仅供语义参考"),
        density: z.enum(["normal", "compact"]).optional().describe("密度：compact 更紧凑，用于数据密集页"),
      }),
      slots: { children: "multiple" },
    },
    Section: {
      component: Section,
      description: "无边框分区：一行标题 + 内容。绝大部分内容应该挂在 Section 下，而不是套 Card。",
      props: z.object({
        title: z.string().optional().describe("分区标题，4~10 字"),
        description: z.string().optional().describe("一句说明，可省"),
        tone: z.enum(["normal", "muted", "alert"]).optional().describe("alert 用于风险/异常分区，标题变红"),
        divider: z.boolean().optional().describe("需要和上一块拉开时加一条分隔线"),
        sample: z.boolean().optional().describe("页面里是示例数据时必须为 true，标题旁会显示「示例数据」"),
      }),
      slots: { children: "multiple", actions: "single" },
    },
    GridRow: {
      component: GridRow,
      description: "横向网格：cols 列，子节点按 spans 跨列，用来做通栏/半栏、形成主次。",
      props: z.object({
        cols: z.number().optional().describe("列数 1~4，不填按子节点数"),
        spans: z.array(z.number()).optional().describe("每个子节点跨几列，顺序与 children 一致，如 [2,1,1]"),
        gap: z.number().optional().describe("间距 px，默认 12"),
      }),
      slots: { children: "multiple" },
    },
    Split: {
      component: Split,
      description: "左右主从布局：左窄栏放列表/队列，右宽栏放选中项的详情与操作。",
      props: z.object({
        ratio: z.enum(["1:2", "1:1", "2:1", "1:3"]).optional().describe("左右宽度比，默认 1:2"),
        gap: z.number().optional().describe("间距 px，默认 16"),
      }),
      slots: { left: "single", right: "single" },
    },
    WorkbenchPage: {
      component: WorkbenchPage,
      description: "工作台页面的根。一句话用途 + 一排模块卡片，把 ModuleCard 的 id 放进 children。",
      props: z.object({
        purpose: z.string().optional().describe("一句话说明这个工作台盯什么、谁在看"),
      }),
      slots: { children: "multiple" },
    },
    ModuleCard: {
      component: ModuleCard,
      description: "一张模块卡：标题 + 展示块（children）+ 可选的数据来源。",
      props: z.object({
        title: z.string().describe("模块标题，4~8 字名词短语，如「项目概览」「风险预警」"),
        index: z.number().optional().describe("卡片序号，从 0 开始；页面显示成 1、2、3"),
        items: z.array(z.string()).optional().describe("没有展示块时的字段名，2~6 条"),
        metrics: z.array(metricSchema).optional().describe("能取到真实数值的指标，0~4 条"),
        source: z.string().optional().describe("数据来源短标签：连接器 / 项目资料 / 手动录入 / 数据库"),
      }),
      slots: { children: "multiple" },
    },
    ChartBlock: {
      component: ChartBlock,
      description: "独立图表卡片，展示目标、构成、趋势或活动。",
      props: z.object({
        kind: z.enum(["rings", "donut", "trend", "heatmap", "area", "bars", "line", "radar", "funnel"]),
        title: z.string(),
        labels: z.array(z.string()),
        values: z.array(z.number()),
        unit: z.string().optional(),
        sample: z.boolean(),
      }),
    },
    TableBlock: {
      component: TableBlock,
      description: "多行同类数据的表格：表头 + 数据行。项目清单、任务表、订单列表用它。",
      props: z.object({
        columns: z.array(z.string()).describe("表头，2~5 列"),
        rows: z.array(z.array(z.string())).describe("数据行，1~6 行，每行单元格数与表头一致"),
      }),
    },
    ListBlock: {
      component: ListBlock,
      description: "带状态的条目清单：左边状态点 + 标题 + 副信息。风险、待办用它。",
      props: z.object({
        entries: z
          .array(
            z.object({
              title: z.string().describe("条目名，4~16 字"),
              meta: z.string().optional().describe("副信息，如负责人、截止时间"),
              status: z.enum(["ok", "warn", "risk", "todo"]).optional().describe("ok=正常 warn=注意 risk=风险 todo=待办"),
            }),
          )
          .describe("1~6 条"),
      }),
    },
    ProgressBlock: {
      component: ProgressBlock,
      description: "0~100 的占比进度条：完成度、预算消耗用它。",
      props: z.object({
        bars: z
          .array(z.object({ label: z.string().describe("进度名，2~10 字"), value: z.number().describe("0~100 的整数") }))
          .describe("1~5 条"),
      }),
    },
    TimelineBlock: {
      component: TimelineBlock,
      description: "按时间排的事件时间线：里程碑、最近动态用它。",
      props: z.object({
        events: z
          .array(
            z.object({
              time: z.string().describe("时间点，如「12/03」「本周」「Q3」"),
              title: z.string().describe("事件名，4~16 字"),
              detail: z.string().optional().describe("一句补充"),
            }),
          )
          .describe("1~6 条，按时间先后排"),
      }),
    },
    FieldsBlock: {
      component: FieldsBlock,
      description: "只有字段名、还没有数据时用（等接数据源）。有真实内容时不要用它。",
      props: z.object({ items: z.array(z.string()).describe("字段名，2~6 条") }),
    },
  },
});

/**
 * surface 的组件白名单直接从目录的 Map keys 派生 —— 加组件只改上面的目录，
 * 这里自动跟上，不会再出现 P0 那种「手写列表漏 5 个展示块 → surface 静默走兜底」。
 * 类型用 SDK 导出的 GenerativeUIComponentName，值来自运行时，单一来源。
 */
export const workbenchComponentNames = [...workbenchUI.components.keys()] as GenerativeUIComponentName<typeof workbenchUI>[];

type AnyZod = { safeParse: (value: unknown) => { success: boolean; data?: unknown } };
type CatalogEntry = { props?: AnyZod; slots?: Record<string, "single" | "multiple"> };

const catalogEntries = workbenchUI.components as unknown as Map<string, CatalogEntry>;

/**
 * 按目录自己的 zod schema 过滤 props —— 这不是"可选优化"，是必需的安全网：
 * 实测 node 上出现任何一个 schema 未声明的 prop，整个 createSurface 会被静默拒掉，
 * 页面直接空白且不抛错。zod object 默认会丢掉未声明的键，正好用来做白名单。
 * 返回 null 表示必填 props 缺失/类型不对（调用方按空 props 渲染并记一条 problem）。
 */
export function sanitizeComponentProps(component: string, props: Record<string, unknown>): Record<string, unknown> | null {
  const definition = catalogEntries.get(component);
  if (!definition) return null;
  const schema = definition.props;
  if (!schema) return {};
  const parsed = schema.safeParse(props ?? {});
  if (!parsed.success) return null;
  const data = parsed.data;
  return data && typeof data === "object" ? { ...(data as Record<string, unknown>) } : {};
}

/** spec → A2UI 转换需要的目录信息，由本文件提供，避免渲染逻辑硬编码组件名。 */
export const specCatalog: SpecCatalog = {
  has: component => catalogEntries.has(component),
  slots: component => catalogEntries.get(component)?.slots ?? {},
  sanitize: sanitizeComponentProps,
};


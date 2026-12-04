import { Children } from "react";
import type { ReactNode } from "react";
import { z } from "zod";
import { createGenerativeUI } from "@copilotkit/react-core/v2/generative-ui";
import { ModuleCard, workbenchGridClass } from "./module-card";
import type { WorkbenchDoc } from "../chat/types";

/**
 * 工作台页面的组件目录（CopilotKit 生成式 UI）。
 *
 * 页面上的每一块都由 agent 决定「用哪个组件、给什么值」，这里只声明：
 * 组件是什么、能收哪些 props、有没有插槽。
 * 目录交给 <CopilotKitProvider generativeUI={{ ui: workbenchUI }}> 之后，
 * 页面用 <GenerativeUISurface id="workbench"> 渲染。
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
      {purpose && <p className="mb-[12px] text-[13px] font-normal leading-[20px] text-[rgba(0,0,0,0.6)]">{purpose}</p>}
      {/* 分栏够宽（≥440px）排两列；模块超过两个、且 ≥820px 才排三列 */}
      <div className={workbenchGridClass(Children.toArray(children).length)}>{children}</div>
    </div>
  );
}

export const workbenchUI = createGenerativeUI({
  id: "bluecloud/workbench@1",
  components: {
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
      description: "一张模块卡：标题、要看的指标（有真实数值才填 value）、其余字段标签、数据来源。",
      props: z.object({
        title: z.string().describe("模块标题，4~8 字名词短语，如「项目概览」「风险预警」"),
        index: z.number().optional().describe("卡片序号，从 0 开始；页面显示成 1、2、3"),
        items: z.array(z.string()).optional().describe("这个模块要展示的字段，2~6 条，每条 2~10 字"),
        metrics: z.array(metricSchema).optional().describe("能取到真实数值的指标，0~4 条"),
        source: z.string().optional().describe("数据来源短标签：连接器 / 项目资料 / 手动录入 / 数据库"),
      }),
    },
  },
});

/** 结构 → A2UI 操作。整份页面用一个 createSurface 建出来，新结构到达时重建同名 surface。 */
export function workbenchOperations(doc: WorkbenchDoc): unknown[] {
  const modules = doc.modules.slice(0, 8);
  return [
    {
      version: "1.0",
      createSurface: {
        surfaceId: "workbench",
        catalogId: workbenchUI.id,
        components: [
          {
            id: "root",
            component: "WorkbenchPage",
            ...(doc.purpose ? { purpose: doc.purpose } : {}),
            children: modules.map((_, index) => `m${index}`),
          },
          ...modules.map((module, index) => ({
            id: `m${index}`,
            component: "ModuleCard",
            title: module.title,
            index,
            ...(module.items?.length ? { items: module.items } : {}),
            ...(module.metrics?.length
              ? {
                  metrics: module.metrics.map(metric => ({
                    label: metric.label,
                    ...(metric.value ? { value: metric.value } : {}),
                    ...(metric.note ? { note: metric.note } : {}),
                  })),
                }
              : {}),
            ...(module.source ? { source: module.source } : {}),
          })),
        ],
      },
    },
  ];
}

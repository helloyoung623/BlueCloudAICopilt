/**
 * 本地预览用的示例工作台种子（?demo=workbench）。
 *
 * 只服务于「想直接点开一份工作台试试编辑/保存」的场景：本机浏览器里没有
 * Artifact 时补一份覆盖全部展示块的样例。正常使用路径（聊天生成、首页最近
 * 工作台）完全不经过这里，不带参数就等于这段代码不存在。
 */
import type { WorkbenchDoc } from "../chat/types";
import type { ArtifactStore } from "./artifact";
import { createArtifactFromDoc } from "./artifact-bridge.ts";

/** 示例结构刻意覆盖 fields / table / list / progress / timeline 五种块。 */
export const DEMO_DOC: WorkbenchDoc = {
  name: "Q4 华东大区经营复盘",
  purpose: "汇总本季度业绩、关键动作与风险，供周会使用。",
  modules: [
    {
      title: "核心指标",
      items: [],
      source: "CRM 同步",
      metrics: [
        { label: "季度营收", value: "¥ 8,240 万", note: "同比 +18.4%" },
        { label: "目标完成率", value: "94%", note: "差 520 万" },
        { label: "新增客户", value: "126", note: "环比 +12" },
        { label: "毛利率", value: "38.6%", note: "同比 -1.2pt" },
      ],
      blocks: [{ type: "fields", items: ["统计口径：确认收入", "更新时间：12 月 3 日"] }],
    },
    {
      title: "区域业绩",
      items: [],
      blocks: [
        {
          type: "table",
          columns: ["区域", "营收", "完成率", "同比"],
          rows: [
            ["上海", "3,120 万", "102%", "+21%"],
            ["江苏", "2,480 万", "96%", "+15%"],
            ["浙江", "1,860 万", "88%", "+9%"],
            ["安徽", "780 万", "79%", "+4%"],
          ],
        },
      ],
    },
    {
      title: "本季度关键动作",
      items: [],
      blocks: [
        {
          type: "list",
          entries: [
            { title: "上海金融行业专项", meta: "签约 6 家 · 1,120 万", status: "ok" },
            { title: "江苏渠道伙伴扩编", meta: "新增 12 家 · 覆盖 4 个地级市", status: "ok" },
            { title: "浙江中小企业套餐", meta: "转化率 11%，低于 15% 目标", status: "warn" },
            { title: "安徽新区域团队", meta: "10 月完成组建，仍在爬坡", status: "todo" },
          ],
        },
      ],
    },
    {
      title: "目标完成度",
      items: [],
      blocks: [
        {
          type: "progress",
          bars: [
            { label: "营收目标", value: 94 },
            { label: "新增客户", value: 105 },
            { label: "续约率", value: 87 },
            { label: "回款", value: 72 },
          ],
        },
      ],
    },
    {
      title: "关键节点",
      items: [],
      blocks: [
        {
          type: "timeline",
          events: [
            { time: "10-08", title: "Q4 目标下达", detail: "华东大区 8,760 万" },
            { time: "11-02", title: "上海金融专项启动", detail: "首批 3 家客户入场" },
            { time: "11-24", title: "江苏渠道完成签约", detail: "12 家伙伴完成培训" },
            { time: "12-03", title: "月度复盘", detail: "确认 12 月冲刺方案" },
          ],
        },
      ],
    },
    {
      title: "风险与下一步",
      items: [],
      blocks: [
        {
          type: "list",
          entries: [
            { title: "回款滞后 2,100 万", meta: "集中在 3 家制造业客户", status: "risk" },
            { title: "浙江套餐定价偏高", meta: "建议 12 月试点折扣", status: "warn" },
            { title: "12 月冲刺计划", meta: "重点攻 8 家存量大客户", status: "todo" },
          ],
        },
      ],
    },
  ],
};

export function wantsDemoPreview(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("demo") === "workbench";
}

/** 已有 Artifact 就打开最早那份，避免每次刷新都堆一份新的示例数据。 */
export async function seedDemoArtifact(store: ArtifactStore): Promise<string | null> {
  try {
    const existing = await store.list();
    if (existing.length > 0) return existing[0].id;
    const artifact = await createArtifactFromDoc(store, DEMO_DOC, { id: "artifact-demo-preview" });
    return artifact.id;
  } catch {
    return null;
  }
}

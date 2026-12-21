// 演示自动化任务的「模拟执行过程」。
//
// 真实链路里每轮提问都会先挂一条 role="process" 的消息（行动说明 + 折叠短语 + 动作行），
// 完成后收成一行「用时 〉」。演示种子原先只有「提问 / 回答」两条，看起来像系统
// 凭空吐出结果、没有执行过程。这里按任务和轮次补上等价的过程预设，结构与真 agent 一致：
// 创建任务那一轮讲「怎么理解需求、怎么建任务」，每次执行那一轮讲「读了什么、抓了什么、
// 哪一步失败」，失败轮的动作列表里明确写出失败点。
//
// 纯数据 + 纯函数，不依赖 React / localStorage，浏览器与 Node 单测都能直接导入。

import type { Message, ProcessPreset, ToolKind } from "../chat/types.ts";

type Step = { label: string; icon: ToolKind };
type Preset = { summary: string; running: string; title: string; actions: Step[] };

// 创建任务：把弹窗/一句话里的条件落成任务，过程与「创建自动化任务」工具调用同构。
const CREATE_PROCESS: Preset = {
  summary: "已确认任务目标与运行条件，自动化任务创建完成",
  running: "正在创建自动化任务",
  title: "创建过程",
  actions: [
    { label: "解析任务目标与期望输出", icon: "analyze" },
    { label: "确认执行周期与触发时间", icon: "check" },
    { label: "写入任务条件与输出要求", icon: "read" },
    { label: "创建自动化任务并启用", icon: "execute" },
  ],
};

// 每次执行成功：读取数据源 → 检索/抓取 → 整理 → 生成结果。
const RUN_PROCESS: Record<string, Preset> = {
  "demo-automation-1": {
    summary: "已汇总行业新闻与竞品动态，简报已发送到本会话",
    running: "正在执行每日早报",
    title: "执行步骤",
    actions: [
      { label: "读取任务配置与已授权的数据源", icon: "read" },
      { label: "检索近 24 小时行业新闻", icon: "search" },
      { label: "抓取竞品官网与公告更新", icon: "extract" },
      { label: "去重并提炼要点", icon: "analyze" },
      { label: "按模板生成早报简报", icon: "generate" },
    ],
  },
  "demo-automation-2": {
    summary: "已汇总本周经营数据，复盘报告已发送到本会话",
    running: "正在执行每周经营复盘",
    title: "执行步骤",
    actions: [
      { label: "读取本周经营数据（用户 / 支付 / 交付）", icon: "read" },
      { label: "对比上周指标并计算环比", icon: "analyze" },
      { label: "定位准时率与客单价的异常来源", icon: "analyze" },
      { label: "生成复盘结论与下周动作", icon: "generate" },
    ],
  },
  "demo-automation-3": {
    summary: "已比对竞品更新，监控清单已发送到本会话",
    running: "正在执行竞品监控",
    title: "执行步骤",
    actions: [
      { label: "读取竞品监控清单", icon: "read" },
      { label: "抓取官网、更新日志与公告", icon: "extract" },
      { label: "与上次快照比对，筛出变更", icon: "check" },
      { label: "整理成竞品监控清单", icon: "summarize" },
    ],
  },
  "demo-automation-4": {
    summary: "已汇总昨日客服反馈，反馈日报已写入本次新建的任务",
    running: "正在执行每日客服反馈汇总",
    title: "执行步骤",
    actions: [
      { label: "新建本次执行的任务", icon: "execute" },
      { label: "读取昨日客服工单记录", icon: "read" },
      { label: "按反馈类型归类并统计条数", icon: "analyze" },
      { label: "提炼高频问题与跟进建议", icon: "summarize" },
      { label: "按模板生成反馈日报", icon: "generate" },
    ],
  },
  "demo-automation-5": {
    summary: "已汇总各区域销售数据，11 月经营简报已写入本会话",
    running: "正在执行月度经营简报",
    title: "执行步骤",
    actions: [
      { label: "读取任务配置与已授权的数据源", icon: "read" },
      { label: "拉取各区域销售与渠道库存数据", icon: "read" },
      { label: "计算目标完成率与环比，定位未达标区域", icon: "analyze" },
      { label: "按模板生成月度经营简报", icon: "generate" },
    ],
  },
  "demo-automation-6": {
    summary: "已汇总上周各渠道销售线索，销售线索周报已写入本会话",
    running: "正在执行销售线索周报",
    title: "执行步骤",
    actions: [
      { label: "读取任务配置与已授权的数据源", icon: "read" },
      { label: "拉取各渠道上周线索与转化明细", icon: "read" },
      { label: "按渠道统计线索数与有效率", icon: "analyze" },
      { label: "与上上周对比，生成线索周报", icon: "generate" },
    ],
  },
};

// 本次执行失败：动作列表停在失败那一步，并写清重试情况。
const FAILED_PROCESS: Record<string, Preset> = {
  "demo-automation-1": {
    summary: "抓取竞品更新时接口连续超时，本轮未生成简报",
    running: "正在执行每日早报",
    title: "执行步骤",
    actions: [
      { label: "读取任务配置与已授权的数据源", icon: "read" },
      { label: "检索近 24 小时行业新闻", icon: "search" },
      { label: "抓取竞品官网更新", icon: "extract" },
      { label: "竞品官网返回 504（网关超时），等待 60 秒重试", icon: "fail" },
      { label: "重试仍超时，本轮跳过并记录失败", icon: "fail" },
    ],
  },
  "demo-automation-2": {
    summary: "经营数据接口连续超时，本轮未生成复盘",
    running: "正在执行每周经营复盘",
    title: "执行步骤",
    actions: [
      { label: "读取本周经营数据（用户 / 支付 / 交付）", icon: "read" },
      { label: "经营数据接口返回 504（网关超时）", icon: "fail" },
      { label: "重试 1 次仍失败，本轮未生成复盘", icon: "fail" },
    ],
  },
  "demo-automation-3": {
    summary: "竞品官网限流，本轮没拿到更新",
    running: "正在执行竞品监控",
    title: "执行步骤",
    actions: [
      { label: "读取竞品监控清单", icon: "read" },
      { label: "抓取竞品官网与更新日志", icon: "extract" },
      { label: "官网返回 429（请求过于频繁）", icon: "fail" },
      { label: "本轮未拿到更新，已记录失败并顺延", icon: "fail" },
    ],
  },
};

// 兜底：用户自己建的任务（演示模式下也会走到这里）。
const GENERIC_RUN: Preset = {
  summary: "已按任务要求执行完毕，结果已写入本会话",
  running: "正在执行任务",
  title: "执行步骤",
  actions: [
    { label: "读取任务配置与上下文", icon: "read" },
    { label: "检索任务所需的数据", icon: "search" },
    { label: "按任务口径整理结论", icon: "analyze" },
    { label: "写入本会话", icon: "generate" },
  ],
};

const GENERIC_FAILED: Preset = {
  summary: "执行过程中出错，本轮未产出结果",
  running: "正在执行任务",
  title: "执行步骤",
  actions: [
    { label: "读取任务配置与上下文", icon: "read" },
    { label: "检索任务所需的数据", icon: "search" },
    { label: "数据源请求失败，重试 1 次仍未成功", icon: "fail" },
  ],
};

function processMessage(preset: Preset): Message {
  return {
    role: "process",
    text: "",
    preset: preset as ProcessPreset,
    thinking: false,
    instant: true,
  };
}

/** 创建任务那一轮的执行过程（提问与带卡片的回复之间）。 */
export function demoCreateProcess(): Message {
  return processMessage(CREATE_PROCESS);
}

/** 某次执行那一轮的执行过程；failed 决定动作列表停在失败步骤。 */
export function demoRunProcess(taskId: string, failed: boolean, duration?: string): Message {
  const preset = failed
    ? FAILED_PROCESS[taskId] ?? GENERIC_FAILED
    : RUN_PROCESS[taskId] ?? GENERIC_RUN;
  const message = processMessage(preset);
  const match = /^(?:(\d+)m)?(\d+)s$/.exec(duration ?? "");
  if (match) message.processDurationMs = (Number(match[1] ?? 0) * 60 + Number(match[2])) * 1000;
  if (!failed && taskId === "demo-automation-1") {
    message.rounds = [
      { summary: "我会先查阅近 24 小时的行业新闻和竞品公告。", title: "已收集行业新闻与竞品动态",
        actions: preset.actions.slice(0, 3), progress: { shown: 3, batchStart: 3 } },
      { summary: "资料已收集齐，我会合并重复报道，按主题整理早报。", title: "已整理并生成每日早报",
        actions: preset.actions.slice(3), progress: { shown: 2, batchStart: 2 } },
    ];
  }
  return message;
}

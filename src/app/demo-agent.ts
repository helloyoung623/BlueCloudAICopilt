import type { AgentEvent, StreamChatOptions } from "./agent-client.ts";
import { DEMO_PROJECT_BOARD_SPEC } from "./workbench/demo-workbench-data.ts";
import { buildProjectBoardSpec, PROJECT_BOARD_CHARTS, PROJECT_BOARD_PURPOSE, PROJECT_BOARD_TITLE } from "../../server/project-board-spec.mjs";
import { demoRunAnswer } from "./automation/demo-results.ts";

// 演示模式的模拟 agent 流：用本地事件序列替换 /api/chat 的 SSE 请求。
// 与真实链路走同一套 startAgentStream / handleEvent 事件映射，因此聊天、工作台、
// 自动化创建/立即执行都能得到「看得见、可交互」的模拟结果，同时绝不出网、绝不调用真实模型。
//
// 事件顺序与真实服务端一致：run.start → intent.mode → plan.summary →（工具事件）→
// answer.start → message.delta… → answer.end → run.end。abort 时静默结束，由
// startAgentStream 按 signal 判定为 cancelled。

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function stripAttachmentNote(text: string): string {
  return text.replace(/^\[附件：[^\]]*\]\s*/, "").trim();
}

function cannedAnswer(text: string, kind: "chat" | "workbench" | "automation" | "run"): string {
  const subject = text.length > 30 ? `${text.slice(0, 30)}…` : text;
  if (kind === "workbench") return `已为你搭建「${PROJECT_BOARD_TITLE}」工作台，展示目标达成率、任务分布和近 20 周交付情况，可直接在右侧预览并编辑。`;
  if (kind === "automation") return `已创建自动化任务，之后会按你设定的周期自动执行。你可以在「自动化任务」里查看或暂停它。`;
  if (kind === "run") return demoRunAnswer(text);
  return `已收到：${subject}。这是演示模式下的模拟回答，用于体验完整对话流程，不会调用真实模型或外部服务。`;
}

function followUps(text: string): string[] {
  return [`针对「${text.slice(0, 18)}」展开说说`, "换一种方式重新整理", "把结果导出成文档"];
}

function splitAnswer(answer: string): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < answer.length; i += 6) chunks.push(answer.slice(i, i + 6));
  return chunks.length ? chunks : [answer];
}

export async function streamDemoChat(options: StreamChatOptions): Promise<void> {
  const { messages, runId, signal, onEvent, workbench, automationRun, automationSeed } = options;
  const emit = (event: AgentEvent) => {
    if (signal.aborted) return;
    onEvent(event);
  };
  const userText = stripAttachmentNote(messages[messages.length - 1]?.content ?? "");

  emit({ type: "run.start", data: { runId } });

  if (workbench) {
    emit({ type: "intent.mode", data: { mode: "workbench" } });
    emit({
      type: "plan.summary",
      data: {
        text: "先安排工作台的布局，让项目进度和关键指标一目了然。",
        title: "构建工作台",
        intents: [{ type: "workbench", text: "搭建工作台", status: "running" }],
        round: 0,
      },
    });
    await delay(500);
    emit({ type: "workbench.preview", data: {
      title: PROJECT_BOARD_TITLE,
      purpose: PROJECT_BOARD_PURPOSE,
      spec: buildProjectBoardSpec(0),
    } });
    for (let step = 1; step <= PROJECT_BOARD_CHARTS.length; step += 1) {
      await delay(160);
      if (signal.aborted) return;
      emit({ type: "workbench.preview", data: {
        title: PROJECT_BOARD_TITLE,
        purpose: PROJECT_BOARD_PURPOSE,
        spec: buildProjectBoardSpec(step),
      } });
    }
    await delay(220);
    if (signal.aborted) return;
    emit({ type: "workbench.build", data: { spec: DEMO_PROJECT_BOARD_SPEC } });
  } else if (automationSeed) {
    // 从「新建自动化任务」弹窗发起：条件已齐，模拟 create_automation 工具调用，
    // 让任务真的落到「自动化任务」列表（与真实 tool.result 同一条落地路径）。
    const goal = automationSeed.goal || userText;
    const title = automationSeed.title || (goal.length > 14 ? `${goal.slice(0, 14)}…` : goal);
    const cycle = automationSeed.cycle || "每天";
    const time = automationSeed.time || "09:00";
    const weekdays = automationSeed.weekdays.length ? automationSeed.weekdays : ["周一"];
    const monthDays = automationSeed.monthDays.length ? automationSeed.monthDays : ["1号"];
    emit({ type: "intent.mode", data: { mode: "automation" } });
    emit({
      type: "plan.summary",
      data: {
        text: `「${title}」的执行周期是${cycle}，时间定在 ${time}。`,
        title: "创建自动化任务",
        intents: [{ type: "automation", text: "创建自动化任务", status: "running" }],
        round: 0,
      },
    });
    await delay(500);
    emit({ type: "tool.call", data: { callId: "demo-automation-call", name: "create_automation", label: "创建自动化任务", icon: "clock", running: "正在创建自动化任务", round: 0 } });
    await delay(400);
    emit({
      type: "tool.result",
      data: {
        callId: "demo-automation-call",
        name: "create_automation",
        label: "创建自动化任务",
        ok: true,
        round: 0,
        output: { created: true, automation: { title, goal, cycle, time, weekdays, monthDays } },
      },
    });
  } else if (automationRun) {
    emit({ type: "intent.mode", data: { mode: "chat" } });
    emit({
      type: "plan.summary",
      data: {
        text: "正在执行自动化任务",
        title: "执行自动化任务",
        intents: [{ type: "execute", text: "执行自动化任务", status: "running" }],
        round: 0,
      },
    });
    await delay(500);
  } else {
    emit({ type: "intent.mode", data: { mode: "chat" } });
    emit({
      type: "plan.summary",
      data: {
        text: "正在整理信息",
        title: "整理信息",
        intents: [{ type: "search", text: "整理相关信息", status: "running" }],
        round: 0,
      },
    });
    await delay(500);
  }

  const kind = workbench ? "workbench" : automationSeed ? "automation" : automationRun ? "run" : "chat";
  const answer = cannedAnswer(userText, kind);
  emit({ type: "answer.start", data: {} });
  for (const chunk of splitAnswer(answer)) {
    if (signal.aborted) return;
    emit({ type: "message.delta", data: { text: chunk } });
    await delay(16);
  }
  if (signal.aborted) return;
  emit({ type: "answer.end", data: {} });
  await delay(120);
  if (signal.aborted) return;
  emit({ type: "run.end", data: { text: answer, plainText: answer, followUps: followUps(userText) } });
}

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useReducedMotion } from "motion/react";
import { ThinkingLoader } from "../components/thinking-loader";
import {
  AgentProcess, type AgentProcessProps, type AgentStage, PROCESS_LAYOUT, ProcessDisclosure, StageRecord, TaskIcon, ToolLoading, ToolRows,
  Typewriter, durationLabel, hasMeasuredProcessDuration, runningActionText, toolIcon,
} from "../components/agent-process";
import type { AgentRound, LocalDeletionStage, Message, ProcessPreset, ProcessVariant, ToolKind } from "./types";
import { useLocale } from "../i18n";
import { CONNECTORS } from "../components/connectors-store";
import { CONNECTOR_DEMO_STEPS } from "./connector-request";
import { ConnectorRequestRecord } from "./connector-request-card";

// 执行意图规范（过程透明度）里的 12 种 type 与 Figma 10083:64848 的 12 个图标一一对应。
// 界面上只靠图标区分类型，文案绝不能出现 type 本身。
const INTENT_ICON: Record<string, ToolKind> = {
  read: "react-read", memory: "memory", clarify: "clarify", run: "terminal", think: "think",
  skill: "skill", analyze: "react-analyze", generate: "react-generate", verify: "react-check",
  summarize: "react-summarize", execute: "react-execute", error: "react-fail",
};
function intentIcon(type: unknown): ToolKind {
  const key = typeof type === "string" ? type.trim() : "";
  return INTENT_ICON[key] ?? toolIcon("", key);
}

// 没有新说明的连续调用仍属上一阶段。只取已经发生的操作，不把计划中的槽位算作完成。
function visibleStages(rounds: AgentRound[]) {
  const stages: (AgentRound & {drawingGroup?: boolean})[] = [];
  for (const round of rounds) {
    const prev = stages.at(-1);
    const actions = round.actions.slice(0, round.progress.shown);
    if (prev && !round.summary.trim() && round.round === undefined) {
      const offset = prev.actions.length;
      prev.actions.push(...actions);
      prev.progress = { shown: prev.actions.length, batchStart: offset + round.progress.batchStart };
    } else {
      stages.push({ ...round, actions });
    }
    // 画布的每次操作与普通工具轮次共用同一套逐条展示、折叠和历史回放。
    for (const group of round.drawing ?? []) {
      // 模块共用页面的编排说明。旧记录中的逐图旁白也不再重播。
      const shown = group.actions.length;
      const subject = `「${group.title}」`;
      const withdrawn = group.actions.at(-1)?.label.startsWith("撤回");
      const actions = group.actions.map((action, index) => {
        if (index || action.label.includes(subject)) return action;
        const label = action.label === "设置模块位置和尺寸"
          ? `设置${subject}的位置和尺寸`
          : `在${subject}中${action.label}`;
        return { ...action, label };
      });
      stages.push({
        summary: "",
        drawingGroup: true,
        title: withdrawn ? `已撤回${subject}` : `已绘制${subject}`,
        actions,
        progress: { shown, batchStart: group.done ? shown : Math.max(0, shown - 1) },
      });
    }
  }
  return stages.map(({ summary, title, actions, progress, round, drawingGroup }) => ({
    summary, title, actions, pendingFrom: progress.batchStart, sourceRound:round, drawingGroup,
  }));
}

// 已确认为历史的请求段使用公共阶段回看组件；不再动画推进旧轮次或另造「用时」。
function PriorIntentStages({ rounds }: { rounds?: AgentRound[] }) {
  if (!rounds?.length) return null;
  return <>{visibleStages(rounds).filter(stage => stage.actions.length).map((stage, index) => {
    // 确认前已发起但未收到终态的动作仍是记录，不应在冻结回看时冒充完成或失败。
    const pendingFrom = Math.min(stage.pendingFrom, stage.actions.length);
    const recorded = pendingFrom < stage.actions.length
      ? { ...stage, title: "未确认工具结果", actions: stage.actions.map((action, i) => i < pendingFrom ? action
        : { label: `未确认工具结果：${action.label}`, icon: "clarify" as const }), pendingFrom: stage.actions.length }
      : stage;
    return <StageRecord key={index} stage={recorded} stopped={false} />;
  })}</>;
}

// 真实记录缺失可信计时时保持未知，由公共组件显示「执行过程」。
function ChatTimeline({ rounds, durationMs, ...props }: Omit<AgentProcessProps, "stages"> & { rounds: AgentRound[] }) {
  const stages = visibleStages(rounds);
  return <AgentProcess {...props} stages={stages} durationMs={durationMs} />;
}

// 等待用户确认的过程态：引导文案先逐字打完，等待态行再出现；
// 卡片由 ChatView 在更晚一点（错帧）挂出，形成「回复 → 工具行 → 确认卡」的先后层次。
function WaitingIntentProcess({ intentBlocks, waitingIntent, rounds, instant = false }: {
  intentBlocks?: ReactNode[];
  waitingIntent: { intro: string; pending: boolean; cancelled?: boolean };
  rounds?: AgentRound[];
  instant?: boolean;
}) {
  const reduced = useReducedMotion();
  const skip = instant || !!reduced;
  const [introDone, setIntroDone] = useState(skip||!waitingIntent.intro);
  useEffect(() => { if (skip||!waitingIntent.intro) setIntroDone(true); }, [skip,waitingIntent.intro]);
  return <div data-testid="process-waiting-intent" data-process-phase="waiting" className={PROCESS_LAYOUT}>
    {intentBlocks}
    <PriorIntentStages rounds={rounds} />
    {waitingIntent.intro && <p data-testid="process-waiting-intro" className="whitespace-pre-wrap"><Typewriter instant={skip} text={waitingIntent.intro} speed={24} onDone={() => setIntroDone(true)} /></p>}
    {waitingIntent.pending && introDone && <div role="status">
      <ToolRows live stage={{ summary: "", actions: [{ label: "等待你的回答", icon: toolIcon("ask_user_question") }], pendingFrom: 0 }} />
    </div>}
  </div>;
}

const PROCESS_PRESETS: Record<ProcessVariant, ProcessPreset> = {
  requirement: {
    summary: "这份演示要讲给谁听、重点讲什么，会影响页数和风格。",
    running: "正在梳理制作需求",
    title: "需求梳理",
    actions: [
      { label: "读取项目背景与参考资料", icon: "react-read" },
      { label: "拆解受众与表达重点", icon: "react-analyze" },
      { label: "拟定页数与风格建议", icon: "react-generate" },
      { label: "汇总待确认的需求清单", icon: "react-summarize" },
    ],
  },
  outline: {
    summary: "按确认的需求排出大纲，看看每一页该讲什么。",
    running: "正在编排大纲结构",
    title: "大纲编排",
    actions: [
      { label: "载入已确认的需求", icon: "react-read" },
      { label: "拆解叙事层级与重点", icon: "react-analyze" },
      { label: "编排页面顺序与标题", icon: "react-generate" },
      { label: "核对大纲的完整与均衡", icon: "react-check" },
      { label: "输出内部生成的大纲", icon: "react-summarize" },
    ],
  },
  ppt: {
    summary: "大纲已生成，接下来逐页补充正文、图表和配图。",
    running: "正在生成页面内容",
    title: "页面生成",
    actions: [
      { label: "载入已生成的大纲", icon: "react-read" },
      { label: "撰写每页正文内容", icon: "react-generate" },
      { label: "匹配版式与配图方案", icon: "react-analyze" },
      { label: "渲染页面与图表", icon: "react-execute" },
      { label: "检查排版与内容一致性", icon: "react-check" },
      { label: "输出可预览文件", icon: "react-summarize" },
    ],
  },
};

function LocalDeletionProcess({ stage, stopped, durationMs, summary, instant = false }: { stage: LocalDeletionStage; stopped: boolean; durationMs?: number; summary?: string; instant?: boolean }) {
  const { t, locale } = useLocale();
  const reduced = useReducedMotion();
  const [expanded, setExpanded] = useState(false);
  const completed = !stopped && (stage === "deleted" || stage === "kept" || stage === "simulated");
  const active = !stopped && (stage === "identify" || stage === "check" || stage === "waiting");
  const status = stopped ? "已停止，未执行删除" : {
    identify: "正在识别删除请求",
    check: "正在核对删除目标",
    waiting: "正在等待删除审批",
    "needs-target": "需要明确删除目标",
    deleted: "执行删除",
    kept: "拒绝删除",
    simulated: "允许删除（演示）",
    failed: "未执行删除",
  }[stage];

  return (
    <div aria-label={t("删除审批")} data-testid="local-deletion-process"
      data-deletion-stage={stopped ? "stopped" : stage}
      className="flex w-full max-w-[768px] flex-col gap-[var(--bc-space-12)]">
      {completed && <ProcessDisclosure label={!hasMeasuredProcessDuration(durationMs) ? t("执行过程") : durationLabel(durationMs, locale === "en")} expanded={expanded} onToggle={() => setExpanded(value => !value)} />}
      {active ? (
        <div className="flex flex-col gap-[var(--bc-space-12)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">
          <p><Typewriter instant={instant || !!reduced} text={t(summary || "正在处理删除请求")} speed={24} /></p>
          <ToolRows live stage={{ summary: "", actions: [{ label: status, icon: "react-check" }], pendingFrom: 0 }} />
        </div>
      ) : (!completed || expanded) && (
        <div role="status" className="flex items-center gap-[var(--bc-space-8)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)]">
          <TaskIcon type={stopped || stage === "failed" ? "react-fail" : stage === "kept" ? "react-cancel" : stage === "needs-target" ? "clarify" : "react-check"} />
          {t(status)}
        </div>
      )}
    </div>
  );
}

function ExecutionProcess({ running, stopped = false, waitingApproval = false, waitingConfirmation = false, connectorRequest, processStatus, localDeletionStage, instant = false, progress, controlled = false, summary, rounds, durationMs, intentBlocks, waitingIntent, onProgress, variant = "requirement", preset: customPreset, onGoalDone, onVisibleStageAction }: { running: boolean; stopped?: boolean; waitingApproval?: boolean; waitingConfirmation?: boolean; connectorRequest?: Message["connectorRequest"]; processStatus?: "failed" | "executed" | "unknown"; localDeletionStage?: LocalDeletionStage; instant?: boolean; progress?: { shown: number; batchStart: number }; controlled?: boolean; summary?: string; rounds?: AgentRound[]; durationMs?: number; intentBlocks?: ReactNode[]; waitingIntent?: { intro: string; pending: boolean; cancelled?: boolean }; onProgress?: (p: { shown: number; batchStart: number }) => void; variant?: ProcessVariant; preset?: ProcessPreset; onGoalDone?: () => void; onVisibleStageAction?: (round: number) => void }) {
  const { t } = useLocale();
  const preset = customPreset ?? PROCESS_PRESETS[variant];
  const reduced = useReducedMotion();
  const total = preset.actions.length;
  const [shown, setShown] = useState(progress?.shown ?? 0);
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onDoneRef = useRef(onGoalDone);
  onDoneRef.current = onGoalDone;

  // 仅本地演示按计时器推进。真实请求的步骤完全来自事件流。
  useEffect(() => {
    if (!running || controlled || instant || localDeletionStage || shown >= total) return;
    const timer = window.setTimeout(() => {
      setShown(shown + 1);
      onProgressRef.current?.({ shown: shown + 1, batchStart: shown });
    }, shown ? 900 + Math.floor(Math.random() * 700) : 320);
    return () => window.clearTimeout(timer);
  }, [running, controlled, instant, localDeletionStage, shown, total]);

  const approval = !!(localDeletionStage || waitingApproval || waitingConfirmation || processStatus);
  useEffect(() => {
    if (approval && !running) onDoneRef.current?.();
  }, [approval, running]);

  if (connectorRequest) {
    const connector = CONNECTORS.find(item => item.id === connectorRequest.connectorId);
    if (connector && !running && (connectorRequest.status === "cancelled" || connectorRequest.status === "connected")) {
      const stages: AgentStage[] = [
        { actions: [], after: <><PriorIntentStages rounds={rounds} /><ConnectorRequestRecord connector={connector} request={connectorRequest} /></> },
        ...(connectorRequest.status === "connected" ? [{ title: "撰写邮件回复", actions: CONNECTOR_DEMO_STEPS.slice(0, connectorRequest.continuationProgress ?? 0).map(action => ({ ...action })) }] : []),
      ];
      return <div data-testid="process-connector-request"><AgentProcess stages={stages} running={false} instant={instant} stopped={stopped} durationMs={durationMs} intro={intentBlocks} onClosed={onGoalDone} accelerateOnCompletion /></div>;
    }
    if (connector) return <div className={PROCESS_LAYOUT} data-testid="process-connector-request">
      {intentBlocks}
      <PriorIntentStages rounds={rounds} />
      <ConnectorRequestRecord connector={connector} request={connectorRequest} />
      {connectorRequest.status === "connected" && connectorRequest.demo && connectorRequest.continuationProgress !== undefined && (
        <div data-testid="connector-demo-continuation" data-progress={connectorRequest.continuationProgress}>
          {running ? <ToolRows live stage={{ summary: "", actions: CONNECTOR_DEMO_STEPS.slice(0, Math.min(connectorRequest.continuationProgress + 1, CONNECTOR_DEMO_STEPS.length)).map(action => ({ ...action })), pendingFrom: connectorRequest.continuationProgress }} />
            : <StageRecord stopped={stopped} stage={{ summary: "", title: "撰写邮件回复", actions: CONNECTOR_DEMO_STEPS.slice(0, Math.min(connectorRequest.continuationProgress + Number(stopped), CONNECTOR_DEMO_STEPS.length)).map(action => ({ ...action })), pendingFrom: connectorRequest.continuationProgress }} />}
          {stopped && <p>{t("已停止生成")}</p>}
        </div>
      )}
    </div>;
  }
  if (localDeletionStage) return <LocalDeletionProcess stage={localDeletionStage} stopped={stopped} durationMs={durationMs} summary={summary} instant={instant} />;
  // 同一任务的 Agent 流程中途再发起一轮意图确认：前面已回答的记录、这轮引导文案与等待态
  // 全部收在过程里，不铺成过程外的独立消息；回答后继续沿用这条过程，最终收起成「用时 X 秒」。
  if (waitingIntent?.cancelled) {
    return <AgentProcess stages={[{ actions: [], after: <><PriorIntentStages rounds={rounds} />{waitingIntent.intro && <p className="whitespace-pre-wrap">{waitingIntent.intro}</p>}<ToolRows stage={{ actions: [{ label: "已取消回答", icon: "react-cancel" }] }} /></> }]} running={false} instant={instant} durationMs={durationMs} intro={intentBlocks} onClosed={onGoalDone} accelerateOnCompletion />;
  }
  if (waitingIntent) {
    return <WaitingIntentProcess intentBlocks={intentBlocks} waitingIntent={waitingIntent} rounds={rounds} instant={instant} />;
  }
  if (waitingApproval || waitingConfirmation) {
    return <div role="status" className="text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)]">
      <ToolRows live stage={{ summary: "", actions: [{ label: waitingConfirmation ? "等待你的回答" : "正在等待审批", icon: waitingConfirmation ? toolIcon("ask_user_question") : "react-check" }], pendingFrom: 0 }} />
    </div>;
  }
  if (processStatus) {
    const label = processStatus === "unknown"
        ? "删除结果未知，已禁止重试"
        : processStatus === "executed"
          ? "删除已执行，但后续处理失败"
          : "审批恢复失败，删除未执行且不可重试";
    return <div role="status" aria-live="polite" className="w-full max-w-[768px] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)]">{t(label)}</div>;
  }

  if (controlled && running && !rounds?.length && !summary && !progress?.shown) {
    // Explicit semantic key, independent of translated label. Preserve any other operation-specific loading text.
    const loadingKey = customPreset?.running ?? "正在思考";
    const loading = loadingKey === "正在思考"
      ? <ThinkingLoader />
      : <ToolLoading text={t(loadingKey)} />;
    if (intentBlocks?.length) return <div className={PROCESS_LAYOUT}>{intentBlocks}{loading}</div>;
    return loading;
  }

  // 旧资料库只存了 preset，缺少 rounds。和实时记录走同一个展示组件。
  const actions = controlled && !customPreset ? [] : preset.actions;
  const liveProgress = controlled || instant ? progress : { shown, batchStart: Math.max(0, shown - 1) };
  const records = rounds?.length ? rounds : [{
    summary: summary ?? (controlled && !customPreset ? "" : preset.summary ?? preset.goal ?? preset.running),
    title: preset.title,
    actions,
    progress: (running || stopped) && liveProgress ? liveProgress : { shown: actions.length, batchStart: actions.length },
  }];
  return <ChatTimeline rounds={records} running={running} instant={instant} stopped={stopped}
    durationMs={durationMs} intro={intentBlocks} onClosed={onGoalDone} accelerateOnCompletion={controlled} onVisibleStageAction={onVisibleStageAction} holdOpen={Boolean(reduced && onVisibleStageAction)} />;
}

// 同一次 PPT 从需求到最后结果持续使用同一 AgentProcess 实例；已完成阶段及其确认记录按原序追加。
function PptRunProcess({ items, waitingIntent, intentBlocks, finished, onProgress, onClosed }: {
  items: { message: Message; index: number; after?: ReactNode }[];
  waitingIntent?: { intro: string; pending: boolean; cancelled?: boolean };
  intentBlocks?: ReactNode[];
  finished: boolean;
  onProgress?: (index: number, p: { shown: number; batchStart: number }) => void;
  onClosed: () => void;
}) {
  const active = [...items].reverse().find(item => item.message.thinking);
  const first = items[0].message;
  const stopped = items.some(item => item.message.stopped);
  const activePreset = active && (active.message.preset ?? PROCESS_PRESETS[active.message.variant ?? "requirement"]);
  const shown = active?.message.progress?.shown ?? 0;
  const progressRef = useRef(onProgress);
  progressRef.current = onProgress;
  useEffect(() => {
    if (!active || !activePreset || stopped || shown >= activePreset.actions.length) return;
    const timer = window.setTimeout(() => progressRef.current?.(active.index, { shown: shown + 1, batchStart: shown }), shown ? 900 + Math.floor(Math.random() * 700) : 320);
    return () => window.clearTimeout(timer);
  }, [active?.index, activePreset, stopped, shown]);
  const stages: AgentStage[] = items.map(({ message, after }, i) => {
    const preset = message.preset ?? PROCESS_PRESETS[message.variant ?? "requirement"];
    const count = message.thinking ? message.progress?.shown ?? 0 : preset.actions.length;
    const confirmation = i === 0 ? intentBlocks : undefined;
    return {
      summary: preset.summary ?? preset.running, title: preset.title,
      actions: preset.actions.slice(0, count),
      pendingFrom: message.thinking ? message.progress?.batchStart ?? 0 : count,
      after: confirmation || after ? <>{confirmation}{after}</> : undefined,
    };
  });
  // 等待本身是原工具组之后的同一过程节点。让前一组沿用原200ms折叠及默认收起，
  // 用户仍可手动展开它；确认后原位置由大纲阶段接续，不另造用时或独立回复。
  if (waitingIntent?.pending) stages.push({
    actions: [],
    after: <div data-testid="process-waiting-intent" role="status">
      <ToolRows live stage={{ summary: "", actions: [{ label: "等待你的回答", icon: toolIcon("ask_user_question") }], pendingFrom: 0 }} />
    </div>,
  });
  const durationMs = items.every(({ message }) => hasMeasuredProcessDuration(message.processDurationMs))
    ? items.reduce((sum, { message }) => sum + (message.processDurationMs ?? 0), 0) : undefined;
  return <AgentProcess stages={stages} running={!!active} stopped={stopped} instant={Boolean(first.instant)}
    holdOpen={!finished && !stopped} durationMs={durationMs} onClosed={onClosed} />;
}

function MergedProcess({ presets, durationMs, intro }: { presets: ProcessPreset[]; durationMs?: number; intro?: ReactNode }) {
  const rounds = presets.map(preset => ({
    summary: preset.summary ?? preset.running,
    title: preset.title,
    actions: preset.actions,
    progress: { shown: preset.actions.length, batchStart: preset.actions.length },
  }));
  return <ChatTimeline rounds={rounds} running={false} instant stopped={false} durationMs={durationMs} intro={intro} />;
}

export { TaskIcon, ExecutionProcess, PptRunProcess, MergedProcess, PriorIntentStages, PROCESS_PRESETS, Typewriter, intentIcon, runningActionText };

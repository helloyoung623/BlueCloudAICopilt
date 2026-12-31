import type { AgentEvent } from "../agent-client";
import { toolIcon } from "../components/agent-process";
import { findLastIndex } from "./conversation-state";
import { intentIcon, runningActionText } from "./execution-process";
import type { Message, ToolKind } from "./types";

// 服务端重试可跳过轮号，不能把它当作数组下标。旧事件没有轮号时沿用最后一组。
function targetRoundIndex(rounds: { round?: number }[], round?: number) {
  const index = round === undefined ? -1 : rounds.findIndex(item => item.round === round);
  return index < 0 ? rounds.length - 1 : index;
}

// Only fixed reader status codes are presented. Raw transport errors, URLs and
// credentials must not become visible process labels.
const readFailureReason: Readonly<Record<string, string>> = Object.freeze({
  READ_TARGET: "不符合公开网页访问规则", READ_ADDRESS: "网址未通过公网校验",
  READ_DNS: "网址暂未解析成功", READ_TIMEOUT: "读取超时",
  READ_CANCELLED: "阅读已停止", READ_NETWORK: "网页连接未完成",
  READ_DENIED: "网站拒绝公开访问", READ_RATE_LIMIT: "网站访问频率受限",
  READ_HTTP: "网站未返回正文", READ_TYPE: "暂不支持此文件类型",
  READ_ENCODING: "暂不支持网站内容编码", READ_SIZE: "正文超出读取大小限制",
  READ_EMPTY: "未取得静态正文", READ_MISMATCH: "网页与所选来源不匹配",
  READ_AGGREGATE: "仅取得聚合页，非发布者原文", READ_REDIRECT: "跳转后未取得正文",
  READ_UNKNOWN: "未取得网页正文", TOOL_TIMEOUT: "读取超时",
  SEARCH_PROVIDER_NOT_CONFIGURED: "通用网页搜索尚未配置", SEARCH_PROVIDER_AUTH: "通用网页搜索尚未正确配置",
  SEARCH_PROVIDER_LIMIT: "网页搜索额度或频率受限", SEARCH_PROVIDER_UNAVAILABLE: "网页搜索暂不可用",
  SEARCH_PROVIDER_RESPONSE: "搜索结果无法解析", SEARCH_QUERY_REJECTED: "检索词不适合公开搜索",
  SEARCH_NO_RESULTS: "未取得可用公开网页",
});
function readFailureLabel(label: string, output: unknown): string {
  const code = output && typeof output === "object" && "code" in output ? output.code : null;
  if (typeof code !== "string" || !Object.prototype.hasOwnProperty.call(readFailureReason, code)) return label;
  const base = /失败|未完成|未能|已拒绝/.test(label) ? label : `${label}失败`;
  return `${base}（${readFailureReason[code]}）`;
}

// 仅更新执行过程展示。工具的业务结果（例如创建自动化任务）仍由发送流程处理。
export function applyExecutionEvent(event: AgentEvent, {
  convId, text, applyToConversation, realToolMode, confirmedByRound,
}: {
  convId: number;
  text: string;
  applyToConversation: (id: number, update: (messages: Message[]) => Message[]) => void;
  realToolMode: React.MutableRefObject<Map<number, boolean>>;
  confirmedByRound: React.MutableRefObject<Map<string, number>>;
}) {
  if (event.type === "plan.summary") {
    // 「正在思考」结束后，先落一行用户可见的行动说明 / 下一步计划 / 推理摘要，
    // 再等 tool.call 推进「显示执行意图」里每条的状态。每一轮工具调用各自成块。
    // 服务端随摘要下发工具步骤，等待 tool.call 后再显示对应动作。
    const textSummary = typeof event.data.text === "string" ? event.data.text.trim() : "";
    // 折叠入口标题：概括这一组动作的静态短语（天气查询与出行建议），不是固定功能名
    const textTitle = typeof event.data.title === "string" ? event.data.title.trim() : "";
    const roundIndex = Number.isInteger(event.data.round) ? (event.data.round as number) : undefined;
    // type 只用于选图标；text 是规范要求的自带动词短句，直接当文案，不带任何类型前缀。
    const intents = (Array.isArray(event.data.intents) ? event.data.intents : [])
      .filter(i => i && typeof i.text === "string" && i.text.trim())
      .map(i => ({ label: i.text.trim(), icon: intentIcon(i.type), done: (i.status ?? "running") === "done" }));
    const plannedActions = intents.map(({ label, icon }) => ({ label, icon }));
    // 服务端保证 done 在前、running 在后：第一个未完成项之后都按执行中渲染
    const firstRunning = intents.findIndex(i => !i.done);
    const batchStart = firstRunning === -1 ? plannedActions.length : firstRunning;
    const slots = (Array.isArray(event.data.slots) ? event.data.slots : []).filter(n => Number.isInteger(n)) as number[];
    if (!textSummary && !plannedActions.length) return;
    applyToConversation(convId, prev => {
      const next = [...prev];
      const idx = findLastIndex(next, m => m.role === "process" && m.thinking);
      if (idx === -1) return next;
      const rounds = [...(next[idx].rounds ?? [])];
      const existing = roundIndex === undefined ? -1 : rounds.findIndex(r => r.round === roundIndex);
      if (existing >= 0) {
        const target = rounds[existing];
        // 服务端预置的意图优先（同一批动作在 tool.call 里按 slots 认领，不重复追加）
        rounds[existing] = plannedActions.length && target.actions.length === 0
          ? { ...target, summary: textSummary || target.summary, title: textTitle || target.title, actions: plannedActions, progress: { shown: batchStart, batchStart }, slots }
          : { ...target, summary: textSummary || target.summary, title: textTitle || target.title };
      } else {
        rounds.push({
          round: roundIndex,
          summary: textSummary,
          title: textTitle,
          actions: plannedActions,
          progress: { shown: batchStart, batchStart },
          slots,
        });
      }
      next[idx] = { ...next[idx], summary: textSummary || next[idx].summary, rounds };
      return next;
    });
  } else if (event.type === "tool.phase") {
    // 工具阶段：process 保持 thinking（转圈 + 步骤逐个展开），此时下方绝不出现正文
    if (event.data.stage === "start") {
      const steps = event.data.steps;
      if (Array.isArray(steps) && steps.length) {
        applyToConversation(convId, prev => {
          const next = [...prev];
          const idx = findLastIndex(next, m => m.role === "process" && m.thinking);
          if (idx !== -1) {
            next[idx] = {
              ...next[idx],
              preset: { goal: next[idx].preset?.goal ?? `任务目标：${text}`, running: next[idx].preset?.running ?? `围绕「${text}」检索并整理信息`, actions: steps.map(s => ({ label: s.label, icon: toolIcon("", s.icon) })) },
            };
          }
          return next;
        });
      }
    }
  } else if (event.type === "step.end") {
    // 兼容旧的占位步骤事件（真 agent 下服务端不再发，保留以防回退）
    const done = Number(event.data.index) + 1;
    applyToConversation(convId, prev => {
      const next = [...prev];
      const idx = findLastIndex(next, m => m.role === "process" && m.thinking);
      if (idx !== -1 && Number.isFinite(done)) {
        const total = next[idx].preset?.actions.length ?? done;
        next[idx] = { ...next[idx], progress: { shown: Math.min(total, Math.max(next[idx].progress?.shown ?? 0, done)), batchStart: Math.min(total, Math.max(next[idx].progress?.batchStart ?? 0, done)) } };
      }
      return next;
    });
  } else if (event.type === "tool.call") {
    // 真实工具调用：只推进对应轮次的执行意图状态，不新增文案。
    // plan.summary 已经按服务端下发的 intents 预置好整组意图，服务端的 slots 记录
    // 「第 i 个 tool_call 对应第几条意图」，这里精确认领，避免靠文案相等匹配而重复追加
    // （模型给的意图文案与工具的动作文案本来就不一致）。
    const icon = toolIcon(event.data.name, event.data.icon);
    const label = typeof event.data.label === "string" ? event.data.label : "";
    const roundIndex = Number.isInteger(event.data.round) ? (event.data.round as number) : undefined;
    applyToConversation(convId, prev => {
      const next = [...prev];
      const idx = findLastIndex(next, m => m.role === "process" && m.thinking);
      if (idx === -1) return next;
      const current = next[idx].preset;
      const realMode = realToolMode.current.get(convId) ?? false;
      const actions = realMode ? [...(current?.actions ?? [])] : [];
      actions.push({ label, icon });
      realToolMode.current.set(convId, true);
      const rounds = [...(next[idx].rounds ?? [])];
      if (rounds.length === 0) rounds.push({ summary: next[idx].summary || "正在调用工具处理您的请求", actions: [], progress: { shown: 0, batchStart: 0 } });
      const target = targetRoundIndex(rounds, roundIndex);
      const targetRound = rounds[target];
      const confirmKey = `${convId}:${target}`;
      const confirmed = confirmedByRound.current.get(confirmKey) ?? 0;
      const slot = targetRound.slots?.[confirmed];
      const claim = Number.isInteger(slot) && (slot as number) < targetRound.actions.length ? (slot as number) : -1;
      const roundActions = claim >= 0 ? [...targetRound.actions] : [...targetRound.actions, { label, icon }];
      // 计划只提供占位文案，认领后以实际调用工具的图标为准。
      if (claim >= 0) {
        roundActions[claim] = { ...roundActions[claim], icon };
      }
      const activeIndex = claim >= 0 ? claim : roundActions.length - 1;
      confirmedByRound.current.set(confirmKey, confirmed + 1);
      rounds[target] = {
        ...targetRound,
        actions: roundActions,
        slots: claim >= 0 ? targetRound.slots : [...(targetRound.slots ?? []), activeIndex],
        // batchStart 指向刚认领的这一条：它之后的都算执行中
        progress: { shown: Math.max(targetRound.progress.shown, activeIndex + 1), batchStart: activeIndex },
      };
      next[idx] = {
        ...next[idx],
        controlledProcess: true,
        rounds,
        preset: { goal: current?.goal ?? `任务目标：${text}`, running: (typeof event.data.running === "string" && event.data.running) || runningActionText(label), actions },
        progress: { shown: actions.length, batchStart: actions.length - 1 },
      };
      return next;
    });
  } else if (event.type === "tool.result") {
    // 工具执行完成：把对应轮次里正在执行的步骤推进为完成（batchStart 越界即全部完成）
    const roundIndex = Number.isInteger(event.data.round) ? (event.data.round as number) : undefined;
    applyToConversation(convId, prev => {
      const next = [...prev];
      const idx = findLastIndex(next, m => m.role === "process" && m.thinking);
      if (idx === -1) return next;
      const actions = next[idx].preset?.actions ?? [];
      const rounds = [...(next[idx].rounds ?? [])];
      if (rounds.length) {
        const target = targetRoundIndex(rounds, roundIndex);
        const targetRound = rounds[target];
        // 动作文案可能被服务端纠正过（创建任务的条件不齐 → 「核对任务条件」）：
        // 用 tool.result 下发的 label 覆盖刚执行的那一条，别让执行过程显示成已创建。
        const roundActions = [...targetRound.actions];
        const activeIndex = targetRound.progress.batchStart;
        const finalLabel = typeof event.data.label === "string" ? event.data.label : "";
        if (roundActions[activeIndex]) {
          const action = roundActions[activeIndex];
          const label = event.data.ok === false && (event.data.name === "read_url" || event.data.name === "web_search")
            ? readFailureLabel(finalLabel || action.label, event.data.output)
            : finalLabel || action.label;
          roundActions[activeIndex] = event.data.ok === false
            ? event.data.approvalStatus === "rejected" || event.data.approvalDecision === "reject"
              ? { label: /已取消|已拒绝/.test(label) ? label : "已取消授权", icon: "react-cancel" }
              : { label: /失败|未完成|未能|已拒绝/.test(label) ? label : `${label}失败`, icon: "react-fail" }
            : { ...action, label };
        }
        rounds[target] = { ...targetRound, actions: roundActions, progress: { shown: targetRound.progress.shown, batchStart: Math.min(activeIndex + 1, targetRound.progress.shown) } };
      }
      next[idx] = { ...next[idx], rounds, progress: { shown: actions.length, batchStart: actions.length } };
      return next;
    });
  } else if (event.type === "verify.start" || event.type === "verify.retry" || event.type === "verify.check") {
    // 独立校对和重写有自己的行动说明，常规一致性检查跟随当前阶段。
    const summary = "summary" in event.data && typeof event.data.summary === "string" ? event.data.summary.trim() : "";
    const title = "title" in event.data && typeof event.data.title === "string" ? event.data.title : undefined;
    const label = typeof event.data.label === "string" && event.data.label
      ? event.data.label
      : (event.type === "verify.retry" ? "按依据重写回答" : "检查回答和工具状态");
    const icon: ToolKind = event.type === "verify.retry" ? "react-analyze" : "react-check";
    applyToConversation(convId, prev => {
      const next = [...prev];
      const idx = findLastIndex(next, m => m.role === "process" && m.thinking);
      if (idx === -1) return next;
      const rounds = [...(next[idx].rounds ?? [])];
      if (!rounds.length) return next;
      const last = rounds[rounds.length - 1];
      const actions = last.actions.slice(0, last.progress.shown);
      if (event.type === "verify.check" && !event.data.reviewed && actions.length) {
        actions[actions.length - 1] = { label: "新闻摘要未通过校对", icon: "react-fail" };
      }
      if (summary) {
        rounds[rounds.length - 1] = { ...last, actions, progress: { shown: actions.length, batchStart: actions.length } };
        rounds.push({ summary, title, actions: [{ label, icon }], progress: { shown: 1, batchStart: 0 } });
      } else {
        actions.push({ label, icon });
        rounds[rounds.length - 1] = { ...last, actions, progress: { shown: actions.length, batchStart: actions.length - 1 } };
      }
      next[idx] = { ...next[idx], rounds };
      return next;
    });
  } else if (event.type === "verify.result") {
    // 核对结束：整组动作收尾。没通过时正文里已经有服务端写的说明，这里只负责不再转圈。
    applyToConversation(convId, prev => {
      const next = [...prev];
      const idx = findLastIndex(next, m => m.role === "process" && m.thinking);
      if (idx === -1) return next;
      const rounds = [...(next[idx].rounds ?? [])];
      if (!rounds.length) return next;
      const last = rounds[rounds.length - 1];
      const actions = [...last.actions];
      if (event.data.ok === false && actions.length) {
        actions[actions.length - 1] = { label: event.data.delivery === "partial" ? "仅保留有依据的结果" : event.data.delivery === "failed" ? "未取得可靠结果" : "回答未通过校验", icon: "react-fail" };
      }
      rounds[rounds.length - 1] = { ...last, actions, progress: { shown: actions.length, batchStart: actions.length } };
      next[idx] = { ...next[idx], rounds };
      return next;
    });
  }
}

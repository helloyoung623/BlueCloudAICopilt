import type { RefObject } from "react";
import type { AgentEvent } from "../agent-client";
import type { WorkbenchPreview } from "../components/workbench-panel";
import { clampWorkbenchRatio } from "../components/workbench-resize-handle";
import { toast } from "../toast";
import { type ArtifactStore, opsOf } from "../workbench/artifact";
import { createArtifactFromDoc, createArtifactFromSpec } from "../workbench/artifact-bridge";
import { isCloudWorkbenchDeleted } from "../workbench/cloud-artifact-store";
import { readWorkbenchDoc } from "../workbench/doc";
import { readPageSpec, type PageSpec } from "../workbench/spec";
import type { useWorkbench } from "../workbench/use-workbench";
import { setWorkbenchSource } from "../workbench/workbench-source";
import type { ConversationStore } from "./conversation-store";
import { formatDateTime } from "./message-time";
import type { SaveEvidence } from "./save-evidence";
import type { Message, WorkbenchDoc } from "./types";

// 工作台卡片：名称取本轮请求（去掉「帮我/请/一个」等口头前缀，过长截断），日期 YYYY.MM.DD
const condenseWorkbenchName = (raw: string): string => {
  const cleaned = raw
    .replace(/^(请|帮我|帮忙|麻烦)?\s*/u, "")
    .replace(/^(搭建|构建|创建|生成|做|搭建一个|构建一个|创建一个)\s*/u, "")
    .replace(/^一个\s*/u, "")
    .trim();
  const name = cleaned || raw.trim();
  return name.length > 20 ? `${name.slice(0, 20)}…` : name;
};
/**
 * 跑批留档用：把这一次生成的原始输出与结构挂到 window 上，
 * 由 puppeteer 脚本一次读走（raw / spec / problems / 来自 SSE 的 errors）。
 * 只存在内存里，不落库、不参与渲染。
 */
function recordPlaygroundRun(data: Record<string, unknown> | undefined, spec: PageSpec) {
  if (typeof window === "undefined") return;
  const bag = ((window as unknown as Record<string, unknown>).__wbRun ?? {}) as Record<string, unknown>;
  const debug = (data?.debug ?? {}) as Record<string, unknown>;
  (window as unknown as Record<string, unknown>).__wbRun = {
    ...bag,
    raw: debug.raw ?? null,
    spec,
    serverErrors: Array.isArray(debug.errors) ? debug.errors : [],
    attempts: typeof debug.attempts === "number" ? debug.attempts : 1,
    receivedAt: Date.now(),
  };
}

type WorkbenchRunInput = Pick<ReturnType<typeof useWorkbench>,
  "applyWorkbenchDoc" | "setWorkbenchRatio" | "workbenchRatioRef" | "setWorkbenchPanelOpen" | "workbenchPresentationRef" |
  "setWorkbenchCardSeed" | "setWorkbenchFailedRun" | "setWorkbenchPreview" | "closeWorkbenchPanel" |
  "applyWorkbenchSpec" | "refreshRecentArtifacts" | "confirmedWorkbenchRef"
> & {
  convId: number;
  runId: number;
  text: string;
  workbenchRequest: string | null;
  reportOwner: string | null;
  sameScope: () => boolean;
  markSave: SaveEvidence;
  artifactStore: ArtifactStore;
  conversationStore: Pick<ConversationStore, "getState">;
  activeHistoryIdRef: RefObject<number | null>;
  detailContentRef: RefObject<HTMLDivElement | null>;
  applyToConversation: (id: number, update: (messages: Message[]) => Message[]) => void;
};

// 每次真实发送独立拥有这一个工作台状态闭包，事件和异步产物回填都共享它。
export function createWorkbenchRun({
  convId, runId, text, workbenchRequest, reportOwner, sameScope, markSave, artifactStore, conversationStore,
  activeHistoryIdRef, detailContentRef, applyToConversation,
  applyWorkbenchDoc, setWorkbenchRatio, workbenchRatioRef, setWorkbenchPanelOpen, workbenchPresentationRef,
  setWorkbenchCardSeed, setWorkbenchFailedRun, setWorkbenchPreview, closeWorkbenchPanel, confirmedWorkbenchRef,
  applyWorkbenchSpec, refreshRecentArtifacts,
}: WorkbenchRunInput) {
  let workbenchOpening = Boolean(workbenchRequest);
  // 本轮是不是工作台任务：开关显式发起，或者服务端按用户原话判成工作台意图（intent.mode）。
  // 后者是「说了要做工作台却没进流程」的修复点 —— 面板与卡片都以它为准。
  let workbenchRun = Boolean(workbenchRequest);
  let workbenchDocForRun: WorkbenchDoc | null = null;
  // spec 路径的页面结构：只挂在消息上（刷新即失），不建 Artifact。
  let workbenchSpecForRun: PageSpec | null = null;
  // 新消息只存 artifactId；创建失败时退回旧结构（doc），旧消息本来也只有 doc。
  let workbenchArtifactIdForRun: string | null = null;
  let buildSequence = 0;
  let confirmed = false;
  let confirmedEpoch: number | null = null;
  let confirmedCardShown = false;
  let confirmedPanelOpened = false;
  let confirmedFailed = false;
  let retainedPreview: (WorkbenchPreview & {runId:number}) | null = null;
  const canPresentConfirmed = () => sameScope() && activeHistoryIdRef.current === convId
    && confirmedEpoch !== null && workbenchPresentationRef.current === confirmedEpoch
    && conversationStore.getState().conversations.find(item=>item.id===convId)?.messages.some(m=>m.role==="process" && m.runId===runId && !m.stopped && !m.instant);
  const mayApply = () => confirmed ? canPresentConfirmed() : activeHistoryIdRef.current === convId;
  const advanceEpoch = () => { if (confirmed) confirmedEpoch = workbenchPresentationRef.current; };
  const cardSeed = () => ({conversationId:convId,runId,name:condenseWorkbenchName(workbenchRequest ?? text),date:formatDateTime(new Date())});
  const getWorkbenchCard = (): Message["workbench"] => workbenchRun && (workbenchDocForRun || workbenchSpecForRun)
    ? {
        name: workbenchDocForRun?.name || workbenchSpecForRun?.title || condenseWorkbenchName(workbenchRequest ?? text),
        date: formatDateTime(new Date()),
        ...(workbenchArtifactIdForRun
          ? reportOwner&&isCloudWorkbenchDeleted(reportOwner,workbenchArtifactIdForRun)?{deleted:true}:{artifactId:workbenchArtifactIdForRun}
          : workbenchSpecForRun
            ? { spec: workbenchSpecForRun }
            : { doc: workbenchDocForRun! }),
      }
    : undefined;
  const closeConfirmedFailure = () => {
    if (!confirmed) return;
    confirmedFailed = true;
    if (!canPresentConfirmed()) return;
    // 中途重试保留真实草稿；终态失败按产品原有规则收起，不生成失败卡片。
    setWorkbenchPreview(current=>current?.runId===runId?null:current);
    closeWorkbenchPanel();
  };
  const clearWorkbenchIntent = () => {
    workbenchOpening = false;
    workbenchRun = false;
  };

  // true 表示预览事件已消费，调用方必须沿用原早返回，不能写入后续通用事件处理器。
  const handleWorkbenchEvent = (event: AgentEvent): boolean => {
    // 服务端按用户原话判出的意图：判成工作台时，即便用户没点开关也要进流程。
    // 这条事件在 run.start 之后紧接着到达，早于任何工具调用与正文。
    if (event.type === "intent.mode") {
      if (event.data?.reason === "workbench:clarify") {
        // 工作台请求模糊：先等用户在确认卡片里补充，不提前打开右侧面板
        workbenchRun = false;
        workbenchOpening = false;
      } else if (event.data?.mode === "workbench") {
        workbenchRun = true;
        workbenchOpening = true;
        confirmed = event.data?.reason === "workbench:clarified";
      }
    }
    // 工作台预览分栏：不是消息一发出就弹，而是 agent 真的开始构建工作台才出现。
    // 触发点：① 工作台相关的工具调用（tool.call 的 name/label 命中工作台）
    //        ② plan.summary 里下发的执行意图明确写了工作台
    //        ③ 兜底：整轮没有可识别的工具事件时，正文开始（answer.start）再打开
    // 只开一次；用户手动关掉后本轮不再自动弹出。
    if (workbenchOpening) {
      const data = event.data as Record<string, unknown>;
      const toolText = `${data.name ?? ""} ${data.label ?? ""} ${data.running ?? ""}`;
      const planIntents = Array.isArray(data.intents) ? data.intents : [];
      const planText = [data.text, data.title, ...planIntents.map(i => i?.text)]
        .filter(part => typeof part === "string").join(" ");
      const workbenchStarting =
        (event.type === "tool.call" && /workbench|工作台|构建.{0,4}应用/i.test(toolText))
        || (event.type === "plan.summary" && /workbench|工作台/i.test(planText));
      if (confirmed && event.type === "tool.call" && data.name === "create_workbench") {
        workbenchOpening = false;
        if (activeHistoryIdRef.current === convId && sameScope()) {
          // 只准备状态，不开面板。真实生成仍不等任何动画。
          closeWorkbenchPanel({instant:true});
          applyWorkbenchDoc(null);
          confirmedEpoch = workbenchPresentationRef.current;
          setWorkbenchPreview(null);
          setWorkbenchFailedRun(null);
          setWorkbenchCardSeed({...cardSeed(),confirmed:true,cardVisible:false});
          confirmedWorkbenchRef.current = {
            runId,
            showCard: () => {
              if (!canPresentConfirmed() || confirmedCardShown || confirmedFailed) return;
              confirmedCardShown = true;
              // 给真实工具行一次绘制机会，再挂出卡片。后台事件持续独立处理。
              requestAnimationFrame(()=>requestAnimationFrame(()=>{
                if (!canPresentConfirmed() || confirmedFailed) return;
                setWorkbenchCardSeed({...cardSeed(),confirmed:true,cardVisible:true});
              }));
            },
            openPanel: () => {
              if (!canPresentConfirmed() || !confirmedCardShown || confirmedPanelOpened || confirmedFailed) return;
              confirmedPanelOpened = true;
              confirmedWorkbenchRef.current = null;
              const width = detailContentRef.current?.getBoundingClientRect().width ?? 0;
              if (width) setWorkbenchRatio(clampWorkbenchRatio(workbenchRatioRef.current,width));
              setWorkbenchPanelOpen(true);
            },
          };
        }
      } else if (!confirmed && (workbenchStarting || event.type === "workbench.build" || event.type === "answer.start")) {
        workbenchOpening = false;
        // 新一轮工作台先清掉上一份结构，面板回到「正在生成工作台」动效
        if (activeHistoryIdRef.current === convId) {
          applyWorkbenchDoc(null);
          // 窄窗口下按实际内容区宽度夹紧：两侧都要保住 320px 下限
          const containerWidth = detailContentRef.current?.getBoundingClientRect().width ?? 0;
          if (containerWidth)               setWorkbenchRatio(clampWorkbenchRatio(workbenchRatioRef.current, containerWidth));
          setWorkbenchPanelOpen(true);
          setWorkbenchCardSeed({
            conversationId: convId,
            runId,
            name: condenseWorkbenchName(workbenchRequest ?? text),
            date: formatDateTime(new Date()),
          });
          setWorkbenchFailedRun(null);
        }
      }
    }
    // 预览只属于当前轮次，不能触发消息卡片、导航或 Artifact 写入。
    if (event.type === "workbench.preview" && workbenchRun) {
      if (mayApply()) {
        const { title, purpose, intent, spec, retry } = event.data;
        const liveIntent = typeof intent === "string" ? intent.trim() : "";
        if (!confirmed && liveIntent.length >= 8) {
          // 把模型流式吐出的设计思考（intent）同步写入当前执行过程，实现「一边想、一边画」。
          applyToConversation(convId, list => list.map(message => {
            if (message.role !== "process" || message.runId !== runId || message.stopped || !message.rounds?.length) return message;
            const rounds = [...message.rounds];
            const idx = rounds.findIndex(round => round.round === 0);
            const target = idx < 0 ? 0 : idx;
            if (rounds[target].summary === liveIntent) return message;
            rounds[target] = { ...rounds[target], summary: liveIntent };
            return { ...message, rounds };
          }));
        }
        const next = {runId,title:typeof title==="string"?title:"",purpose:typeof purpose==="string"?purpose:"",spec:readPageSpec(spec),retry:retry===true};
        if (confirmed) {
          const renderable = next.spec?.nodes.some(node => (node.component === "Section" && node.props?.title) || node.component.endsWith("Block"));
          if (renderable) retainedPreview = next;
          // 无结构的重试事件不清除最后可画的页面。
          setWorkbenchPreview(retainedPreview ?? next);
        } else setWorkbenchPreview(next);
      }
      return true;
    }
    if (event.type === "run.error") closeConfirmedFailure();
    if (event.type === "workbench.build") {
      if (!confirmed) setWorkbenchPreview(current => current?.runId === runId ? null : current);
      // 服务端已在正文之前把结构算好（create_workbench 产出，或从正文 h3/li 反推）。
      // 收到就立刻把「正在生成工作台」的动效换成真的页面。
      //
      // 两条路：spec = 模型直接给的组件树（页面形状由它决定，只放内存）；
      //         doc  = 旧的固定骨架（走 Artifact，完全不变）。
      const spec = readPageSpec((event.data as { spec?: unknown } | undefined)?.spec);
      const doc = readWorkbenchDoc(event.data.workbench);
      const specFailed = Boolean((event.data as { debug?: { failed?: unknown } } | undefined)?.debug?.failed);
      if (workbenchRun && specFailed && (spec || confirmed)) {
        // 最终失败自动收起，和直接发起一致；不创建产物。
        if (confirmed) closeConfirmedFailure();
        else if (mayApply()) closeWorkbenchPanel();
        if (spec) recordPlaygroundRun(event.data, spec);
      } else if (spec && workbenchRun) {
        workbenchDocForRun = { name: spec.title, ...(spec.purpose ? { purpose: spec.purpose } : {}), modules: [] };
        workbenchSpecForRun = spec;
        let presentation: number | null = null;
        if (mayApply()) {
          if (confirmed) setWorkbenchPreview(current=>current?.runId===runId?null:current);
          applyWorkbenchSpec(spec);
          advanceEpoch();
          presentation = workbenchPresentationRef.current;
        }
        recordPlaygroundRun(event.data, spec);
        const workbench = getWorkbenchCard();
        applyToConversation(convId, prev => prev.map(m =>
          m.role === "ai" && m.streaming && m.runId === runId ? { ...m, workbench } : m,
        ));
        // 工作台是产物：spec 路径同样落一份 Artifact（结构随 Artifact 保存）进资料库，
        // 并记下「生成它的任务」；消息卡片回填 artifactId，后续改名 / 导航 / 定位都以它为准。
        const saveId = "spec:" + ++buildSequence;
        markSave("工作台", saveId, "pending");
        createArtifactFromSpec(artifactStore, spec, { ...(reportOwner ? { cloudOwner:reportOwner, source:{conversationId:convId,taskTitle:conversationStore.getState().conversations.find(item=>item.id===convId)?.title} } : {}) }).then(artifact => {
          if (!sameScope()) return;
          workbenchArtifactIdForRun = artifact.id;
          const taskTitle = conversationStore.getState().conversations.find(item => item.id === convId)?.title;
          if(!reportOwner) setWorkbenchSource(artifact.id, { conversationId: convId, ...(taskTitle ? { taskTitle } : {}) });
          if (activeHistoryIdRef.current === convId && presentation !== null && workbenchPresentationRef.current === presentation) {
            applyWorkbenchSpec({ ...spec, title: artifact.title }, artifact.id, artifact.currentVersion);
            advanceEpoch();
          }
          applyToConversation(convId, prev => prev.map(m =>
            m.role === "ai" && m.runId === runId && m.workbench
              ? { ...m, workbench: { name: m.workbench.name, date: m.workbench.date, artifactId: artifact.id } }
              : m,
          ));
          refreshRecentArtifacts();
          markSave("工作台", saveId, "confirmed");
        }).catch(() => {
          if (sameScope()) {
            markSave("工作台", saveId, "unknown");
            toast.error(reportOwner ? "工作台云端保存未确认，请先查看资料库" : "工作台本地保存未确认");
          }
        });
      }
      if (doc && workbenchRun && !spec) {
        workbenchDocForRun = doc;
        let presentation: number | null = null;
        if (mayApply()) {
          if (confirmed) setWorkbenchPreview(current=>current?.runId===runId?null:current);
          applyWorkbenchDoc(doc);
          advanceEpoch();
          presentation = workbenchPresentationRef.current;
        }
        // 工作台成为独立 Artifact：消息只持 id，面板改为回放它的操作日志。
        // 存储失败时保留 doc-only 消息，旧渲染路径照常工作。
        const saveId = "doc:" + ++buildSequence;
        markSave("工作台", saveId, "pending");
        createArtifactFromDoc(artifactStore, doc, { ...(reportOwner ? { cloudOwner:reportOwner, source:{conversationId:convId,taskTitle:conversationStore.getState().conversations.find(item=>item.id===convId)?.title} } : {}) }).then(artifact => {
          if (!sameScope()) return;
          workbenchArtifactIdForRun = artifact.id;
          const taskTitle = conversationStore.getState().conversations.find(item => item.id === convId)?.title;
          if(!reportOwner) setWorkbenchSource(artifact.id, { conversationId: convId, ...(taskTitle ? { taskTitle } : {}) });
          if (activeHistoryIdRef.current === convId && presentation !== null && workbenchPresentationRef.current === presentation) {
            applyWorkbenchDoc(doc, artifact.id, opsOf(artifact), artifact.currentVersion);
            advanceEpoch();
          }
          // 卡片可能已先写入 doc-only 版本，这里回填 id 引用；两种到达顺序都要对。
          applyToConversation(convId, prev => prev.map(m =>
            m.role === "ai" && m.runId === runId && m.workbench
              ? { ...m, workbench: { name: m.workbench.name, date: m.workbench.date, artifactId: artifact.id } }
              : m,
          ));
          refreshRecentArtifacts();
          markSave("工作台", saveId, "confirmed");
        }).catch(() => {
          if (sameScope()) {
            markSave("工作台", saveId, "unknown");
            toast.error(reportOwner ? "工作台云端保存未确认，请先查看资料库" : "工作台本地保存未确认");
          }
        });
        const workbench = getWorkbenchCard();
        applyToConversation(convId, prev => prev.map(m =>
          m.role === "ai" && m.streaming && m.runId === runId ? { ...m, workbench } : m,
        ));
      }
    }
    return false;
  };

  return { getWorkbenchCard, isWorkbenchRun: () => workbenchRun, clearWorkbenchIntent, handleWorkbenchEvent, closeConfirmedFailure };
}

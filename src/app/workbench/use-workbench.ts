import { useState, useRef, useEffect, useCallback } from "react";
import { type WorkbenchPreview } from "../components/workbench-panel";
import { readWorkbenchRatio, saveWorkbenchRatio } from "../components/workbench-resize-handle";
import { cloudConversationAccount } from "../chat/cloud-conversations";
import { getDemoMode } from "../mode-data";
import { useLocale } from "../i18n";
import { toast } from "../toast";
import type { Message, WorkbenchDoc } from "../chat/types";
import { type ArtifactStore, opsOf } from "./artifact";
import type { Artifact, ArtifactOperation } from "./artifact";
import { readArtifactDoc, saveDocToArtifact } from "./artifact-bridge";
import { seedDemoWorkbenches, wantsDemoPreview } from "./demo-seed";
import { getWorkbenchSource, removeWorkbenchSource } from "./workbench-source";
import { clampWorkbenchName, getNavWorkbench, removeNavWorkbench, renameNavWorkbenchSpec, specWorkbenchKey, updateNavWorkbench } from "./navigation-store";
import type { PageSpec } from "./spec";
import type { ConversationStore } from "../chat/conversation-store";

export function useWorkbench({
    artifactStore, activeHistoryId, conversationStore, activeHistoryIdRef, setMessages,
    t
}: {
  artifactStore: ArtifactStore;
  activeHistoryId: number | null;
  conversationStore: ConversationStore;
  activeHistoryIdRef: React.RefObject<number | null>;
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  t: ReturnType<typeof useLocale>["t"];
}) {
  // 工作台预览分栏：agent 开始生成工作台时打开，关闭后恢复单栏对话
  const [workbenchPanelOpen, setWorkbenchPanelOpenState] = useState(false);
  // 当前面板展示的同步版本；关闭或换内容后，旧产物保存只能补原消息，
  // 不能再覆盖用户正在查看的内容。它不随 run.end 清除，也不依赖 React 提交时机。
  const workbenchPresentationRef = useRef(0);
  const setWorkbenchPanelOpen = useCallback((open: boolean) => {
    if (!open) {
      workbenchPresentationRef.current++;
      confirmedWorkbenchRef.current = null;
      setWorkbenchCardSeed(current=>current?.confirmed?null:current);
    }
    setWorkbenchPanelOpenState(open);
  }, []);
  // 展开/收起是宽度过渡（不是硬切）；拖拽手柄时关掉过渡保证跟手。
  // mounted 让关闭时先播完收起动画再卸载面板内容，避免内容瞬间消失。
  const [workbenchResizing, setWorkbenchResizing] = useState(false);
  const [workbenchMounted, setWorkbenchMounted] = useState(false);
  // 工作台全屏（Figma 10482:86325）：预览区铺满整个主区域、把对话区盖住，侧栏不动。
  // 只有「分栏 / 全屏」两种落点，closing 是收起动画的那一小段 —— 播完才回分栏，宽度不会硬切。
  const [workbenchFsPhase, setWorkbenchFsPhase] = useState<"off" | "on" | "closing">("off");
  const workbenchFullscreen = workbenchFsPhase !== "off";
  const workbenchPanelRef = useRef<HTMLDivElement | null>(null);
  // 进入全屏的动画起点：点「全屏」那一刻量到的分栏宽度；面板关着时是 0（从右边铺开）
  const [workbenchFsFrom, setWorkbenchFsFrom] = useState(0);
  // 这次进入要不要播「铺开」动画：侧栏导航进来是「一打开就是全屏」，
  // 从关闭态铺开那 320ms 反而是多余的过场，所以不进动画直接落在满宽。
  const [workbenchFsEntry, setWorkbenchFsEntry] = useState<"grow" | "none">("grow");
  const enterWorkbenchFullscreen = useCallback((options?: { instant?: boolean }) => {
    setWorkbenchFsFrom(workbenchPanelRef.current?.offsetWidth ?? 0);
    setWorkbenchFsEntry(options?.instant ? "none" : "grow");
    setWorkbenchFsPhase("on");
  }, []);
  const toggleWorkbenchFullscreen = useCallback(() => {
    // 「收起」动画没播完又点了一下：按再次铺开处理，起点取当前宽度
    if (workbenchFsPhase !== "on") {
      enterWorkbenchFullscreen();
      return;
    }
    setWorkbenchFsPhase("closing");
  }, [workbenchFsPhase, enterWorkbenchFullscreen]);
  // 面板关掉（右上角关闭、删掉工作台、切会话等所有路径）时退出全屏，下次打开回到分栏
  useEffect(() => {
    if (!workbenchPanelOpen) setWorkbenchFsPhase("off");
  }, [workbenchPanelOpen]);
  // 收起方式：标题栏「关闭」保留 360ms 收起过渡；页面级跳转（新任务 / 切任务 / 回首页 / 换页面）
  // 用 instant 直接消失 —— 尤其是全屏态下播过渡，等于把整块主区域从右往左扫一遍，
  // 看着像布局在动（用户反馈的那个「从右往左移动」）。
  const [workbenchInstantClose, setWorkbenchInstantClose] = useState(false);
  const closeWorkbenchPanel = useCallback((options?: { instant?: boolean }) => {
    if (options?.instant) {
      setWorkbenchInstantClose(true);
      // 同一批里落回分栏样式，这一帧就已经是 width 0，不会先从满宽收一遍
      setWorkbenchFsPhase("off");
    }
    setWorkbenchPanelOpen(false);
    setWorkbenchCardSeed(null);
    setWorkbenchFailedRun(null);
  }, []);
  // 这次关闭已经落在最终宽度，把标记撤掉，下次打开/关闭仍有过渡
  useEffect(() => {
    if (!workbenchInstantClose) return;
    const timer = window.setTimeout(() => setWorkbenchInstantClose(false), 90);
    return () => window.clearTimeout(timer);
  }, [workbenchInstantClose]);
  // 收起动画兜底：系统开了「减少动效」时关键帧被关掉、animationend 不会来，
  // 那个状态下整块会一直停在 closing（贴右绝对层 + 图标像收起）。
  // 用一个略长于动画的定时器兜住，超过就直接落回分栏。
  useEffect(() => {
    if (workbenchFsPhase !== "closing") return;
    const timer = window.setTimeout(() => {
      setWorkbenchFsPhase(phase => (phase === "closing" ? "off" : phase));
    }, 340);
    return () => window.clearTimeout(timer);
  }, [workbenchFsPhase]);
  // 全屏时 Esc 退出：输入框里的 Esc（取消改名）和弹窗自己的 Esc 不抢
  useEffect(() => {
    if (!workbenchFullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (document.querySelector('[role="dialog"]')) return;
      setWorkbenchFsPhase(phase => (phase === "on" ? "closing" : phase));
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [workbenchFullscreen]);
  // 右侧分栏的工作台结构。新工作台以 artifactId + ops 为准；doc 保留用于旧消息兼容与标题/脚注。
  const [workbenchDoc, setWorkbenchDoc] = useState<WorkbenchDoc | null>(null);
  const [workbenchArtifactId, setWorkbenchArtifactId] = useState<string | null>(null);
  const [workbenchOps, setWorkbenchOps] = useState<ArtifactOperation[] | null>(null);
  // 模型直接给的页面结构（G1 的新路径）。只放内存：刷新即失，不建 Artifact、不写库。
  const [workbenchPreview, setWorkbenchPreview] = useState<(WorkbenchPreview & { runId: number }) | null>(null);
  // 侧栏一打开就挂出的工作台卡片：记下本轮用户请求摘要，预览标题到了再顶掉。
  // 定稿后消息自带 workbench 卡片，这条派生会自动让位。
  const [workbenchCardSeed, setWorkbenchCardSeed] = useState<{ conversationId: number; runId: number; name: string; date: string; confirmed?: boolean; cardVisible?: boolean } | null>(null);
  // 本轮工作台生成失败（服务端 fallbackSpec + debug.failed）：自动收起右侧渲染区，
  // 对话里不挂工作台卡片，也不落 Artifact 进资料库。记下 runId 以便新一轮/关闭时复位。
  // 确认续跑的展示回调仅存在内存：收到真实工具后注册，实际工具行呈现才挂卡。
  const confirmedWorkbenchRef = useRef<{runId:number; showCard:()=>void; openPanel:()=>void} | null>(null);
  const showConfirmedWorkbenchCard = useCallback((runId: number) => {
    if (confirmedWorkbenchRef.current?.runId === runId) confirmedWorkbenchRef.current.showCard();
  }, []);
  const openConfirmedWorkbenchPanel = useCallback((runId: number) => {
    if (confirmedWorkbenchRef.current?.runId === runId) confirmedWorkbenchRef.current.openPanel();
  }, []);
  const [workbenchFailedRun, setWorkbenchFailedRun] = useState<number | null>(null);
  const [workbenchSpec, setWorkbenchSpec] = useState<PageSpec | null>(null);
  // 当前已保存版本号（P2-0 编辑态显示「当前 v2」）；旧消息没有 Artifact 时为 null。
  const [workbenchVersion, setWorkbenchVersion] = useState<number | null>(null);
  // 最近 Artifact 缓存：用于资料库展示，不依赖首页入口。
  const scopeKey=()=>getDemoMode()?"demo":cloudConversationAccount()??"local";
  const [recent, setRecentArtifacts] = useState<{scope:string;items:Artifact[]}>({scope:"",items:[]});
  const recentArtifacts=recent.scope===scopeKey()?recent.items:[];
  const refreshRecentArtifacts = useCallback(() => {
    const key=scopeKey();
    artifactStore.list().then(items=>{if(key===scopeKey())setRecentArtifacts({scope:key,items});}).catch(() => {if(key===scopeKey()&&!getDemoMode()&&cloudConversationAccount())toast.error("工作台资料库加载失败，请重新打开或刷新重试",{id:"cloud-workbench-load"});});
  }, []);
  useEffect(() => {
    refreshRecentArtifacts();
  }, [refreshRecentArtifacts, scopeKey()]);
  const applyWorkbenchDoc = useCallback((
    doc: WorkbenchDoc | null,
    artifactId: string | null = null,
    ops: ArtifactOperation[] | null = null,
    version: number | null = null,
  ) => {
    workbenchPresentationRef.current++;
    setWorkbenchDoc(doc);
    setWorkbenchArtifactId(artifactId);
    setWorkbenchOps(ops);
    setWorkbenchVersion(version);
    setWorkbenchSpec(null);
  }, []);
  // spec 路径：只有内存状态。doc 只留标题/用途（面板头部与消息卡片要用），不带模块，
  // 所以它既不会走旧渲染路径，也不会被写进 Artifact。
  // 新路径下 spec 工作台也会落一份 Artifact（只存 spec）；artifactId 传入时面板按 Artifact 管理
  // 改名 / 导航 / 删除，渲染仍以 spec 为准。
  const applyWorkbenchSpec = useCallback((spec: PageSpec, artifactId: string | null = null, version: number | null = null) => {
    workbenchPresentationRef.current++;
    setWorkbenchSpec(spec);
    setWorkbenchDoc({ name: spec.title, ...(spec.purpose ? { purpose: spec.purpose } : {}), modules: [] });
    setWorkbenchArtifactId(artifactId);
    setWorkbenchOps(null);
    setWorkbenchVersion(version);
  }, []);
  // 从导航项点工作台时，会先把左侧切到生成它的任务；这一刻不要把刚打开的工作台清掉。
  const keepWorkbenchOnNavRef = useRef(false);
  // 换会话 / 回到首页时，右侧分栏里那份结构已经对不上当前对话：结构清掉，面板一起收起。
  // 只清结构不收面板的话，切到一个没有工作台的任务会白撑一块空面板（用户看到的「自动展开」）。
  // 本轮「正在生成工作台」是流事件里自己开面板，不依赖切换时保住开启状态。
  useEffect(() => {
    if (keepWorkbenchOnNavRef.current) {
      keepWorkbenchOnNavRef.current = false;
      return;
    }
    applyWorkbenchDoc(null);
    closeWorkbenchPanel({ instant: true });
  }, [activeHistoryId, applyWorkbenchDoc, closeWorkbenchPanel]);

  const openArtifactById = useCallback((id: string, options?: { fullscreen?: boolean }) => {
    // 用户已选择别的展示内容，读盘期间也不允许之前的保存回填抢占。
    workbenchPresentationRef.current++;
    readArtifactDoc(artifactStore, id).then(result => {
      if (!result) return;
      if (result.spec) {
        // 页面结构工作台：结构随 Artifact 保存，标题以 Artifact 元数据为准（改名后刷新不回旧名）
        applyWorkbenchSpec({ ...result.spec, title: result.artifact.title }, result.artifact.id, result.artifact.currentVersion);
      } else {
        const doc = result.doc ?? { name: result.artifact.title, modules: [] };
        applyWorkbenchDoc(doc, result.artifact.id, opsOf(result.artifact), result.artifact.currentVersion);
      }
      setWorkbenchPanelOpen(true);
      // 导航进来的工作台直接全屏：结构就绪的同一次提交里把落点定成「满屏」，不播铺开动画
      if (options?.fullscreen) enterWorkbenchFullscreen({ instant: true });
    }).catch(() => {});
  }, [applyWorkbenchDoc, applyWorkbenchSpec, enterWorkbenchFullscreen]);

  // handleSelectHistory 定义在后面（依赖较多），这里用 ref 延迟取最新实现。
  const handleSelectHistoryRef = useRef<(id: number) => void>(() => {});

  // 侧栏「更多」里的导航项：spec 路径没有 Artifact，导航项自带结构快照，重新打开就再喂一次渲染器。
  // 从导航进入的工作台默认全屏展示（Figma 10482:86325），想看分栏再点标题栏「收起」。
  // 收起全屏后左侧要显示生成它的任务：先切到来源任务（任务被加入导航后仍留在会话里，只是不在列表显示）。
  const openNavWorkbench = useCallback((id: string) => {
    if(!getDemoMode()&&cloudConversationAccount()){openArtifactById(id,{fullscreen:true});return;}
    const source = getWorkbenchSource(id);
    if (source) {
      const target = conversationStore.getState().conversations.find(item => item.id === source.conversationId);
      if (target) {
        if (activeHistoryIdRef.current !== target.id) {
          keepWorkbenchOnNavRef.current = true;
          handleSelectHistoryRef.current(target.id);
        }
      }
    }
    const entry = getNavWorkbench(id);
    if (entry?.spec) {
      // 用导航项上的名字（可能被「编辑信息」改过），结构标题跟着走
      applyWorkbenchSpec({ ...entry.spec, title: entry.name });
      setWorkbenchPanelOpen(true);
      // 顶部打开的：进入即满屏，不走「从右边铺开」那段
      enterWorkbenchFullscreen({ instant: true });
      return;
    }
    openArtifactById(id, { fullscreen: true });
  }, [applyWorkbenchSpec, applyWorkbenchDoc, conversationStore, enterWorkbenchFullscreen, openArtifactById]);

  // 本地预览入口：带 ?demo=workbench 打开时补一份示例工作台并展开右侧分栏。
  // 不带参数完全不触发，不影响正常聊天生成路径。
  useEffect(() => {
    if (!wantsDemoPreview()) return;
    let alive = true;
    seedDemoWorkbenches(artifactStore).then(id => {
      if (alive && id) openArtifactById(id);
    }).catch(() => {});
    return () => {
      alive = false;
    };
  }, [openArtifactById]);

  const renameArtifact = useCallback((rawTitle: string) => {
    const title = clampWorkbenchName(rawTitle.trim());
    if (!title) return;
    // spec 路径（模型直给页面结构）没有 Artifact：只改内存里的标题，面板头部 / 消息卡片立刻跟上
    setWorkbenchDoc(prev => prev ? { ...prev, name: title } : prev);
    setWorkbenchSpec(prev => prev ? { ...prev, title: title } : prev);
    if (!workbenchArtifactId) {
      // 消息卡片的名字也要跟上。specWorkbenchKey 不含 title（见 navigation-store），改名前后 key 一致
      const key = workbenchSpec ? specWorkbenchKey(workbenchSpec) : null;
      if (key) {
        setMessages(prev => prev.map(msg =>
          msg.workbench?.spec && specWorkbenchKey(msg.workbench.spec) === key
            ? { ...msg, workbench: { ...msg.workbench, name: title } } : msg));
        updateNavWorkbench(key, { name: title });
        renameNavWorkbenchSpec(key, title);
      }
      return;
    }
    artifactStore.updateMeta(workbenchArtifactId, { title }).then(artifact => {
      setWorkbenchDoc(prev => prev ? { ...prev, name: artifact.title } : prev);
      setWorkbenchSpec(prev => prev ? { ...prev, title: artifact.title } : prev);
      // 编辑信息改完名后，回答下方卡片、侧栏导航与资料库同步新名字
      setMessages(prev => prev.map(msg => msg.workbench?.artifactId === workbenchArtifactId
        ? { ...msg, workbench: { ...msg.workbench, name: artifact.title } } : msg));
      updateNavWorkbench(workbenchArtifactId, { name: artifact.title });
      renameNavWorkbenchSpec(workbenchArtifactId, artifact.title);
      refreshRecentArtifacts();
    }).catch(() => {});
  }, [workbenchArtifactId, workbenchSpec, refreshRecentArtifacts]);

  // 删除工作台：有 Artifact 就从 store 移除，spec 路径只有内存；两种都收起面板并清状态。
  // 导航面板的入口由面板层按 id 移除；这里同时清掉「工作台 ↔ 生成任务」关联。
  const deleteArtifact = useCallback(async () => {
    const specKey = workbenchSpec ? specWorkbenchKey(workbenchSpec) : null;
    if(!workbenchArtifactId&&!getDemoMode()&&cloudConversationAccount()){toast.error("工作台尚未保存，请稍后再试");return;}
    if (workbenchArtifactId) {
      try { await artifactStore.remove(workbenchArtifactId); } catch { toast.error("工作台删除失败，请重试"); return; }
      removeNavWorkbench(workbenchArtifactId);
      removeWorkbenchSource(workbenchArtifactId);
    }
    // 面板里删除后，回答下方的工作台卡片留在原位转成「已删除」，不再可点
    setMessages(prev => prev.map(msg => {
      const wb = msg.workbench;
      if (!wb || wb.deleted) return msg;
      const same = workbenchArtifactId
        ? wb.artifactId === workbenchArtifactId
        : Boolean(specKey && wb.spec && specWorkbenchKey(wb.spec) === specKey);
      return same ? { ...msg, workbench: { name: wb.name, date: wb.date, deleted: true } } : msg;
    }));
    closeWorkbenchPanel({ instant: true });
    applyWorkbenchDoc(null);
    refreshRecentArtifacts();
    toast(t("工作台已删除"));
  }, [workbenchArtifactId, workbenchSpec, setMessages, applyWorkbenchDoc, refreshRecentArtifacts, closeWorkbenchPanel, t]);

  // 回答下方工作台卡片自己的「更多 → 编辑信息」：同步消息卡片、导航与 Artifact 元数据；
  // 若该工作台正在右侧面板打开，面板标题和结构也一起改名。
  const renameWorkbenchCard = useCallback((card: NonNullable<Message["workbench"]>, rawTitle: string) => {
    const title = clampWorkbenchName(rawTitle.trim());
    if (!title) return;
    const key = card.artifactId ?? (card.spec ? specWorkbenchKey(card.spec) : null);
    const sameWorkbench = (wb: NonNullable<Message["workbench"]>) => card.artifactId
      ? wb.artifactId === card.artifactId
      : key && wb.spec ? specWorkbenchKey(wb.spec) === key : wb === card;
    setMessages(prev => prev.map(msg => {
      const wb = msg.workbench;
      if (!wb || !sameWorkbench(wb)) return msg;
      return {
        ...msg,
        workbench: {
          ...wb,
          name: title,
          ...(wb.spec ? { spec: { ...wb.spec, title } } : {}),
          ...(wb.doc ? { doc: { ...wb.doc, name: title } } : {}),
        },
      };
    }));
    if (key) {
      updateNavWorkbench(key, { name: title });
      renameNavWorkbenchSpec(key, title);
    }
    if (card.artifactId) {
      artifactStore.updateMeta(card.artifactId, { title }).then(() => refreshRecentArtifacts()).catch(() => {});
    }
    if (card.artifactId && workbenchArtifactId === card.artifactId) {
      setWorkbenchDoc(prev => prev ? { ...prev, name: title } : prev);
      setWorkbenchSpec(prev => prev ? { ...prev, title } : prev);
    } else if (card.spec && workbenchSpec && specWorkbenchKey(card.spec) === specWorkbenchKey(workbenchSpec)) {
      setWorkbenchSpec({ ...workbenchSpec, title });
      setWorkbenchDoc(prev => prev ? { ...prev, name: title } : prev);
    }
  }, [setMessages, artifactStore, refreshRecentArtifacts, workbenchArtifactId, workbenchSpec]);

  // 回答下方工作台卡片的「更多 → 删除」：移除卡片、Artifact、导航与来源关联；
  // 若正是当前打开的工作台则同步收起面板。
  const deleteWorkbenchCard = useCallback(async (card: NonNullable<Message["workbench"]>) => {
    const key = card.artifactId ?? (card.spec ? specWorkbenchKey(card.spec) : null);
    if(!card.artifactId&&!getDemoMode()&&cloudConversationAccount()){toast.error("工作台尚未保存，请稍后再试");return;}
    if (card.artifactId) {
      try { await artifactStore.remove(card.artifactId); } catch { toast.error("工作台删除失败，请重试"); return; }
    }
    if (key) removeNavWorkbench(key);
    if (card.artifactId) {
      removeWorkbenchSource(card.artifactId);
      if (workbenchArtifactId === card.artifactId) {
        closeWorkbenchPanel({ instant: true });
        applyWorkbenchDoc(null);
      }
    } else if (card.spec && workbenchSpec && specWorkbenchKey(card.spec) === specWorkbenchKey(workbenchSpec)) {
      closeWorkbenchPanel({ instant: true });
      applyWorkbenchDoc(null);
    }
    // 删除后卡片留在原位，标题与副标题转成「已删除」状态（Figma 工作台卡片删除态）
    setMessages(prev => prev.map(msg => {
      const wb = msg.workbench;
      if (!wb) return msg;
      const same = card.artifactId
        ? wb.artifactId === card.artifactId
        : key && wb.spec ? specWorkbenchKey(wb.spec) === key : wb === card;
      if (!same) return msg;
      return { ...msg, workbench: { name: wb.name, date: wb.date, deleted: true } };
    }));
    refreshRecentArtifacts();
    toast(t("工作台已删除"));
  }, [setMessages, artifactStore, removeNavWorkbench, removeWorkbenchSource, workbenchArtifactId, workbenchSpec, closeWorkbenchPanel, applyWorkbenchDoc, refreshRecentArtifacts, t]);

  // 保存草稿：追加一版（历史不动），标题变了再同步元数据；调用方拿到 Promise 才知道成功与否。
  const saveArtifact = useCallback(async (doc: WorkbenchDoc) => {
    if (!workbenchArtifactId) return;
    const saved = await saveDocToArtifact(artifactStore, workbenchArtifactId, doc, { label: "手动编辑" });
    const titled = doc.name && doc.name !== saved.title
      ? await artifactStore.updateMeta(workbenchArtifactId, { title: doc.name })
      : saved;
    setWorkbenchDoc(doc);
    setWorkbenchOps(opsOf(titled));
    setWorkbenchVersion(titled.currentVersion);
    refreshRecentArtifacts();
  }, [workbenchArtifactId, refreshRecentArtifacts]);
  useEffect(() => {
    if (workbenchPanelOpen) {
      setWorkbenchMounted(true);
      return;
    }
    const timer = window.setTimeout(() => setWorkbenchMounted(false), 380);
    return () => window.clearTimeout(timer);
  }, [workbenchPanelOpen]);
  // 对话区宽度占比（默认 1/4）：拖拽手柄调整，记住到 localStorage，两侧各保 320px 下限
  const [workbenchRatio, setWorkbenchRatioState] = useState(readWorkbenchRatio);
  const workbenchRatioRef = useRef(workbenchRatio);
  const setWorkbenchRatio = useCallback((next: number) => {
    workbenchRatioRef.current = next;
    setWorkbenchRatioState(next);
    saveWorkbenchRatio(next);
  }, []);

  return {
    workbenchPanelOpen, workbenchFsPhase, setWorkbenchFsPhase, applyWorkbenchDoc,
    closeWorkbenchPanel, refreshRecentArtifacts, handleSelectHistoryRef, setWorkbenchRatio,
    workbenchRatioRef, setWorkbenchPanelOpen, workbenchPresentationRef, setWorkbenchCardSeed, setWorkbenchFailedRun,
    setWorkbenchPreview, confirmedWorkbenchRef, showConfirmedWorkbenchCard, openConfirmedWorkbenchPanel, applyWorkbenchSpec, workbenchArtifactId, setWorkbenchDoc,
    setWorkbenchSpec, recentArtifacts, workbenchPreview, workbenchFailedRun, workbenchCardSeed,
    workbenchDoc, workbenchSpec, openNavWorkbench, workbenchRatio, workbenchResizing,
    workbenchInstantClose, workbenchFullscreen, renameWorkbenchCard, deleteWorkbenchCard,
    openArtifactById, setWorkbenchResizing, workbenchPanelRef, workbenchFsEntry,
    workbenchFsFrom, workbenchMounted, workbenchOps, workbenchVersion, toggleWorkbenchFullscreen,
    renameArtifact, saveArtifact, deleteArtifact,
  };
}

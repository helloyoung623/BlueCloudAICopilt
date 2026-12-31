import { deleteDemoArtifact, isDemoArtifactDeleted } from "./preview/demo-file-bytes";
import { demoFileByArtifactId, DEMO_MANAGED_RUN_FILES } from "./preview/demo-files";
import { formatFileSize as formatDemoFileSize } from "./components/file-size";
import { openDemoConnectorAuthorization } from "./chat/demo-connector-authorization";
import { cancelIntentConfirmation } from "./chat/intent-lifecycle";
import { transitionDemoConnector, advanceDemoConnector, CONNECTOR_DEMO_STEPS } from "./chat/connector-request";
import { getAttachmentIconName } from "./components/attachment-file-icon";
import { PreviewProvider, type PreviewRequest } from "./preview/provider";
import { removeContextMessage } from "./chat/turn-context.mjs";
import { deleteCloudReport,isCloudReportDeleted,readCloudReportBlob,renameCloudReport,canReferenceTaskArtifact,canDeleteTaskArtifact,readTaskArtifactReference,deleteLocalReport } from "./chat/report-file";
import { localReportCatalog, localReportRecord, isLocalReportDeleted, registerLocalReport, subscribeLocalReports } from "./chat/local-report-catalog";
import { getFileContent } from "./projects/file-content-store";
import type { TaskArtifact } from "./components/task-artifacts";
import { AccountArtifactStore } from "./workbench/cloud-artifact-store";
import { cloudWorkbenchReferences, cloudWorkbenchReferenceKey } from "./workbench/cloud-library-references";
import { saveCloudProjectsNow } from "./projects/cloud-projects";
import { notifyAutomationChange, currentCloudSession as currentAutomationSession } from "./automation/cloud-automation";
import { automationDeletion, recordAutomationDeletion } from "./chat/send-operation";
import { useChatSend } from "./chat/use-chat-send";
import { loadModeSnapshot, type ModeSnapshot } from "./mode-snapshot";
import { useAppPersistence } from "./use-app-persistence";
import { PPT_FOLLOW_UPS, PPT_ARTIFACT_NAME } from "./chat/demo-responses";
import { useWorkbench } from "./workbench/use-workbench";
import { useChatDrafts } from "./chat/use-chat-drafts";
import { FileDropOverlay } from "./components/file-drop-overlay";
import { sidebarEdgeScrollDelta } from "./sidebar/sidebar-row-drag";
import { useApprovalVerification } from "./chat/use-approval-verification";
import { useApprovalDecisions } from "./chat/use-approval-decisions";
import { useProjectPersistence } from "./projects/use-project-persistence";
import { useProjectImports } from "./projects/use-project-imports";
import { useState, useReducer, useRef, useEffect, useLayoutEffect, useCallback, useMemo, useSyncExternalStore, lazy, Suspense } from "react";
import type { CSSProperties } from "react";
import { HomeBackground } from "./components/home-background";
import { type QuotePayload } from "./components/result-cards";
import type { LocatedTaskArtifact } from "./components/task-artifacts";
import { Sheet } from "./components/ui/sheet";
import { useIsMobile } from "./components/ui/use-mobile";
import { WorkbenchPanel } from "./components/workbench-panel";
import { usePaneFoldMotion } from "./components/pane-drag-fold";
import { WorkbenchResizeHandle, WORKBENCH_MIN_WIDTH, WORKBENCH_SPLIT_MIN_WIDTH } from "./components/workbench-resize-handle";
import { useMediaQuery } from "./components/use-media-query";
import { useLocale } from "./i18n";
import { ensureDemoModelResult } from "./model-store";
import { MAX_ATTACHMENTS, getAttachmentExtension, getAttachmentIcon, getAttachmentValidationError, makeVirtualFile } from "./components/attachment-tray";
import type { ChatAttachment } from "./components/attachment-tray";
import { bindAttachment } from "./chat/materials";
import { resolveProjectFiles } from "./components/project-files";
import { toast } from "./toast";
import { Toaster } from "./components/ui/sonner";

// 自动化的常量/工具/类型直连子模块；组件走 lazy，避免聚合出口把整模块拖进首屏。
import { INITIAL_TASKS as INITIAL_AUTOMATION_TASKS } from "./components/automation/constants";
import { describeSchedule, makeRunRecord } from "./components/automation/utils";
import type { AutomationTask, AutomationCardStatus, RunRecord } from "./components/automation/types";
import type { AgentRound, HistoryItem, Message } from "./chat/types";
import { formatIntentAnswers } from "./chat/intent-confirmation";
import {
  canRetryUserMessage, derivePendingApprovalTaskIds, deriveRunningTaskIds,
  findLastIndex, getAnswerDoneKey, sameIdSet, sameSidebarTasks, toInstantMessages,
  toSidebarTasks,
} from "./chat/conversation-state";
import { restoreLocalDeletionProcesses } from "./chat/browser-deletion";
import { ConversationDomainProvider, useLatestHandlers, useStableValue } from "./chat/conversation-context";
import type { ConversationActions } from "./chat/conversation-context";
import { ChatDomainProvider } from "./chat/chat-domain";
import { useConversationStore } from "./chat/use-conversation-store";
import { clearConversationCaches } from "./chat/run-caches";
import { createDeferredTimers } from "./chat/deferred-timers";
import { conversationActivity, finalizeBodyOnlyMessages, finalizeInterruptedMessages, isGenerating } from "./chat/generation-state";
import { useGenerationRuns } from "./chat/use-generation-runs";
import { resolveRunRecordTarget } from "./chat/run-locate-target";
import type { PptPageCount, PptStage, PptRequirementSelection, OutlinePage } from "./ppt/types";
import { pendingPptRequirement, completePptRequirement } from "./ppt/requirement-intent";
import { mockOutlinePages } from "./ppt/mock-outline";
import { buildAutomationLaunch, type AutomationLaunchInput } from "./automation/launch";
import { repairLegacyAutomationTargets } from "./automation/target-cleanup";
import { parseFileSize } from "./projects/project-files";
import { requestInputFocus, requestProjectInputReveal } from "./chat/input-focus";
import { buildInputTokenPrefill, requestInputPrefill } from "./chat/input-prefill";
import type { InputTokenStyle } from "./chat/input-tokens";
import { dropScopeSlots, inputDraftScopeKey, ROOT_NEW_TASK_SCOPE, type InputDraftScope } from "./chat/input-drafts";
import { buildCreateAssistantPrefill, type CreateAssistantKind } from "./extensions/create-assistant";
import { ChatView } from "./chat/ChatView";
import type { ProjectItem } from "./projects/types";
import { ProjectConfigurationToggle, CreateProjectDialog, TransferConfirmDialog } from "./projects/ProjectViews";
import { ProjectArchivePage, ProjectHeaderMenuHost, ProjectHomePage, ProjectListPage } from "./projects/ProjectPages";
import { SidebarHost } from "./sidebar/SidebarHost";
import { readStoredSidebarWidth, storeSidebarWidth } from "./sidebar/sidebar-width";
import { DeleteChatTaskDialog, DeleteProjectDialog, SearchDialog } from "./dialogs/AppDialogs";
import type { SuggestMode } from "./home/suggestion-catalog";
import { initialRotation, nextTask } from "./home/suggestion-selection";
import { HomeView } from "./home/HomeView";
import { ChatHeader, TaskHeaderMenu, TaskHeaderArtifacts } from "./chat/ChatHeader";
import { appViewReducer, getViewFlags } from "./view-state";
import { DEFAULT_EXTENSIONS_TAB, type ExtensionsTab } from "./extensions/tabs";

import { LocalArtifactStore } from "./workbench/artifact";
import { readArtifactDoc, migrateLegacyCard } from "./workbench/artifact-bridge";
import { seedDemoWorkbenches } from "./workbench/demo-seed";
import {
  findWorkbenchMessageIndex, getWorkbenchSource, removeWorkbenchSource,
  setWorkbenchSource, useWorkbenchSources, workbenchSourceLabel,
} from "./workbench/workbench-source";
import { triggerTextDownload, workbenchDocToMarkdown, workbenchDownloadFilename, workbenchSpecToJson } from "./workbench/export";
import { SIDEBAR_DEMO_PROJECTS, SIDEBAR_DEMO_TASKS, sidebarDemoNextId, wantsSidebarDemo } from "./sidebar/demo-seed";
import { useDemoMode } from "./demo-mode";
import { getDemoMode, modeScopedStorage, modeStorage } from "./mode-data.ts";
import { formatDateTime } from "./chat/message-time";
import { demoSentText } from "./automation/demo-source.ts";
import { cloudConversationAccount,currentCloudSession } from "./chat/cloud-conversations";
import { loadCloudReportCatalog, markCloudReportCatalogDeleted, markCloudReportCatalogRenamed, useCloudReportCatalog } from "./chat/cloud-report-catalog";
import { useReportJobs } from "./chat/ReportJobsPanel";
import { projectReportMessages } from "./chat/report-message-projection";
import { listReportJobs } from "./chat/report-jobs";
import { formatFileSize } from "./components/attachment-tray";
import { formatByExtension } from "./projects/file-filtering";
import type { LibraryFile } from "./components/library-example-files";
import { loadSourceLinks, resolveLibraryFileLocation, libraryLocateFailureText, sourceLinkErrorText } from "./components/library-locate";
import { flashLocatedFileCard, flashLocatedRunMessage } from "./components/locate-animation";
import { lockLocateScroll, releaseLocateScroll } from "./components/locate-scroll-lock";
import {
  clampWorkbenchName, removeNavWorkbench, renameNavWorkbenchSpec, specWorkbenchKey,
  updateNavWorkbench, useNavWorkbenchIcons,
} from "./workbench/navigation-store";

// ── 按需加载的页面/弹层 ──────────────────────────────────────────────────────
// 这些模块只在用户点开对应入口后才渲染；拆成独立 chunk，首屏不再下载其代码。
// fallback 用 null：它们出现时容器已就位，不额外占空间、不会让布局跳动。
const FilePreview = lazy(() => import("./preview/preview"));
const AutomationView = lazy(() => import("./components/automation/automation-list").then(m => ({ default: m.AutomationView })));
const AutomationDetailPanel = lazy(() => import("./components/automation/automation-detail-panel").then(m => ({ default: m.AutomationDetailPanel })));
const DeleteTaskDialog = lazy(() => import("./components/automation/delete-task-dialog").then(m => ({ default: m.DeleteTaskDialog })));
const ExtensionsView = lazy(() => import("./extensions/ExtensionsView").then(m => ({ default: m.ExtensionsView })));
const LibraryView = lazy(() => import("./components/library-view").then(m => ({ default: m.LibraryView })));
const PptPanel = lazy(() => import("./components/ppt-panel").then(m => ({ default: m.PptPanel })));
const RequirementPanel = lazy(() => import("./ppt/flow-panels").then(m => ({ default: m.RequirementPanel })));
const ImportTaskPanel = lazy(() => import("./components/import-task-panel").then(m => ({ default: m.ImportTaskPanel })));

// 本地原型用的 ArtifactStore 单例；将来换服务端实现只改这一处。
const artifactStore = new AccountArtifactStore(new LocalArtifactStore(modeScopedStorage("bluecloud.artifacts.v1")));

// 未选中会话时消息区展示的空数组；保持引用稳定，避免无关更新触发 ChatView 重渲染。
const EMPTY_MESSAGES: Message[] = [];

export default function App() {
  const { t } = useLocale();
  const connectorWindows = useRef(new Map<string, () => void>());
  // 登录页跳转过来时带一个一次性标记：等 Toaster 挂载后弹「登录成功」
  useEffect(() => {
    let flag: string | null = null;
    try {
      flag = window.sessionStorage.getItem("wb:login-success");
      if (flag) window.sessionStorage.removeItem("wb:login-success");
    } catch {
      flag = null;
    }
    if (!flag) return;
    const timer = window.setTimeout(() => toast.success(t("登录成功")), 280);
    return () => window.clearTimeout(timer);
  }, [t]);

  const isMobile = useIsMobile(800);
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  // 会话域单一真相：当前草稿、历史会话、活动会话、未读都在一个 reducer 里。
  // 活动会话消息直接从 conversations 查出，不再用 effect 在两份消息之间同步。
  // 桥接只有一个实现（useConversationStore）：dispatch 只进同步 store，React 只采纳
  // store 推来的整份快照，不会再跑一次带副作用的 updater。
  const { state: conversationState, store: conversationStore, dispatch: dispatchConversation } = useConversationStore();
  const history = conversationState.conversations;
  const activeHistoryId = conversationState.activeId;
  const messages = activeHistoryId === null
    ? conversationState.draft
    : (history.find(item => item.id === activeHistoryId)?.messages ?? EMPTY_MESSAGES);
  // 当前是不是「会话视图」：选中了某个会话，或草稿里已经有消息。
  // 不能拿「消息条数」当判据：自动化落点会话等空会话一条消息都没有，
  // 用条数判断会让「点击任务」落到首页（data-home-view）——
  // 顶栏显示任务名，正文却是「新任务」页。
  const showConversationView = activeHistoryId !== null || messages.length > 0;
  const unreadTaskIds = conversationState.unread;
  const shownRecommendationKeys = conversationState.shownRecommendations;
  const activeHistoryIdRef = useRef<number | null>(null);
  activeHistoryIdRef.current = activeHistoryId;
  // 延迟发送（自动化立即执行、失败重试）只查同步 store：
  // 新建会话已 dispatch 但 React 还没提交时，这里也已经能看到；删除同理立即不可见。
  const deferredTimers = useRef(createDeferredTimers(
    (callback, delay) => window.setTimeout(callback, delay),
    handle => window.clearTimeout(handle),
  ));
  useEffect(() => () => deferredTimers.current.dispose(), []);
  // 同一个事件里切换/新建会话后紧接着写消息：ref 先同步，消息才会落到新会话。
  // 下面几个写入口都依赖 dispatchConversation（本身引用恒定）；写明依赖而不是空数组，
  // 免得以后 dispatchConversation 一旦换实现就变成抓旧闭包。
  const setActiveHistoryId = useCallback((id: number | null) => {
    activeHistoryIdRef.current = id;
    dispatchConversation({ type: "select", id });
  }, [dispatchConversation]);
  const setHistory = useCallback((updater: HistoryItem[] | ((current: HistoryItem[]) => HistoryItem[])) => {
    dispatchConversation({ type: "updateConversations", updater });
  }, [dispatchConversation]);
  const setMessages = useCallback((updater: Message[] | ((current: Message[]) => Message[])) => {
    dispatchConversation({ type: "updateMessages", id: activeHistoryIdRef.current, updater });
  }, [dispatchConversation]);
  // 离开会话页时清空的是「未建会话的草稿视图」，不是删掉历史会话里的消息。
  const clearDraft = useCallback(() => {
    dispatchConversation({ type: "updateMessages", id: null, updater: () => [] });
  }, [dispatchConversation]);
  const handleRecommendationsShown = useCallback((key: string) => {
    dispatchConversation({ type: "recommendationsShown", key });
  }, [dispatchConversation]);
  const [pptGeneration, setPptGeneration] = useState(false);
  // 构建工作台与 PPT 生成互斥：选中一个另一个自动关掉，切会话/发送后一起复位
  const [workbenchMode, setWorkbenchMode] = useState(false);
  const workbench = useWorkbench({
    artifactStore, activeHistoryId, conversationStore, activeHistoryIdRef, setMessages,
    t,
  });
  const {
    workbenchPanelOpen, workbenchFsPhase, setWorkbenchFsPhase, applyWorkbenchDoc,
    closeWorkbenchPanel, refreshRecentArtifacts, handleSelectHistoryRef, setWorkbenchRatio,
    setWorkbenchPanelOpen, applyWorkbenchSpec, workbenchArtifactId, setWorkbenchDoc,
    setWorkbenchSpec, recentArtifacts, workbenchPreview, workbenchFailedRun, workbenchCardSeed, showConfirmedWorkbenchCard, openConfirmedWorkbenchPanel,
    workbenchDoc, workbenchSpec, openNavWorkbench, workbenchRatio, workbenchResizing,
    workbenchInstantClose, workbenchFullscreen, renameWorkbenchCard, deleteWorkbenchCard,
    openArtifactById, setWorkbenchResizing, workbenchPanelRef, workbenchFsEntry,
    workbenchFsFrom, workbenchMounted, workbenchOps, workbenchVersion, toggleWorkbenchFullscreen,
    renameArtifact, saveArtifact, deleteArtifact,
  } = workbench;
  const [workbenchDragFolded, setWorkbenchDragFolded] = useState(false);
  const workbenchFoldMotion = usePaneFoldMotion(360);
  const handleWorkbenchFold = useCallback((folded: boolean) => {
    workbenchFoldMotion.start();
    setWorkbenchDragFolded(folded);
  }, [workbenchFoldMotion.start]);
  const [workbenchEditing, setWorkbenchEditing] = useState(false);
  // File previews borrow the existing right pane without overwriting the
  // workbench's saved split, current document or unsaved editor state.
  const [filePreview, setFilePreview] = useState<PreviewRequest | null>(null);
  const [fileRatio, setFileRatio] = useState(0.5);
  const [fileFsPhase, setFileFsPhase] = useState<"off" | "on" | "closing">("off");
  const [fileFsFrom, setFileFsFrom] = useState(0);
  const closeFilePreview = useCallback(() => { setFilePreview(null); setFileFsPhase("off"); }, []);
  const toggleFileFullscreen = useCallback(() => {
    if (fileFsPhase === "on") setFileFsPhase("closing");
    else { setFileFsFrom(workbenchPanelRef.current?.offsetWidth ?? 0); setFileFsPhase("on"); }
  }, [fileFsPhase, workbenchPanelRef]);
  const exitFileFullscreen = useCallback(() => setFileFsPhase(phase => phase === "on" ? "closing" : phase), []);
  useLayoutEffect(() => { if (!filePreview) setFileFsPhase("off"); }, [filePreview]);
  useEffect(() => {
    if (fileFsPhase !== "closing") return;
    const timer = window.setTimeout(() => setFileFsPhase(phase => phase === "closing" ? "off" : phase), 340);
    return () => window.clearTimeout(timer);
  }, [fileFsPhase]);
  const panelFsPhase = filePreview ? fileFsPhase : workbenchFsPhase;
  const panelFullscreen = panelFsPhase !== "off";
  useLayoutEffect(() => {
    if (workbenchPanelOpen) closeFilePreview();
  }, [workbenchPanelOpen, workbenchArtifactId, workbenchFullscreen, closeFilePreview]);
  const panelOpen = !!filePreview || workbenchPanelOpen;
  const panelVisible = panelOpen && !workbenchDragFolded;
  const noMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const skipPaneMotion = (workbenchResizing && !workbenchFoldMotion.active) || workbenchInstantClose || noMotion;
  const [pptPages, setPptPages] = useState<PptPageCount>("智能匹配");
  const [stage, setStage] = useState<PptStage>("idle");
  const pendingPpt = pendingPptRequirement(messages);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const sidebarFoldMotion = usePaneFoldMotion(200);
  // 拖动中禁用宽度过渡：拖动要实时跟手，只有展开/收起才走 200ms 动画
  const [sidebarDragging, setSidebarDragging] = useState(false);
  // 侧边栏宽度：桌面端可拖右边缘调整，记住上次拖到的宽度
  const [sidebarWidth, setSidebarWidth] = useState(() => readStoredSidebarWidth());
  // 工作台响应式：对话区与预览区各需 320px（合计 640）。
  // 侧边栏占位时放不下 → 自动收起侧边栏；收起后仍放不下 → 切到窄屏铺满页（Figma 11301:77566）。
  const workbenchNarrowViewport = useMediaQuery(`(width < ${WORKBENCH_SPLIT_MIN_WIDTH}px)`);
  const workbenchTightWithSidebar = useMediaQuery(`(width < ${sidebarWidth + WORKBENCH_SPLIT_MIN_WIDTH}px)`);
  const sidebarOccupiesSpace = !isMobile && sidebarOpen;
  const panelCompact = panelVisible && (sidebarOccupiesSpace ? workbenchTightWithSidebar : workbenchNarrowViewport);
  // 窄屏铺满态本身就是整页工作台，不再有全屏/退出全屏；进入该态时退出全屏相位
  const workbenchFullscreenActive = workbenchFsPhase === "on" && !panelCompact;
  useEffect(() => {
    if (panelCompact && workbenchFsPhase !== "off") setWorkbenchFsPhase("off");
    if (panelCompact && fileFsPhase !== "off") setFileFsPhase("off");
  }, [panelCompact, workbenchFsPhase, fileFsPhase]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [projectConfigurationOpen, setProjectConfigurationOpen] = useState(true);
  // 项目详情页宽度 < 800px 时进入紧凑布局：右侧「指令 / 成员」边栏收起，内容并入「配置」页签
  const [detailCompact, setDetailCompact] = useState(false);
  const detailContentRef = useRef<HTMLDivElement>(null);
  const chatPaneRef = useRef<HTMLDivElement>(null);
  const [activeView, dispatchView] = useReducer(appViewReducer, "chat");
  const activeViewRef = useRef(activeView);
  activeViewRef.current = activeView;
  const { projectListOpen, automationOpen, archiveOpen, extensionsOpen, libraryOpen } = getViewFlags(activeView);
  const libraryWorkbenchPreview = libraryOpen && workbenchPanelOpen;
  const sharedPreviewRatio = !!filePreview || libraryWorkbenchPreview;
  const splitRatio = sharedPreviewRatio ? fileRatio : workbenchRatio;
  const libraryWorkbenchPreviewSeq = useRef(0);
  const libraryWorkbenchEditingRef = useRef(workbenchEditing);
  libraryWorkbenchEditingRef.current = workbenchEditing;
  useLayoutEffect(() => { libraryWorkbenchPreviewSeq.current++; }, [activeView]);
  const onFilePreviewChange = useCallback((request: PreviewRequest | null) => {
    if (request && activeViewRef.current === "library") {
      if (libraryWorkbenchEditingRef.current) { toast.info("请先保存或取消工作台编辑"); return; }
      libraryWorkbenchPreviewSeq.current++;
      closeWorkbenchPanel({ instant: true });
    }
    setFilePreview(request);
  }, [closeWorkbenchPanel]);

  // 「技能·专家·连接器」模块当前页签：侧栏入口默认进「专家」，菜单「管理连接器」直接进「连接器」
  const [extensionsTab, setExtensionsTab] = useState<ExtensionsTab>(DEFAULT_EXTENSIONS_TAB);
  // 资料库首次打开后才加载并挂载；之后即使关闭也保持挂载（仅 hidden），保住筛选/滚动状态。
  const [libraryEverOpened, setLibraryEverOpened] = useState(false);
  useEffect(() => {
    if (libraryOpen) setLibraryEverOpened(true);
  }, [libraryOpen]);
  // 资料库「上传到项目 → 新建项目」唤起同一个创建项目弹窗
  const [libraryCreateProjectOpen, setLibraryCreateProjectOpen] = useState(false);
  // 删除项目统一先弹确认窗（侧栏「···」、项目列表、项目详情、归档页共用）
  const [deleteProjectId, setDeleteProjectId] = useState<number | null>(null);
  // 移交项目统一先弹确认窗（Figma 9244:31238）：由 App 层持有，避免弹窗随操作菜单一起卸载。
  // 侧栏「···」、项目卡片、项目详情、项目列表、归档页五个入口都先走这里，确定后才真正移交。
  const [transferConfirm, setTransferConfirm] = useState<{ projectId: number; member: string } | null>(null);
  const requestTransfer = (projectId: number, member: string) => setTransferConfirm({ projectId, member });
  // 删除任务（会话）统一确认弹窗（Figma 459:38570）
  const [deleteChatTaskId, setDeleteChatTaskId] = useState<number | null>(null);
  const [activeProjectId, setActiveProjectId] = useState<number | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null);
  const drafts = useChatDrafts({
    activeHistoryId, activeProjectId, selectedProjectId, setSelectedProjectId,
  });
  const {
    setInput, currentAttachments, writeAttachments, draftScopeRef, input, replaceAttachments,
    setInputDrafts, setInputTokenDrafts, forgetAttachmentDrafts, setDragActive,
    handleAddFiles, inputTokens, handleInputChange, attachments, handleRemoveAttachment,
    selectHomeProject, dragActive, answerQuotes, addAnswerQuote, removeAnswerQuote, replaceQuotes,
  } = drafts;
  // 自动化任务由 App 持有：点「创建」会进入新会话，自动化页会卸载，任务不能跟着丢
  const [automationTasks, setAutomationTasks] = useState<AutomationTask[]>(INITIAL_AUTOMATION_TASKS);

  // 任务状态一变，会话里的自动化卡片要跟着变（Figma 9908:45451）：
  // 任务被删 → 卡片留在原地转「已删除」（标题加删除线、不再可点）；暂停/结束同理回写。
  // 列表页、会话详情栏、创建流程三处都改任务，统一从 applyTasks 走，卡片状态就不会漏同步。
  const automationTasksRef = useRef<AutomationTask[]>(automationTasks);
  automationTasksRef.current = automationTasks;
  // 新建项目统一走这里并返回新 id：首页输入框与自动化表单的「新建项目」都要选中刚建的项目
  // 显式写空 files：演示模式下也不会回退到示例来源/产物；预置演示种子不带 files，仍走演示兜底。
  const createProject = (project: Omit<ProjectItem, "id">) => {
    const id = Date.now();
    setProjects(current => [...current, { ...project, id, files: project.files ?? { sources: [], artifacts: [] } }]);
    return id;
  };
  const applyTasks = (updater: AutomationTask[] | ((current: AutomationTask[]) => AutomationTask[])) => {
    const next = typeof updater === "function" ? updater(automationTasksRef.current) : updater;
    if (typeof updater === "function" && "deletedTaskId" in updater && typeof updater.deletedTaskId === "string") {
      const id = updater.deletedTaskId;
      setHistory(current => recordAutomationDeletion(current, id));
    }
    automationTasksRef.current = next;
    setAutomationTasks(next);
    // 卡片可能挂在当前会话（messages）里，也可能躺在其它历史会话（history[].messages）里
    const syncCards = (list: Message[]): Message[] => {
      if (!list.some(message => message.automation)) return list;
      let changed = false;
      const mapped = list.map(message => {
        const card = message.automation;
        if (!card) return message;
        const task = next.find(item => item.id === card.taskId);
        const status = (task ? task.status : "已删除") as AutomationCardStatus;
        if (card.status === status) return message;
        changed = true;
        return { ...message, automation: { ...card, status } };
      });
      return changed ? mapped : list;
    };
    // 活动会话的消息就在 conversations 里，下面的 setHistory 已经覆盖；
    // 只有「未建会话」的草稿才需要单独同步，避免同一份消息被写两次。
    if (activeHistoryIdRef.current === null) setMessages(syncCards);
    setHistory(current => (
      current.some(item => item.messages.some(message => message.automation))
        ? current.map(item => {
          const messages = syncCards(item.messages);
          return messages === item.messages ? item : { ...item, messages };
        })
        : current
    ));
  };
  // 会话里点自动化卡片 → 打开右侧详情栏（Figma 9787:71282 / 9925:54837）；
  // 宽度、拖拽与铺满断点走统一规则（use-detail-panel-width），与自动化任务页一致
  const [chatAutomationId, setChatAutomationId] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectItem[]>([]);

  const nextHistoryId = useRef(1);
  // 本地预览入口：?demo=sidebar 注入一份侧栏示例数据（置顶/项目/任务），
  // 打开即可试拖拽，不用手动建项目和发消息；ref 保证只灌一次，刷新后仍是同一份。
  const sidebarDemoInjected = useRef(false);
  useEffect(() => {
    if (sidebarDemoInjected.current || !wantsSidebarDemo()) return;
    sidebarDemoInjected.current = true;
    setProjects(SIDEBAR_DEMO_PROJECTS);
    setHistory(SIDEBAR_DEMO_TASKS);
    nextHistoryId.current = sidebarDemoNextId();
  }, [setHistory]);

  // 运行号、每个会话的生成状态、SSE 控制器和计时器统一由这个控制器按会话管理；
  // App 只把状态快照用于 UI，把事件映射成消息，不再直接持有这些 ref / setState。
  const { states: generationByConversation, controller: generationRuns } = useGenerationRuns();

  // ── 演示 / 真实模式的数据隔离与持久化 ─────────────────────────────────────
  // 开关只有 demo-mode.tsx 一套（useDemoMode）；这里负责把两套主数据（会话 / 项目 /
  // 自动化）按模式分区：切换时先同步保存旧模式、再读取目标模式（内存快照优先，
  // 其次 localStorage，演示模式首次进入注入种子并立即持久化）；随后掐断进行中的生成，
  // 避免迟到的回写落到错误模式。刷新后两套数据仍各自从对应命名空间恢复。
  const { isDemoMode } = useDemoMode();
  const projectsRef = useRef<ProjectItem[]>(projects);
  projectsRef.current = projects;

  const modeSnapshots = useRef<{ real: ModeSnapshot | null; demo: ModeSnapshot | null }>({ real: null, demo: null });
  const previousDemoMode = useRef<boolean | null>(null);
  // 每次模式切换自增：定位过程中若切模式，旧定位的滚动任务立即作废。
  const modeSwitchSeq = useRef(0);
  // 每次定位请求自增；旧请求即使还在等消息渲染，也不再滚动。
  const libraryLocateSeq = useRef(0);
  // 运行记录图钉的定位同样按请求计数：连点两条记录时只认最后一次。
  const runLocateSeq = useRef(0);
  // 运行记录图钉跨会话定位时，右侧详情栏仍是这条运行所属的任务，
  // 不能被「切会话自动收起详情栏」的通用逻辑关掉；这里记一次豁免。
  const keepChatAutomationOnNavRef = useRef(false);

  const {
    persistProjects, hydrateProjectFiles,
  } = useProjectPersistence({
    setProjects,
  });
  const {
    resetImports, removeImportTask, startFileImport, deleteProjectFile,
    importTasks, importCollapsed, setImportCollapsed, retryImportTask, retryFailedImports,
  } = useProjectImports({
    setProjects, modeSwitchSeq, projectsRef, persistProjects,
  });

  const { activate, saveBeforeSwitch, flush: persistLocalApproval, hasUnsaved } = useAppPersistence({
    demo: isDemoMode, conversations: history, projects, automationTasks, conversationStore, persistProjects,
  });

  // A scheduled worker writes both cloud snapshots while the browser may
  // remain open. Refresh only an idle unchanged view; never overwrite a
  // local draft, pending writes, another account, or an in-flight Agent.
  useEffect(() => {
    if (isDemoMode || !cloudConversationAccount()) return;
    let disposed = false, checking = false;
    const hasDetailDraft = () => Boolean(document.querySelector('[data-automation-dirty="true"]'));
    const announceConflict = () => toast.info("云端自动化执行记录有更新；请先保存当前编辑，再刷新查看。", { id: "automation-cloud-refresh" });
    const refresh = async () => {
      if (disposed || checking || document.visibilityState === "hidden") return;
      const tasksSession = currentAutomationSession(), chatsSession = currentCloudSession();
      if (!tasksSession || !chatsSession || tasksSession.owner !== chatsSession.owner) return;
      checking = true;
      try {
        const taskRevision = tasksSession.revisionNumber(), chatRevision = chatsSession.revisionNumber();
        if (await tasksSession.remoteRevision() === taskRevision) return;
        if (disposed) return;
        if (hasUnsaved() || hasDetailDraft() || generationByConversation.size || !tasksSession.canAdopt(taskRevision) || !chatsSession.canAdopt(chatRevision)) { announceConflict(); return; }
        const beforeChats = conversationStore.getState().conversations, beforeTasks = automationTasksRef.current, beforeProjects = projectsRef.current;
        const [nextTasks, nextChats] = await Promise.all([tasksSession.freshSnapshot(), chatsSession.freshSnapshot()]);
        // Snapshot pair must not straddle an automation commit.
        if (await tasksSession.remoteRevision() !== nextTasks.revision) return;
        if (disposed || getDemoMode() || currentAutomationSession() !== tasksSession || currentCloudSession() !== chatsSession) return;
        if (hasUnsaved() || hasDetailDraft() || generationByConversation.size || !tasksSession.canAdopt(taskRevision) || !chatsSession.canAdopt(chatRevision)
          || beforeChats !== conversationStore.getState().conversations || beforeTasks !== automationTasksRef.current || beforeProjects !== projectsRef.current) { announceConflict(); return; }
        tasksSession.adopt(nextTasks); chatsSession.adopt(nextChats);
        const updatedChats = chatsSession.initial(), updatedTasks = tasksSession.initial();
        setHistory(updatedChats);
        automationTasksRef.current = updatedTasks; setAutomationTasks(updatedTasks);
        const maxId = updatedChats.reduce((max, item) => Math.max(max,item.id),0);
        nextHistoryId.current = Math.max(nextHistoryId.current,maxId+1);
        activate(false,{conversations:conversationStore.getState().conversations,projects:projectsRef.current,automationTasks:updatedTasks});
      } catch { /* next focus/tick retries; existing cloud history stays intact */ }
      finally { checking = false; }
    };
    window.addEventListener("focus", refresh);
    const interval = window.setInterval(refresh, 60000);
    return () => { disposed = true; window.removeEventListener("focus", refresh); window.clearInterval(interval); };
  }, [isDemoMode, generationByConversation, hasUnsaved, conversationStore, setHistory, activate]);

  const applyModeSnapshot = useCallback((demo: boolean, snapshot: ModeSnapshot) => {
    // 旧版本选「新建一个任务」时额外建过一条「xxx（自动化）」空落点会话：进入界面之前去掉，
    // 落点指回创建任务的那条会话。放在这里是因为刷新加载和模式切换都会经过这一步。
    const { conversations, tasks } = repairLegacyAutomationTargets(snapshot.conversations, snapshot.automationTasks);
    setProjects(snapshot.projects);
    automationTasksRef.current = tasks;
    setAutomationTasks(tasks);
    dispatchConversation({ type: "replace", state: {
      conversations: conversations.map(item => {
        const messages = item.messages.some(message => message.localDeletionProcess || message.approval?.local)
          ? restoreLocalDeletionProcesses(item.messages) : item.messages;
        // 刷新和模式切换都会断开旧请求，不恢复已经不存在的流式连接。
        const body = messages.find(message => message.streaming);
        return { ...item, messages: body?.bodyDone
          ? finalizeBodyOnlyMessages(messages, { runId: body.runId })
          : finalizeInterruptedMessages(messages, { runId: body?.runId, interrupted: true }) };
      }),
      activeId: null,
      draft: [],
      unread: new Set<number>(),
      thinking: new Map<number, boolean>(),
      shownRecommendations: new Set<string>(),
    }});
    // 应用快照本身不是一次编辑，避免启动时写回空列表或覆盖其他标签页的新内容。
    activate(demo, { conversations: conversationStore.getState().conversations, projects: snapshot.projects, automationTasks: tasks });
    const maxId = conversations.reduce((max, item) => Math.max(max, item.id), 0);
    nextHistoryId.current = maxId > 0 ? maxId + 1 : 1;
  }, [activate, conversationStore, dispatchConversation]);

  useLayoutEffect(() => {
    const demo = isDemoMode;
    if (previousDemoMode.current === null) {
      // 首次挂载：只加载当前模式，不把空状态写进另一套。
      previousDemoMode.current = demo;
      const snapshot = loadModeSnapshot(demo);
      modeSnapshots.current[demo ? "demo" : "real"] = snapshot;
      applyModeSnapshot(demo, snapshot);
      hydrateProjectFiles(snapshot.projects, demo);
      return;
    }
    if (previousDemoMode.current === demo) return;
    const prev = previousDemoMode.current;
    previousDemoMode.current = demo;
    modeSwitchSeq.current += 1;

    // 1) 同步保存旧模式（读最新状态，覆盖防抖窗口里尚未落盘的那一次修改）。
    const currentSnapshot: ModeSnapshot = {
      conversations: conversationStore.getState().conversations,
      projects: projectsRef.current,
      automationTasks: automationTasksRef.current,
    };
    modeSnapshots.current[prev ? "demo" : "real"] = currentSnapshot;
    saveBeforeSwitch(prev, currentSnapshot);

    // 2) 读取目标模式：
    //  ・演示模式：不落盘，重新进入就从空内存重建种子，回到初始 mock（用户要求）；
    //    绝不复用 modeSnapshots.current.demo —— 那是上次演示会话的操作结果。
    //  ・真实模式：内存快照优先（保住本会话里还没落盘的文件/附件），否则回退持久化。
    const target = demo
      ? loadModeSnapshot(true)
      : (modeSnapshots.current.real ?? loadModeSnapshot(false));
    modeSnapshots.current[demo ? "demo" : "real"] = target;
    applyModeSnapshot(demo, target);
    hydrateProjectFiles(target.projects, demo);

    // 3) 掐断进行中的生成 / 延迟任务 / 文件导入，避免结果写进错误模式。
    generationRuns.dispose();
    deferredTimers.current.dispose();
    resetImports();
    applyWorkbenchDoc(null);
    closeWorkbenchPanel({ instant: true });
  }, [isDemoMode, saveBeforeSwitch, hydrateProjectFiles, applyModeSnapshot, conversationStore, generationRuns, applyWorkbenchDoc, closeWorkbenchPanel]);

  // 演示模式补两份 mock 工作台；真实模式回到自己那套（各自命名空间）。
  useEffect(() => {
    if (isDemoMode) {
      seedDemoWorkbenches(artifactStore).then(() => refreshRecentArtifacts()).catch(() => refreshRecentArtifacts());
    }
  }, [isDemoMode, refreshRecentArtifacts]);

  // 详情页基准取「左侧主内容区」宽度（不含右侧配置边栏）：
  // 主内容区 = 页面宽 − 左右内边距 32 − 与边栏的间距 16 − 边栏 320；
  // 主内容区 < 800px 时右侧边栏不再常驻，「指令 / 成员」并入「配置」页签。
  // 用固定基准（始终按边栏常驻计算）而非实测主列，避免收起边栏后宽度反增导致反复切换。
  useLayoutEffect(() => {
    const element = chatPaneRef.current;
    if (!element) return;
    const update = () => setDetailCompact(element.clientWidth - 368 < 800);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!isMobile) setMobileNavigationOpen(false);
  }, [isMobile]);

  // 记住侧边栏宽度：刷新 / 重开页面还是上次拖到的大小
  useEffect(() => {
    storeSidebarWidth(sidebarWidth);
  }, [sidebarWidth]);

  // 详情栏是「内容 320 + 详情 320」的双栏：再加 240 导航共需 880。
  // 窗口窄于 880 时先自动收起左侧导航（腾出 240，两栏都保住 320），而不是把两栏压窄
  // —— 自动化任务页的列表详情按这条走；
  // 工作台分栏同理：侧栏宽度 + 对话 320 + 预览 320 放不下时先收起侧栏，
  // 收起后仍不足 640 由 panelCompact 切成窄屏铺满页。
  // 窗口变宽或关掉详情栏 / 工作台时，把自己收起的那一次还原（用户手动收起的保持不动）。
  // 会话页里点开的自动化详情栏不参与这条：用户是从会话里的任务卡片点进来的，
  // 这时候左侧导航突然消失会让人以为切走了页面（导航留着，让内容区自己让位）。
  const sidebarOpenRef = useRef(sidebarOpen);
  sidebarOpenRef.current = sidebarOpen;
  const autoCollapsedNav = useRef(false);
  const handleSidebarFold = useCallback((folded: boolean) => {
    autoCollapsedNav.current = false;
    sidebarFoldMotion.start();
    setSidebarOpen(!folded);
  }, [sidebarFoldMotion.start]);
  useLayoutEffect(() => {
    if (isMobile) return;
    const workbenchNarrow = window.matchMedia(`(width < ${sidebarWidth + WORKBENCH_SPLIT_MIN_WIDTH}px)`);
    const automationNarrow = window.matchMedia("(max-width: 879px)");
    const sync = () => {
      const needsCollapse = (automationOpen && automationNarrow.matches)
        || (panelOpen && workbenchNarrow.matches);
      if (needsCollapse) {
        if (sidebarOpenRef.current) {
          autoCollapsedNav.current = true;
          setSidebarOpen(false);
        }
        return;
      }
      if (autoCollapsedNav.current) {
        autoCollapsedNav.current = false;
        setSidebarOpen(true);
      }
    };
    sync();
    const onChange = () => sync();
    workbenchNarrow.addEventListener("change", onChange);
    automationNarrow.addEventListener("change", onChange);
    return () => {
      workbenchNarrow.removeEventListener("change", onChange);
      automationNarrow.removeEventListener("change", onChange);
    };
  }, [isMobile, automationOpen, panelOpen, sidebarWidth]);


  // deleting the open conversation returns to the home view
  useEffect(() => {
    if (activeHistoryId !== null && !history.some(i => i.id === activeHistoryId)) {
      setActiveHistoryId(null);
      clearDraft();
      setStage("idle");
    }
  }, [history, activeHistoryId]);

  useEffect(() => {
    if (selectedProjectId !== null && !projects.some(project => project.id === selectedProjectId)) {
      setSelectedProjectId(null);
    }
  }, [projects, selectedProjectId]);

  // 切回或恢复已持久化的待确认会话；不把一个任务的弹层带到其它任务。
  useEffect(() => {
    if (activeHistoryId !== null && pendingPpt) setStage("requirement");
  }, [activeHistoryId]); // eslint-disable-line react-hooks/exhaustive-deps

  const activeTaskProjectId = history.find(item => item.id === activeHistoryId)?.projectId;
  useEffect(() => {
    if (activeHistoryId === null || !history.some(item => item.id === activeHistoryId)) return;
    setActiveProjectId(activeTaskProjectId ?? null);
  }, [activeHistoryId, activeTaskProjectId]); // eslint-disable-line react-hooks/exhaustive-deps

  // 后台会话的流式回调也按会话 id 直接写进它的消息列表：
  // 当前在看哪一个会话不影响写入目标，切走的任务照样继续推进。
  const applyToConversation = useCallback((conversationId: number, updater: (list: Message[]) => Message[]) => {
    dispatchConversation({ type: "updateMessages", id: conversationId, updater });
  }, []);

  const {
    retryApprovalVerification,
  } = useApprovalVerification({
    applyToConversation, conversationState,
  });

  const {
    handleSend, pendingAutomation, launchAutomation, pendingRunRecord, realToolMode, confirmedByRound,
  } = useChatSend({
    drafts, workbench, artifactStore, conversationStore, generationRuns, applyToConversation,
    setHistory, activeHistoryIdRef, nextHistoryId, setActiveHistoryId, activeProjectId,
    selectedProjectId, setSelectedProjectId, setActiveProjectId, projectsRef,
    modeSwitchSeq, persistLocalApproval, applyTasks, detailContentRef, workbenchMode,
    setWorkbenchMode, pptGeneration, pptPages, setPptGeneration, setStage,
  });

  const handleSelectHistory = (id: number) => {
    const item = history.find(i => i.id === id);
    if (!item) return;
    setMobileNavigationOpen(false);
    setStage(pendingPptRequirement(item.messages) ? "requirement" : "idle");
    dispatchView({ type: "chatKeepArchive" });
    // 输入框内容（文字 + 附件）跟着任务走：切到哪个任务就显示那个任务自己的草稿，
    // 离开的任务那份草稿留在原处，切回来还能接着写。
    // 切到的任务有没有工作台都不该继承上一个任务的预览区：页内跳转直接收起
    closeWorkbenchPanel({ instant: true });
    setActiveHistoryId(id);
    setActiveProjectId(item.projectId ?? null);
    setSelectedProjectId(null);
    // 从历史载入的消息打上 instant 标记：直接完整显示，不重播打字动画
    // 同时清掉 needsTypewriter，避免切回来又逐字打一遍
    // 按 id 在 reducer 里取当前消息再标记 instant；不能用切会话前拿到的 item.messages 快照，
    // 否则同一批里刚落地的后台流式内容会被旧快照盖掉。
    applyToConversation(id, toInstantMessages);
  };
  handleSelectHistoryRef.current = handleSelectHistory;

  // 执行过程把已展开的步骤数回写到消息上：切走再回来能续上，工具 loading 态不会丢
  const handleProcessProgress = (index: number, progress: { shown: number; batchStart: number }) => {
    setMessages(prev => prev.map((m, i) => (i === index ? { ...m, progress } : m)));
  };

  const handleSelectProject = (id: number) => {
    setMobileNavigationOpen(false);
    generationRuns.invalidateGlobal();
    clearDraft();
    // 输入框内容不跟着页面走：项目里的新任务有自己的草稿槽，切回来还在。
    setPptGeneration(false);
    setWorkbenchMode(false);
    closeWorkbenchPanel({ instant: true });
    setStage("idle");
    dispatchView({ type: "chatKeepArchive" });
    setActiveHistoryId(null);
    setActiveProjectId(id);
    setSelectedProjectId(null);
  };

  // 用户消息操作项回调（Figma 9369:50206）：编辑回填输入框、删除消息、失败重试重新发送
  const handleEditMessage = (index: number) => {
    const msg = messages[index];
    if (msg?.role === "user") { setInput(msg.text); replaceQuotes(msg.answerQuotes ?? []); }
  };
  const handleDeleteMessage = (index: number) => {
    const target = messages[index];
    setMessages(prev => removeContextMessage(prev, index));
    if (target?.role === "process" || target?.role === "result") {
      generationRuns.invalidateGlobal();
      // 删掉正在执行的步骤：作废该会话的后台流程，避免回调又把消息补回来
      if (activeHistoryId !== null) {
        const deletedRunId = generationRuns.runIdOf(activeHistoryId);
        generationRuns.invalidateRun(activeHistoryId);
        // 删的正是还在跑的那一步：把请求也断掉、生成状态清掉，
        // 否则发送按钮会一直停在「暂停生成」。
        if (target.role === "process" && target.thinking) {
          generationRuns.abort(activeHistoryId);
          generationRuns.clearState(activeHistoryId);
          // 这一轮不会再兑现的等待：卡片缓存与弹窗发起参数一并清掉。
          const deletedKey = deletedRunId !== undefined ? `${activeHistoryId}:${deletedRunId}` : undefined;
          if (deletedKey) {
            pendingAutomation.current.delete(deletedKey);
            launchAutomation.current.delete(deletedKey);
          }
        }
      }
    }
  };
  const handleRetryMessage = (index: number) => {
    // 只有最后一条用户提问、且处于失败态才允许重试：用户自己再发了对话后，旧消息不再提供重试。
    if (!canRetryUserMessage(messages, index)) return;
    const target = messages[index];
    // 目标会话在点击这一刻就定下来：写入与请求都用它，不再混用旧闭包和当前会话 ref。
    const targetId = conversationStore.getState().activeId;
    // 重试沿用原提问重新跑任务（去掉「模拟失败」前缀后作为真实提问），不追加一条新消息。
    const retryText = messages[index - 1]?.intentConfirmation?.status === "completed"
      ? target.text
      : target.text.replace(/模拟失败|模拟提示/g, "").trim() || "找出近一周的邮件";
    deferredTimers.current.schedule(() => {
      const snapshot = conversationStore.getState();
      if (targetId === null) {
        // 草稿重试：期间切到别的会话就放弃，不把草稿消息投到新会话；仍在草稿才照常重试。
        // 点击时不提前清失败标记，放弃后不会看起来像重试成功；标记留着并明确告知取消。
        if (snapshot.activeId !== null) {
          toast.info("已切换会话，重试已取消", { id: "retry-cancelled" });
          return;
        }
        sendRunRef.current(retryText, target.attachments, { retryFrom: index });
        return;
      }
      // 会话在这 0ms 内被删：reducer 本来也会丢弃迟到写入，这里连请求一起放弃，不复活会话。
      if (!snapshot.conversations.some(item => item.id === targetId)) {
        toast.info("会话已删除，重试已取消", { id: "retry-cancelled" });
        return;
      }
      sendRunRef.current(retryText, target.attachments, { retryFrom: index, conversationId: targetId });
    }, 0);
  };

  // 卡片「引用」：与「加号」上传的附件完全同款——真实文件类型图标 / 文件名 /「类型 · 大小」副标题 / 来源角标。
  // 已引用（origin 命中）不再重复添加，toast 提示「已引用」；移除附件后引用按钮自动复位。
  const handleQuoteAttachment = (payload: QuotePayload) => {
    if (currentAttachments().some(item => item.origin === payload.key)) {
      toast.info("已引用");
      return;
    }
    if (currentAttachments().length >= MAX_ATTACHMENTS) {
      toast.error(`最多上传 ${MAX_ATTACHMENTS} 个文件`);
      return;
    }
    const extension = getAttachmentExtension(payload.name);
    const icon = payload.icon ?? getAttachmentIcon(extension);
    const file = makeVirtualFile(payload.name, icon, payload.subtitle, payload.badge, payload.key);
    const attachment: ChatAttachment = {
      id: `quote-${payload.key}-${Date.now()}`,
      file,
      name: payload.name,
      size: 1,
      extension,
      image: false,
      status: "ready",
      icon,
      subtitle: payload.subtitle,
      badge: payload.badge,
      origin: payload.key,
    };
    writeAttachments(inputDraftScopeKey(draftScopeRef.current), current => [...current, attachment]);
  };

  // PPT 要求确认使用原会话里同一条意图确认记录，表单编辑与提交都读同步 store，防止切任务串写。
  const changePptRequirement = (patch: Partial<PptRequirementSelection>) => {
    const convId = activeHistoryIdRef.current;
    if (convId === null) return;
    const owner = pendingPptRequirement(conversationStore.getState().conversations.find(item => item.id === convId)?.messages ?? []);
    if (!owner?.intentConfirmation?.pptRequirement || owner.intentConfirmation.id !== pendingPpt?.intentConfirmation?.id) return;
    const id = owner.intentConfirmation.id;
    applyToConversation(convId, prev => prev.map(message => message.intentConfirmation?.id === id && message.intentConfirmation.status === "pending"
      ? { ...message, intentConfirmation: { ...message.intentConfirmation, pptRequirement: { ...message.intentConfirmation.pptRequirement!, ...patch } } }
      : message));
    persistLocalApproval();
  };

  const handleCancelRequirement = () => {
    const convId = activeHistoryIdRef.current;
    if (convId === null) return;
    const owner = pendingPptRequirement(conversationStore.getState().conversations.find(item => item.id === convId)?.messages ?? []);
    if (!owner?.intentConfirmation || owner.intentConfirmation.id !== pendingPpt?.intentConfirmation?.id) return;
    const id = owner.intentConfirmation.id;
    generationRuns.stop(convId);
    applyToConversation(convId, prev => prev.map(message => message.intentConfirmation?.id === id
      ? { ...message, intentConfirmation: { ...message.intentConfirmation, status: "cancelled" as const } }
      : message.waitingIntentId === id ? { ...message, waitingIntentId: undefined, stopped: true } : message));
    persistLocalApproval();
    setStage("idle");
  };

  const startPptGeneration = (convId: number, runId: number, outline: OutlinePage[]) => {
    if (!outline.length || !generationRuns.isCurrent(convId, runId)) return;
    const processStarted = Date.now();
    if (activeHistoryIdRef.current === convId) setStage("ppt_generating");
    applyToConversation(convId, prev => [...prev, { role: "process", text: "", thinking: true, variant: "ppt", runId }]);
    generationRuns.schedule(convId, runId, () => {
      // PPT 原有模拟演示流程仍不调用模型、不伪造真实文件。内部大纲为原 mock 内容，无人工确认。
      const artifact = { id: `${Date.now()}-pptx`, name: PPT_ARTIFACT_NAME, extension: "pptx" as const, size: "12.6M" };
      applyToConversation(convId, prev => {
        const next = [...prev];
        const idx = findLastIndex(next, m => m.role === "process" && m.thinking && m.runId === runId);
        if (idx !== -1) next[idx] = { ...next[idx], thinking: false, processDurationMs: Date.now() - processStarted };
        next.push({ role: "result", text: "", at: Date.now(), needsTypewriter: true, artifacts: [artifact], runId });
        return next;
      });
      generationRuns.clearState(convId, runId);
      generationRuns.schedule(convId, runId, () => { if (activeHistoryIdRef.current === convId) setStage("preview"); }, 400);
    }, 20000);
  };

  const handleRequirementConfirm = () => {
    const convId = activeHistoryIdRef.current;
    if (convId === null) return;
    const owner = pendingPptRequirement(conversationStore.getState().conversations.find(item => item.id === convId)?.messages ?? []);
    if (!owner?.intentConfirmation?.pptRequirement || typeof owner.runId !== "number" ||
        owner.intentConfirmation.id !== pendingPpt?.intentConfirmation?.id) return;
    const runId = owner.runId;
    const group = completePptRequirement(owner.intentConfirmation);
    const processStarted = Date.now();
    setStage("outline_generating");
    // 首次确认后恢复原 runId，而非另起一轮。确认记录归到原 Agent 过程，可按现有 Q/A 样式展开。
    generationRuns.resume(convId, runId);
    applyToConversation(convId, prev => [
      ...prev.map(message => message.intentConfirmation?.id === group.id
        ? { ...message, intentConfirmation: group }
        : message.waitingIntentId === group.id
          ? { ...message, waitingIntentId: undefined, answeredIntents: [...(message.answeredIntents ?? []), { intro: owner.text, group }] }
          : message),
      { role: "process", text: "", thinking: true, variant: "outline", runId },
    ]);
    persistLocalApproval();
    generationRuns.schedule(convId, runId, () => {
      // 保留内部大纲阶段与实际的 mock 大纲数据，直接沿用进入 PPT 生成，不再弹人工大纲确认。
      const outline = mockOutlinePages();
      applyToConversation(convId, prev => {
        const next = [...prev];
        const idx = findLastIndex(next, m => m.role === "process" && m.thinking && m.runId === runId);
        if (idx !== -1) next[idx] = { ...next[idx], thinking: false, processDurationMs: Date.now() - processStarted };
        next.push({ role: "ai", needsTypewriter: true, at: Date.now(), text: "需求已确认，大纲生成完成，正在生成PPT。", followUps: PPT_FOLLOW_UPS, runId, pptOutline: outline });
        return next;
      });
      generationRuns.schedule(convId, runId, () => startPptGeneration(convId, runId, outline), 400);
    }, 24000);
  };

  // 原结果卡的主动重新生成入口仍是新一轮，不强制重新做需求确认。
  const handleOutlineConfirm = () => {
    const convId = activeHistoryIdRef.current;
    if (convId === null) return;
    const source = conversationStore.getState().conversations.find(item => item.id === convId)?.messages ?? [];
    const outline = [...source].reverse().find(message => message.pptOutline)?.pptOutline ?? mockOutlinePages();
    const runId = generationRuns.nextRunId();
    generationRuns.begin(convId, runId);
    startPptGeneration(convId, runId, outline);
  };

  // 「暂停生成」：中断当前会话这一轮的请求。
  // 保留已经收到的正文和已经记下的执行步骤；没跑完的执行过程显示「已停止生成」，
  // 不显示「任务已完成」，也不当成请求故障（不弹失败提示、不把消息标成发送失败）。
  const handleStop = () => {
    const convId = activeHistoryIdRef.current;
    if (convId === null) return;
    const runId = generationRuns.stateOf(convId)?.runId;
    if(workbenchCardSeed?.confirmed && workbenchCardSeed.runId===runId) closeWorkbenchPanel();
    // 作废本会话的轮次并中断请求；状态留在 idle（发送按钮恢复），迟到的事件按 runId 丢弃。
    generationRuns.stop(convId);
    // 清理这一轮不会再兑现的等待：卡片缓存与弹窗发起参数。
    // 真的建出来的任务已经在列表里，卡片也挂回这条回答；没建出来的绝不伪造成功。
    const automationKey = runId !== undefined ? `${convId}:${runId}` : undefined;
    const card = automationKey ? pendingAutomation.current.get(automationKey) : undefined;
    if (automationKey) {
      pendingAutomation.current.delete(automationKey);
      launchAutomation.current.delete(automationKey);
    }
    // 保留已经收到的正文和已经记下的执行步骤；这一轮的执行过程显示「已停止生成」，
    // 不显示「任务已完成」，也不当成请求故障（不弹失败提示、不把消息标成发送失败）。
    applyToConversation(convId, prev => finalizeInterruptedMessages(prev, {
      runId,
      interrupted: true,
      automation: card,
    }));
    setStage("idle");
  };

  const suggestionScope = isDemoMode ? "demo" : `real:${cloudConversationAccount() ?? ""}`;
  const [rotation, setRotation] = useState(() => initialRotation(suggestionScope));
  if (rotation.scope !== suggestionScope) setRotation(initialRotation(suggestionScope));
  const markSuggestionsSeen = useCallback((mode: SuggestMode) => {
    setRotation(current => current.scope !== suggestionScope || current.seen[mode] ? current : {
      ...current, seen: { ...current.seen, [mode]: true },
    });
  }, [suggestionScope]);

  const handleNewChat = () => {
    setMobileNavigationOpen(false);
    generationRuns.invalidateGlobal();
    clearDraft();
    // 不清空输入框：新任务这一槽的草稿（文字 + 附件）留着，切到别的任务再回来还能接着写。
    setPptGeneration(false);
    closeWorkbenchPanel({ instant: true });
    setWorkbenchMode(false);
    setPptPages("智能匹配");
    setStage("idle");
    dispatchView({ type: "chat" });
    setActiveHistoryId(null);
    setActiveProjectId(null);
    setSelectedProjectId(null);
    // 新建任务后直接把光标放进输入框：延后一个宏任务，等「旧对话 → 新首页」
    // 的重渲染结束、新挂载的 ChatInput 订阅上焦点请求后再发（三处输入框统一生效）。
    setTimeout(requestInputFocus, 0);
  };
  // 打开资料库等内部导航也会重置输入区，只有明确新建任务才轮换。
  const startNewTask = () => {
    setRotation(nextTask);
    handleNewChat();
  };
  // 技能 / 专家页点「创建技能 / 创建专家」（Figma 11195:211056）：
  // 不弹表单，回到新任务首页，把提示词与「创建技能助手 / 创建专家助手」内联 token
  // 预填进输入框，由对话里的 AI 承接创建。
  const handleCreateWithAssistant = (kind: CreateAssistantKind) => {
    const prefill = buildCreateAssistantPrefill(kind, t);
    handleNewChat();
    // 预填写进「根目录新任务」这一槽：handleNewChat 已把落点切到根目录新任务，
    // 但 React 还没提交渲染，显式给槽位才不会写回上一个任务的草稿。
    setInput(prefill.value, ROOT_NEW_TASK_SCOPE);
    requestInputPrefill(prefill);
  };
  // 技能 / 专家页点「使用」或卡片「+」：回到新任务首页，把该技能 / 专家 token 直接添加进输入框。
  const handleUseExtension = (style: InputTokenStyle) => {
    const prefill = buildInputTokenPrefill(style);
    handleNewChat();
    // 同上：预填落到根目录新任务这一槽，不写回上一个任务。
    setInput(prefill.value, ROOT_NEW_TASK_SCOPE);
    requestInputPrefill(prefill);
  };
  // An in-flight library action belongs to its original view/account/mode;
  // leaving and returning to the view invalidates its delayed navigation.
  const libraryReportActionSeq = useRef(0);
  const libraryActionOwner = cloudConversationAccount();
  useLayoutEffect(() => () => { libraryReportActionSeq.current++; }, [activeView, isDemoMode, libraryActionOwner]);
  const readLibraryReport = async (file: Pick<LibraryFile,"cloudReport">) => {
    const owner = cloudConversationAccount();
    if (!file.cloudReport || !owner || getDemoMode()) return;
    const seq = ++libraryReportActionSeq.current;
    const mode = modeSwitchSeq.current;
    const blob = await readCloudReportBlob(file.cloudReport.artifact, owner);
    if (seq !== libraryReportActionSeq.current || mode !== modeSwitchSeq.current || getDemoMode() ||
        cloudConversationAccount() !== owner || activeViewRef.current !== "library") return;
    if (!blob) { toast.error("文件读取失败，请稍后重试"); return; }
    return {blob, owner};
  };
  const artifactQuoteEpoch = useRef(0);
  useLayoutEffect(() => () => { artifactQuoteEpoch.current++; }, [activeHistoryId, activeView, isDemoMode, libraryActionOwner]);
  const makeArtifactAttachment = (artifact: TaskArtifact, realFile: File, demo: boolean, owner: string | null): ChatAttachment => {
    const extension=getAttachmentExtension(realFile.name);
    const image=["png","jpg","jpeg","webp"].includes(extension);
    return { id: `artifact-reference-${crypto.randomUUID()}`, artifactRef:artifact.id,
      file:bindAttachment(realFile,demo,owner),name:realFile.name,size:realFile.size,extension,image,status:"ready",
      ...(image ? {previewUrl:URL.createObjectURL(realFile)} : {}) };
  };
  const handleQuoteTaskArtifact = async (artifact: TaskArtifact) => {
    if (!canReferenceTaskArtifact(artifact)) return;
    const view=activeViewRef.current;
    if(view!=="chat"&&view!=="library")return;
    const showDraft=()=>{if(view==="library")dispatchView({type:"chat"});setTimeout(requestInputFocus,0);};
    if(currentAttachments().some(item=>item.artifactRef===artifact.id)){toast.info(t("已引用"));showDraft();return;}
    if(currentAttachments().length>=MAX_ATTACHMENTS){toast.error(`最多上传 ${MAX_ATTACHMENTS} 个文件`);return;}
    const owner=cloudConversationAccount(),demo=getDemoMode(),mode=modeSwitchSeq.current,epoch=artifactQuoteEpoch.current;
    const key=inputDraftScopeKey(draftScopeRef.current);
    const current=()=>owner===cloudConversationAccount()&&demo===getDemoMode()&&mode===modeSwitchSeq.current&&epoch===artifactQuoteEpoch.current&&activeViewRef.current===view&&key===inputDraftScopeKey(draftScopeRef.current);
    const blob=await readTaskArtifactReference(artifact);
    if(!current())return;
    if(!blob||!canReferenceTaskArtifact(artifact)){toast.error(t("文件读取失败，请稍后重试"));return;}
    const file=new File([blob],artifact.name,{type:blob.type});
    if(getAttachmentValidationError(file)){toast.error(t("文件格式或大小不支持"));return;}
    if(currentAttachments().some(item=>item.artifactRef===artifact.id)){toast.info(t("已引用"));return;}
    if(currentAttachments().length>=MAX_ATTACHMENTS){toast.error(`最多上传 ${MAX_ATTACHMENTS} 个文件`);return;}
    writeAttachments(key,items=>[...items,makeArtifactAttachment(artifact,file,demo,owner)]);
    showDraft();
  };
  // Explicit deletion revokes unsent references in every draft slot of the
  // current account/mode; do not affect unrelated uploaded files or tasks.
  const dropDeletedArtifactReferences = (id:string) => {
    for(const [key,items] of Object.entries(drafts.attachmentSlotsRef.current)){
      if(!items.some(item=>item.artifactRef===id))continue;
      writeAttachments(key,current=>current.filter(item=>item.artifactRef!==id));
      items.filter(item=>item.artifactRef===id).forEach(item=>{if(item.previewUrl)URL.revokeObjectURL(item.previewUrl);});
    }
  };
  const handleAddLibraryFileToTask = async (file: { id: string; name: string; size: string; extension?: string; workbenchId?: string; cloudReport?: LibraryFile["cloudReport"]; demoFile?: TaskArtifact; localArtifact?: TaskArtifact }) => {
    if (file.cloudReport) {
      const result = await readLibraryReport(file);
      if (!result) return;
      const realFile = new File([result.blob], file.name, {type:result.blob.type});
      if (getAttachmentValidationError(realFile)) { toast.error("文件格式或大小不支持"); return; }
      const attachment = makeArtifactAttachment(file.cloudReport.artifact,realFile,false,result.owner);
      handleNewChat();
      replaceAttachments([attachment], ROOT_NEW_TASK_SCOPE);
      return;
    }
    const localArtifact=file.demoFile??file.localArtifact;
    if(localArtifact){
      const demo=getDemoMode(),epoch=modeSwitchSeq.current,seq=++libraryReportActionSeq.current;
      const blob=await readTaskArtifactReference(localArtifact);
      if(epoch!==modeSwitchSeq.current||seq!==libraryReportActionSeq.current||demo!==getDemoMode()||(!demo&&cloudConversationAccount())||activeViewRef.current!=="library")return;
      if(!blob||!canReferenceTaskArtifact(localArtifact)){toast.error(t("文件读取失败，请稍后重试"));return;}
      const realFile=new File([blob],file.name,{type:blob.type});
      if(getAttachmentValidationError(realFile)){toast.error(t("文件格式或大小不支持"));return;}
      const attachment=makeArtifactAttachment(localArtifact,realFile,demo,cloudConversationAccount());
      handleNewChat();
      replaceAttachments([attachment],ROOT_NEW_TASK_SCOPE);
      return;
    }
    // 工作台产物没有真实文件：按同名 JSON 附件添加进新任务（与普通文件走同一条链路）。
    if (file.workbenchId) {
      handleAddLibraryFileToTask({ id: file.id, name: `${file.name}.json`, size: "100KB", extension: "json" });
      return;
    }
    handleNewChat();
    const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
    const size = parseFileSize(file.size);
    const image = ["png", "jpg", "jpeg"].includes(extension);
    const fakeFile = new File([new Uint8Array(Math.min(size, 1024))], file.name, { type: image ? `image/${extension}` : "application/octet-stream" });
    Object.defineProperty(fakeFile, "size", { value: size });
    const attachment: ChatAttachment = {
      id: `library-${Date.now()}-${file.id}`,
      file: fakeFile,
      name: file.name,
      size,
      extension,
      image,
      status: "ready",
    };
    // 附件跟着新任务走：落到「根目录新任务」这一槽，不写回上一个任务。
    replaceAttachments([attachment], ROOT_NEW_TASK_SCOPE);
  };
  const handleOpenProjects = () => {
    setMobileNavigationOpen(false);
    generationRuns.invalidateGlobal();
    clearDraft();
    closeWorkbenchPanel({ instant: true });
    setPptGeneration(false);
    setWorkbenchMode(false);
    setStage("idle");
    dispatchView({ type: "open", view: "projects" });
    setActiveHistoryId(null);
    setActiveProjectId(null);
    setSelectedProjectId(null);
  };
  // 延迟发送复用真实发送流程：用 ref 拿最新一份 handleSend，目标会话再由 options.conversationId 显式指定。
  const sendRunRef = useRef<(text?: string, attachments?: ChatAttachment[], options?: { automationRun?: boolean; conversationId?: number; retryFrom?: number }) => void>(() => {});
  sendRunRef.current = handleSend;
  // 新建自动化任务弹窗点「创建」：不是直接往列表塞一条，而是发起一个新会话（任务），
  // 由 AI 承接并完成创建。排期条件转成自然语言写进 AI 的过程与回复里。
  // 新建自动化任务弹窗点「创建」：不再本地演一遍假流程，
  // 而是把弹窗里填好的条件写成一句话，发起一轮真实对话 —— 执行过程来自真实工具调用，
  // 回复由模型生成，任务由 create_automation 落库，图标由模型给关键词后到 icons.kubai.design 检索。
  // 弹窗里填的周期 / 时刻 / 任务名通过 launch.seed 一起带过去，模型漏字段也不会跑偏。
  const handleLaunchAutomationChat = (input: AutomationLaunchInput) => {
    const { attachments } = input;
    // 参数拼装已抽成纯函数，便于验证「用户填的值不被默认参数改写」。
    const launch = buildAutomationLaunch(input, describeSchedule);
    // 离开自动化页 → 新会话（handleSend 里强制开新会话，不落到上一个任务里）
    setMobileNavigationOpen(false);
    dispatchView({ type: "chat" });
    setSelectedProjectId(null);
    setActiveProjectId(null);
    closeWorkbenchPanel({ instant: true });
    setStage("idle");
    setPptGeneration(false);
    setWorkbenchMode(false);
    handleSend(launch.instruction, attachments ?? [], {
      conversationTitle: launch.conversationTitle,
      forceNewConversation: true,
      launch: { seed: launch.seed, meta: launch.meta },
    });
  };

  // 「立即执行」= 把任务内容当作一条消息发进落点会话，走真实的执行流程（发送 → 过程 → 回复），
  // 不是再生成一张任务卡片。落点由执行方式决定：
  //   勾选「每次执行都新建任务」→ 每次执行都新开一个对话，挂在任务指定的项目下；
  //   未勾选 → 写回「运行于」选的会话（创建时先新建的任务 / 指定已有任务），
  //            没指定时退回创建本任务的会话（sourceConversationId）；
  //   落点会话已被删除 → 当次也新开一个对话兜底。
  // 执行时会切到落点会话，直观看到任务真的跑了起来。
  // 搭配说明：点击当拍就要把状态写完（切会话、插记录、安排好 80ms 后那次发送），
  // 演示模式的凭证却必须真的请求一次服务端；把它挡在同步路径上，用户点了就像没反应，
  // 而且「点击 → 延迟发送」这条时序会被一次网络往返挤开。所以凭证校验放进延迟发送里：
  // 拿不到就把刚插的记录撤掉并说明原因，不留一条定位不到结果的假执行。
  const handleRunAutomationTask = (task: AutomationTask) => {
    const gotoConversation = (id: number) => {
      setMobileNavigationOpen(false);
      setStage("idle");
      dispatchView({ type: "chat" });
      setActiveProjectId(history.find(i => i.id === id)?.projectId ?? null);
      setSelectedProjectId(null);
      setActiveHistoryId(id);
    };
    const exists = (id: number | undefined) => id !== undefined && history.some(item => item.id === id);
    // 优先级：「运行于」明确指定的会话 > 创建本任务的会话；两者都不在就新开。
    const targetId = task.targetConversationId;
    const sourceId = task.sourceConversationId;
    const runInId = task.newSessionEachRun
      ? undefined
      : exists(targetId) ? targetId
        : exists(sourceId) ? sourceId
          : undefined;
    // 这次执行落在哪个对话的第几条消息：运行记录要记下来，图钉才能定位回去
    let runConversationId: number;
    let runMessageIndex: number;
    if (runInId !== undefined) {
      const convId = runInId;
      runConversationId = convId;
      const base = activeHistoryIdRef.current === convId ? messages : (history.find(i => i.id === convId)?.messages ?? []);
      // 发送后追加的那条用户消息的位置
      runMessageIndex = base.length;
      if (activeHistoryIdRef.current !== convId) {
        // 切到创建会话：已有消息按历史处理（instant 不重播动画），任务消息接着往下发
        gotoConversation(convId);
        applyToConversation(convId, toInstantMessages);
      }
      // 正在看的就是创建会话：什么都不用动，消息直接续在后面
    } else {
      // 新开一个对话：标题取任务名，任务内容将作为首条消息发出
      const id = nextHistoryId.current++;
      runConversationId = id;
      runMessageIndex = 0;
      setHistory(h => [{
        id,
        title: task.title.slice(0, 20),
        createdAt: Date.now(),
        messages: [],
        ...(task.projectId != null ? { projectId: task.projectId } : {}),
      }, ...h]);
      gotoConversation(id);
      setActiveProjectId(task.projectId ?? null);
      clearDraft();
    }
    const demoRun = getDemoMode();
    // 这次乐观写进记录列表的那一条：凭证拿不到时要按 id 精确撤回，
    // 不能靠「同会话同落点」反查（80ms 内连点两次会撞在同一落点上）。
    const runRecord = demoRun ? makeRunRecord(task.prompt, runConversationId, runMessageIndex) : undefined;
    if (runRecord) {
      pendingRunRecord.current.set(runConversationId, {
        taskId: task.id,
        messageIndex: runMessageIndex,
        recordId: runRecord.id,
      });
    }
    applyTasks(current => current.map(item => item.id === task.id
      ? {
        ...item,
        // 真实模式没有真实执行回执：不写「成功」记录，只更新任务状态。
        ...(runRecord ? { records: [runRecord, ...(item.records ?? [])] } : {}),
        // 触发过就锁定执行方式：复选框只读，落点也已经在这次执行里定下来了。
        // 不勾「每次执行都新建任务」的任务，把实际执行的会话写成「运行于」，
        // 详情栏就显示这条具体任务，而不是一直停在「新建一个任务」。
        triggered: true,
        ...(runInId !== undefined && item.targetConversationId === undefined && !item.newSessionEachRun
          ? { targetConversationId: runInId }
          : {}),
        status: item.schedule.cycle === "仅一次" ? "已结束" : item.status,
      }
      : item));
    if (runRecord) toast.success("任务已开始执行", { id: "automation-task-status" });
    // 这次没发出去：把乐观插入的记录撤回，别让它留在列表里冒充一次执行。
    const dropRunRecord = () => {
      if (!runRecord) return;
      pendingRunRecord.current.delete(runConversationId);
      applyTasks(current => current.map(item => (item.id !== task.id ? item : {
        ...item,
        records: (item.records ?? []).filter(record => record.id !== runRecord.id),
      })));
    };
    // 等状态切换落定后再走真实发送流程；不依赖固定延迟是否足够 React 提交：
    // 新建会话由同步 store 登记，提交慢也能识别；已删除则立即识别。
    // automationRun：跳过「创建自动化任务」意图识别（任务文案常含「创建」字样，不能又被拦去新建）；
    // 附件随任务一起发出去：任务「就」里挂的文件就是这次执行的输入。
    // 显式带上落点会话：窗口期内用户切到别的任务也不会改投当前会话；目标会话被删则
    // 按「删除正在生成的会话」既有行为放弃这次延迟发送，不新建、不复活；卸载时清掉定时器。
    deferredTimers.current.schedule(async () => {
      if (!conversationStore.getState().conversations.some(item => item.id === runConversationId)) {
        // 演示模式点击时提示过「任务已开始执行」：目标消失后必须更正，不能让用户以为跑过了。
        toast.error("目标会话已删除，任务未执行", { id: "automation-task-status" });
        return;
      }
      // 演示模式的凭证在这里核（见函数头注释）：拿不到就不发、并撤回那条记录，
      // 让「说了在执行」和「真的发出去了」始终一致。
      if (getDemoMode()) {
        const outcome = await ensureDemoModelResult();
        if (!("request" in outcome)) {
          dropRunRecord();
          toast.error(outcome.error || t("演示模式暂时不可用，请稍后重试"), { id: "automation-task-status" });
          return;
        }
      }
      sendRunRef.current(task.prompt, task.attachments ?? [], { automationRun: true, conversationId: runConversationId });
    }, 80);
  };

  // Show and act on exactly the same scoped, saved run evidence. No source
  // conversation fallback; a failed scheduler record can have a duration but
  // no stored execution message.
  const getRunRecordLocation = (task: AutomationTask, record: RunRecord, conversations: readonly HistoryItem[] = history) => {
    if (isDemoMode !== getDemoMode()) return null;
    const current = resolveRunRecordTarget(conversations, record, demoSentText(task));
    if (!current || isDemoMode) return current;
    const owner = cloudConversationAccount();
    const chats = currentCloudSession(), runs = currentAutomationSession();
    if (!owner || !chats || !runs || chats.owner !== owner || runs.owner !== owner) return null;
    const savedRecord = runs.confirmedRunRecord(task.id, record.id);
    const savedConversation = chats.confirmedConversation(current.conversation.id);
    if (!savedRecord || !savedConversation || savedRecord.conversationId !== record.conversationId
      || savedRecord.messageIndex !== record.messageIndex || savedRecord.status !== record.status || savedRecord.text !== record.text) return null;
    const saved = resolveRunRecordTarget([savedConversation], savedRecord, demoSentText(task));
    if (!saved || saved.resultIndex !== current.resultIndex || saved.expected.text !== current.expected.text
      || saved.expected.plainText !== current.expected.plainText || saved.expected.html !== current.expected.html) return null;
    return current;
  };
  const canLocateRunRecord = (task: AutomationTask, record: RunRecord) => Boolean(getRunRecordLocation(task, record));
  const handleLocateRunRecord = (task: AutomationTask, record: RunRecord) => {
    const location = getRunRecordLocation(task, record, conversationStore.getState().conversations);
    if (!location) return; // A stale click cannot navigate to a different or deleted result.
    const { conversation: target, resultIndex, expected } = location;
    // 定位期间先上锁：聊天视图切会话时会「钉住当前一轮」，本轮回答超过一屏还会贴底跟随，
    // 它不知道这次滚动来自定位，会把视图拉回最后一轮提问（表现为「跳过去了，但没停在目标消息上」）。
    // 资料库 / 产物面板的定位走的也是这套锁。
    lockLocateScroll();
    setMobileNavigationOpen(false);
    setStage("idle");
    dispatchView({ type: "chat" });
    // 这条运行正是右侧详情栏在看的任务：定位后保留面板，别收起。
    // 目标落在别的会话时会触发 activeHistoryId 的通用收起 effect，用 ref 豁免这一次。
    const keepPanel = task.id === chatAutomationId;
    if (!keepPanel) setChatAutomationId(null);
    if (keepPanel && target.id !== activeHistoryId) keepChatAutomationOnNavRef.current = true;
    setSelectedProjectId(null);
    setActiveProjectId(target.projectId ?? null);
    setActiveHistoryId(target.id);

    const token = ++runLocateSeq.current;
    const modeAtLocate = modeSwitchSeq.current;
    const ownerAtLocate = isDemoMode ? null : cloudConversationAccount();
    applyToConversation(target.id, toInstantMessages);

    const stillCurrent = () => token === runLocateSeq.current
      && getDemoMode() === isDemoMode
      && (isDemoMode || cloudConversationAccount() === ownerAtLocate)
      && modeSwitchSeq.current === modeAtLocate
      && activeViewRef.current === "chat"
      && activeHistoryIdRef.current === target.id;

    // 先从完整会话确定目标，再只等待这一行挂载。切会话时 React
    // 可能还显示旧会话或部分渲染历史，不能拿它的唯一结果猜落点。
    const rowFor = () => {
      const scroller = document.querySelector<HTMLElement>("[data-chat-scroll]");
      if (!scroller || scroller.dataset.conversationId !== String(target.id)) return undefined;
      const current = getRunRecordLocation(task, record, conversationStore.getState().conversations);
      if (!current || current.resultIndex !== resultIndex || current.expected.text !== expected.text) return undefined;
      const row = scroller.querySelector<HTMLElement>(`[data-message-index="${resultIndex}"]`);
      return row?.querySelector(".ai-locate-body") ? row : undefined;
    };
    // 记下我们写进去的 scrollTop：中间只要有人滚动过（用户自己翻历史、或别的逻辑仍在抢），
    // 后续校正立刻停手，绝不和用户抢滚动条。
    let settledTop: number | null = null;
    const place = () => {
      if (!stillCurrent()) return false;
      const scroller = document.querySelector<HTMLElement>("[data-chat-scroll]");
      if (settledTop !== null && scroller && Math.abs(scroller.scrollTop - settledTop) > 4) return false;
      const row = rowFor();
      if (!row) return false;
      row.scrollIntoView({ behavior: "instant", block: "center" });
      if (scroller) settledTop = scroller.scrollTop;
      return true;
    };
    const deadline = performance.now() + 3000;
    const scrollWhenReady = () => {
      if (!stillCurrent()) { releaseLocateScroll(); return; }
      const row = rowFor();
      if (!row) {
        if (performance.now() < deadline) window.requestAnimationFrame(scrollWhenReady);
        else releaseLocateScroll(); // 目标行始终没渲染出来：别让定位锁残留到下一个场景
        return;
      }
      if (!place()) { releaseLocateScroll(); return; }
      // 运行记录图钉：AI 回答只亮「正文 + 产物」这一块（四周外扩 8px），操作项 / 延展问题不进高亮；
      // 落到用户消息时仍亮气泡本身。其它定位入口（时间轴 / 资料库）保持原样。
      flashLocatedRunMessage(row);
      // 字体 / 图标加载完还会二次布局，落位后在稳定期内持续校正。
      for (const delay of [80, 200, 400, 900, 1500]) {
        window.setTimeout(() => { place(); }, delay);
      }
    };
    window.requestAnimationFrame(scrollWhenReady);
  };

  // ── 资料库里的工作台行：重命名 / 删除 / 下载 / 定位（与普通文件行菜单保持一致，全部生效）──
  const renameWorkbenchFromLibrary = (file: LibraryFile, name: string) => {
    const id = file.workbenchId;
    const title = clampWorkbenchName(name.trim());
    if (!id || !title) return;
    artifactStore.updateMeta(id, { title }).then(artifact => {
      updateNavWorkbench(id, { name: artifact.title });
      renameNavWorkbenchSpec(id, artifact.title);
      if (workbenchArtifactId === id) {
        setWorkbenchDoc(prev => prev ? { ...prev, name: artifact.title } : prev);
        setWorkbenchSpec(prev => prev ? { ...prev, title: artifact.title } : prev);
      }
      // 回答下方的工作台卡片名字同步（可能不在当前会话里，遍历全部会话）
      setHistory(items => items.map(item => ({
        ...item,
        messages: item.messages.map(msg => msg.workbench?.artifactId === id
          ? { ...msg, workbench: { ...msg.workbench, name: artifact.title } }
          : msg),
      })));
      refreshRecentArtifacts();
    }).catch(() => toast.error("重命名失败，请稍后重试"));
  };
  const deleteWorkbenchFromLibrary = async (file: LibraryFile) => {
    const id = file.workbenchId;
    if (!id) return;
    try { await artifactStore.remove(id); } catch { toast.error("工作台删除失败，请稍后重试"); return; }
    removeNavWorkbench(id);
    removeWorkbenchSource(id);
    if (workbenchArtifactId === id) {
      closeWorkbenchPanel({ instant: true });
      applyWorkbenchDoc(null);
    }
    // 资料库里删掉工作台后，各会话里对应的卡片都转成「已删除」状态
    setHistory(items => items.map(item => ({
      ...item,
      messages: item.messages.map(msg => msg.workbench?.artifactId === id && !msg.workbench.deleted
        ? { ...msg, workbench: { name: msg.workbench.name, date: msg.workbench.date, deleted: true } }
        : msg),
    })));
    refreshRecentArtifacts();
    toast.success(t("删除成功"));
  };
  const downloadWorkbenchFromLibrary = async (file: LibraryFile) => {
    const id = file.workbenchId;
    if (!id) return;
    try {
      const result = await readArtifactDoc(artifactStore, id);
      if (!result) {
        toast.error("工作台不存在，无法下载");
        return;
      }
      const { artifact, doc, spec } = result;
      if (spec) {
        triggerTextDownload(workbenchDownloadFilename(artifact.title, "json"), workbenchSpecToJson(spec), "application/json");
      } else {
        triggerTextDownload(
          workbenchDownloadFilename(artifact.title, "md"),
          workbenchDocToMarkdown(doc ?? { name: artifact.title, modules: [] }),
          "text/markdown;charset=utf-8",
        );
      }
      toast.success(`已开始下载 ${artifact.title}`);
    } catch {
      toast.error("下载失败，请稍后重试");
    }
  };

  // 资料库文件「定位到消息位置」：按当前模式读关联，打开来源任务并滚到文件所在消息。
  // 关联读写失败、来源任务/消息被删都明确 toast，绝不跳到相邻消息或别的任务。
  const handleLocateLibraryFile = async (file: LibraryFile) => {
    // 工作台产物：关联表在 workbench-source，按「工作台标识」打开生成它的任务并定位到工作台卡片。
    if (file.workbenchId) {
      const key = file.workbenchId;
      const link = reportAccount ? recentArtifacts.find(artifact=>artifact.id===key)?.source : getWorkbenchSource(key);
      if (!link) {
        toast.error(libraryLocateFailureText("no-source"), { id: "library-locate" });
        return;
      }
      const target = history.find(item => item.id === link.conversationId);
      if (!target) {
        toast.error(libraryLocateFailureText("conversation-deleted"), { id: "library-locate" });
        return;
      }
      const messageIndex = findWorkbenchMessageIndex(target.messages, key);
      if (messageIndex < 0) {
        toast.error(libraryLocateFailureText("message-deleted"), { id: "library-locate" });
        return;
      }
      lockLocateScroll();
      setMobileNavigationOpen(false);
      setStage("idle");
      dispatchView({ type: "chat" });
      setChatAutomationId(null);
      setSelectedProjectId(null);
      setActiveProjectId(target.projectId ?? null);
      setActiveHistoryId(target.id);
      const token = ++libraryLocateSeq.current;
      const demoAtLocate = getDemoMode();
      const modeAtLocate = modeSwitchSeq.current;
      applyToConversation(target.id, toInstantMessages);
      const stillCurrent = () => token === libraryLocateSeq.current
        && getDemoMode() === demoAtLocate
        && modeSwitchSeq.current === modeAtLocate
        && activeViewRef.current === "chat"
        && activeHistoryIdRef.current === target.id;
      const deadline = performance.now() + 3000;
      const scrollWhenReady = () => {
        if (!stillCurrent()) { releaseLocateScroll(); return; }
        const scroller = document.querySelector<HTMLElement>("[data-chat-scroll]");
        const row = scroller?.querySelector<HTMLElement>(`[data-message-index="${messageIndex}"]`);
        if (!row) {
          if (performance.now() < deadline) window.requestAnimationFrame(scrollWhenReady);
          else releaseLocateScroll();
          return;
        }
        if (!stillCurrent()) { releaseLocateScroll(); return; }
        const card = row.querySelector<HTMLElement>("[data-workbench-card]") ?? row;
        let settledTop: number | null = null;
        const scrollToCard = () => {
          if (!stillCurrent()) return false;
          if (settledTop !== null && scroller && Math.abs(scroller.scrollTop - settledTop) > 4) return false;
          const latest = document.querySelector<HTMLElement>(`[data-message-index="${messageIndex}"] [data-workbench-card]`);
          if (!latest) return false;
          latest.scrollIntoView({ behavior: "instant", block: "center" });
          if (scroller) settledTop = scroller.scrollTop;
          return true;
        };
        scrollToCard();
        flashLocatedFileCard(card);
        for (const delay of [80, 200, 400, 900, 1500]) {
          window.setTimeout(() => { scrollToCard(); }, delay);
        }
      };
      window.requestAnimationFrame(scrollWhenReady);
      return;
    }
    const linkedLocal = file.localArtifact && history.find(item =>
      item.messages.some(m=>m.artifacts?.some(a=>a.id===file.localArtifact!.id)));
    if (file.localArtifact && !linkedLocal) { toast.error(libraryLocateFailureText("conversation-deleted"), {id:"library-locate"}); return; }
    const read = file.localArtifact && linkedLocal
      ? {ok:true as const,links:{[file.id]:{conversationId:linkedLocal.id,fileRef:file.localArtifact.id,messageIndex:linkedLocal.messages.findIndex(m=>m.artifacts?.some(a=>a.id===file.localArtifact!.id))}}}
      : file.cloudReport
      ? { ok: true as const, links: { [file.id]: { conversationId: file.cloudReport.conversationId, fileRef: file.cloudReport.artifact.id, messageIndex: 0 } } }
      : loadSourceLinks(getDemoMode(), modeStorage);
    if (!read.ok) {
      toast.error(sourceLinkErrorText(read.error), { id: "library-locate" });
      return;
    }
    const result = resolveLibraryFileLocation({
      fileId: file.id,
      links: read.links,
      conversations: history.map(item => ({ id: item.id, messages: item.messages })),
    });
    if (result.kind === "missing") {
      // Background reports are read directly from the job and private file
      // metadata, not written back to a possibly conflicting chat snapshot.
      // Locate their actual downloadable card, never an unrelated message.
      const cloud = file.cloudReport;
      const owner = cloudConversationAccount();
      if (cloud?.reportRequestKey && owner && history.some(item => item.id === cloud.conversationId &&
        item.messages.some(message=>message.role==="user"&&message.reportExportKey===cloud.reportRequestKey))) {
        const token = ++libraryLocateSeq.current;
        const mode = modeSwitchSeq.current;
        try {
          const { jobs } = await listReportJobs(owner, cloud.conversationId);
          if (token !== libraryLocateSeq.current || mode !== modeSwitchSeq.current || cloudConversationAccount() !== owner || activeViewRef.current !== "library") return;
          if (jobs.some(job => job.requestKey===cloud.reportRequestKey&&job.artifacts.some(artifact => artifact.id === cloud.artifact.id))) {
            lockLocateScroll();
            handleSelectHistory(cloud.conversationId);
            dispatchView({ type: "chat" });
            const deadline = performance.now() + 5000;
            const scrollWhenReady = () => {
              if (token !== libraryLocateSeq.current || mode !== modeSwitchSeq.current || cloudConversationAccount() !== owner
                || activeHistoryIdRef.current !== cloud.conversationId || activeViewRef.current !== "chat") { releaseLocateScroll(); return; }
              const card = document.querySelector<HTMLElement>(`[data-artifact-id="${CSS.escape(cloud.artifact.id)}"]`);
              if (!card && performance.now() < deadline) { requestAnimationFrame(scrollWhenReady); return; }
              if (card) { card.scrollIntoView({ block: "center", behavior: "instant" }); flashLocatedFileCard(card); }
              else releaseLocateScroll();
            };
            requestAnimationFrame(scrollWhenReady);
            return;
          }
        } catch { /* use the established missing-source feedback below */ }
      }
      toast.error(libraryLocateFailureText(result.reason), { id: "library-locate" });
      return;
    }
    const target = history.find(item => item.id === result.conversationId);
    if (!target) {
      toast.error(libraryLocateFailureText("conversation-deleted"), { id: "library-locate" });
      return;
    }
    // 从现在到定位落位期间，聊天视图不要再自己钉住当前轮 / 贴底跟随：
    // 否则它会把这次定位滚动拉回最后一轮提问或会话底部（用户看到「跳过去但不在文件上」）。
    lockLocateScroll();
    // 与 handleLocateRunRecord 一致的会话切换收敛：关移动导航、切 chat 视图、清草稿/输入。
    setMobileNavigationOpen(false);
    setStage("idle");
    dispatchView({ type: "chat" });
    setChatAutomationId(null);
    setSelectedProjectId(null);
    setActiveProjectId(target.projectId ?? null);
    setActiveHistoryId(target.id);
    // 整批打 instant，消息才一次挂载出来；但要等目标行真的渲染出来再滚，
    // 期间用户切会话 / 切模式 / 再次定位，旧请求立即作废，避免滚到错误的消息上。
    const token = ++libraryLocateSeq.current;
    const demoAtLocate = getDemoMode();
    const modeAtLocate = modeSwitchSeq.current;
    applyToConversation(target.id, toInstantMessages);

    const stillCurrent = () => token === libraryLocateSeq.current
      && getDemoMode() === demoAtLocate
      && modeSwitchSeq.current === modeAtLocate
      && activeViewRef.current === "chat"
      && activeHistoryIdRef.current === target.id;
    const deadline = performance.now() + 3000;
    const scrollWhenReady = () => {
      if (!stillCurrent()) { releaseLocateScroll(); return; }
      const scroller = document.querySelector<HTMLElement>("[data-chat-scroll]");
      const row = scroller?.querySelector<HTMLElement>(`[data-message-index="${result.messageIndex}"]`);
      if (!row) {
        if (performance.now() < deadline) window.requestAnimationFrame(scrollWhenReady);
        else releaseLocateScroll(); // 目标行始终没渲染出来：别让定位锁残留到下一个场景
        return; // 超时也静默退出，绝不跳到相邻消息
      }
      // 目标行刚出现时再校验一次：同一帧里用户可能已切换。
      if (!stillCurrent()) { releaseLocateScroll(); return; }
      // 高亮的是文件卡片本身（浅蓝 → 灰 → 浅蓝 → 灰，闪烁两次），
      // 不把整条消息背景刷成蓝色。锚点就是产物 id，能精确定位到那张卡片。
      const card = row.querySelector<HTMLElement>(`[data-artifact-id="${result.fileRef}"]`)
        ?? row.querySelector<HTMLElement>("[data-artifact-id]");
      if (!card) { releaseLocateScroll(); return; }
      // 记下我们写进去的位置：中间只要有人滚动过（用户自己翻历史、或别的逻辑仍在抢），
      // 后续校正立刻停手，绝不和用户抢滚动条。
      let settledTop: number | null = null;
      const scrollToCard = () => {
        if (!stillCurrent()) return false;
        if (settledTop !== null && scroller && Math.abs(scroller.scrollTop - settledTop) > 4) return false;
        const latest = document.querySelector<HTMLElement>(`[data-artifact-id="${result.fileRef}"]`);
        if (!latest) return false;
        latest.scrollIntoView({ behavior: "instant", block: "center" });
        if (scroller) settledTop = scroller.scrollTop;
        return true;
      };
      scrollToCard();
      flashLocatedFileCard(card);
      // ChatView 自己的锚点/贴底逻辑会在定位之后再次布局（字体、图标、补白），
      // 所以落位后在布局稳定期内持续校正；已用定位锁拦住自动滚动，这里只兜二次布局的偏差。
      for (const delay of [80, 200, 400, 900, 1500]) {
        window.setTimeout(() => { scrollToCard(); }, delay);
      }
    };
    window.requestAnimationFrame(scrollWhenReady);
  };

  // Figma 9625:49728：左侧导航「自动化任务」→ 自动化任务页（与项目页互斥，复用同一套组件/响应式）
  const handleOpenAutomation = () => {
    setMobileNavigationOpen(false);
    generationRuns.invalidateGlobal();
    clearDraft();
    closeWorkbenchPanel({ instant: true });
    setPptGeneration(false);
    setWorkbenchMode(false);
    setStage("idle");
    dispatchView({ type: "open", view: "automation" });
    setActiveHistoryId(null);
    setActiveProjectId(null);
    setSelectedProjectId(null);
  };
  // Figma 9446:47192 / 9423:124200 / 9638:46195：头像菜单「归档数据」→ 归档页（任务/项目两个 tab）
  const handleOpenArchive = () => {
    setMobileNavigationOpen(false);
    generationRuns.invalidateGlobal();
    closeWorkbenchPanel({ instant: true });
    clearDraft();
    setPptGeneration(false);
    setWorkbenchMode(false);
    setStage("idle");
    dispatchView({ type: "open", view: "archive" });
    setActiveHistoryId(null);
    setActiveProjectId(null);
    setSelectedProjectId(null);
  };
  // Figma 11137:66455：侧栏「技能·专家·连接器」与输入框 / 菜单的「管理连接器」进入同一模块页；
  // 侧栏入口默认停在「专家」页，管理连接器直接落到「连接器」页
  const handleOpenExtensions = (tab: ExtensionsTab) => {
    setMobileNavigationOpen(false);
    closeWorkbenchPanel({ instant: true });
    generationRuns.invalidateGlobal();
    clearDraft();
    setPptGeneration(false);
    setWorkbenchMode(false);
    setStage("idle");
    setExtensionsTab(tab);
    dispatchView({ type: "open", view: "extensions" });
    setActiveHistoryId(null);
    setActiveProjectId(null);
    setSelectedProjectId(null);
  };
  const handleOpenConnectors = () => handleOpenExtensions("connectors");
  const handleOpenLibrary = () => {
    handleNewChat();
    dispatchView({ type: "open", view: "library" });
  };
  const handleNewProjectTask = (projectId: number) => {
    startNewTask();
    setSelectedProjectId(projectId);
  };
  // 有任务名时顶部就用任务名，和侧栏保持一致；只有尚未命名的新对话才退回首条消息摘要。
  // 演示种子任务的 title 是「季度经营复盘」这类名字，不能被第一条用户需求文案顶掉。
  const firstMessageTitle = messages[0]?.text || messages[0]?.attachments?.[0]?.name || "新对话";
  const chatTitle = activeHistoryId !== null && history.find(item => item.id === activeHistoryId)?.title
    ? history.find(item => item.id === activeHistoryId)!.title
    : messages.length > 0
      ? firstMessageTitle.slice(0, 20) + (firstMessageTitle.length > 20 ? "…" : "")
      : undefined;
  const activeProject = projects.find(project => project.id === activeProjectId) ?? null;
  const activeTask = history.find(item => item.id === activeHistoryId) ?? null;
  const headerTask = activeTask;

  // 删除会话的唯一出口：会话本身（含未读 / 执行中记忆 / 已展示推荐 key）、这一会话的生成请求、
  // 定时器、以及按「会话:轮次」登记的运行期缓存，全部在这里一次性回收。
  // 三个入口（单删任务、删项目、侧栏兜底 removeProjectTasks）都走这里 —— 只从列表里移除的话，
  // 后台还在跑的连接和计时器会继续往一个已经不存在的会话里写，缓存也会一直留着。
  const forgetConversations = useCallback((ids: readonly number[]) => {
    if (!ids.length) return;
    dispatchConversation({ type: "deleteConversations", ids });
    // 删掉的任务连同它那一槽输入草稿一起回收：删掉的任务不该还留着输入内容。
    const droppedScopes = ids.map(id => ({ kind: "conversation", conversationId: id }) as InputDraftScope);
    setInputDrafts(current => dropScopeSlots(current, droppedScopes));
    setInputTokenDrafts(current => dropScopeSlots(current, droppedScopes));
    forgetAttachmentDrafts(ids);
    ids.forEach(id => {
      // 删掉的会话即使还在后台生成，也要立刻中断并作废它的回调。
      generationRuns.forget(id);
      clearConversationCaches(id, {
        pendingAutomation: pendingAutomation.current,
        launchAutomation: launchAutomation.current,
        confirmedByRound: confirmedByRound.current,
        realToolMode: realToolMode.current,
      });
    });
  }, [dispatchConversation, generationRuns]);

  // 单个会话删除：侧栏确认删除与浏览器本地审批共用同一条前端删除链路。
  const performDeleteChatTask = useCallback((id: number) => {
    forgetConversations([id]);
    if (activeHistoryIdRef.current === id) {
      generationRuns.invalidateGlobal();
      clearDraft();
      setActiveHistoryId(null);
      setChatAutomationId(null);
    }
  }, [forgetConversations, generationRuns, clearDraft, setActiveHistoryId]);

  // 删除项目：所有入口（侧栏「···」、项目列表卡片、项目详情、归档页）先弹确认窗，
  // 点「确定」才真正删除项目与项目内任务，并 toast「删除成功」
  const handleRequestDeleteProject = (id: number) => setDeleteProjectId(id);
  const handleConfirmDeleteProject = async () => {
    if (deleteProjectId === null) return;
    const id = deleteProjectId;
    setDeleteProjectId(null);
    const realOwner=getDemoMode()?null:cloudConversationAccount();
    if(realOwner && !(await saveCloudProjectsNow(projectsRef.current.filter(project=>project.id!==id)))) return;
    if(realOwner && (getDemoMode() || cloudConversationAccount()!==realOwner)) return;
    setProjects(current => current.filter(project => project.id !== id));
    // 项目里的任务也是会话：删项目等于批量删会话，生成请求/计时器/缓存一并回收。
    forgetConversations(
      conversationStore.getState().conversations.filter(task => task.projectId === id).map(task => task.id),
    );
    // 删的是当前打开的项目 → 退回项目列表，避免停留在已删除的项目页
    if (activeProjectId === id) handleOpenProjects();
    toast.success("删除成功");
  };

  // 删除任务（会话）：侧栏「···」、归档页、项目详情三处入口都先弹确认窗（Figma 459:38570），
  // 点「确定」才真正从历史里移除；删的是当前打开的会话时退回空白新会话
  const handleRequestDeleteChatTask = (id: number) => setDeleteChatTaskId(id);
  const handleConfirmDeleteChatTask = () => {
    if (deleteChatTaskId === null) return;
    const id = deleteChatTaskId;
    setDeleteChatTaskId(null);
    // 会话本身（含未读、执行中记忆、已展示推荐 key）、生成请求、定时器和运行期缓存一起回收；
    // 只清这个 id，其他会话的状态原样保留。
    performDeleteChatTask(id);
  };

  // 会话页右侧自动化详情栏：只在会话视图里生效（切走/新建会话自动收起）
  const chatAutomationTask = chatAutomationId && messages.length > 0 && !automationOpen && !libraryOpen && !archiveOpen && !extensionsOpen && !projectListOpen
    ? automationTasks.find(task => task.id === chatAutomationId) ?? null
    : null;

  useEffect(() => {
    // 运行记录图钉跨会话定位：右侧仍是这次运行的任务详情，豁免「切会话收起」。
    if (keepChatAutomationOnNavRef.current) { keepChatAutomationOnNavRef.current = false; return; }
    setChatAutomationId(null);
  }, [activeHistoryId]);

  // 会话页详情栏的删除确认（与自动化任务页同款弹窗，Figma 9877:63376）：
  // 任务从列表移除，会话里的卡片留着转「已删除」（Figma 9908:45451），applyTasks 负责回写
  const [deleteAutomationTaskId, setDeleteAutomationTaskId] = useState<string | null>(null);
  const deleteAutomationTask = deleteAutomationTaskId ? automationTasks.find(item => item.id === deleteAutomationTaskId) ?? null : null;
  const confirmDeleteAutomationTask = () => {
    if (deleteAutomationTaskId === null) return;
    const id = deleteAutomationTaskId;
    setDeleteAutomationTaskId(null);
    applyTasks(automationDeletion(id));
    setChatAutomationId(null);
    notifyAutomationChange("自动化任务已删除", { id: "automation-task-status" });
  };

  const handleChatAutomationOperate = (label: string, task: AutomationTask) => {
    if (label === "删除") {
      // 先弹风险确认（Figma 9877:63376），确认后才真正删除
      setDeleteAutomationTaskId(task.id);
      return;
    }
    if (label === "暂停") {
      applyTasks(current => current.map(item => item.id === task.id ? { ...item, status: "已暂停" } : item));
      notifyAutomationChange("任务已暂停", { id: "automation-task-status" });
      return;
    }
    if (label === "启用") {
      applyTasks(current => current.map(item => item.id === task.id ? { ...item, status: "已启用" } : item));
      notifyAutomationChange("任务已开启", { id: "automation-task-status" });
      return;
    }
    // 立即执行：与自动化页同一套——插运行记录 + 执行结果写进落点会话（创建会话 or 新开会话）
    if (label === "立即执行") {
      handleRunAutomationTask(task);
    }
  };
  // 会话里点开自动化卡片 / 「编辑 / 执行记录」：详情栏一开，内容区变窄、正文整体重排，
  // 聊天视图的「贴底跟随」会立刻把视口拉到最后一轮，用户刚点的卡片就跑出屏幕了。
  // 所以先上定位锁挡住抢滚动，再把这张卡片滚回视口居中（不闪烁，避免干扰阅读），
  // 布局稳定期内持续校正；用户自己滚动过就立刻停手。
  const openChatAutomationSeq = useRef(0);
  const handleOpenChatAutomation = (taskId: string) => {
    lockLocateScroll();
    setChatAutomationId(taskId);
    const token = ++openChatAutomationSeq.current;
    const cardFor = () => document.querySelector<HTMLElement>(`[data-automation-card="${taskId}"]`);
    let settledTop: number | null = null;
    const place = () => {
      if (token !== openChatAutomationSeq.current) return false;
      const scroller = document.querySelector<HTMLElement>("[data-chat-scroll]");
      const card = cardFor();
      const row = card?.closest<HTMLElement>("[data-message-index]") ?? card;
      if (!scroller || !row) return false;
      if (settledTop !== null && Math.abs(scroller.scrollTop - settledTop) > 4) return false;
      row.scrollIntoView({ behavior: "instant", block: "center" });
      settledTop = scroller.scrollTop;
      return true;
    };
    const deadline = performance.now() + 2000;
    const runLocate = () => {
      const card = cardFor();
      if (!card) {
        if (performance.now() < deadline) window.requestAnimationFrame(runLocate);
        else releaseLocateScroll(); // 卡片没渲染（会话被切走等）：别让定位锁残留
        return;
      }
      if (!place()) { releaseLocateScroll(); return; }
      // 只把卡片滚回视口居中即可：点卡片是去右侧看详情，不需要闪烁提示。
      for (const delay of [80, 200, 400, 900, 1500]) {
        window.setTimeout(() => { place(); }, delay);
      }
    };
    window.requestAnimationFrame(runLocate);
  };
  // 会话卡片 hover 操作项：与列表卡片同一套菜单。卡片只带 taskId，
  // 这里补成真实任务再走同一个 handler；编辑 / 执行记录 都在右侧详情栏里看。
  const handleChatCardOperate = (label: string, taskId: string) => {
    const task = automationTasksRef.current.find(item => item.id === taskId);
    if (!task) {
      toast.error("该任务已删除", { id: "automation-task-status" });
      return;
    }
    if (label === "编辑" || label === "执行记录") {
      handleOpenChatAutomation(taskId);
      return;
    }
    handleChatAutomationOperate(label, task);
  };
  const activeTaskProject = projects.find(project => project.id === activeTask?.projectId);
  const handleLocateArtifact = (artifact: LocatedTaskArtifact) => {
    const row = document.querySelector<HTMLElement>(`[data-message-index="${artifact.messageIndex}"]`);
    // 和资料库定位保持同一套观感：滚到目标后让文件卡片自身闪烁，不用蓝色描边。
    // 同样先上定位锁：产物面板的定位也可能被聊天视图的锚点/贴底逻辑拉走。
    // 这里不切会话、布局变化更少，锁比资料库定位短一些，尽量不影响随后的正常跟随。
    lockLocateScroll(1500);
    const card = row?.querySelector<HTMLElement>(`[data-artifact-id="${artifact.id}"]`)
      ?? (artifact.source === "cloud-report" ? null : row?.querySelector<HTMLElement>("[data-artifact-id]"));
    if (!card) { releaseLocateScroll(); return; }
    card.scrollIntoView({ behavior: "instant", block: "center" });
    flashLocatedFileCard(card);
    // 与资料库定位一致：布局稳定期内持续校正，用「用户是否自己滚动过」作为停手条件。
    const scroller = document.querySelector<HTMLElement>("[data-chat-scroll]");
    let settledTop: number | null = scroller?.scrollTop ?? null;
    for (const delay of [80, 200, 400, 900]) {
      window.setTimeout(() => {
        const latest = document.querySelector<HTMLElement>(`[data-artifact-id="${artifact.id}"]`);
        if (!latest) return;
        if (settledTop !== null && scroller && Math.abs(scroller.scrollTop - settledTop) > 4) return;
        latest.scrollIntoView({ behavior: "instant", block: "center" });
        if (scroller) settledTop = scroller.scrollTop;
      }, delay);
    }
  };
  const [fileDropTaskId, setFileDropTaskId] = useState<number | null>(null);
  const [fileDragging, setFileDragging] = useState(false);
  const fileDragPointRef = useRef<{x: number; y: number} | null>(null);
  const fileDragLeaveTimerRef = useRef<number | null>(null);
  const cancelFileDragLeave = useCallback(() => { if (fileDragLeaveTimerRef.current !== null) window.clearTimeout(fileDragLeaveTimerRef.current); fileDragLeaveTimerRef.current = null; }, []);
  const isFileDrag = (event: React.DragEvent | DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");
  const fileDropTarget = useCallback((target: EventTarget | null) => {
    if (!(target instanceof Element)) return null;
    const row = target.closest<HTMLElement>(".sidebar-scroll [data-sidebar-drag-row^='task:']");
    if (row) {
      const id = Number(row.dataset.sidebarDragRow?.slice(5));
      if (conversationStore.getState().conversations.some(item => item.id === id)) return { kind: "conversation" as const, conversationId: id };
    }
    if (detailContentRef.current?.contains(target)) return { kind: "current" as const };
    return null;
  }, [conversationStore, detailContentRef]);
  const clearFileDrag = useCallback(() => { cancelFileDragLeave(); fileDragPointRef.current = null; setFileDragging(false); setDragActive(false); setFileDropTaskId(null); }, [cancelFileDragLeave, setDragActive]);
  const updateFileDragTarget = useCallback((element: EventTarget | null) => {
    const target = fileDropTarget(element);
    setDragActive(target?.kind === "current");
    setFileDropTaskId(target?.kind === "conversation" ? target.conversationId : null);
    return target;
  }, [fileDropTarget, setDragActive]);
  const handleFileDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    cancelFileDragLeave();
    fileDragPointRef.current = {x: event.clientX, y: event.clientY};
    setFileDragging(true);
    const target = updateFileDragTarget(event.target);
    event.dataTransfer.dropEffect = target ? "copy" : "none";
  };
  const handleFileDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    if (!isFileDrag(event)) return;
    // DragLeave 会在子节点间反复触发且 relatedTarget 可能为空；只在真正离开页面时清状态。
    if (event.relatedTarget instanceof Element && (event.currentTarget.contains(event.relatedTarget) || event.relatedTarget.closest('.sidebar-scroll'))) return;
    if (event.target === event.currentTarget || event.clientX <= 0 || event.clientY <= 0 || event.clientX >= window.innerWidth || event.clientY >= window.innerHeight) { clearFileDrag(); return; }
    cancelFileDragLeave();
    fileDragLeaveTimerRef.current = window.setTimeout(clearFileDrag, 80);
  };
  useEffect(() => {
    if (!fileDragging) return;
    let frame = 0, lastTime = 0;
    const autoScroll = (now: number) => {
      const point = fileDragPointRef.current;
      if (!point) return;
      const under = document.elementFromPoint(point.x, point.y);
      const scroller = under?.closest<HTMLElement>('.sidebar-scroll');
      if (scroller) {
        const delta = sidebarEdgeScrollDelta(scroller.getBoundingClientRect(), point, lastTime ? now - lastTime : 1000 / 60);
        if (delta) {
          const before = scroller.scrollTop;
          scroller.scrollTop += delta;
          if (scroller.scrollTop !== before) updateFileDragTarget(document.elementFromPoint(point.x, point.y));
        }
      }
      lastTime = now;
      frame = window.requestAnimationFrame(autoScroll);
    };
    frame = window.requestAnimationFrame(autoScroll);
    return () => window.cancelAnimationFrame(frame);
  }, [fileDragging, updateFileDragTarget]);
  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    clearFileDrag();
    const target = fileDropTarget(document.elementFromPoint(event.clientX, event.clientY) ?? event.target);
    if (!target) return; // 不允许投放到项目/分组标题/其它导航入口，不让浏览器打开文件。
    const files = Array.from(event.dataTransfer.files);
    if (!files.length) { toast.error("暂不支持上传文件夹"); return; }
    if (target.kind === "conversation") {
      handleSelectHistory(target.conversationId);
      handleAddFiles(files, target); // 显式写入目标会话槽，不能依赖 React 切换后的当前草稿。
    } else handleAddFiles(files);
  };
  useEffect(() => {
    const preventFileNavigation = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      if (!event.defaultPrevented) { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = "none"; }
      if (event.type === "drop") clearFileDrag();
    };
    const leaveWindow = (event: DragEvent) => {
      if (event.relatedTarget === null && (event.clientX <= 0 || event.clientY <= 0 || event.clientX >= window.innerWidth || event.clientY >= window.innerHeight)) clearFileDrag();
    };
    window.addEventListener("dragover", preventFileNavigation);
    window.addEventListener("drop", preventFileNavigation);
    window.addEventListener("dragleave", leaveWindow);
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") clearFileDrag(); };
    window.addEventListener("keydown", escape);
    window.addEventListener("dragend", clearFileDrag);
    window.addEventListener("blur", clearFileDrag);
    return () => { window.removeEventListener("dragover", preventFileNavigation); window.removeEventListener("drop", preventFileNavigation); window.removeEventListener("dragleave", leaveWindow); window.removeEventListener("dragend", clearFileDrag); window.removeEventListener("keydown", escape); window.removeEventListener("blur", clearFileDrag); };
  }, [clearFileDrag]);
  useEffect(clearFileDrag, [isDemoMode, clearFileDrag]);


  // 当前会话是否在生成中：请求开始 → 正文结束（answer.end）之间为真，
  // 思考、工具执行、正文流式输出三个阶段都能停。
  // 按会话隔离：这里只看当前会话自己的状态，后台会话的生成不会把暂停按钮带过来。
  const agentRunning = activeHistoryId !== null && isGenerating(generationByConversation.get(activeHistoryId));

  // ── 会话域 / 聊天域给组件消费的值 ──────────────────────────────────────────
  // 资料库里的「工作台」产物条目：名称跟 Artifact（工作台改名同步），来源是生成它的任务
  // （任务在项目下显示「项目名/任务名」），更新时间取 Artifact.updatedAt。
  const workbenchSources = useWorkbenchSources();
  const navWorkbenchIcons = useNavWorkbenchIcons();
  const reportAccount = isDemoMode ? null : cloudConversationAccount();
  useEffect(()=>{if(libraryOpen&&reportAccount)refreshRecentArtifacts();},[libraryOpen,reportAccount,refreshRecentArtifacts]);
  // The conversation store remains authoritative. A changed text delta is not
  // an artifact association change (nor evidence of a successful legacy upload).
  const ownedWorkbenchReferences = useMemo(() => reportAccount
    ? cloudWorkbenchReferences(history, activeHistoryId, messages)
    : new Map(), [reportAccount, history, activeHistoryId, messages]);
  const ownedWorkbenchKey = cloudWorkbenchReferenceKey(ownedWorkbenchReferences);
  const cloudSession = reportAccount ? currentCloudSession() : null;
  const confirmedRevision = cloudSession?.revisionNumber();
  const confirmedWorkbenchKey = useMemo(() => cloudSession
    ? cloudWorkbenchReferenceKey(cloudWorkbenchReferences(cloudSession.initial(),null,[]))
    : "", [cloudSession, confirmedRevision]);
  const adoptReferencedWorkbenches = useCallback(() => {
    if(!reportAccount)return;
    const owner=reportAccount;
    // Layout mode transitions update the synchronous store first. Never adopt against a stale
    // render's previous demo history, even when a passive effect is flushed during the switch.
    if(previousDemoMode.current!==false||getDemoMode()||cloudConversationAccount()!==owner)return;
    const current=conversationStore.getState();
    const currentMessages=current.activeId===null?current.draft:current.conversations.find(c=>c.id===current.activeId)?.messages??EMPTY_MESSAGES;
    const session=currentCloudSession();if(!session||session.owner!==owner)return;
    const verified=cloudWorkbenchReferences(session.initial(),null,[]);
    const activeRefs=cloudWorkbenchReferences(current.conversations,current.activeId,currentMessages);
    // A browser-local artifact is adoptable only with both current and server-confirmed references.
    const refs=new Map([...activeRefs].filter(([id,link])=>verified.get(id)?.conversationId===link.conversationId));
    if(!refs.size)return;
    void artifactStore.adoptLegacy(owner,refs).then(checked=>{if(checked&&cloudConversationAccount()===owner&&!getDemoMode())refreshRecentArtifacts()}).catch(()=>{if(cloudConversationAccount()===owner&&!getDemoMode())toast.error("旧工作台同步失败，请刷新重试");});
  },[reportAccount,conversationStore,refreshRecentArtifacts]);
  useEffect(adoptReferencedWorkbenches,[adoptReferencedWorkbenches,ownedWorkbenchKey,confirmedWorkbenchKey]);
  useEffect(()=>{
    if(!reportAccount)return;
    if(libraryOpen)adoptReferencedWorkbenches();
    window.addEventListener("focus",adoptReferencedWorkbenches);
    return ()=>window.removeEventListener("focus",adoptReferencedWorkbenches);
  },[reportAccount,libraryOpen,adoptReferencedWorkbenches]);
  useEffect(()=>{
    if(!reportAccount)return;
    const deleted=artifactStore.deletedIds(reportAccount);
    if(!history.some(item=>item.messages.some(m=>m.workbench?.artifactId&&deleted.has(m.workbench.artifactId)&&!m.workbench.deleted)))return;
    setHistory(items=>items.map(item=>({...item,messages:item.messages.map(m=>m.workbench?.artifactId&&deleted.has(m.workbench.artifactId)?{...m,workbench:{name:m.workbench.name,date:m.workbench.date,deleted:true}}:m)})));
  },[reportAccount,history,recentArtifacts,setHistory]);
  const workbenchLibraryFiles = useMemo<LibraryFile[]>(() => recentArtifacts
    .filter(artifact => !reportAccount || Boolean(artifact.source))
    .map(artifact => {
    const link = reportAccount ? artifact.source : workbenchSources[artifact.id];
    const conversation = link ? history.find(item => item.id === link.conversationId && (!reportAccount || findWorkbenchMessageIndex(item.messages, artifact.id) >= 0)) : undefined;
    const project = conversation?.projectId !== undefined
      ? projects.find(item => item.id === conversation.projectId)
      : undefined;
    const iconId = navWorkbenchIcons[artifact.id] ?? "app";
    return {
      id: `workbench:${artifact.id}`,
      workbenchId: artifact.id,
      name: artifact.title,
      source: workbenchSourceLabel({ link: reportAccount && !conversation ? undefined : link, conversation, projectName: project?.name }),
      modified: new Date(artifact.updatedAt),
      size: "—",
      format: "其他",
      icon: `workbench-icon-${iconId}`,
    };
  }), [recentArtifacts, workbenchSources, history, projects, navWorkbenchIcons, reportAccount]);
  const reportFiles = useCloudReportCatalog(reportAccount);
  const localReports = useSyncExternalStore(subscribeLocalReports, localReportCatalog);
  // Migrate existing successful local outputs by verifying their actual stored
  // bytes, not just by trusting a historical filename. No cloud upload.
  useEffect(() => {
    if (reportAccount) return;
    let cancelled = false;
    const epoch=modeSwitchSeq.current, demo=getDemoMode();
    const existing = history.flatMap(item=>item.messages.flatMap(message=>(message.artifacts??[])
      .filter(a=>a.source==="report"&&!a.deleted&&!localReportRecord(a.id))
      .map(artifact=>({artifact,conversationId:item.id,at:message.at??item.createdAt??Date.now()}))));
    void (async()=>{
      for (const record of existing) {
        if(cancelled||epoch!==modeSwitchSeq.current||demo!==getDemoMode()||(!demo&&cloudConversationAccount()))return;
        const blob=await getFileContent(record.artifact.id);
        if(cancelled||epoch!==modeSwitchSeq.current||demo!==getDemoMode()||(!demo&&cloudConversationAccount()))return;
        if(blob?.size)registerLocalReport(record.artifact,record.conversationId,record.at);
      }
    })();
    return()=>{cancelled=true;};
  },[history,reportAccount,isDemoMode]);
  // One real ready-file projection serves the original message grid and the
  // original task artifact menu; no separate card data or duplicate queries.
  const reportJobs = useReportJobs({ conversationId:activeHistoryId,agentRunning,reportKeys:messages.flatMap(message=>message.role==="user"&&message.reportExportKey?[message.reportExportKey]:[]),confirmedKeys:messages.flatMap(message=>message.role==="ai"&&message.reportJobKey?[message.reportJobKey]:[]) });
  const reportNames = useMemo(() => new Map(reportFiles.map(file=>[file.file_id,file.name])),[reportFiles]);
  const tombstoneReady = new Map(reportJobs.readyByKey);
  const tombstoneKnown = new Set(reportJobs.known);
  if(reportAccount) for(const file of reportFiles){
    if((!file.deleted_at&&!isCloudReportDeleted(reportAccount,file.file_id))||Number(file.conversation_id)!==activeHistoryId||!file.report_request_key)continue;
    const key=file.report_request_key;
    if(messages.some(m=>m.role==="user"&&m.reportExportKey===key))tombstoneKnown.add(key);
    tombstoneReady.set(key,[...(tombstoneReady.get(key)??[]).filter(a=>a.id!==file.file_id),{id:file.file_id,name:file.name,size:formatFileSize(file.size_bytes),extension:file.format,source:"cloud-report",deleted:true}]);
  }
  const reportProjection = projectReportMessages(messages,{...reportJobs,known:tombstoneKnown,readyByKey:tombstoneReady});
  // The catalog is authoritative for the filename; old message snapshots and
  // delayed report-job receipts cannot undo an explicit metadata rename.
  const namedReportArtifact = (artifact: TaskArtifact) => {
    // Stored legacy messages retain their original values for upgrade
    // recognition; the demo UI reads the actual file size from the same asset
    // catalog as Library. Never project demo metadata into a real account.
    if (artifact.deleted || (isDemoMode && isDemoArtifactDeleted(artifact.id)) || (artifact.source==="report" && isLocalReportDeleted(artifact.id)) || (reportAccount && artifact.source==="cloud-report" && isCloudReportDeleted(reportAccount,artifact.id))) {
      const deletedName=artifact.source==="cloud-report"?reportNames.get(artifact.id):undefined;
      return artifact.deleted && (!deletedName || deletedName===artifact.name) ? artifact : {...artifact,name:deletedName??artifact.name,deleted:true};
    }
    const demoFile = isDemoMode ? demoFileByArtifactId(artifact.id) : undefined;
    if (demoFile) {
      const size = formatDemoFileSize(demoFile.bytes);
      const extension = /\.msg$/i.test(demoFile.name) ? "msg" : artifact.extension;
      return size === artifact.size && extension === artifact.extension ? artifact : { ...artifact, size, extension };
    }
    const name = artifact.source === "cloud-report" ? reportNames.get(artifact.id) : undefined;
    return name && name !== artifact.name ? {...artifact,name} : artifact;
  };
  const projectedMessages = reportProjection.messages.map(message => {
    if (!message.artifacts?.some(artifact=>namedReportArtifact(artifact)!==artifact)) return message;
    return {...message,artifacts:message.artifacts.map(namedReportArtifact)};
  });
  const namedReportProjection = {...reportProjection,messages:projectedMessages};
  const activeTaskArtifacts: LocatedTaskArtifact[] = namedReportProjection.messages.flatMap((message,messageIndex)=>
    (message.artifacts??[]).filter(artifact=>!artifact.deleted&&(!reportAccount||artifact.source!=="cloud-report"||!isCloudReportDeleted(reportAccount,artifact.id))).map(artifact=>({...artifact,messageIndex})));
  const reportLibrary = useMemo(()=>reportAccount?{owner:reportAccount,files:reportFiles}:null,[reportAccount,reportFiles]);
  const deleteReport = async (artifact:TaskArtifact) => {
    const owner=reportAccount;
    if(!owner || !await deleteCloudReport(artifact)) { toast.error("文件删除失败，请稍后重试");return; }
    if(cloudConversationAccount()!==owner||getDemoMode())return;
    setFilePreview(active => active?.reportId === artifact.id ? null : active);
    markCloudReportCatalogDeleted(owner,artifact.id);
    dropDeletedArtifactReferences(artifact.id);
    setHistory(items=>items.map(item=>({...item,messages:item.messages.map(message=>message.artifacts?.some(a=>a.source==="cloud-report"&&a.id===artifact.id)?{...message,artifacts:message.artifacts.map(a=>a.source==="cloud-report"&&a.id===artifact.id?{...a,deleted:true}:a)}:message)})));
    toast.success(t("删除成功"));
  };
  useEffect(() => {
    if (!reportAccount || !libraryOpen) return;
    void loadCloudReportCatalog(reportAccount,true).catch(() => {
      if (cloudConversationAccount()===reportAccount&&!getDemoMode()) toast.error("云端资料库加载失败，请重新打开资料库重试");
    });
  }, [libraryOpen, reportAccount]);
  useEffect(()=>{
    if(!reportAccount||reportLibrary?.owner!==reportAccount)return;
    const deleted=new Set(reportLibrary.files.filter(f=>f.deleted_at).map(f=>f.file_id));
    if(deleted.size){setFilePreview(active=>active?.reportId&&deleted.has(active.reportId)?null:active);for(const id of deleted)dropDeletedArtifactReferences(id);}
    if(history.some(item=>item.messages.some(m=>m.artifacts?.some(a=>a.source==="cloud-report"&&!a.deleted&&deleted.has(a.id)))))setHistory(items=>items.map(item=>({...item,messages:item.messages.map(m=>m.artifacts?.some(a=>a.source==="cloud-report"&&!a.deleted&&deleted.has(a.id))?{...m,artifacts:m.artifacts.map(a=>a.source==="cloud-report"&&deleted.has(a.id)?{...a,deleted:true}:a)}:m)})));
  },[reportAccount,reportLibrary,history,setHistory]);
  const deleteLocalArtifactReference = async (artifact: TaskArtifact) => {
    const demo=getDemoMode(), epoch = modeSwitchSeq.current;
    if ((!demo&&cloudConversationAccount()) || !canDeleteTaskArtifact(artifact)) return false;
    const deleted=artifact.source==="report" ? await deleteLocalReport(artifact) : demo && await deleteDemoArtifact(artifact.id);
    if (!deleted || demo!==getDemoMode() || (!demo&&cloudConversationAccount()) || epoch !== modeSwitchSeq.current) return false;
    const id=artifact.id;
    dropDeletedArtifactReferences(id);
    setFilePreview(active=>active?.reportId===id?null:active);
    setHistory(items=>items.map(item=>({...item,messages:item.messages.map(m=>m.artifacts?.some(a=>a.id===id&&a.source!=="cloud-report")?{...m,artifacts:m.artifacts.map(a=>a.id===id&&a.source!=="cloud-report"?{...a,deleted:true}:a)}:m)})));
    return true;
  };
  const deleteDemoFileFromLibrary = async (file: LibraryFile) => {
    const artifact=file.demoFile??file.localArtifact;
    const ok=Boolean(artifact&&await deleteLocalArtifactReference(artifact));
    if(!ok)toast.error(t("文件删除失败，请稍后重试"));
    return ok;
  };
  const deleteChatFileArtifact = async (artifact: TaskArtifact) => {
    if(!canDeleteTaskArtifact(artifact))return;
    if(artifact.source==="cloud-report"){await deleteReport(artifact);return;}
    if(await deleteLocalArtifactReference(artifact))toast.success(t("删除成功"));else toast.error(t("文件删除失败，请稍后重试"));
  };
  const currentPreviewProjectFile = (projectId:number,group:"sources"|"artifacts",id:string,name:string) => {
    const expected=activeTaskProject?.id ?? activeProject?.id ?? selectedProjectId;
    if(expected!==projectId)return null;
    const project=projectsRef.current.find(item=>item.id===projectId&&!item.archived);
    const file=project&&resolveProjectFiles(project.files,getDemoMode())[group].find(item=>item.id===id&&item.name===name&&!item.isFolder);
    return file??null;
  };
  const handleQuotePreviewFile = async (request:PreviewRequest,index:number,file:File) => {
    const source=request.references?.[index];
    if(!source||!request.current()||request.names[index]!==file.name)return;
    if(source.kind==="artifact"){await handleQuoteTaskArtifact(source.artifact);return;}
    const view=activeViewRef.current, demo=getDemoMode(), owner=cloudConversationAccount(), mode=modeSwitchSeq.current, epoch=artifactQuoteEpoch.current;
    if(view!=="chat"&&view!=="library")return;
    const key=inputDraftScopeKey(draftScopeRef.current);
    const stillCurrent=()=>request.current()&&demo===getDemoMode()&&owner===cloudConversationAccount()&&mode===modeSwitchSeq.current&&epoch===artifactQuoteEpoch.current&&view===activeViewRef.current&&key===inputDraftScopeKey(draftScopeRef.current);
    if(getAttachmentValidationError(file)){toast.error(t("文件格式或大小不支持"));return;}
    if(source.kind!=="project")return;
    if(currentPreviewProjectFile(source.projectId,source.group,source.file.id,source.file.name)?.status!=="enabled")return;
    const origin=(source.group==="sources"?"项目资料:":"产物:")+source.file.id;
    const projectScope={projectId:source.projectId,demo,owner,origin};
    if(!stillCurrent())return;
    const present=currentAttachments();
    const showDraft=()=>{if(view==="library")dispatchView({type:"chat"});if(activeHistoryIdRef.current===null)requestProjectInputReveal(source.projectId);setTimeout(requestInputFocus,0);};
    if(present.some(item=>item.origin===origin&&item.projectScope?.projectId===source.projectId)){toast.info(t("已引用"));showDraft();return;}
    if(present.length>=MAX_ATTACHMENTS){toast.error(`最多上传 ${MAX_ATTACHMENTS} 个文件`);return;}
    const extension=getAttachmentExtension(file.name), image=["png","jpg","jpeg","webp"].includes(extension);
    const attachment:ChatAttachment={id:"preview-reference-"+crypto.randomUUID(),file:bindAttachment(file,demo,owner),name:file.name,size:file.size,extension,image,status:"ready",origin,projectScope,...(image?{previewUrl:URL.createObjectURL(file)}:{})};
    writeAttachments(key,items=>[...items,attachment]);
    showDraft();
  };
  const mayDeletePreviewFile=(request:PreviewRequest,index:number)=>{
    const source=request.references?.[index];
    if(!source||!request.current())return false;
    if(source.kind==="artifact")return canDeleteTaskArtifact(source.artifact);
    if(source.kind==="project")return Boolean(currentPreviewProjectFile(source.projectId,source.group,source.file.id,source.file.name));
    return false;
  };
  const handleDeletePreviewFile=async (request:PreviewRequest,index:number)=>{
    const source=request.references?.[index];
    if(!source||!request.current())return;
    if(source.kind==="artifact"){await deleteChatFileArtifact(source.artifact);return;}
    if(source.kind!=="project"||!currentPreviewProjectFile(source.projectId,source.group,source.file.id,source.file.name))return;
    const owner=cloudConversationAccount(),demo=getDemoMode(),mode=modeSwitchSeq.current;
    const ok=await deleteProjectFile(source.projectId,source.group,source.file.id);
    if(!ok||owner!==cloudConversationAccount()||demo!==getDemoMode()||mode!==modeSwitchSeq.current)return;
    const origin=(source.group==="sources"?"项目资料:":"产物:")+source.file.id;
    for(const [key,items] of Object.entries(drafts.attachmentSlotsRef.current)){
      const match=(item:ChatAttachment)=>item.projectScope?.projectId===source.projectId&&item.origin===origin;
      if(items.some(match))writeAttachments(key,current=>current.filter(item=>!match(item)));
    }
    setFilePreview(active=>active?.key===request.key?null:active);
    toast.success(t("删除成功"));
  };
  const renameReportFromLibrary = async (file: LibraryFile, name: string) => {
    const owner = reportAccount;
    if (!file.cloudReport || !owner) return;
    const extension = file.cloudReport.artifact.extension;
    if (!name.endsWith("."+extension)) { toast.error("文件扩展名不能修改"); return; }
    const epoch = modeSwitchSeq.current;
    const action = libraryReportActionSeq.current;
    const renamed = await renameCloudReport(file.cloudReport.artifact, owner, name);
    if (epoch !== modeSwitchSeq.current || action !== libraryReportActionSeq.current || getDemoMode() || cloudConversationAccount() !== owner) return;
    if (!renamed) { toast.error("重命名失败，请稍后重试"); return; }
    markCloudReportCatalogRenamed(owner,file.id,renamed);
  };
  const uploadLibraryFileToProject = async (file: LibraryFile, projectId: number) => {
    if (file.cloudReport) {
      const result = await readLibraryReport(file);
      if (!result) return;
      if (!projectsRef.current.some(project=>project.id===projectId && !project.archived)) {toast.error("目标项目不存在或已归档");return;}
      startFileImport([{name:file.name,size:result.blob.size,blob:result.blob}],"产物",projectId);
      return;
    }
    const localArtifact=file.demoFile??file.localArtifact;
    if(localArtifact){
      const demo=getDemoMode(), epoch=modeSwitchSeq.current;
      const blob=await readTaskArtifactReference(localArtifact);
      if(epoch!==modeSwitchSeq.current||demo!==getDemoMode()||(!demo&&cloudConversationAccount())||!blob)return;
      if(!projectsRef.current.some(p=>p.id===projectId&&!p.archived)){toast.error("目标项目不存在或已归档");return;}
      startFileImport([{name:file.name,size:blob.size,blob}],"产物",projectId);
      return;
    }
    startFileImport([{name:file.workbenchId?`${file.name}.json`:file.name,size:parseFileSize(file.workbenchId?"1KB":file.size)}],"产物",projectId);
  };
  const cloudReportLibraryFiles = useMemo<LibraryFile[]>(() => {
    if (isDemoMode || !reportAccount) return [];
    const seen = new Set<string>();
    const deleted = new Set(reportLibrary?.owner===reportAccount?reportLibrary.files.filter(f=>f.deleted_at).map(f=>f.file_id):[]);
    const files: LibraryFile[] = [];
    for (const item of history) for (const message of item.messages) {
      if (message.role !== "ai" && message.role !== "result") continue;
      for (const original of message.artifacts ?? []) {
        const artifact = namedReportArtifact(original);
        if (artifact.deleted || artifact.source !== "cloud-report" || seen.has(artifact.id) || deleted.has(artifact.id) || isCloudReportDeleted(reportAccount,artifact.id)) continue;
        seen.add(artifact.id);
        const project = projects.find(p => p.id === item.projectId);
        files.push({ id: artifact.id, name: artifact.name, size: artifact.size,
          source: project ? project.name + "/" + item.title : item.title,
          modified: new Date(message.at ?? item.createdAt ?? item.id),
          format: formatByExtension(artifact.name), icon: getAttachmentIconName(artifact.extension,24),
          cloudReport: { conversationId: item.id, artifact },
        });
      }
    }
    if (reportLibrary && reportLibrary.owner === reportAccount) for (const file of reportLibrary.files) {
      if (seen.has(file.file_id) || file.deleted_at || isCloudReportDeleted(reportAccount,file.file_id)) continue;
      // A missing exact artifact reference may be a deleted/reused numeric
      // task ID. Only the stable export key proves this background source.
      const conversation = file.report_request_key ? history.find(item => item.id === Number(file.conversation_id) &&
        item.messages.some(message=>message.role==="user"&&message.reportExportKey===file.report_request_key)) : undefined;
      const project = projects.find(p => p.id === conversation?.projectId);
      const artifact = { id: file.file_id, name: file.name, size: formatFileSize(file.size_bytes), extension: file.format, source: "cloud-report" as const };
      files.push({ id: artifact.id, name: artifact.name, size: artifact.size,
        source: conversation ? (project ? project.name + "/" + conversation.title : conversation.title) : "—",
        modified: new Date(file.created_at), format: formatByExtension(artifact.name),
        icon: getAttachmentIconName(artifact.extension,24),
        cloudReport: { conversationId: Number(file.conversation_id), ...(file.report_request_key?{reportRequestKey:file.report_request_key}:{}), artifact },
      });
    }
    return files.sort((a,b) => Number(b.modified) - Number(a.modified));
  }, [isDemoMode, history, projects, reportAccount, reportLibrary, reportNames]);
  const managedLocalFiles = useMemo<LibraryFile[]>(() => {
    if (reportAccount) return [];
    const files: LibraryFile[] = [];
    const add=(artifact:TaskArtifact,source:string,at:number,conversationId?:number)=>{
      if(artifact.deleted || isDemoArtifactDeleted(artifact.id) || (artifact.source==="report" && isLocalReportDeleted(artifact.id)))return;
      files.push({id:artifact.id,name:artifact.name,size:artifact.size,source,modified:new Date(at),
        format:formatByExtension(artifact.name),icon:getAttachmentIconName(artifact.extension,24),localArtifact:artifact,localConversationId:conversationId});
    };
    if(isDemoMode)for(const entry of DEMO_MANAGED_RUN_FILES){
      const conv=history.find(item=>item.messages.some(message=>message.artifacts?.some(a=>a.id===entry.artifact.id)));
      const message=conv?.messages.find(m=>m.artifacts?.some(a=>a.id===entry.artifact.id));
      add(entry.artifact,entry.source,message?.at??conv?.createdAt??Date.now(),conv?.id);
    }
    for(const record of localReports){
      const conversation=history.find(c=>c.id===record.conversationId&&c.messages.some(m=>m.artifacts?.some(a=>a.id===record.artifact.id)));
      const project=projects.find(p=>p.id===conversation?.projectId);
      add(record.artifact,conversation?(project?project.name+"/"+conversation.title:conversation.title):"—",record.createdAt,record.conversationId);
    }
    return files;
  },[isDemoMode,reportAccount,history,projects,localReports]);
  // 侧栏只拿任务投影（不含 messages）：流式正文每来一个 token，投影内容不变、引用也不变，
  // Context 就不会把整个侧栏带着重渲染。
  const sidebarTasks = useStableValue(useMemo(() => toSidebarTasks(history), [history]), sameSidebarTasks);
  // 当前会话的 messages 可能比 history 回写早一帧，活动会话的生成态单独补进来。
  const activeActivity = conversationActivity(messages);
  const activeAnswerDoneKey = getAnswerDoneKey(activeHistoryId, messages);
  const activeAnswerPending = activeHistoryId !== null
    && activeAnswerDoneKey !== null
    && activeActivity.completed
    && !shownRecommendationKeys.has(activeAnswerDoneKey);
  const runningTaskIds = useStableValue(
    useMemo(
      () => deriveRunningTaskIds(history, activeHistoryId, activeActivity.running || activeAnswerPending),
      [history, activeHistoryId, activeActivity.running, activeAnswerPending],
    ),
    sameIdSet,
  );
  const pendingApprovalTaskIds = useStableValue(useMemo(() => derivePendingApprovalTaskIds(history), [history]), sameIdSet);
  const conversationActions = useMemo<ConversationActions>(() => ({
    togglePinned: (id, pinned) => setHistory(items => items.map(item => (item.id === id ? { ...item, pinned } : item))),
    renameTask: (id, title) => setHistory(items => items.map(item => (item.id === id ? { ...item, title } : item))),
    moveTask: (id, projectId) => {
      const item = conversationStore.getState().conversations.find(entry => entry.id === id);
      if (!item || item.projectId === projectId) return;
      const runId = generationRuns.runIdOf(id);
      const running = runId !== undefined && !!generationRuns.controllerFor(id, runId);
      // 移动归属会改变上下文。即使立即移回原项目，也不能恢复此前在途的旧流。
      if (running) {
        generationRuns.forget(id);
        pendingRunRecord.current.delete(id);
      }
      const key = id + ":" + runId;
      const automation = pendingAutomation.current.get(key);
      pendingAutomation.current.delete(key);
      launchAutomation.current.delete(key);
      setHistory(items => items.map(entry => {
        if (entry.id !== id) return entry;
        const resuming = entry.messages.some(m => m.approval?.submitting && !m.approval.local);
        const kept = running || resuming ? finalizeInterruptedMessages(entry.messages, { runId, interrupted: true, automation }) : entry.messages;
        const messages = kept.map(m => {
          const stored = !m.contextScope && (m.role === "user" || m.role === "ai") ? { ...m, contextDetached: true } : m;
          // 旧流不能把审批结果写回新项目。仅核验已经提交的决定，绝不重放执行。
          return m.approval?.submitting && !m.approval.local
            ? { ...stored, approval: { ...m.approval, submitting: false, status: "verifying" as const } } : stored;
        });
        return { ...entry, projectId, messages };
      }));
    },
    archiveTask: (id, archived) => setHistory(items => items.map(item => (item.id === id ? { ...item, archived } : item))),
    archiveProjectTasks: (projectId, archived) => setHistory(items => items.map(item => (item.projectId === projectId ? { ...item, archived } : item))),
    // 删项目内任务同样走「删会话」这一条路径，否则会漏掉生成请求/缓存/会话域状态的回收。
    removeProjectTasks: projectId => forgetConversations(
      conversationStore.getState().conversations.filter(item => item.projectId === projectId).map(item => item.id),
    ),
  }), [setHistory, forgetConversations, conversationStore, generationRuns, pendingAutomation, launchAutomation, pendingRunRecord]);
  const conversationDomain = useMemo(() => ({
    tasks: sidebarTasks,
    activeId: activeHistoryId,
    runningTaskIds,
    unreadTaskIds,
    pendingApprovalTaskIds,
    actions: conversationActions,
  }), [sidebarTasks, activeHistoryId, runningTaskIds, unreadTaskIds, pendingApprovalTaskIds, conversationActions]);
  // 消息级操作每次渲染都重建：处理函数是普通闭包（不是 useCallback），一旦缓存就会读到旧会话/旧消息。
  // ChatView 本来就是流式正文的消费方，随父级重渲染即可，不需要在这里做引用稳定。
  // 绘制与服务端工具分别记录。最后几个模块可能在工具返回后才画完。
  const recordDrawing = useCallback((runId: number, drawing: NonNullable<AgentRound["drawing"]>) => {
    if (activeHistoryId === null) return;
    applyToConversation(activeHistoryId, list => list.map(message => {
      if (message.role !== "process" || message.runId !== runId || message.stopped || !message.rounds?.length) return message;
      const rounds = [...message.rounds];
      const index = rounds.findIndex(round => round.round === 0);
      const target = index < 0 ? 0 : index;
      rounds[target] = { ...rounds[target], drawing };
      return { ...message, rounds };
    }));
  }, [activeHistoryId, applyToConversation]);
  const visiblePreview = workbenchPreview && activeHistoryId !== null && generationByConversation.get(activeHistoryId)?.runId === workbenchPreview.runId ? workbenchPreview : undefined;
  // 侧栏一打开就在对话下方挂卡片：生成中取预览标题 / 请求摘要，已有工作台取结构名；
  // 定稿后消息自带 workbench，ChatView 不再渲染这条临时卡片。
  const liveWorkbenchCard = useMemo(() => (workbenchCardSeed?.confirmed ? workbenchCardSeed.cardVisible : workbenchPanelOpen)
    && !(workbenchFailedRun !== null && workbenchCardSeed?.runId === workbenchFailedRun)
    && (agentRunning || Boolean(workbenchDoc || workbenchSpec || workbenchArtifactId))
    && (workbenchCardSeed === null || workbenchCardSeed.conversationId === activeHistoryId)
    ? {
        name: workbenchCardSeed
          ? (visiblePreview?.title || workbenchCardSeed.name)
          : (workbenchDoc?.name || workbenchSpec?.title || t("工作台")),
        date: workbenchCardSeed?.date ?? formatDateTime(new Date()),
        generating: agentRunning,
        confirmedRunId: workbenchCardSeed?.confirmed ? workbenchCardSeed.runId : undefined,
      }
    : undefined, [workbenchPanelOpen, agentRunning, workbenchDoc, workbenchSpec, workbenchArtifactId, workbenchCardSeed, workbenchFailedRun, activeHistoryId, visiblePreview?.title, t]);
  const chatDomain = {
    conversationId: activeHistoryId,
    messages,
    running: agentRunning,
    actions: {
      editMessage: handleEditMessage,
      deleteMessage: handleDeleteMessage,
      retryMessage: handleRetryMessage,
      processProgress: handleProcessProgress,
      recommendationsShown: handleRecommendationsShown,
    },
  };
  const {
    resolveLiveDeletionApproval,
  } = useApprovalDecisions({
    activeHistoryIdRef, conversationStore, applyToConversation, persistLocalApproval,
    projectsRef, persistProjects, setProjects, performDeleteChatTask, activeHistoryId,
    isDemoMode, modeSwitchSeq, setHistory,
  });
  // 侧栏工作台导航项的选中态：以右侧当前打开的工作台为准。
  // Artifact 工作台用 artifactId，spec 工作台（走导航里的结构快照）用稳定的 spec key，
  // 与导航项的 workbenchId 同一口径；面板关掉 / 切会话后跟着清空，选中态自然消失。
  const activeWorkbenchId = workbenchPanelOpen
    ? workbenchArtifactId ?? (workbenchSpec ? specWorkbenchKey(workbenchSpec) : null)
    : null;
  // 侧栏的回调引用保持稳定，配合 Sidebar 的 memo：流式正文重渲染不会把整个侧栏带着重渲染。
  const cloudWorkbenchSources=useMemo(()=>reportAccount?Object.fromEntries(recentArtifacts.filter(a=>a.source).map(a=>[a.id,a.source!])):undefined,[reportAccount,recentArtifacts]);
  const openCloudWorkbench=(id:string)=>{
    const source=recentArtifacts.find(a=>a.id===id)?.source;
    if(source&&history.some(c=>c.id===source.conversationId&&findWorkbenchMessageIndex(c.messages,id)>=0))handleSelectHistory(source.conversationId);
    else handleNewChat();
    openArtifactById(id,{fullscreen:true});
  };
  const previewLibraryWorkbench = (file: LibraryFile) => {
    if (!file.workbenchId) return;
    if (workbenchEditing) { toast.info("请先保存或取消工作台编辑"); return; }
    const sequence = ++libraryWorkbenchPreviewSeq.current;
    const demo = getDemoMode(), owner = cloudConversationAccount(), mode = modeSwitchSeq.current;
    closeFilePreview();
    setWorkbenchFsPhase("off");
    // The Library stays the left pane. Reuse the real workspace renderer, and
    // distinguish this from the sidebar shortcut which intentionally opens full-screen.
    openArtifactById(file.workbenchId, { current: () =>
      activeViewRef.current === "library" && sequence === libraryWorkbenchPreviewSeq.current &&
      getDemoMode() === demo && cloudConversationAccount() === owner && modeSwitchSeq.current === mode });
  };
  const sidebarHandlers = useLatestHandlers({
    onClose: () => { if (isMobile) setMobileNavigationOpen(false); else setSidebarOpen(false); },
    onNewChat: startNewTask,
    onOpenProjects: handleOpenProjects,
    onOpenAutomation: handleOpenAutomation,
    onOpenArchive: handleOpenArchive,
    onOpenLibrary: handleOpenLibrary,
    onOpenExtensions: () => handleOpenExtensions(DEFAULT_EXTENSIONS_TAB),
    onNewProjectTask: handleNewProjectTask,
    onSelect: handleSelectHistory,
    onSelectProject: handleSelectProject,
    onRequestDeleteProject: handleRequestDeleteProject,
    onRequestDeleteTask: handleRequestDeleteChatTask,
    onRequestTransfer: requestTransfer,
    onSearch: () => setSearchOpen(true),
    onOpenWorkbench: reportAccount?openCloudWorkbench:openNavWorkbench,
  });

  return (
    <PreviewProvider onChange={onFilePreviewChange} demo={isDemoMode} owner={reportAccount} project={activeTaskProject ?? activeProject ?? projects.find(p => p.id === selectedProjectId)}
      view={JSON.stringify([activeView, activeHistoryId, activeProjectId, selectedProjectId])}>
    <Sheet open={isMobile && mobileNavigationOpen} onOpenChange={setMobileNavigationOpen}>
    {/* relative：详情栏铺满态（内容区 < 640）要按「前一个兄弟」的偏移定位，
        祖先没有定位容器就只能按视口算，会话页会盖住左侧导航。
        --nav-width：左侧导航实际占掉的宽度（收起或移动端时为 0）。
        PPT 弹层按它对齐到对话区里，不越过导航、也不越过窗口右边缘。 */}
    <div
      className={`app-shell w-screen h-screen flex flex-row overflow-hidden relative ${sidebarDragging && !sidebarFoldMotion.active ? "app-shell--no-transition" : ""}`}
      style={{ "--nav-width": `${isMobile || !sidebarOpen ? 0 : sidebarWidth}px` } as React.CSSProperties}
      onDragEnter={handleFileDragOver}
      onDragOver={handleFileDragOver}
      onDragLeave={handleFileDragLeave}
      onDrop={handleDrop}
    >
      <ConversationDomainProvider value={conversationDomain}>
      <SidebarHost
        {...sidebarHandlers}
        projects={projects}
        setProjects={setProjects}
        isMobile={isMobile}
        sidebarOpen={sidebarOpen}
        width={sidebarWidth}
        onWidthChange={setSidebarWidth}
        onDraggingChange={setSidebarDragging}
        onFoldChange={handleSidebarFold}
        foldAnimating={sidebarFoldMotion.active}
        projectListOpen={projectListOpen}
        automationOpen={automationOpen}
        libraryOpen={libraryOpen}
        extensionsOpen={extensionsOpen}
        activeProjectId={activeProjectId}
        activeWorkbenchId={activeWorkbenchId}
        cloudWorkbenchSources={cloudWorkbenchSources}
        fileDropTaskId={fileDropTaskId}
        fileDragging={fileDragging}
      />
      </ConversationDomainProvider>
      {/* main content: header always at App level so sidebar can never affect it */}
      <div
        ref={detailContentRef}
        className="chat-layout relative z-20 flex min-h-0 min-w-[320px] flex-1 flex-col bg-white p-[var(--bc-space-none)]"

      >
        {/* 首页背景层（点阵 + 开场 5s shader 光效）：挂在主内容区最外层，absolute inset-0
            连顶栏一起盖满，避免顶部出现白色缺口。仅首页挂载；负 z 在白底之上、内容之下。 */}
        {!libraryOpen && !automationOpen && !archiveOpen && !extensionsOpen && !projectListOpen && !activeProject && !showConversationView && (
          <HomeBackground />
        )}
        {/* 工作台构建中：对话区（默认 1/4，最小 320px）与工作台预览区（默认 3/4，最小 320px）分栏；
            未打开时保持原来的单列结构，不影响其他页面。 */}
        <div className="flex min-h-0 flex-1 flex-row">
        <div
          ref={chatPaneRef}
          className={`chat-pane relative min-h-0 min-w-[320px] flex-col ${panelCompact ? "hidden" : "flex"}`}
          style={{
            flex: "0 0 auto",
            width: panelVisible ? `min(${splitRatio * 100}%, calc(100% - ${WORKBENCH_MIN_WIDTH}px))` : "100%",
            // 展开/收起走缓出曲线；拖拽时关掉过渡，保证跟手。
            // 页面级跳转（新任务/切任务）用 instant：面板瞬间收起时对话区也从 25% 回到 100%，
            // 这里再播 360ms 就是用户看到的「布局从右往左移动」。
            transition: skipPaneMotion
              ? "none"
              : "width 360ms cubic-bezier(0.4, 0, 0.2, 1)",
          }}
        >
        {/* 自动化任务页（Figma 9937:57105）与连接器页（Figma 10118:87777）没有全局顶栏；
            移动端保留顶栏以免失去导航入口 */}
        {(automationOpen || extensionsOpen) && !isMobile ? null : (
        <ChatHeader
          title={chatTitle}
          projectOverview={activeProject && !headerTask && !projectListOpen ? { name: activeProject.name, onOpenProjects: handleOpenProjects } : undefined}
          menuAction={activeProject && !headerTask && !projectListOpen ? (
            <ProjectHeaderMenuHost
              project={activeProject}
              setProjects={setProjects}
              setHistory={setHistory}
              onOpenProjects={handleOpenProjects}
              onRequestDeleteProject={handleRequestDeleteProject}
              onRequestTransfer={requestTransfer}
            />
          ) : headerTask ? (
            <TaskHeaderMenu
              key={headerTask.id}
              task={headerTask}
              projects={projects}
              setHistory={setHistory}
              setProjects={setProjects}
              onRequestDeleteTask={handleRequestDeleteChatTask}
            />
          ) : undefined}
          actions={activeProject && !headerTask && !projectListOpen ? (
            !detailCompact && <ProjectConfigurationToggle
              panelOpen={projectConfigurationOpen}
              onTogglePanel={() => setProjectConfigurationOpen(open => !open)}
            />
          ) : headerTask ? (
            <TaskHeaderArtifacts
              key={headerTask.id}
              projects={projects}
              artifacts={activeTaskArtifacts}
              onLocateArtifact={handleLocateArtifact}
              // 产物「上传到项目」：与资料库同一个入口、同一条导入链路（失败提示也一致）
              onUploadArtifactToProject={(artifact, projectId) => {
                startFileImport([{ name: artifact.name, size: parseFileSize(artifact.size) }], "产物", projectId);
                // 导入面板只在「项目 / 资料库」内出现：切到目标项目，才能看到上传进度和落库结果
                handleSelectProject(projectId);
              }}
              onCreateProjectForUpload={() => setLibraryCreateProjectOpen(true)}
            />
          ) : undefined}
          projectBreadcrumb={activeProject && headerTask ? { projectName: activeProject.name, taskName: headerTask.title, onSelectProject: () => handleSelectProject(activeProject.id) } : undefined}
          mobile={isMobile}
          sidebarOpen={!isMobile && (sidebarOpen || panelFullscreen)}
          onSidebarToggle={() => setSidebarOpen(o => !o)}
          onNewChat={startNewTask}
        />
        )}
        {libraryEverOpened && (
        <div className={libraryOpen ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
          <Suspense fallback={null}>
          <LibraryView active={libraryOpen} onAddToTask={handleAddLibraryFileToTask} onLocateMessage={handleLocateLibraryFile} workbenchFiles={[...cloudReportLibraryFiles, ...workbenchLibraryFiles]} managedLocalFiles={managedLocalFiles} onRenameWorkbench={renameWorkbenchFromLibrary} onRenameReport={renameReportFromLibrary} onDeleteWorkbench={deleteWorkbenchFromLibrary} onDeleteReport={file=>{if(file.cloudReport)void deleteReport(file.cloudReport.artifact);}} onDeleteDemoFile={deleteDemoFileFromLibrary} onDownloadWorkbench={downloadWorkbenchFromLibrary} onOpenWorkbench={previewLibraryWorkbench} projects={projects.filter(project => !project.archived).map(project => ({ id: project.id, name: project.name }))} onUploadToProject={uploadLibraryFileToProject} onCreateProject={() => setLibraryCreateProjectOpen(true)} />
          </Suspense>
        </div>
        )}
        {libraryOpen ? null : automationOpen
          ? <Suspense fallback={null}><AutomationView tasks={automationTasks} onTasksChange={applyTasks} onLaunchChat={handleLaunchAutomationChat} onRunTask={handleRunAutomationTask} onLocateRun={handleLocateRunRecord} canLocateRun={canLocateRunRecord} navCollapsed={!isMobile && !sidebarOpen} onSidebarToggle={() => setSidebarOpen(o => !o)} onNewChat={startNewTask} conversations={history.map(item => ({ id: item.id, title: item.title }))} projects={projects.filter(project => !project.archived)} onCreateProject={createProject} /></Suspense>
          : archiveOpen
          ? <ProjectArchivePage
              projects={projects}
              tasks={history}
              setProjects={setProjects}
              setHistory={setHistory}
              onRequestDeleteProject={handleRequestDeleteProject}
              onRequestDeleteTask={handleRequestDeleteChatTask}
              onRequestTransfer={requestTransfer}
              onSelectTask={id => { dispatchView({ type: "chat" }); handleSelectHistory(id); }}
            />
          : extensionsOpen
          ? <Suspense fallback={null}><ExtensionsView tab={extensionsTab} onTabChange={setExtensionsTab} onCreateWithAssistant={handleCreateWithAssistant} onUseExtension={handleUseExtension} /></Suspense>
          : projectListOpen
          ? <ProjectListPage
              projects={projects}
              setProjects={setProjects}
              setHistory={setHistory}
              onSelectProject={handleSelectProject}
              onRequestDeleteProject={handleRequestDeleteProject}
              onRequestTransfer={requestTransfer}
            />
          : showConversationView
            ?             <ChatDomainProvider value={chatDomain}>
              <ChatView
              reportProjection={namedReportProjection}
              input={input}
              inputTokens={inputTokens}
              onInputChange={handleInputChange}
              onSend={handleSend}
              onQuote={handleQuoteAttachment}
              onQuoteArtifact={handleQuoteTaskArtifact}
              onDeleteArtifact={deleteChatFileArtifact}
              answerQuotes={answerQuotes}
              onAddAnswerQuote={addAnswerQuote}
              onRemoveAnswerQuote={removeAnswerQuote}
              attachments={attachments}
              onAddFiles={handleAddFiles}
              onRemoveAttachment={handleRemoveAttachment}
              showInput={stage !== "requirement" && stage !== "outline"}
              hasProject={Boolean(activeTaskProject)}
              projectId={activeTaskProject?.id}
              projectFiles={activeTaskProject ? resolveProjectFiles(activeTaskProject.files, isDemoMode) : undefined}
              onOpenPpt={() => setStage("preview")}
              onRegeneratePpt={handleOutlineConfirm}
              pptGeneration={pptGeneration}
              onPptGenerationChange={(selected) => { setPptGeneration(selected); if (selected) setWorkbenchMode(false); }}
              pptPages={pptPages}
              onPptPagesChange={setPptPages}
              workbenchMode={workbenchMode}
              onWorkbenchModeChange={(selected) => { setWorkbenchMode(selected); if (selected) setPptGeneration(false); }}
              liveWorkbenchCard={liveWorkbenchCard}
              pendingConfirmedWorkbenchRun={workbenchCardSeed?.confirmed && !workbenchCardSeed.cardVisible ? workbenchCardSeed.runId : undefined}
              onConfirmedWorkbenchToolVisible={showConfirmedWorkbenchCard}
              onConfirmedWorkbenchCardVisible={openConfirmedWorkbenchPanel}
              onStop={handleStop}
              onOpenAutomation={handleOpenChatAutomation}
              onAutomationOperate={handleChatCardOperate}
              onRenameWorkbenchCard={renameWorkbenchCard}
              onDeleteWorkbenchCard={deleteWorkbenchCard}
              onOpenWorkbench={card => {
                if (!card) {
                  applyWorkbenchDoc(null);
                  setWorkbenchPanelOpen(true);
                  return;
                }
                // spec 路径只有内存结构：重新打开就是把这份 spec 再喂一次 surface。
                if (card.spec) {
                  applyWorkbenchSpec(card.spec);
                  setWorkbenchPanelOpen(true);
                  return;
                }
                if (card.artifactId) {
                  openArtifactById(card.artifactId);
                  return;
                }
                // 旧消息只有 doc：照常显示，同时惰性迁移成 Artifact 并把 id 回填到消息。
                // 迁移失败不阻塞显示，也不改动原消息。
                if (card.doc) {
                  applyWorkbenchDoc(card.doc);
                  const conversationId = activeHistoryIdRef.current;
                  migrateLegacyCard(artifactStore, card).then(artifact => {
                    if (!artifact || !conversationId) return;
                    setWorkbenchSource(artifact.id, { conversationId });
                    applyToConversation(conversationId, prev => prev.map(m =>
                      m.role === "ai" && m.workbench && m.workbench.name === card.name && !m.workbench.artifactId
                        ? { ...m, workbench: { ...m.workbench, artifactId: artifact.id } }
                        : m,
                    ));
                    refreshRecentArtifacts();
                  }).catch(() => {});
                }
                setWorkbenchPanelOpen(true);
              }}
              onOpenConnectors={handleOpenConnectors}
              onManageExtensions={handleOpenExtensions}
              onResolveDeletionApproval={resolveLiveDeletionApproval}
              onRetryApprovalVerification={retryApprovalVerification}
              onConnectorDecision={(conversationId, requestId, decision) => {
                if (!getDemoMode() || activeHistoryIdRef.current !== conversationId) return;
                const epoch = modeSwitchSeq.current;
                const requestKey = `${conversationId}:${requestId}`;
                let request: Message["connectorRequest"];
                applyToConversation(conversationId, prev => {
                  const next = transitionDemoConnector(prev, requestId, decision === "connect" ? "connecting" : "cancelled");
                  if (next !== prev && decision === "connect") request = next.find(m => m.connectorRequest?.id === requestId)?.connectorRequest;
                  return next;
                });
                persistLocalApproval();
                if (decision === "cancel") {
                  connectorWindows.current.get(requestKey)?.();
                  connectorWindows.current.delete(requestKey);
                  return;
                }
                if (!request?.attempt) return;
                const attempt = request.attempt;
                const current = () => getDemoMode() && modeSwitchSeq.current === epoch
                  && Boolean(conversationStore.getState().conversations.find(c => c.id === conversationId)?.messages.some(
                    m => m.connectorRequest?.id === requestId && m.connectorRequest.attempt === attempt
                      && m.connectorRequest.status === "connecting" && m.connectorRequest.demo));
                const finish = (status: "connected" | "failed") => {
                  connectorWindows.current.delete(requestKey);
                  if (!current()) return;
                  if (status === "failed") {
                    applyToConversation(conversationId, prev => transitionDemoConnector(prev, requestId, status, attempt));
                    persistLocalApproval();
                    toast.error(t("连接失败，请重新连接"));
                    return;
                  }
                  const runId = generationRuns.nextRunId();
                  generationRuns.begin(conversationId, runId);
                  applyToConversation(conversationId, prev => transitionDemoConnector(prev, requestId, "connected", attempt, runId));
                  for (let step = 1; step <= CONNECTOR_DEMO_STEPS.length; step++) {
                    generationRuns.schedule(conversationId, runId, () => {
                      if (!getDemoMode() || modeSwitchSeq.current !== epoch) return;
                      applyToConversation(conversationId, prev => advanceDemoConnector(prev, requestId, attempt, step, runId));
                      if (step === CONNECTOR_DEMO_STEPS.length) {
                        generationRuns.clearState(conversationId, runId);
                        persistLocalApproval();
                      }
                    }, step * 1100);
                  }
                };
                const close = openDemoConnectorAuthorization({
                  title: t("连接演示") + " M365",
                  description: t("此窗口仅用于演示，无需登录，也不会连接真实应用。"),
                  successLabel: t("模拟连接成功"), failureLabel: t("模拟连接失败"),
                  current, finish,
                });
                if (close) connectorWindows.current.set(requestKey, close);
                else finish("failed");
              }}
              onChangeIntentConfirmation={(conversationId, group) => {
                applyToConversation(conversationId, prev => group.status === "cancelled"
                  ? cancelIntentConfirmation(prev, group)
                  : prev.map(message => message.intentConfirmation?.id === group.id && message.intentConfirmation.status === "pending"
                    ? { ...message, intentConfirmation: group } : message));
                persistLocalApproval();
              }}
              onSubmitIntentConfirmation={async (conversationId, group) => {
                applyToConversation(conversationId, prev => prev.map(message =>
                  message.intentConfirmation?.id === group.id && message.intentConfirmation.status === "pending"
                    ? { ...message, intentConfirmation: group }
                    : message));
                persistLocalApproval();
                const answer = formatIntentAnswers(group);
                if (answer.length > 8000) {
                  toast.error("回答总长度不能超过 8000 字，请精简后再提交。");
                  return;
                }
                const skipped = group.questions.some(question => group.answers[question.id]?.skipped);
                // 结构化标记随回答回传，服务端验签 + 会话校验后接续原任务，不再靠上一条消息的文字猜意图。
                const continuation = group.continuation
                  ? { token: group.continuation.token, answers: group.answers, skipped }
                  : undefined;
                await handleSend(answer, [], { conversationId, intentConfirmationId: group.id, continuation });
              }}
            />
            </ChatDomainProvider>
          : activeProject
            ? <ProjectHomePage
                project={activeProject}
                projects={projects}
                tasks={history.filter(task => task.projectId === activeProject.id && !task.archived)}
                configurationOpen={projectConfigurationOpen}
                compact={detailCompact}
                setProjects={setProjects}
                setHistory={setHistory}
                onSelectTask={handleSelectHistory}
                onRequestDeleteTask={handleRequestDeleteChatTask}
                onSelectProject={handleSelectProject}
                onStartImport={startFileImport}
                onDeleteProjectFile={deleteProjectFile}
                onPersistProjectFiles={(projectId, files) => {
                  // 面板内非上传的文件改动（改名 / 停用 / 删除）立即落盘；写失败要明确提示。
                  const demo = getDemoMode();
                  persistProjects(demo, projectsRef.current.map(item => item.id === projectId ? { ...item, files } : item));
                }}
                inputProps={{
                  hasProject: true,
                  projectFiles: resolveProjectFiles(activeProject.files, isDemoMode),
                  value: input,
                  tokens: inputTokens,
                  onChange: handleInputChange,
                  onSend: handleSend,
                  attachments,
                  onAddFiles: handleAddFiles,
                  onRemoveAttachment: handleRemoveAttachment,
                  pptGeneration,
                  onPptGenerationChange: (selected: boolean) => { setPptGeneration(selected); if (selected) setWorkbenchMode(false); },
                  pptPages,
                  onPptPagesChange: setPptPages,
                  workbenchMode,
                  onWorkbenchModeChange: (selected: boolean) => { setWorkbenchMode(selected); if (selected) setPptGeneration(false); },
                  onOpenConnectors: handleOpenConnectors,
                  onManageExtensions: handleOpenExtensions,
                }}
              />
          : <HomeView
              suggestionRounds={rotation.rounds}
              onSuggestionsSeen={markSuggestionsSeen}
              input={input}
              inputTokens={inputTokens}
              onInputChange={handleInputChange}
              onSend={handleSend}
              attachments={attachments}
              onAddFiles={handleAddFiles}
              onRemoveAttachment={handleRemoveAttachment}
              pptGeneration={pptGeneration}
              onPptGenerationChange={(selected) => { setPptGeneration(selected); if (selected) setWorkbenchMode(false); }}
              pptPages={pptPages}
              onPptPagesChange={setPptPages}
              workbenchMode={workbenchMode}
              onWorkbenchModeChange={(selected) => { setWorkbenchMode(selected); if (selected) setPptGeneration(false); }}
              projects={projects}
              selectedProjectId={selectedProjectId}
              onSelectProject={selectHomeProject}
              onCreateProject={project => {
                const id = createProject(project);
                selectHomeProject(id);
              }}
              onOpenConnectors={handleOpenConnectors}
              onManageExtensions={handleOpenExtensions}
            />
        }
        {panelOpen && !panelFullscreen && !panelCompact && (
          <WorkbenchResizeHandle
            key={sharedPreviewRatio ? "file" : "workbench"}
            label={sharedPreviewRatio ? "调整文件预览宽度" : undefined}
            defaultRatio={sharedPreviewRatio ? 0.5 : undefined}
            ratio={splitRatio}
            onRatioChange={sharedPreviewRatio ? setFileRatio : setWorkbenchRatio}
            onResizingChange={setWorkbenchResizing}
            onFoldChange={handleWorkbenchFold}
            onFoldClose={filePreview ? closeFilePreview : workbenchEditing ? undefined : () => setWorkbenchPanelOpen(false)}
          />
        )}
        </div>
        {/* 分栏容器常驻（宽度 0 ↔ 比例%），这样首次展开才有过渡的起始值；
            面板内容按 mounted 延迟卸载，关闭动画播完再销毁。
            全屏时它变成贴右的绝对层（定位参照外层 chat-layout，连顶栏一起盖住），
            只靠动画改宽度：右边缘不动，宽出来的部分朝左吃掉对话区。 */}
        <div
          ref={workbenchPanelRef}
          aria-hidden={!panelVisible}
          data-workbench-panel-wrap
          data-file-preview-wrap={filePreview ? "" : undefined}
          data-workbench-panel-fs={panelFsPhase}
          data-workbench-panel-compact={panelCompact ? "" : undefined}
          className={`flex min-h-0 min-w-0 flex-col overflow-hidden ${
            panelCompact
              ? ""
              : panelFsPhase === "on"
                ? (filePreview || workbenchFsEntry === "grow") ? "workbench-fs-grow" : ""
                : panelFsPhase === "closing" ? "workbench-fs-shrink" : ""
          }`}
          style={(panelCompact ? {
            // 窄屏铺满页：对话区隐藏，工作台占满主内容区
            flex: "1 1 auto",
            width: "100%",
            opacity: 1,
            pointerEvents: "auto",
            transition: "none",
          } : panelFsPhase === "off" ? {
            flex: "0 0 auto",
            // 百分比是相对分栏容器算的，但对话区还有 320px 最小宽度：
            // 窗口不够宽时 25%/75% 会被左栏最小宽顶出容器，把面板右侧（更多/关闭）推出视口。
            // 用 min() 让右栏在窄窗口下让出那部分，两侧合计始终等于容器宽。
            width: panelVisible
              ? `clamp(${WORKBENCH_MIN_WIDTH}px, ${(1 - splitRatio) * 100}%, calc(100% - ${WORKBENCH_MIN_WIDTH}px))`
              : "0%",
            opacity: panelVisible ? 1 : 0,
            pointerEvents: panelVisible ? "auto" : "none",
            // 展开：先把宽度推出来，内容晚 140ms 淡入；收起：内容先退场
            transition: skipPaneMotion
              ? "none"
              : panelVisible
                ? "width 360ms cubic-bezier(0.4, 0, 0.2, 1), opacity 200ms ease-out 120ms"
                : "width 360ms cubic-bezier(0.4, 0, 0.2, 1), opacity 130ms ease-out",
          } : {
            // 全屏层：宽度交给 workbench-fs-grow / workbench-fs-shrink 的关键帧，
            // 这里给的 width 只在「减少动效」把动画关掉时兜底
            position: "absolute",
            top: 0,
            right: 0,
            bottom: 0,
            zIndex: 30,
            width: panelFsPhase === "on"
              ? "100%"
              : `min(${(1 - splitRatio) * 100}%, calc(100% - ${WORKBENCH_MIN_WIDTH}px))`,
            opacity: 1,
            pointerEvents: "auto",
            transition: "none",
            "--wb-fs-from": `${filePreview ? fileFsFrom : workbenchFsFrom}px`,
            "--wb-fs-to": `min(${(1 - splitRatio) * 100}%, calc(100% - ${WORKBENCH_MIN_WIDTH}px))`,
          }) as CSSProperties}
          // 收起动画播完才回分栏：中途切回 flex 会看到一次宽度硬切
          onAnimationEnd={event => {
            if (event.target !== event.currentTarget) return;
            if (event.animationName !== "workbench-fs-shrink") return;
            if (filePreview) setFileFsPhase("off"); else setWorkbenchFsPhase("off");
          }}
        >
          {filePreview && <Suspense fallback={null}>
            <FilePreview key={filePreview.key} request={filePreview} compact={panelCompact} fullscreenPhase={fileFsPhase} splitRatio={splitRatio} fullscreen={fileFsPhase === "on" && !panelCompact} onToggleFullscreen={toggleFileFullscreen} onExitFullscreen={exitFileFullscreen} navCollapsed={!isMobile && !sidebarOpen} onSidebarToggle={() => setSidebarOpen(o => !o)} close={closeFilePreview} onQuoteFile={handleQuotePreviewFile} onDeleteFile={handleDeletePreviewFile} mayDeleteFile={mayDeletePreviewFile} />
          </Suspense>}
          {workbenchMounted && (
            <div className={filePreview ? "hidden" : "contents"}>
            <WorkbenchPanel
              preview={visiblePreview}
              onDrawingStep={recordDrawing}
              doc={workbenchDoc}
              ops={workbenchOps}
              spec={workbenchSpec}
              artifactId={workbenchArtifactId}
              version={workbenchVersion}
              compact={panelCompact}
              fullscreen={workbenchFullscreenActive}
              navCollapsed={!isMobile && !sidebarOpen}
              onSidebarToggle={() => setSidebarOpen(o => !o)}
              onToggleFullscreen={toggleWorkbenchFullscreen}
              onRename={renameArtifact}
              onSave={saveArtifact}
              onEditingChange={setWorkbenchEditing}
              onDelete={deleteArtifact}
              onClose={() => setWorkbenchPanelOpen(false)}
              loading={agentRunning}
            />
            </div>
          )}
        </div>
        </div>
        <CreateProjectDialog
          open={libraryCreateProjectOpen}
          onOpenChange={setLibraryCreateProjectOpen}
          onCreate={project => {
            const id = Date.now();
            setProjects(current => [...current, { ...project, id, files: project.files ?? { sources: [], artifacts: [] } }]);
            handleSelectProject(id);
          }}
        />
        <DeleteProjectDialog
          open={deleteProjectId !== null}
          onOpenChange={open => { if (!open) setDeleteProjectId(null); }}
          onConfirm={handleConfirmDeleteProject}
        />
        <Suspense fallback={null}>
        <DeleteTaskDialog
          open={deleteAutomationTask !== null}
          taskTitle={deleteAutomationTask?.title ?? ""}
          onOpenChange={next => { if (!next) setDeleteAutomationTaskId(null); }}
          onConfirm={confirmDeleteAutomationTask}
        />
        </Suspense>
        <DeleteChatTaskDialog
          open={deleteChatTaskId !== null}
          onOpenChange={next => { if (!next) setDeleteChatTaskId(null); }}
          onConfirm={handleConfirmDeleteChatTask}
        />
        {dragActive && (
          <FileDropOverlay />
        )}
      </div>
      {/* 会话里点自动化卡片 → 右侧详情栏（Figma 9787:71282 / 9925:54837）；
          宽度与响应规则统一走 use-detail-panel-width：默认内容区 50%（320~720，可拖拽），
          内容区不足 640 时铺满内容区（不浮起来），顶部左箭头返回会话 */}
      {chatAutomationTask && (
        <Suspense fallback={null}>
        <AutomationDetailPanel
          task={chatAutomationTask}
          contentAware
          onClose={() => setChatAutomationId(null)}
          onOperate={handleChatAutomationOperate}
          onLocateRun={record => handleLocateRunRecord(chatAutomationTask, record)}
          canLocateRun={record => canLocateRunRecord(chatAutomationTask, record)}
          conversations={history.map(item => ({ id: item.id, title: item.title }))}
          projects={projects.filter(project => !project.archived)}
          onCreateProject={createProject}
          onChange={patch => {
            const targetId = chatAutomationTask.id;
            applyTasks(current => current.map(item => item.id === targetId ? { ...item, ...patch } : item));
            // 卡片上的标题/周期/内容跟着详情栏的修改同步，避免两处不一致
            if (patch.title || patch.cycle || patch.description || patch.schedule || patch.prompt) {
              setMessages(prev => prev.map(message => message.automation?.taskId === targetId
                ? {
                  ...message,
                  automation: {
                    ...message.automation,
                    title: patch.title ?? message.automation.title,
                    cycle: patch.cycle ?? message.automation.cycle,
                    description: patch.description ?? message.automation.description,
                    schedule: patch.schedule ?? message.automation.schedule,
                    prompt: patch.prompt ?? message.automation.prompt,
                  },
                }
                : message));
            }
          }}
        />
        </Suspense>
      )}
      {/* right-hand PPT viewer, shares the row with the chat column */}
      {stage === "preview" && <Suspense fallback={null}><PptPanel onClose={() => setStage("idle")} /></Suspense>}
      {/* panels / preview (z-50, fixed) */}
      {/*  these stay here so they overlay regardless of sidebar */}

      <Suspense fallback={null}>
      <RequirementPanel
        visible={stage === "requirement" && Boolean(pendingPpt)}
        onClose={handleCancelRequirement}
        onConfirm={handleRequirementConfirm}
        initialPages={pptPages}
        selection={pendingPpt?.intentConfirmation?.pptRequirement}
        onSelectionChange={changePptRequirement}
      />
      </Suspense>
    </div>
    <SearchDialog
      open={searchOpen}
      onClose={() => setSearchOpen(false)}
      tasks={history}
      projects={projects}
      // 与侧栏同一套入口：点任务进任务详情，点项目进项目详情（都会切回聊天视图）。
      onOpenTask={id => { dispatchView({ type: "chat" }); handleSelectHistory(id); }}
      onOpenProject={handleSelectProject}
    />
    {/* Figma 9244:31238：选人后统一在 App 层弹确认窗，点确定才真正移交 */}
    <TransferConfirmDialog
      member={transferConfirm?.member ?? null}
      onCancel={() => setTransferConfirm(null)}
      onConfirm={() => {
        if (transferConfirm) {
          const { projectId, member } = transferConfirm;
          setProjects(current => current.map(project => project.id === projectId ? { ...project, owner: member } : project));
          toast.success(`本地示例：项目已移交给${member}`);
        }
        setTransferConfirm(null);
      }}
    />
    {/* 导入面板只在「项目」「资料库」两个导航内出现；切到其他页面仅隐藏，记录与进度保留 */}
    {importTasks && (libraryOpen || projectListOpen || activeProjectId !== null) && (
      <Suspense fallback={null}>
      <ImportTaskPanel
        tasks={importTasks}
        collapsed={importCollapsed}
        onToggleCollapsed={() => setImportCollapsed(current => !current)}
        onRetry={retryImportTask}
        onRetryAll={retryFailedImports}
        onRemove={removeImportTask}
        onClose={resetImports}
      />
      </Suspense>
    )}
    <Toaster position="top-center" />
    </Sheet>
    </PreviewProvider>
  );
}

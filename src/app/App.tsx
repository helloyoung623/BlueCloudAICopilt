import { forwardRef, useState, useReducer, useRef, useEffect, useLayoutEffect, useCallback, useMemo, lazy, Suspense } from "react";
import type { CSSProperties } from "react";
import { motion } from "motion/react";
import svgTask from "@/imports/任务执行过程/svg-tkwirjnqmk";
import svgSearching from "@/imports/搜索中/svg-pcft5f0tqe";
import { PptResultMessage } from "./components/ppt-result";import { DotmCircular2 } from "./components/dotm-circular-2";
import { RadarArcLoader } from "./components/radar-arc-loader";
import { HomeBackground } from "./components/home-background";
import { RichText, RICH_TEXT_CSS, normalizeAiHtml, visibleTextLength, truncateHtmlByVisibleText } from "./components/rich-text";
import { OneDriveCard, OutlookCard, RESULT_CARD_CSS, type OneDriveFile, type OutlookMail, type QuotePayload } from "./components/result-cards";
import { preloadArtifactIcon, SmallTip, TaskArtifactsButton } from "./components/task-artifacts";
import { KubaiIcon, kubaiNameFromUrl } from "./components/kubai-icon";
import type { LocatedTaskArtifact, TaskArtifact } from "./components/task-artifacts";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "./components/ui/dialog";
import { Sheet } from "./components/ui/sheet";
import { useIsMobile } from "./components/ui/use-mobile";
import { OperationMenu } from "./components/operation-menu";
import { AddContentMenu } from "./components/add-content-menu";
import { WorkbenchPanel, type WorkbenchPreview } from "./components/workbench-panel";
import { WorkbenchResizeHandle, WORKBENCH_MIN_WIDTH, WORKBENCH_SPLIT_MIN_WIDTH, clampWorkbenchRatio, readWorkbenchRatio, saveWorkbenchRatio } from "./components/workbench-resize-handle";
import { useMediaQuery } from "./components/use-media-query";
import { ProjectInstructionDialog, ProjectMembersDialog, ProjectMemberTag } from "./components/project-settings-dialogs";
import type { ProjectMember } from "./components/project-settings-dialogs";
import { UserAvatar } from "./components/user-avatar";
import { useUserProfile } from "./user-profile";
import { useLocale } from "./i18n";
import { currentModelRequest, ensureDemoModelResult } from "./model-store";
import { AttachmentTray, MessageAttachments, MAX_ATTACHMENTS, formatFileSize, getAttachmentExtension, getAttachmentIcon, getAttachmentValidationError, makeVirtualFile, readFileMeta, readVirtualFile } from "./components/attachment-tray";
import type { ChatAttachment } from "./components/attachment-tray";
import { AttachmentPicker } from "./components/attachment-picker";
import type { AttachmentSource } from "./components/attachment-picker";
import { resolveProjectFiles, ProjectFilesPanel, createCloudSourceFiles, pickSourceFiles } from "./components/project-files";
import type { ProjectFiles } from "./components/project-files";
import { SelectFileDialog } from "./components/select-file-dialog";
import type { CloudSourceTab } from "./components/select-file-dialog";
import type { ImportTask } from "./components/import-task-panel";
import { FileFilterButton, EMPTY_UPLOADER_FILTER, SELF_OWNER } from "./components/file-filter";
import type { FileFormat, FileStatus, TimeFilter, UploaderFilter } from "./components/file-filter";
import { Popover, PopoverAnchor } from "./components/ui/popover";
import { toast } from "./toast";
import { Toaster } from "./components/ui/sonner";
import { type AgentEvent, type AgentSource } from "./agent-client";
import { condenseAutomationTitle } from "./automation-title";
import { resolveCardSample } from "./chat/shortcut-routing.ts";
import { detectIntent } from "../../server/intent.mjs";
import { ListPageHeader } from "./components/list-page-header";
// 自动化的常量/工具/类型直连子模块；组件走 lazy，避免聚合出口把整模块拖进首屏。
import { INITIAL_TASKS as INITIAL_AUTOMATION_TASKS, TASK_OPERATIONS } from "./components/automation/constants";
import { summarizeSchedule, describeSchedule, cardSubtitle, resolveAutomationIcon, automationIconSrc, makeRunRecord, buildDefaultSchedule, runResultPreview } from "./components/automation/utils";
import { useDismissOnOutside } from "./components/automation/hooks";
import type { AutomationIcon, AutomationTask, AutomationCardStatus, ScheduleState, RunRecord } from "./components/automation/types";
import type { AgentRound, HistoryItem, IntentConfirmation, IntentQuestion, LocalDeletionStage, Message, ProcessPreset, ProcessVariant, ToolKind, WorkbenchDoc } from "./chat/types";
import { formatIntentAnswers, intentRoundsOf } from "./chat/intent-confirmation";
import { canRetryUserMessage, derivePendingApprovalTaskIds, deriveRunningTaskIds, findLastIndex, freezePreviousMessages, getAnswerDoneKey, retryUserMessages, sameIdSet, sameSidebarTasks, toInstantMessages, toSidebarTasks } from "./chat/conversation-state";
import {
  claimLocalConversationDeletionDecision,
  createLocalConversationDeletionApproval,
  createLocalConversationDeletionApprovalId,
  createLocalProjectFileDeletionApproval,
  findLocalProjectFileTargets,
  localFileDeletionTargetName,
  removeApprovedLocalProjectFile,
  isLocalFileDeletionRequest,
  LOCAL_DELETION_CLARIFICATION,
  LOCAL_FILE_DELETION_REFUSAL_MESSAGE,
  localDeletionFailureMessage,
  localDeletionResolutionMessage,
  parseLocalConversationDeletionIntent,
  parseLocalDeletionReference,
  resolveLocalDeletionReference,
  restoreLocalDeletionProcesses,
  resolveLocalConversationDeletionTarget,
  validateLocalConversationDeletionTarget,
} from "./chat/browser-deletion";
import { ConversationDomainProvider, useLatestHandlers, useStableValue } from "./chat/conversation-context";
import type { ConversationActions } from "./chat/conversation-context";
import { ChatDomainProvider } from "./chat/chat-domain";
import { useConversationStore } from "./chat/use-conversation-store";
import { clearConversationCaches } from "./chat/run-caches";
import { createDeferredTimers } from "./chat/deferred-timers";
import { finalizeBodyOnlyMessages, finalizeInterruptedMessages, isGenerating } from "./chat/generation-state";
import { useGenerationRuns } from "./chat/use-generation-runs";
import { startAgentStream } from "./chat/agent-stream";
import { checkApprovalStatus, resumeChat } from "./agent-client";
import { pickRunResultIndex, type RunLocateRow } from "./chat/run-locate-target";
import type { OutlinePage, PptPageCount, PptStage } from "./ppt/types";
import { buildAutomationLaunch, type AutomationLaunch, type AutomationLaunchInput } from "./automation/launch";
import { repairLegacyAutomationTargets } from "./automation/target-cleanup";
import { addSourcesToProject, buildImportTasks, parseFileSize } from "./projects/project-files";
import { toolIcon } from "./components/agent-process";
import { intentIcon, runningActionText } from "./chat/execution-process";
import { ChatInput } from "./chat/ChatInput";
import { requestInputFocus } from "./chat/input-focus";
import { buildInputTokenPrefill, requestInputPrefill } from "./chat/input-prefill";
import type { InputToken, InputTokenStyle } from "./chat/input-tokens";
import {
  dropScopeSlots, inputDraftScopeKey, readSlot, resolveInputDraftScope, shouldCarryDraft, writeSlot,
  ROOT_NEW_TASK_SCOPE, type DraftSlots, type InputDraftScope,
} from "./chat/input-drafts";
import { applyEditToRange, deriveEdit, removeSpansById, type DraftEdit, type DraftEditHint, type TrackedRange } from "./chat/draft-edit";
import { buildCreateAssistantPrefill, type CreateAssistantKind } from "./extensions/create-assistant";
import { ChatView } from "./chat/ChatView";
import { storeReportFile } from "./chat/report-file";
import type { ReportFileEvent } from "./chat/report-file";
import type { PickedFile, ProjectFile, ProjectItem } from "./projects/types";
import { deleteFileContent } from "./projects/file-content-store";
import { CreateProjectDialog, ProjectActionsMenu, TaskProjectMoveMenu, TransferConfirmDialog } from "./projects/ProjectViews";
import { ProjectArchivePage, ProjectHeaderActionsHost, ProjectHomePage, ProjectListPage } from "./projects/ProjectPages";
import { SidebarHost } from "./sidebar/SidebarHost";
import { readStoredSidebarWidth, storeSidebarWidth } from "./sidebar/sidebar-width";
import { DeleteChatTaskDialog, DeleteProjectDialog, SearchDialog } from "./dialogs/AppDialogs";
import { HomeView } from "./home/HomeView";
import { ChatHeader, TaskHeaderActions } from "./chat/ChatHeader";
import { appViewReducer, getViewFlags } from "./view-state";
import { DEFAULT_EXTENSIONS_TAB, type ExtensionsTab } from "./extensions/tabs";

// ── 按需加载的页面/弹层 ──────────────────────────────────────────────────────
// 这些模块只在用户点开对应入口后才渲染；拆成独立 chunk，首屏不再下载其代码。
// fallback 用 null：它们出现时容器已就位，不额外占空间、不会让布局跳动。
const AutomationView = lazy(() => import("./components/automation/automation-list").then(m => ({ default: m.AutomationView })));
const AutomationDetailPanel = lazy(() => import("./components/automation/automation-detail-panel").then(m => ({ default: m.AutomationDetailPanel })));
const DeleteTaskDialog = lazy(() => import("./components/automation/delete-task-dialog").then(m => ({ default: m.DeleteTaskDialog })));
const ExtensionsView = lazy(() => import("./extensions/ExtensionsView").then(m => ({ default: m.ExtensionsView })));
const LibraryView = lazy(() => import("./components/library-view").then(m => ({ default: m.LibraryView })));
const PptPanel = lazy(() => import("./components/ppt-panel").then(m => ({ default: m.PptPanel })));
const RequirementPanel = lazy(() => import("./ppt/flow-panels").then(m => ({ default: m.RequirementPanel })));
const OutlinePanel = lazy(() => import("./ppt/flow-panels").then(m => ({ default: m.OutlinePanel })));
const ImportTaskPanel = lazy(() => import("./components/import-task-panel").then(m => ({ default: m.ImportTaskPanel })));


// ── helpers ───────────────────────────────────────────────────────────────────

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
const formatWorkbenchDate = (date: Date): string => formatDateTime(date);

import { readWorkbenchDoc } from "./workbench/doc";
import { docFromOps } from "./workbench/operations";
import { LocalArtifactStore, opsOf } from "./workbench/artifact";
import type { Artifact, ArtifactOperation } from "./workbench/artifact";
import { createArtifactFromDoc, createArtifactFromSpec, readArtifactDoc, saveDocToArtifact, migrateLegacyCard } from "./workbench/artifact-bridge";
import { seedDemoWorkbenches, wantsDemoPreview } from "./workbench/demo-seed";
import { DEMO_WORKBENCH_TASKS } from "./workbench/demo-workbench-data.ts";
import { findWorkbenchMessageIndex, getWorkbenchSource, removeWorkbenchSource, setWorkbenchSource, useWorkbenchSources, workbenchKeyOfCard, workbenchSourceLabel } from "./workbench/workbench-source";
import { triggerTextDownload, workbenchDocToMarkdown, workbenchDownloadFilename, workbenchSpecToJson } from "./workbench/export";
import { SIDEBAR_DEMO_PROJECTS, SIDEBAR_DEMO_TASKS, sidebarDemoNextId, wantsSidebarDemo } from "./sidebar/demo-seed";
import { useDemoMode } from "./demo-mode";
import { getDemoMode, loadJSON, saveJSON, saveDemoSeed, scopedKey, scopedKeyFor, modeScopedStorage, modeStorage, modeSeedStorage, createDemoApprovalTask, createDemoIntentTasks, DEMO_AUTOMATION_TASKS, DEMO_SEED_VERSION, DEMO_TASKS } from "./mode-data.ts";
import { withDemoSendTimes } from "./chat/demo-message-times.ts";
import { formatDateTime } from "./chat/message-time";
import { demoSentText, ensureDemoAutomationSources, resetDemoAutomationSources } from "./automation/demo-source.ts";
import { makeExampleFiles } from "./components/library-example-files";
import type { LibraryFile } from "./components/library-example-files";
import { buildDemoLibrarySources, isUntouchedIntermediateDemoMessages, isUntouchedLegacyDemoMessages, loadSourceLinks, saveSourceLinks, resolveLibraryFileLocation, libraryLocateFailureText, sourceLinkErrorText } from "./components/library-locate";
import { flashLocatedFileCard, flashLocatedRunMessage } from "./components/locate-animation";
import { lockLocateScroll, releaseLocateScroll } from "./components/locate-scroll-lock";
import { toStoredProjects, toStoredProjectsWithContent, fromStoredProjects, loadPendingFileContents, applyFileContents, commitFileContents } from "./projects/project-file-persistence.ts";
import type { StoredProjectItem } from "./projects/project-file-persistence.ts";
import { readPageSpec } from "./workbench/spec";
import { clampWorkbenchName, getNavWorkbench, removeNavWorkbench, renameNavWorkbenchSpec, specWorkbenchKey, updateNavWorkbench, useNavWorkbenchIcons } from "./workbench/navigation-store";
import type { PageSpec } from "./workbench/spec";
import type { WorkbenchCardRef } from "./workbench/artifact-bridge";

// 本地原型用的 ArtifactStore 单例；将来换服务端实现只改这一处。
const artifactStore = new LocalArtifactStore(modeScopedStorage("bluecloud.artifacts.v1"));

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

// 自动化任务不再由前端关键词拦截：是不是「要创建一个定时任务」由模型自己判断，
// 条件不齐时模型先追问，齐了才调 create_automation 工具。前端只接工具结果落库。
// 下面三条是任务卡片下方固定的延展问题（与「自动化任务」页创建入口保持一致）。
const AUTOMATION_FOLLOW_UPS = [
  "这个任务的执行记录在哪里查看？",
  "把执行时间改成每天 09:00",
  "给这个任务设置一个结束时间",
];

// 工具返回的自动化任务参数（server/tools.mjs 的 buildAutomation）→ 前端任务卡片结构
// icon：服务端拿 AI 给的关键词去 icons.kubai.design 检索到的图标（url 走 /api/icon 代理）
type AgentAutomationOutput = { created: boolean; missing?: string[]; question?: string; automation?: { title: string; goal: string; cycle: string; time: string; weekdays: string[]; monthDays: string[]; icon?: { name: string; url: string; page?: string; matched?: string[] } } };

// 「新建自动化任务」弹窗发起的一轮：seed 给服务端补参数，meta 用来还原任务与卡片。
type LaunchAutomationPayload = {
  seed: { title?: string; goal: string; cycle?: string; time: string; weekdays: string[]; monthDays: string[] };
  meta: AutomationLaunch["meta"];
};

// mock files produced by the AI for requests that ask for a document-like output
const buildTaskArtifacts = (text: string): TaskArtifact[] => {
  const extension: TaskArtifact["extension"] | null = /表格|excel|xlsx/i.test(text) ? "xlsx"
    : /word|docx/i.test(text) ? "docx"
      : /代码|网页|html/i.test(text) ? "html"
        : /文档|文件|报告|整理|导出|pdf/i.test(text) ? "pdf"
          : null;
  if (!extension) return [];
  const baseName = text.replace(/[\\/:*?"<>|\s，。！？、；：]/g, "").slice(0, 24) || "整理结果";
  return [{ id: `${Date.now()}-${extension}`, name: `${baseName}.${extension === "html" ? "html" : extension}`, extension, size: "36M" }];
};
const PPT_ARTIFACT_NAME = "信息的分析报告.pptx";

// 演示链路的推荐追问：也按「细节深挖 / 场景延伸 / 行动产出」三条生成，不再用万金油模板。
const RICH_TEXT_FOLLOW_UPS = [
  "H3 和 H4 视觉上差多少？",
  "这套样式怎么用在周报里？",
  "帮我按这套样式写一份周报",
];
const PPT_FOLLOW_UPS = [
  "这套大纲适合什么受众？",
  "每页需要配什么图表？",
  "直接把大纲生成完整PPT",
];
const OUTLOOK_FOLLOW_UPS = [
  "这几封邮件需要我回复吗？",
  "邮件里的附件怎么批量下载？",
  "帮我把邮件要点整理成表格",
];
const ONEDRIVE_FOLLOW_UPS = [
  "这几个文件内容有什么区别？",
  "文件里的数据是最新的吗？",
  "帮我把文件内容整理成摘要文档",
];

// 富文本示例（Figma 2759:15863「HTML」）：发「富文本示例」触发展示，覆盖全部标签。
// 末尾两条是安全探针：script 与 onerror 必须被白名单过滤，不得执行。
const RICH_TEXT_SAMPLE_LEAD = "已为你整理相关内容，要点如下：";
const RICH_TEXT_SAMPLE_HTML = [
  "<h1>蓝云 AI 富文本样式一览</h1>",
  "<p>这是一段<strong>加粗</strong>与<del>删除线</del>混排的正文，还有行内代码 <code>const answer = true</code> 以及一个<a href=\"https://example.com\">示例链接</a>。</p>",
  "<h2>标题层级</h2><h3>第三级</h3><h4>第四级</h4><h5>第五级</h5><h6>第六级</h6>",
  "<hr>",
  "<blockquote><p>引用块内部的正文仍使用正文样式，首段没有额外的上边距。</p><p>第二段引用。</p></blockquote>",
  "<h2>列表</h2>",
  "<ol><li>一级数字项<ol><li>二级字母项<ol><li>三级罗马项<ol><li>四级数字项</li></ol></li></ol></li></ol></li><li>另一个一级项</li></ol>",
  "<ul><li>无序项一</li><li>无序项二</li></ul>",
  "<h2>数据表</h2>",
  "<table><thead><tr><th>项目</th><th>状态</th><th data-align=\"right\">数量</th></tr></thead><tbody><tr><td>文档</td><td>已完成</td><td>128</td></tr><tr><td>表格</td><td>进行中</td><td>16</td></tr></tbody></table>",
  "<h2>代码块</h2>",
  "<pre><code class=\"language-js\">// 这是注释\nfunction greet(name) {\n  const greeting = \"hello\";\n  const count = 42;\n  return greeting + name + count;\n}\nconsole.log(greet(\"蓝云\"));</code></pre>",
  "<p>插图示例：</p><img src=\"/assets/b7105.png\" alt=\"示例图片\" width=\"320\">",
  "<script>window.__ACRT_XSS__ = 1</script>",
  "<img src=\"x\" onerror=\"window.__ACRT_XSS__ = 2\" alt=\"安全探针\">",
].join("\n");
const RICH_TEXT_SAMPLE_PLAIN = [
  "蓝云 AI 富文本样式一览",
  "这是一段加粗与删除线混排的正文，还有行内代码 const answer = true 以及一个示例链接。",
  "标题层级 / 第三级 / 第四级 / 第五级 / 第六级",
  "引用块内部的正文仍使用正文样式，首段没有额外的上边距。第二段引用。",
  "列表：1. 一级数字项  a. 二级字母项  i. 三级罗马项  1. 四级数字项  2. 另一个一级项；无序项一、无序项二。",
  "数据表：项目 / 状态 / 数量；文档 / 已完成 / 128；表格 / 进行中 / 16。",
  "代码块：// 这是注释 / function greet(name) / const greeting = hello / const count = 42 / return greeting + name + count / console.log(greet(蓝云))。",
  "插图示例。",
].join("\n");

// 搜索结果卡片示例（Figma 7279:64072 / 6103:19374）：发「文件卡片」/「邮件卡片」触发
const ONE_DRIVE_SAMPLE: OneDriveFile[] = [
  { name: "2026 产品规划资料库", meta: "张三于 7 月 1 日修改 · 36 MB", kind: "site", highlight: "包含年度 roadmap、产品路线图与评审纪要" },
  { name: "Q3 销售预测.xlsx", meta: "李四于 7 月 3 日修改 · 1.2 MB", kind: "xlsx", highlight: "汇总华东、华南区域 Q3 营收与成本预测" },
  { name: "产品战略发布会.pptx", meta: "王五于 7 月 2 日修改 · 8.4 MB", kind: "pptx", highlight: "包含新产品定位、发布节奏与关键里程碑" },
];
const OUTLOOK_SAMPLE: OutlookMail[] = [
  { sender: "陈思远", title: "关于 2026 产品路线图评审的会议纪要", body: "附件是本周评审的最终版路线图，请查收并确认 Q3 里程碑。", time: "2026年7月3日 10:24", flagged: true, highlight: "请在本周五前确认 Q3 里程碑", avatarColor: 0 },
  { sender: "林悦", title: "Q3 销售预测数据已更新", body: "华东与华南区域数据已合并，请查看附件中的预测表。", time: "2026年7月2日 16:08", highlight: "华东区域预测较上季度增长 12%", avatarColor: 1 },
  { sender: "王建国", title: "产品发布会物料最终确认", body: "主视觉和演示文稿已定稿，麻烦确认后安排上传。", time: "2026年7月1日 09:41", avatarColor: 2 },
];

// 演示链路的执行过程：和真 agent 同一套文案规矩 —— 行动说明用「正在…」，
// 折叠入口是概括动作集合的名词短语，动作行自带动词、不出现工具名与分类前缀。
const buildQueryProcess = (query: string, kind: "outlook" | "onedrive" = "outlook"): ProcessPreset => {
  const topic = query.length > 24 ? `${query.slice(0, 24)}…` : query;
  if (kind === "onedrive") {
    return {
      summary: `正在检索 OneDrive 中与「${topic}」相关的文件`,
      running: "正在检索文件并整理结果",
      title: "文件检索与整理",
      actions: [
        { label: "检索 OneDrive 中的相关文件", icon: "search" },
        { label: "加载文件摘要与更新时间", icon: "react-read" },
        { label: "归纳文件的用途与差异", icon: "react-analyze" },
        { label: "整理成可直接引用的文件清单", icon: "react-summarize" },
      ],
    };
  }
  return {
    summary: `正在检索近一周的邮件并整理关键信息`,
    running: "正在检索邮件并整理结果",
    title: "邮件检索与整理",
    actions: [
      { label: "检索近一周收到的邮件", icon: "search" },
      { label: "加载邮件正文与附件信息", icon: "react-read" },
      { label: "归纳邮件中的关键事项", icon: "react-analyze" },
      { label: "整理成可直接查看的邮件清单", icon: "react-summarize" },
    ],
  };
};

/* 自动化卡片入场动效：底色 → 图标 → 标题 → 副标题 → 扫光 */
// ── root ──────────────────────────────────────────────────────────────────────

// Figma ReAct 图标：文件路径映射（SVG 自带 fill-opacity 0.38，与 T2 文字同色）
// 未选中会话时消息区展示的空数组；保持引用稳定，避免无关更新触发 ChatView 重渲染。
const EMPTY_MESSAGES: Message[] = [];

// 持久化前把不可序列化的 Blob / File / 临时 URL 剥掉：刷新恢复后附件仍按元信息展示，
// 不会把 File 对象序列化成 {} 污染历史数据。真实上传的文件只在内存里，本就不跨刷新。
function stripBlobFromAttachment(attachment: ChatAttachment): ChatAttachment {
  const { file: _file, previewUrl: _previewUrl, ...rest } = attachment;
  return rest as unknown as ChatAttachment;
}

function sanitizeConversationsForPersist(conversations: HistoryItem[]): HistoryItem[] {
  return conversations.map(item => ({
    ...item,
    messages: item.messages.map(message => (
      message.attachments?.length
        ? { ...message, attachments: message.attachments.map(stripBlobFromAttachment) }
        : message
    )),
  }));
}

// 服务端重试可跳过轮号，不能把它当作数组下标。旧事件没有轮号时沿用最后一组。
function targetRoundIndex(rounds: { round?: number }[], round?: number) {
  const index = round === undefined ? -1 : rounds.findIndex(item => item.round === round);
  return index < 0 ? rounds.length - 1 : index;
}

// 刷新加载：需要服务端核验的非确定审批不能仅凭 localStorage 永久可信。
// pending / submitted / verifying / 网络或结构失败 / 执行中 / 结果未知 / 记录丢失，
// 以及已处理但 outcome 未知（或旧数据缺 outcome）都必须在加载时重新只读核验；
// 核验前统一降级成 verifying（不渲染审批卡、侧栏也不再算"待确认"）。
// submitted（决定已提交、同批工具尚未执行）是非确定中间态，刷新后必须重新查询，
// 因为它可能已经随同批完成而变成 consumed+真实结果，绝不能凭旧值恢复按钮或说成结果未知。
// 已明确终态（已执行 / 未执行 / 已过期）保持原样，不重复请求。
function approvalNeedsServerVerification(approval: import("./chat/types").ApprovalMessage): boolean {
  // 本地审批刷新后保留 pending，由批准时重新核对目标。
  if (approval.local || approval.demo) return false;
  if (["pending", "submitted", "verifying", "verify_failed", "in_progress", "unknown", "unavailable"].includes(approval.status)) return true;
  if (approval.status === "consumed") return approval.outcome !== "executed" && approval.outcome !== "not_executed";
  return false;
}

function markStoredApprovalsVerifying(conversations: HistoryItem[]): HistoryItem[] {
  return conversations.map(item => ({
    ...item,
    messages: item.messages.map(message => (
      message.approval && approvalNeedsServerVerification(message.approval)
        ? { ...message, approval: { ...message.approval, status: "verifying" as const, submitting: false } }
        : message
    )),
  }));
}

// 资料库示例文件 → 模拟来源任务的种子 / 老数据升级。
// 一致性口径：任务列表与来源关联两处写入任一失败，就回滚到写入前的任务文本并明确提示，
// 绝不留下「关联指向不存在任务」或「任务存在但没有关联」的中间状态。
// 已有链接时尊重用户操作：删掉的任务/消息不复活，用户改过的任务消息不覆盖。
function ensureDemoLibrarySources(conversations: HistoryItem[]): HistoryItem[] {
  const read = loadSourceLinks(true, modeStorage);
  if (!read.ok) {
    toast.error(sourceLinkErrorText(read.error), { id: "library-source-link" });
    return conversations;
  }

  const files = makeExampleFiles().map(({ id, name, source, size }) => ({ id, name, source, size }));
  const built = buildDemoLibrarySources(files, {
    existingLinks: read.links,
    reservedIds: conversations.map(item => item.id),
  });
  const byId = new Map(conversations.map(item => [item.id, item]));
  const sources = new Set(files.map(file => file.source));
  const nextLinks = { ...read.links };
  let nextConversations = conversations;

  if (Object.keys(read.links).length === 0) {
    // 首次种子：只补不存在的任务；已有同 id 任务绝不覆盖。
    const additions = built.conversations
      .filter(item => !byId.has(item.id))
      .map<HistoryItem>(item => ({ id: item.id, title: item.title, messages: item.messages, createdAt: Date.now() }));
    if (additions.length) nextConversations = [...conversations, ...additions];
    Object.assign(nextLinks, built.links);
  } else {
    // 老数据升级：兼容两代旧种子——① 每条文件一条 user/ai 消息；② 一条需求+过程+N 条连续 AI 回复。
    // 只有逐条与旧种子完全一致（用户没增删没改）的任务才换成新对话，链接沿用原任务 id 与锚点。
    // 用户改过 / 删过消息的任务一律不碰：不覆盖、不补回、不伪造 AI 回复、不复活已删内容；
    // 残留的用户附件关联保持原样，定位解析会明确提示「旧版用户上传记录」，绝不跳到用户消息。
    for (const builtTask of built.conversations) {
      if (!sources.has(builtTask.key)) continue;
      const current = byId.get(builtTask.id);
      if (!current) continue;
      const groupFiles = files.filter(file => file.source === builtTask.key);
      if (!groupFiles.length) continue;

      // 未改动的旧任务才升级；其它情况（用户改过、删过、新增过消息）一律保留原样。
      const untouched = current.messages.some(message => message.role === "process")
        ? isUntouchedIntermediateDemoMessages(current.messages, builtTask.key, groupFiles)
        : isUntouchedLegacyDemoMessages(current.messages, groupFiles);
      if (!untouched) continue;
      nextConversations = nextConversations.map(item => item.id === current.id
        ? { ...item, messages: builtTask.messages }
        : item);
      for (const file of groupFiles) if (built.links[file.id]) nextLinks[file.id] = built.links[file.id];
    }
  }

  const tasksChanged = nextConversations !== conversations;
  const linksChanged = JSON.stringify(nextLinks) !== JSON.stringify(read.links);
  if (!tasksChanged && !linksChanged) return conversations;

  const conversationsKey = scopedKeyFor(true, APP_CONVERSATIONS_KEY);
  let originalRaw: string | null = null;
  try {
    originalRaw = modeStorage.getItem(conversationsKey);
  } catch {
    // 读不到原值就不能安全回滚：两处都不要写。
    toast.error("读取演示任务失败，资料库来源未初始化", { id: "library-source-link" });
    return conversations;
  }

  // 先落任务，再落关联：关联不会先于任务出现。
  // 这里跑的是种子注入/升级，属于初始 mock 基线，写进 localStorage 供刷新回退读；
  // 用户后续上传文件等来源关联走 saveSourceLinks(true, modeStorage, ...)，只写内存。
  if (tasksChanged && !saveDemoSeed(conversationsKey, nextConversations)) {
    toast.error("演示任务保存失败，资料库来源未初始化", { id: "library-source-link" });
    return conversations;
  }
  const written = saveSourceLinks(true, modeSeedStorage, nextLinks);
  if (!written.ok) {
    // 回滚任务文本，确保不留孤儿任务；关联写入在 saveSourceLinks 内已失败即未改动。
    // 种子基线（localStorage）和内存一起回滚，否则刷新后会读到写了一半的基线。
    let restored = true;
    try {
      if (originalRaw === null) {
        modeStorage.removeItem(conversationsKey);
        window.localStorage.removeItem(conversationsKey);
      } else {
        modeSeedStorage.setItem(conversationsKey, originalRaw);
      }
    } catch {
      restored = false;
    }
    toast.error(restored
      ? `${sourceLinkErrorText(written.error)}，资料库来源未初始化`
      : "保存来源关联失败，且演示任务回滚失败，请刷新后重试", { id: "library-source-link" });
    return conversations;
  }
  return nextConversations;
}

// 会话/项目数据的存储键（真实模式用原名；演示模式由 scopedKeyFor 加前缀）。
const APP_CONVERSATIONS_KEY = "bluecloud.app.conversations";
const APP_PROJECTS_KEY = "bluecloud.app.projects";

// 空附件列表的稳定引用：作为分槽默认值，避免每次渲染新建数组。
const EMPTY_ATTACHMENTS: ChatAttachment[] = [];
// 空 token 列表的稳定引用：同上，作为内联 token 槽的默认值。
const EMPTY_INPUT_TOKENS: InputToken[] = [];

// 一次发送在「发起」时留在草稿槽里的内容快照。
// 拿凭证要等一次网络请求，等待期间用户可能继续编辑同一槽，也可能把草稿迁到别的槽（换归属）。
// 发送完成时不能整槽清空：那样会删掉用户新写的内容，或者把已经发出去的内容留在新槽里。
// 只能按这份快照精确删除：文字去掉已发送的前缀，token 与附件按 id 删。
type PendingSentDraft = {
  /** 内容当前所在的槽（草稿被迁走时跟着更新） */
  scopeKey: string;
  /** 发送时槽里的原文 */
  text: string;
  /** 发送时槽里的 token id */
  tokenIds: string[];
  /** 发送时槽里的附件 id */
  attachmentIds: string[];
  /**
   * 已发送内容在当前文字里的区间。
   * 发送时草稿占的是整段文字（[0, 长度)），等待期间用户每次编辑都把它推进一次；
   * reliable = false 表示用户改动了它本身，已经分不清哪一段才是发出去的。
   */
  range: TrackedRange;
};

export default function App() {
  const { t } = useLocale();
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
  // 工作台预览分栏：agent 开始生成工作台时打开，关闭后恢复单栏对话
  const [workbenchPanelOpen, setWorkbenchPanelOpen] = useState(false);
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
  const [workbenchCardSeed, setWorkbenchCardSeed] = useState<{ conversationId: number; runId: number; name: string; date: string } | null>(null);
  // 本轮工作台生成失败（服务端 fallbackSpec + debug.failed）：自动收起右侧渲染区，
  // 对话里不挂工作台卡片，也不落 Artifact 进资料库。记下 runId 以便新一轮/关闭时复位。
  const [workbenchFailedRun, setWorkbenchFailedRun] = useState<number | null>(null);
  const [workbenchSpec, setWorkbenchSpec] = useState<PageSpec | null>(null);
  // 当前已保存版本号（P2-0 编辑态显示「当前 v2」）；旧消息没有 Artifact 时为 null。
  const [workbenchVersion, setWorkbenchVersion] = useState<number | null>(null);
  // 最近 Artifact 缓存：用于资料库展示，不依赖首页入口。
  const [recentArtifacts, setRecentArtifacts] = useState<Artifact[]>([]);
  const refreshRecentArtifacts = useCallback(() => {
    artifactStore.list().then(setRecentArtifacts).catch(() => setRecentArtifacts([]));
  }, []);
  useEffect(() => {
    refreshRecentArtifacts();
  }, [refreshRecentArtifacts]);
  const applyWorkbenchDoc = useCallback((
    doc: WorkbenchDoc | null,
    artifactId: string | null = null,
    ops: ArtifactOperation[] | null = null,
    version: number | null = null,
  ) => {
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
  const deleteArtifact = useCallback(() => {
    const specKey = workbenchSpec ? specWorkbenchKey(workbenchSpec) : null;
    if (workbenchArtifactId) {
      artifactStore.remove(workbenchArtifactId).catch(() => {});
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
  const deleteWorkbenchCard = useCallback((card: NonNullable<Message["workbench"]>) => {
    const key = card.artifactId ?? (card.spec ? specWorkbenchKey(card.spec) : null);
    if (key) removeNavWorkbench(key);
    if (card.artifactId) {
      artifactStore.remove(card.artifactId).catch(() => {});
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
  const [pptPages, setPptPages] = useState<PptPageCount>("智能匹配");
  const [stage, setStage] = useState<PptStage>("idle");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // 拖动中禁用宽度过渡：拖动要实时跟手，只有展开/收起才走 200ms 动画
  const [sidebarDragging, setSidebarDragging] = useState(false);
  // 侧边栏宽度：桌面端可拖右边缘调整，记住上次拖到的宽度
  const [sidebarWidth, setSidebarWidth] = useState(() => readStoredSidebarWidth());
  // 工作台响应式：对话区与预览区各需 320px（合计 640）。
  // 侧边栏占位时放不下 → 自动收起侧边栏；收起后仍放不下 → 切到窄屏铺满页（Figma 11301:77566）。
  const workbenchNarrowViewport = useMediaQuery(`(width < ${WORKBENCH_SPLIT_MIN_WIDTH}px)`);
  const workbenchTightWithSidebar = useMediaQuery(`(width < ${sidebarWidth + WORKBENCH_SPLIT_MIN_WIDTH}px)`);
  const sidebarOccupiesSpace = !isMobile && sidebarOpen;
  const workbenchCompact = workbenchPanelOpen && (sidebarOccupiesSpace ? workbenchTightWithSidebar : workbenchNarrowViewport);
  // 窄屏铺满态本身就是整页工作台，不再有全屏/退出全屏；进入该态时退出全屏相位
  const workbenchFullscreenActive = workbenchFsPhase === "on" && !workbenchCompact;
  useEffect(() => {
    if (workbenchCompact && workbenchFsPhase !== "off") setWorkbenchFsPhase("off");
  }, [workbenchCompact, workbenchFsPhase]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [projectConfigurationOpen, setProjectConfigurationOpen] = useState(true);
  // 项目详情页宽度 < 800px 时进入紧凑布局：右侧「指令 / 成员」边栏收起，内容并入「配置」页签
  const [detailCompact, setDetailCompact] = useState(false);
  const detailContentRef = useRef<HTMLDivElement>(null);
  const [activeView, dispatchView] = useReducer(appViewReducer, "chat");
  const activeViewRef = useRef(activeView);
  activeViewRef.current = activeView;
  const { projectListOpen, automationOpen, archiveOpen, extensionsOpen, libraryOpen } = getViewFlags(activeView);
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
  // 输入框内容按「落点」分槽保存：切到别的任务再回来，这一槽里没发出去的内容还在。
  // 槽的划分：已建会话按会话 id；还没建会话的新任务按项目分（根目录单独一槽）。
  // 当前槽由界面状态直接推导，切换落点不需要额外的同步逻辑；
  // 写入一律落到当前槽，所以 A 任务的内容不会跑到 B 任务，各任务各留各的。
  const [inputDrafts, setInputDrafts] = useState<DraftSlots<string>>({});
  const inputDraftsRef = useRef(inputDrafts);
  // 内联 token（技能 / 专家 / 连接器）跟着草稿一起存：切任务再回来，标记还是彩色的。
  const [inputTokenDrafts, setInputTokenDrafts] = useState<DraftSlots<InputToken[]>>({});
  const inputTokenDraftsRef = useRef(inputTokenDrafts);
  const draftScope = resolveInputDraftScope(activeHistoryId, activeProjectId ?? selectedProjectId);
  const draftScopeRef = useRef(draftScope);
  draftScopeRef.current = draftScope;
  const input = readSlot(inputDrafts, draftScope, "");
  const inputTokens = readSlot(inputTokenDrafts, draftScope, EMPTY_INPUT_TOKENS);
  const inputTextRef = useRef(input);
  inputTextRef.current = input;
  // 在途的发送快照：等凭证返回时按快照精确回收「已经发出去的那部分」。
  const pendingSentDraftsRef = useRef<PendingSentDraft[]>([]);
  // 草稿被编辑时，把在途发送的区间跟着推进：
  // 发送时草稿占的是这一槽的整段文字，用户在前面 / 后面插入或删除后，
  // 已发送的那一段也跟着挪位置，回收时才不会删错用户新写的内容。
  const trackDraftEdit = useCallback((key: string, edit: DraftEdit) => {
    pendingSentDraftsRef.current.forEach(item => {
      if (item.scopeKey !== key) return;
      // 位置不可信：已经分不清哪一段才是发出去的那一份，
      // 回收时宁可把用户写的内容留着，也不能误删。
      if (!edit.precise) {
        item.range.reliable = false;
        return;
      }
      applyEditToRange(item.range, edit);
    });
  }, []);
  // 跨槽写入（新任务预填等）显式给目标槽；默认写当前槽。
  // 文字被外部改写时，槽里的内联 token 一并作废（发送后清空、消息回填都走这里）。
  const setInput = useCallback((next: string, scope?: InputDraftScope) => {
    const target = scope ?? draftScopeRef.current;
    const key = inputDraftScopeKey(target);
    const previous = inputDraftsRef.current[key] ?? "";
    if (previous !== next) {
      const edit = deriveEdit(previous, next);
      if (edit) trackDraftEdit(key, edit);
    }
    const slots = inputDraftsRef.current;
    const updated = writeSlot(slots, target, next);
    if (updated !== slots) {
      inputDraftsRef.current = updated;
      setInputDrafts(updated);
    }
    const tokenSlots = inputTokenDraftsRef.current;
    const nextTokenSlots = writeSlot(tokenSlots, target, EMPTY_INPUT_TOKENS);
    if (nextTokenSlots !== tokenSlots) {
      inputTokenDraftsRef.current = nextTokenSlots;
      setInputTokenDrafts(nextTokenSlots);
    }
  }, [trackDraftEdit]);
  // 输入框内容变化：文字与内联 token 一起落槽（两者必须同时更新，token 区间才不会错位）。
  // hint（编辑后的光标 + 编辑前的选区）用来定位这次编辑的位置：
  // 等待发送返回期间用户继续打字时，靠它才能分清「用户新写的字」和「已经发出去的那一段」。
  const handleInputChange = useCallback((text: string, tokens: InputToken[], hint?: DraftEditHint) => {
    const target = draftScopeRef.current;
    const key = inputDraftScopeKey(target);
    const previous = inputDraftsRef.current[key] ?? "";
    if (previous !== text) {
      const edit = deriveEdit(previous, text, hint);
      if (edit) trackDraftEdit(key, edit);
    }
    const slots = inputDraftsRef.current;
    const updated = writeSlot(slots, target, text);
    inputDraftsRef.current = updated;
    setInputDrafts(updated);
    const tokenSlots = inputTokenDraftsRef.current;
    const nextTokenSlots = writeSlot(tokenSlots, target, tokens);
    inputTokenDraftsRef.current = nextTokenSlots;
    setInputTokenDrafts(nextTokenSlots);
  }, [trackDraftEdit]);
  // 自动化任务由 App 持有：点「创建」会进入新会话，自动化页会卸载，任务不能跟着丢
  const [automationTasks, setAutomationTasks] = useState<AutomationTask[]>(INITIAL_AUTOMATION_TASKS);
  // 模型调 create_automation 成功时，任务先落库、卡片先缓存；
  // 等这条回答的 run.end 落地，再把卡片挂到对应的 AI 消息上（卡片必须在回复下方）。
  const pendingAutomation = useRef(new Map<string, NonNullable<Message["automation"]>>());
  // 「新建自动化任务」弹窗发起的一轮：带上弹窗里填好的结构化条件。
  // seed 传给服务端（模型不用再追问、参数以用户填写为准），meta 留在前端保证任务与卡片跟弹窗一致。
  const launchAutomation = useRef(new Map<string, LaunchAutomationPayload>());
  // 本轮下发且已经确认写进本地仓库的调研报告文件（key = 会话:runId）。
  // 只有事务真的提交成功才记进来：写盘失败一律不挂卡片，绝不出现点不开的产物。
  const readyReportFiles = useRef(new Map<string, TaskArtifact[]>());
  // 审批恢复的同步防重：submitting 是 React state（异步），同一 tick 双击时两次读到的都是 false，
  // 会发出两次 /api/chat-resume。用 ref 在发起请求的同一刻同步占位，保证每个 approvalId 只发一次。
  // 发出后不移除（与服务端 processedApprovals 一致）：结果未知时重试可能重复删除，绝不重发。
  const resumeStartedApprovals = useRef(new Set<string>());
  // 浏览器本地会话删除的同步防重：审批决定与删除都在当前前端完成，同一 approvalId 只处理一次。
  const localDeletionLocks = useRef(new Set<string>());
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

  // TaskPanel（文件导入悬浮面板，9753:63653）：状态提到根组件，切换页面不中断；
  // 记录累加不清空，仅在「项目」「资料库」两个导航内展示
  const [importTasks, setImportTasks] = useState<ImportTask[] | null>(null);
  const [importCollapsed, setImportCollapsed] = useState(false);
  const importTimersRef = useRef<number[]>([]);

  // 导入完成的文件写入该任务的目标项目「来源」；经 ref 转发保证读到最新状态
  const appendImportSources = (files: PickedFile[], projectId: number) => {
    setProjects(current => addSourcesToProject(
      current,
      files,
      projectId,
      resolveProjectFiles(current.find(project => project.id === projectId)?.files, getDemoMode()),
      { demo: getDemoMode() },
    ));
  };
  const appendSourcesRef = useRef(appendImportSources);
  appendSourcesRef.current = appendImportSources;

  // 每个导入任务对应的真实内容（blob / url）。重试时不能只剩名字和大小。
  const importContentRef = useRef(new Map<string, PickedFile>());
  const hasContent = (file: PickedFile | undefined) => Boolean(file?.blob || file?.url);

  // 把「已经确认提交」的文件追加到项目来源（不改动其它项目）。
  // 项目在此期间被删掉时返回 null，由调用方如实报失败，而不是假装导入成功。
  // 基底必须按操作开始时的模式取：预置演示项目本身不带 files，演示模式的底稿就是示例文件；
  // 早先这里硬编码成 false（真实模式），上传一个文件就会把原有示例来源整批覆盖掉。
  // 新建项目在 createProject 里已经显式写了空 files，因此不会因为这条兜底被塞进示例数据。
  const appendCommittedSources = (projects: ProjectItem[], projectId: number, files: ProjectFile[], demo: boolean): ProjectItem[] | null => {
    if (!projects.some(project => project.id === projectId)) return null;
    return projects.map(project => {
      if (project.id !== projectId) return project;
      const base = resolveProjectFiles(project.files, demo);
      return { ...project, files: { ...base, sources: [...base.sources, ...files] } };
    });
  };

  const markImportFailed = (task: ImportTask) => {
    setImportTasks(current => current?.map(item => item.id === task.id ? { ...item, status: "failed" as const, failKind: "upload" as const } : item) ?? null);
  };

  // 一批导入的进度：等这一批每个文件都「真的提交并写进来源」后，才提示已添加几个。
  // 之前用固定延时直接提示「已添加 N 个」，内容提交失败时也会跳出来，属于谎报成功。
  const importBatchesRef = useRef(new Map<string, { pending: number; ok: number }>());
  const settleImportBatch = (batchId: string | undefined, ok: boolean) => {
    if (!batchId) return;
    const batch = importBatchesRef.current.get(batchId);
    if (!batch) return;
    batch.pending -= 1;
    if (ok) batch.ok += 1;
    if (batch.pending > 0) return;
    importBatchesRef.current.delete(batchId);
    if (batch.ok) toast.success(`已添加 ${batch.ok} 个文件到来源`);
  };

  // 串行化「提交内容 → 追加来源 → 落盘」整段：并发导入若各自读同一份 projectsRef 快照，
  // 再用 setProjects(具体值) 写回，后完成的会覆盖先完成的，导致丢文件。用 Promise 链保证
  // 每次追加都基于上一次刚写入的最新状态，且写入期间不会插入另一批的落盘。
  type DirectUploadResult = { added: ProjectFile[]; failed: string[]; stale: boolean; saveFailed?: boolean };
  const importCommitChain = useRef<Promise<unknown>>(Promise.resolve());

  // 单个文件延时后写入来源。
  // 真实模式的关键顺序：先把内容真正提交进浏览器文件库/内联（等事务 oncomplete 或内联读取完成），
  // 提交 + 项目数据同步落盘都成功，才算成功并提示 —— 这样「上传后马上刷新」也读得到内容；
  // 任何一步失败就如实标成失败，绝不先显示成「已添加」。
  const finishImportedFile = async (task: ImportTask, file: PickedFile, batchId?: string) => {
    const demo = getDemoMode();
    const switchSeq = modeSwitchSeq.current;
    if (demo) {
      setImportTasks(current => current?.map(item => item.id === task.id ? { ...item, status: "done" } : item) ?? null);
      appendSourcesRef.current([file], task.projectId);
      settleImportBatch(batchId, true);
      return;
    }
    if (!hasContent(file)) {
      markImportFailed(task);
      toast.error(`${task.name} 没有可保存的内容，未加入来源`, { id: "import-content-missing" });
      settleImportBatch(batchId, false);
      return;
    }
    // 内容提交本身也进串行链：并发的多次提交不会同时改写同一份项目数据。
    // 整条链返回 false 表示这一次没有真正写入（切模式 / 失败），由调用方决定提示。
    const commitOne = async (): Promise<boolean> => {
      const { saved, failures } = await commitFileContents(createCloudSourceFiles([file], { demo: false }));
      // 等待提交期间切走了模式 / 又切回来：这次写入针对的已是旧模式，直接作废。
      if (getDemoMode() !== demo || modeSwitchSeq.current !== switchSeq) return false;
      if (failures.length || !saved.length) return false;

      // 串行链保证此刻没有别的导入在写。基于 ref 的最新快照追加，并立刻把 ref 推进到
      // 新快照 —— 这样下一个排队的导入读到的就是「已包含本次文件」的状态，不会互相覆盖。
      const next = appendCommittedSources(projectsRef.current, task.projectId, saved, demo);
      if (!next) return false;
      // 先把「元信息 + 内容引用/内联内容」真正落盘，成功才更新界面状态：
      // 写失败就不加入来源、也不算成功，刷新后更不会冒出读不到内容的条目。
      if (!persistProjects(demo, next)) return false;
      projectsRef.current = next;
      setProjects(next);
      return true;
    };
    const committed = await (importCommitChain.current = importCommitChain.current.then(commitOne, commitOne));

    // 等待期间切过模式：不碰任何状态、也不提示成功（导入面板已被切模式流程清空）。
    if (getDemoMode() !== demo || modeSwitchSeq.current !== switchSeq) {
      settleImportBatch(batchId, false);
      return;
    }
    if (!committed) {
      markImportFailed(task);
      toast.error(`${task.name} 未能保存，请重试`, { id: "import-content-missing" });
      settleImportBatch(batchId, false);
      return;
    }
    setImportTasks(current => current?.map(item => item.id === task.id ? { ...item, status: "done" } : item) ?? null);
    settleImportBatch(batchId, true);
  };

  // 项目详情「上传文件」入口的原子提交。和导入面板共用同一条串行链：
  // 记录开始时的模式/序号，await 内容提交后校验，串行追加到最新状态并同步落盘。
  // 返回真正写入的来源文件列表（空数组 = 失败/切模式），由调用方决定提示成功还是失败。
  const commitDirectUpload = async (
    projectId: number,
    files: ProjectFile[],
  ): Promise<DirectUploadResult> => {
    const demo = getDemoMode();
    const switchSeq = modeSwitchSeq.current;
    const run = async (): Promise<DirectUploadResult> => {
      const { saved, failures } = await commitFileContents(files);
      if (getDemoMode() !== demo || modeSwitchSeq.current !== switchSeq) {
        return { added: [], failed: [], stale: true };
      }
      if (!saved.length) return { added: [], failed: failures, stale: false };
      const next = appendCommittedSources(projectsRef.current, projectId, saved, demo);
      if (!next) return { added: [], failed: [...failures, ...saved.map(file => file.name)], stale: false };
      // 先真正落盘，成功才把文件加入界面：写失败就不加入来源、明确告知失败。
      if (!persistProjects(demo, next)) {
        // persistProjects 已提示「项目数据保存失败」：标出来，让调用方不要再用
        // 「内容未能保存」把这条更具体的失败原因顶掉（全局同时只保留一条 toast）。
        return { added: [], failed: [...failures, ...saved.map(file => file.name)], stale: false, saveFailed: true };
      }
      projectsRef.current = next;
      setProjects(next);
      return { added: saved, failed: failures, stale: false };
    };
    const result = await (importCommitChain.current = importCommitChain.current.then(run, run));
    return result as DirectUploadResult;
  };

  const scheduleImport = (task: ImportTask, file: PickedFile, delay: number, batchId?: string) => {
    const timer = window.setTimeout(() => {
      importTimersRef.current = importTimersRef.current.filter(item => item !== timer);
      void finishImportedFile(task, file, batchId);
    }, delay);
    importTimersRef.current.push(timer);
  };

  const retryImportTask = (id: string) => {
    const task = importTasks?.find(item => item.id === id);
    if (!task) return;
    const content = importContentRef.current.get(id) ?? { name: task.name, size: task.size };
    // 真实模式没有内容就不重试：重试成功只会往来源里塞一个读不出内容的条目。
    if (!getDemoMode() && !hasContent(content)) {
      toast.error(`${task.name} 没有可保存的内容，未加入来源`, { id: "import-content-missing" });
      return;
    }
    setImportTasks(current => current?.map(item => item.id === id ? { ...item, status: "uploading", failKind: undefined } : item) ?? null);
    scheduleImport(task, content, 1500);
  };

  const retryFailedImports = () => {
    const failed = (importTasks ?? []).filter(item => item.status === "failed");
    if (!failed.length) return;
    const demo = getDemoMode();
    const retryable = failed.filter(task => demo || hasContent(importContentRef.current.get(task.id) ?? { name: task.name, size: task.size }));
    if (!retryable.length) {
      toast.error("这些文件没有可保存的内容，未加入来源", { id: "import-content-missing" });
      return;
    }
    setImportTasks(current => current?.map(item => retryable.some(task => task.id === item.id) ? { ...item, status: "uploading", failKind: undefined } : item) ?? null);
    retryable.forEach((task, index) => scheduleImport(
      task,
      importContentRef.current.get(task.id) ?? { name: task.name, size: task.size },
      1200 + index * 500,
    ));
  };

  const startFileImport = (files: PickedFile[], source: CloudSourceTab, projectId: number) => {
    // 演示两种失败态（9544:34251）的规则已抽到 projects/project-files.ts
    const demo = getDemoMode();
    // 真实模式没有内容（既没有 blob 也没有 url）的文件不算导入成功：
    // 只复制名称和大小后提示「已添加」属于谎报，这里直接标成失败并明确提示。
    const contentless = demo ? [] : files.filter(file => !hasContent(file)).map(file => file.name);
    const tasks: ImportTask[] = buildImportTasks(files, source, projectId).map(task =>
      contentless.includes(task.name) ? { ...task, status: "failed" as const, failKind: "upload" as const } : task);
    setImportCollapsed(false);
    // 记录累加：新批次追加在已有记录之后，不覆盖上一批（面板关闭时为 null，等同新建列表）
    setImportTasks(current => [...(current ?? []), ...tasks]);
    const scheduled = tasks.filter(task => task.status === "uploading");
    const batchId = `import-batch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    if (scheduled.length) importBatchesRef.current.set(batchId, { pending: scheduled.length, ok: 0 });
    tasks.forEach((task, index) => {
      importContentRef.current.set(task.id, files[index]);
      if (task.status !== "uploading") return;
      scheduleImport(task, files[index], 1200 + index * 600, batchId);
    });
    // 没有内容的文件立刻说清楚，不等本批其它文件跑完。
    if (contentless.length) {
      toast.error(`${contentless.slice(0, 2).join("、")}${contentless.length > 2 ? ` 等 ${contentless.length} 个文件` : ""}没有可保存的内容，未加入来源`, { id: "import-content-missing" });
    }
  };

  useEffect(() => () => {
    importTimersRef.current.forEach(timer => window.clearTimeout(timer));
    importTimersRef.current = [];
    importContentRef.current.clear();
  }, []);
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
  // 把弹窗里的落点设置收敛成任务字段：选了已有任务直接用它的会话 id。
  // 「新建一个任务」= 就在创建这条自动化任务的那条会话（本次新建的任务）里执行，
  // 由 handleRunAutomationTask 退回 sourceConversationId 兜底；这里不再额外建一条空会话，
  // 否则侧栏会多出一条永远没内容的「xxx（自动化）」，点开一片空白。
  const automationTargetFields = (
    runTarget: AutomationLaunch["meta"]["runTarget"],
    newSessionEachRun: boolean,
  ) => {
    if (!runTarget) return {};
    // 「项目」只在勾选新会话时生效；不勾选时落点会话不挂项目。
    const projectFields = runTarget.projectId !== undefined && newSessionEachRun
      ? { projectId: runTarget.projectId }
      : {};
    // 勾选新会话时每次都新开，不需要落点会话。
    if (newSessionEachRun) return projectFields;
    const chosenId = typeof runTarget.conversationId === "number" ? runTarget.conversationId : undefined;
    return {
      ...projectFields,
      ...(chosenId !== undefined ? { targetConversationId: chosenId } : {}),
    };
  };
  // 运行号、每个会话的生成状态、SSE 控制器和计时器统一由这个控制器按会话管理；
  // App 只把状态快照用于 UI，把事件映射成消息，不再直接持有这些 ref / setState。
  const { states: generationByConversation, controller: generationRuns } = useGenerationRuns();
  // 标记某会话本轮是否已收到真实工具事件：首个 tool.call 到来时清掉本地占位步骤
  const realToolMode = useRef(new Map<number, boolean>());
  // plan.summary 会预置本轮动作（先展示 loading），tool.call 按顺序认领这些动作，
  // 记下每轮已认领数量，避免同一条动作被追加两次。
  const confirmedByRound = useRef(new Map<string, number>());
  // ── 演示 / 真实模式的数据隔离与持久化 ─────────────────────────────────────
  // 开关只有 demo-mode.tsx 一套（useDemoMode）；这里负责把两套主数据（会话 / 项目 /
  // 自动化）按模式分区：切换时先同步保存旧模式、再读取目标模式（内存快照优先，
  // 其次 localStorage，演示模式首次进入注入种子并立即持久化）；随后掐断进行中的生成，
  // 避免迟到的回写落到错误模式。刷新后两套数据仍各自从对应命名空间恢复。
  const { isDemoMode, hasDemoUsage, consumeDemoUsage, usageNotice } = useDemoMode();
  const projectsRef = useRef<ProjectItem[]>(projects);
  projectsRef.current = projects;
  const APP_AUTOMATION_KEY = "bluecloud.app.automation";
  // 演示种子版本号也按模式隔离存放：真实模式不读也不写。
  const APP_DEMO_SEED_VERSION_KEY = "bluecloud.app.demoSeedVersion";

  type ModeSnapshot = { conversations: HistoryItem[]; projects: ProjectItem[]; automationTasks: AutomationTask[] };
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
  // 演示模式「立即执行」刚插进去的运行记录：正文先占位，等这次回答落地后再换成结果预览。
  // 按会话 id 记待收尾的那一条（同一会话连点两次时后一次覆盖前一次）。
  const pendingRunRecord = useRef(new Map<number, { taskId: string; messageIndex: number; recordId?: string }>());
  // 文件内容写入是异步的：按模式各记一个序号，丢掉同一模式里过期的写入。
  // 分模式而不是全局，是为了让「切走旧模式的最后一次落盘」不被新模式的新写入顶掉。
  const projectSaveSeq = useRef<{ real: number; demo: number }>({ real: 0, demo: 0 });

  const loadModeSnapshot = useCallback((demo: boolean): ModeSnapshot => {
    let conversations = loadJSON<HistoryItem[]>(scopedKeyFor(demo, APP_CONVERSATIONS_KEY));
    const storedProjects = loadJSON<StoredProjectItem[]>(scopedKeyFor(demo, APP_PROJECTS_KEY));
    let projects: ProjectItem[] | null = storedProjects ? fromStoredProjects(storedProjects) : null;
    let automationTasks = loadJSON<AutomationTask[]>(scopedKeyFor(demo, APP_AUTOMATION_KEY));
    // 演示模式没有历史数据时注入种子并立即落盘；之后一律以用户操作结果为准，不重复注入。
    let seedOk = true;
    if (demo && conversations === null) {
      // DEMO_TASKS 在侧栏示例之外还带上了每个演示自动化任务的「创建会话」；
      // DEMO_AUTOMATION_TASKS 的运行记录已指向这些会话里的对应消息。
      conversations = DEMO_TASKS;
      projects = SIDEBAR_DEMO_PROJECTS;
      automationTasks = DEMO_AUTOMATION_TASKS;
      if (!saveDemoSeed(scopedKeyFor(demo, APP_CONVERSATIONS_KEY), conversations)) {
        seedOk = false;
        toast.error("演示任务保存失败，资料库来源未初始化", { id: "library-source-link" });
      }
      if (!saveDemoSeed(scopedKeyFor(demo, APP_PROJECTS_KEY), toStoredProjects(projects))) {
        seedOk = false;
        toast.error("演示项目保存失败，请稍后重试", { id: "demo-seed-save" });
      }
      if (!saveDemoSeed(scopedKeyFor(demo, APP_AUTOMATION_KEY), automationTasks)) {
        seedOk = false;
        toast.error("演示自动化任务保存失败，请稍后重试", { id: "demo-seed-save" });
      }
      // 刚注入的就是当前版本，记下版本号，避免下面的迁移逻辑再重建一遍。
      if (seedOk) saveDemoSeed(scopedKeyFor(demo, APP_DEMO_SEED_VERSION_KEY), DEMO_SEED_VERSION);
    }
    // 演示模式的旧种子数据就地升级，只动 id 命中的预置任务，用户新建的任务不碰：
    // ・版本号一致：补齐缺失的创建会话 / 执行过程 / 图钉落点，并校正占位正文；
    // ・版本号不一致：种子改过版（新增失败 / 未执行三态、结果正文），旧落盘数据里多出来的
    //   成功记录不会被上面的补齐删掉，所以整条预置任务按当前种子重建一次。
    if (demo && seedOk && conversations !== null) {
      const storedSeedVersion = loadJSON<number>(scopedKeyFor(true, APP_DEMO_SEED_VERSION_KEY));
      const outdatedSeed = storedSeedVersion !== DEMO_SEED_VERSION;
      const migrated = outdatedSeed
        ? resetDemoAutomationSources(conversations, automationTasks ?? [], DEMO_AUTOMATION_TASKS)
        : ensureDemoAutomationSources(conversations, automationTasks ?? []);
      if (migrated.changed) {
        conversations = migrated.conversations;
        automationTasks = migrated.tasks;
        if (!saveDemoSeed(scopedKeyFor(true, APP_CONVERSATIONS_KEY), conversations)
          || !saveDemoSeed(scopedKeyFor(true, APP_AUTOMATION_KEY), automationTasks)) {
          seedOk = false;
          toast.error("演示自动化任务升级失败，请刷新后重试", { id: "demo-automation-seed" });
        }
      }
      // 旧版演示数据没有两个 mock 工作台的生成任务：按种子版本一次性补齐（用户删过的不复活）；
      // 已存在的种子任务同步换成最新内容（例如补上模拟执行过程），保留项目归属。
      if (seedOk && outdatedSeed) {
        const current = conversations ?? [];
        const seedById = new Map(DEMO_WORKBENCH_TASKS.map(item => [item.id, item]));
        const existingIds = new Set(current.map(item => item.id));
        const additions = DEMO_WORKBENCH_TASKS.filter(item => !existingIds.has(item.id));
        const refreshed = current.map(item => {
          const seed = seedById.get(item.id);
          return seed ? { ...item, title: seed.title, messages: seed.messages, createdAt: item.createdAt ?? seed.createdAt } : item;
        });
        if (additions.length || refreshed.some((item, index) => item !== current[index])) {
          conversations = [...refreshed, ...additions];
          if (!saveDemoSeed(scopedKeyFor(true, APP_CONVERSATIONS_KEY), conversations)) {
            seedOk = false;
            toast.error("演示工作台任务升级失败，请刷新后重试", { id: "demo-workbench-seed" });
          }
        }
      }
      if (seedOk && outdatedSeed) {
        saveDemoSeed(scopedKeyFor(true, APP_DEMO_SEED_VERSION_KEY), DEMO_SEED_VERSION);
      }
    }
    // 资料库示例文件 → 模拟来源任务：种子/升级本函数内一次性落盘（任务 + 关联）。
    // 初始任务都没写成功时跳过，避免关联指向刷新后不存在的任务。
    if (demo && seedOk) {
      conversations = ensureDemoLibrarySources(conversations ?? []);
    }
    const approvalSeedKey = scopedKeyFor(true, "bluecloud.app.demoApprovalSeeded");
    if (demo && seedOk && !loadJSON<boolean>(approvalSeedKey)) {
      const current = conversations ?? [];
      if (!current.some(item => item.messages.some(message => message.approval?.demo))) {
        const nextId = current.reduce((max, item) => Math.max(max, item.id), 0) + 1;
        conversations = [createDemoApprovalTask(nextId), ...current];
      }
      if (saveDemoSeed(scopedKeyFor(true, APP_CONVERSATIONS_KEY), conversations)) saveDemoSeed(approvalSeedKey, true);
    }
    if (demo && seedOk) {
      const current = conversations ?? [];
      const updated = current.map(item => {
        const approval = item.messages.find(message => message.approval?.demo)?.approval;
        if (!approval) return item;
        return { ...item, messages: item.messages.map(message => message.localDeletionProcess?.id === approval.approvalId
          ? { ...message, summary: "好的，我会先去找这个文件。" } : message) };
      });
      if (updated.some((item, index) => item !== current[index])) {
        conversations = updated;
        if (!saveDemoSeed(scopedKeyFor(true, APP_CONVERSATIONS_KEY), conversations)) {
          seedOk = false;
          toast.error("演示任务保存失败，请刷新后重试", { id: "demo-approval-seed" });
        }
      }
    }
    const intentSeedKey = scopedKeyFor(true, "bluecloud.app.demoIntentSeeded");
    if (demo && seedOk && !loadJSON<boolean>(intentSeedKey)) {
      const current = conversations ?? [];
      const nextId = current.reduce((max, item) => Math.max(max, item.id), 0) + 1;
      const existing = new Set(current.flatMap(item => item.messages.flatMap(message => message.intentConfirmation?.demo ? [message.intentConfirmation.id] : [])));
      const additions = createDemoIntentTasks(nextId).filter(item => item.messages.some(message => message.intentConfirmation && !existing.has(message.intentConfirmation.id)));
      conversations = [...additions, ...current];
      if (saveDemoSeed(scopedKeyFor(true, APP_CONVERSATIONS_KEY), conversations)) saveDemoSeed(intentSeedKey, true);
      else toast.error("意图确认演示任务保存失败，请刷新后重试", { id: "demo-intent-seed" });
    }
    if (demo && seedOk) {
      const current = conversations ?? [];
      const updated = current.map(item => {
        const index = item.messages.findIndex(message => {
          const group = message.intentConfirmation;
          return group?.demo && group.id === "demo-intent-single" && group.status === "pending"
            && Object.keys(group.answers).length === 0 && group.questions[0]?.allowOther
            && JSON.stringify(group.questions[0].options) === JSON.stringify(["路演", "汇报", "培训", "会议", "庆典"]);
        });
        if (index < 0) return item;
        const messages = [...item.messages];
        const message = messages[index];
        const group = message.intentConfirmation!;
        messages[index] = { ...message, intentConfirmation: { ...group, questions: group.questions.map((question, i) =>
          i === 0 ? { ...question, options: question.options.slice(0, 4) } : question) } };
        return { ...item, messages };
      });
      if (updated.some((item, index) => item !== current[index])) {
        conversations = updated;
        if (!saveDemoSeed(scopedKeyFor(true, APP_CONVERSATIONS_KEY), conversations)) {
          toast.error("意图确认演示任务更新失败，请刷新后重试", { id: "demo-intent-seed" });
        }
      }
    }
    // 早于「发送时间」落盘的演示数据不会重新种种子：这里只补缺失的 at（不动正文、
    // 不覆盖用户改过的内容），让已有演示会话的操作栏也能看到时间；真实模式不补。
    if (demo) conversations = withDemoSendTimes(conversations ?? []);
    // 刷新 / 切模式加载的 pending 审批必须先核验服务端状态，不能仅凭本地存储显示按钮。
    conversations = markStoredApprovalsVerifying(conversations ?? []);
    return { conversations: conversations ?? [], projects: projects ?? [], automationTasks: automationTasks ?? [] };
  }, []);

  const applyModeSnapshot = useCallback((snapshot: ModeSnapshot) => {
    // 旧版本选「新建一个任务」时额外建过一条「xxx（自动化）」空落点会话：进入界面之前去掉，
    // 落点指回创建任务的那条会话。放在这里是因为刷新加载和模式切换都会经过这一步。
    const { conversations, tasks } = repairLegacyAutomationTargets(snapshot.conversations, snapshot.automationTasks);
    setProjects(snapshot.projects);
    automationTasksRef.current = tasks;
    setAutomationTasks(tasks);
    dispatchConversation({ type: "replace", state: {
      conversations: conversations.map(item => item.messages.some(message => message.localDeletionProcess || message.approval?.local)
        ? { ...item, messages: restoreLocalDeletionProcesses(item.messages) }
        : item),
      activeId: null,
      draft: [],
      unread: new Set<number>(),
      thinking: new Map<number, boolean>(),
      shownRecommendations: new Set<string>(),
    }});
    const maxId = conversations.reduce((max, item) => Math.max(max, item.id), 0);
    nextHistoryId.current = maxId > 0 ? maxId + 1 : 1;
  }, [dispatchConversation]);

  // 项目落盘：先同步写元信息（切模式 / 刷新至少不丢条目），再异步把 Blob 写进 IndexedDB。
  // 返回「同步落盘是否成功」—— 导入流程必须据此才能提示成功，绝不能在写失败时谎报成功。
  // 导入的文件在 commitFileContents 阶段已经把内容确认到 IndexedDB 或内联 data URL，
  // 所以同步这一步落下的就是完整内容，写成功了「立即刷新」就读得到。
  const persistProjects = useCallback((demo: boolean, list: ProjectItem[]): boolean => {
    const key = scopedKeyFor(demo, APP_PROJECTS_KEY);
    const seq = ++projectSaveSeq.current[demo ? "demo" : "real"];
    const previous = loadJSON<StoredProjectItem[]>(key) ?? [];
    // 同步写入：与已有存储合并，内容描述不会被降级成纯元信息。
    const written = saveJSON(key, toStoredProjects(list, previous));
    if (!written) {
      toast.error("项目数据保存失败：浏览器存储空间不足，请清理后重试", { id: "project-save-failed" });
      return false;
    }
    void toStoredProjectsWithContent(list, previous).then(({ projects: stored, failures }) => {
      if (seq !== projectSaveSeq.current[demo ? "demo" : "real"]) return;
      if (!saveJSON(key, stored)) {
        toast.error("项目数据保存失败：浏览器存储空间不足，请清理后重试", { id: "project-save-failed" });
      }
      if (failures.length) {
        const names = failures.slice(0, 2).join("、");
        toast.error(`${names}${failures.length > 2 ? ` 等 ${failures.length} 个文件` : ""}内容保存失败，刷新后可能无法读取`, { id: "project-file-save-failed" });
      }
    });
    return true;
  }, []);

  // 刷新 / 切模式后，内容还在 IndexedDB 里的文件要异步取回来（取不到就标成内容缺失）。
  const hydrateProjectFiles = useCallback((list: ProjectItem[], demo: boolean) => {
    const pending = list.some(project => project.files
      && [...project.files.sources, ...project.files.artifacts].some(file => file.contentPending));
    if (!pending) return;
    void loadPendingFileContents(list).then(({ loaded, missing }) => {
      if (getDemoMode() !== demo) return;
      if (!loaded.size && !missing.length) return;
      setProjects(current => applyFileContents(current, loaded).map(project => project.files
        ? {
          ...project,
          files: {
            sources: project.files.sources.map(file => missing.includes(file.id) && file.contentPending ? { ...file, contentPending: undefined, contentMissing: true } : file),
            artifacts: project.files.artifacts.map(file => missing.includes(file.id) && file.contentPending ? { ...file, contentPending: undefined, contentMissing: true } : file),
          },
        }
        : project));
    });
  }, []);

  useEffect(() => {
    const demo = isDemoMode;
    if (previousDemoMode.current === null) {
      // 首次挂载：只加载当前模式，不把空状态写进另一套。
      previousDemoMode.current = demo;
      const snapshot = loadModeSnapshot(demo);
      modeSnapshots.current[demo ? "demo" : "real"] = snapshot;
      applyModeSnapshot(snapshot);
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
    saveJSON(scopedKeyFor(prev, APP_CONVERSATIONS_KEY), sanitizeConversationsForPersist(currentSnapshot.conversations));
    persistProjects(prev, currentSnapshot.projects);
    saveJSON(scopedKeyFor(prev, APP_AUTOMATION_KEY), currentSnapshot.automationTasks);

    // 2) 读取目标模式：
    //  ・演示模式：不落盘，重新进入就从空内存重建种子，回到初始 mock（用户要求）；
    //    绝不复用 modeSnapshots.current.demo —— 那是上次演示会话的操作结果。
    //  ・真实模式：内存快照优先（保住本会话里还没落盘的文件/附件），否则回退持久化。
    const target = demo
      ? loadModeSnapshot(true)
      : (modeSnapshots.current.real ?? loadModeSnapshot(false));
    modeSnapshots.current[demo ? "demo" : "real"] = target;
    applyModeSnapshot(target);
    hydrateProjectFiles(target.projects, demo);

    // 3) 掐断进行中的生成 / 延迟任务 / 文件导入，避免结果写进错误模式。
    generationRuns.dispose();
    deferredTimers.current.dispose();
    importTimersRef.current.forEach(timer => window.clearTimeout(timer));
    importTimersRef.current = [];
    importContentRef.current.clear();
    setImportTasks(null);
    applyWorkbenchDoc(null);
    closeWorkbenchPanel({ instant: true });
  }, [isDemoMode, loadModeSnapshot, applyModeSnapshot, conversationStore, generationRuns, applyWorkbenchDoc, closeWorkbenchPanel]);

  // 会话 / 项目 / 自动化持续落盘（防抖）。切换瞬间「先写旧模式、再读目标模式」由上面的
  // effect 同步完成，这里的防抖清理会把切换瞬间的过期写入顶掉，最终只留下当前模式的数据。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      saveJSON(scopedKey(APP_CONVERSATIONS_KEY), sanitizeConversationsForPersist(history));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [history, isDemoMode]);

  useEffect(() => {
    const demo = isDemoMode;
    const timer = window.setTimeout(() => {
      // 先同步写元信息（切模式 / 刷新至少不丢条目），再异步把内容写进 IndexedDB。
      persistProjects(demo, projects);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [projects, isDemoMode, persistProjects]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      saveJSON(scopedKey(APP_AUTOMATION_KEY), automationTasks);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [automationTasks, isDemoMode]);

  // 演示模式补两份 mock 工作台；真实模式回到自己那套（各自命名空间）。
  useEffect(() => {
    if (isDemoMode) {
      seedDemoWorkbenches(artifactStore).then(() => refreshRecentArtifacts()).catch(() => refreshRecentArtifacts());
    } else {
      refreshRecentArtifacts();
    }
  }, [isDemoMode, refreshRecentArtifacts]);

  // 附件草稿同样按落点分槽：切到别的任务再回来，已上传的文件还在（预览地址不回收）。
  // 槽的读写都走 writeAttachments：只动指定那一槽，别处的附件不受影响。
  const [attachmentSlots, setAttachmentSlots] = useState<DraftSlots<ChatAttachment[]>>({});
  const attachmentSlotsRef = useRef(attachmentSlots);
  const uploadTimers = useRef(new Map<string, number>());
  const attachments = readSlot(attachmentSlots, draftScope, EMPTY_ATTACHMENTS);
  // 当前槽的附件：ref 里是最新一份，同一批里连续改动不会互相覆盖。
  const currentAttachments = useCallback(() => (
    attachmentSlotsRef.current[inputDraftScopeKey(draftScopeRef.current)] ?? EMPTY_ATTACHMENTS
  ), []);
  const writeAttachments = useCallback((scopeKey: string, updater: (current: ChatAttachment[]) => ChatAttachment[]) => {
    const slots = attachmentSlotsRef.current;
    const current = slots[scopeKey] ?? EMPTY_ATTACHMENTS;
    const next = updater(current);
    if (next === current) return;
    const updated = { ...slots, [scopeKey]: next };
    attachmentSlotsRef.current = updated;
    setAttachmentSlots(updated);
  }, []);
  const replaceAttachments = useCallback((next: ChatAttachment[], scope?: InputDraftScope) => {
    writeAttachments(inputDraftScopeKey(scope ?? draftScopeRef.current), () => next);
  }, [writeAttachments]);
  // 把一槽的附件搬到另一槽：同一个新任务换了归属时，文字和附件一起走。
  const moveAttachments = useCallback((from: InputDraftScope, to: InputDraftScope) => {
    const fromKey = inputDraftScopeKey(from);
    const toKey = inputDraftScopeKey(to);
    const slots = attachmentSlotsRef.current;
    const files = slots[fromKey] ?? EMPTY_ATTACHMENTS;
    if (!files.length) return;
    const updated = {
      ...slots,
      [toKey]: [...(slots[toKey] ?? EMPTY_ATTACHMENTS), ...files],
      [fromKey]: EMPTY_ATTACHMENTS,
    };
    attachmentSlotsRef.current = updated;
    setAttachmentSlots(updated);
  }, []);
  // 附件状态推进要写回「附件当前所在的那一槽」：
  // 草稿换归属后附件被搬到新槽，进度还写回旧槽的话，新槽里的附件会永远停在「上传中」。
  const updateAttachmentEverywhere = useCallback((id: string, updater: (attachment: ChatAttachment) => ChatAttachment) => {
    const slots = attachmentSlotsRef.current;
    let updated = slots;
    for (const [key, files] of Object.entries(slots)) {
      if (!files.some(item => item.id === id)) continue;
      updated = { ...updated, [key]: files.map(item => (item.id === id ? updater(item) : item)) };
    }
    if (updated === slots) return;
    attachmentSlotsRef.current = updated;
    setAttachmentSlots(updated);
  }, []);
  // 发送完成后，从草稿槽里去掉「发送时的那一份内容」：
  // - 文字：按跟踪到的区间精确删除（区间跟着用户每一次编辑推进，不会认错重复的文字）；
  // - token / 附件：按 id 精确删除，用户等待期间新加的保留。
  // 绝不整槽清空，也不靠 indexOf 猜位置：
  // 用户可能新写了和原文一样的字（原文 "alpha"，开头又打了 "alpha NEW "），
  // 猜位置会把用户新写的那一份当成发出去的删掉。
  // 区间跟丢时（用户改了已发送内容本身）只按 id 删 token，其余一个字都不动。
  const releaseSentDraft = useCallback((sent: PendingSentDraft) => {
    // 草稿可能在等待期间被迁到别的槽（换归属）：以 ref 里那份为准，
    // 它的 scopeKey 已经跟着迁移更新过（这里拿到的是同一个对象的最新版本）。
    const tracked = pendingSentDraftsRef.current.find(item => item === sent) ?? sent;
    pendingSentDraftsRef.current = pendingSentDraftsRef.current.filter(item => item !== sent);
    const key = tracked.scopeKey;
    const currentText = inputDraftsRef.current[key] ?? "";
    const currentTokens = inputTokenDraftsRef.current[key] ?? EMPTY_INPUT_TOKENS;
    // 已发送的那一段在当前文字里的位置：区间跟着用户每一次编辑推进，
    // 用户在前面加字、在后面接着写、在中间插 token，位置都不会认错。
    const range = tracked.range;
    const rangeUsable = range.reliable
      && range.end > range.start
      && range.start >= 0
      && range.end <= currentText.length
      && currentText.slice(range.start, range.end) === tracked.text;
    let nextText = currentText;
    let keptTokens = currentTokens;
    if (rangeUsable) {
      const removedStart = range.start;
      const removedEnd = range.end;
      const removedLength = removedEnd - removedStart;
      nextText = currentText.slice(0, removedStart) + currentText.slice(removedEnd);
      // token：只删掉整段落在被删区间里的（它们的文字一起没了，不会变成普通文本）；
      // 被删区间之后的按删除长度平移，之前的位置不动。
      keptTokens = currentTokens
        .filter(token => token.end <= removedStart || token.start >= removedEnd)
        .map(token => (token.start >= removedEnd
          ? { ...token, start: token.start - removedLength, end: token.end - removedLength }
          : token));
    } else {
      // 用户改了已发送的内容本身：已经分不清哪一段才是发出去的，
      // 只按 id 精确删掉发出去的那几枚 token（连同它们自己的文字），其余一个字都不动。
      const removed = removeSpansById(currentText, currentTokens, tracked.tokenIds);
      nextText = removed.text;
      keptTokens = removed.spans;
    }
    if (nextText !== currentText) {
      const slots = inputDraftsRef.current;
      const updated = { ...slots, [key]: nextText };
      inputDraftsRef.current = updated;
      setInputDrafts(updated);
    }
    if (keptTokens !== currentTokens) {
      const tokenSlots = inputTokenDraftsRef.current;
      const updated = { ...tokenSlots, [key]: keptTokens };
      inputTokenDraftsRef.current = updated;
      setInputTokenDrafts(updated);
    }
    // 附件：按 id 精确删（附件不参与文字定位，发出去的就是发出去的）
    const currentFiles = attachmentSlotsRef.current[key] ?? EMPTY_ATTACHMENTS;
    const keptFiles = currentFiles.filter(file => !sent.attachmentIds.includes(file.id));
    if (keptFiles.length !== currentFiles.length) {
      const updated = { ...attachmentSlotsRef.current, [key]: keptFiles };
      attachmentSlotsRef.current = updated;
      setAttachmentSlots(updated);
    }
  }, []);
  // 把一槽的草稿（文字 / token / 附件）整体搬到另一槽：
  // 发送后「新任务」变成会话时，剩下没发出去的草稿要跟着进这个会话，
  // 不能留在「新任务」那一槽里（用户回到新任务会看到一段旧草稿）。
  const moveDraftToScope = useCallback((from: InputDraftScope, to: InputDraftScope) => {
    const fromKey = inputDraftScopeKey(from);
    const toKey = inputDraftScopeKey(to);
    const text = inputDraftsRef.current[fromKey] ?? "";
    const tokens = inputTokenDraftsRef.current[fromKey] ?? EMPTY_INPUT_TOKENS;
    const files = attachmentSlotsRef.current[fromKey] ?? EMPTY_ATTACHMENTS;
    if (!text && !tokens.length && !files.length) return;
    const slots = inputDraftsRef.current;
    const updated = writeSlot(writeSlot(slots, to, text), from, "");
    inputDraftsRef.current = updated;
    setInputDrafts(updated);
    const tokenSlots = inputTokenDraftsRef.current;
    const nextTokenSlots = writeSlot(writeSlot(tokenSlots, to, tokens), from, EMPTY_INPUT_TOKENS);
    inputTokenDraftsRef.current = nextTokenSlots;
    setInputTokenDrafts(nextTokenSlots);
    const attachmentSlots = attachmentSlotsRef.current;
    const nextAttachments = {
      ...attachmentSlots,
      [toKey]: [...(attachmentSlots[toKey] ?? EMPTY_ATTACHMENTS), ...files],
      [fromKey]: EMPTY_ATTACHMENTS,
    };
    attachmentSlotsRef.current = nextAttachments;
    setAttachmentSlots(nextAttachments);
  }, []);
  // 移除附件同样按 id 全槽查找：附件被搬过家时也能正确移除并回收预览地址。
  const removeAttachmentEverywhere = useCallback((id: string) => {
    const slots = attachmentSlotsRef.current;
    let updated = slots;
    for (const [key, files] of Object.entries(slots)) {
      if (!files.some(item => item.id === id)) continue;
      const target = files.find(item => item.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      updated = { ...updated, [key]: files.filter(item => item.id !== id) };
    }
    if (updated === slots) return;
    attachmentSlotsRef.current = updated;
    setAttachmentSlots(updated);
  }, []);
  // 首页项目选择器：
  // - 「还没归项目 ↔ 归到某个项目」是同一个新任务换了归属，草稿（文字 + 附件）跟着走；
  // - 「项目 A ↔ 项目 B」是两个不同的新任务，各留各的，互不携带，也不要互相覆盖。
  const selectHomeProject = useCallback((projectId: number | null) => {
    const current = draftScopeRef.current;
    const next: InputDraftScope = { kind: "new-task", projectId };
    if (shouldCarryDraft(current, next)) {
      const text = inputTextRef.current;
      const files = currentAttachments();
      const tokens = inputTokenDraftsRef.current[inputDraftScopeKey(current)] ?? EMPTY_INPUT_TOKENS;
      const targetText = readSlot(inputDraftsRef.current, next, "");
      const targetFiles = attachmentSlotsRef.current[inputDraftScopeKey(next)] ?? EMPTY_ATTACHMENTS;
      const targetTokens = inputTokenDraftsRef.current[inputDraftScopeKey(next)] ?? EMPTY_INPUT_TOKENS;
      // 目标槽已经有内容就不动：两边各留各的，谁也不覆盖谁。
      if (!targetText && !targetFiles.length && !targetTokens.length && (text || files.length || tokens.length)) {
        const slots = inputDraftsRef.current;
        const updated = writeSlot(writeSlot(slots, next, text), current, "");
        inputDraftsRef.current = updated;
        setInputDrafts(updated);
        // 内联 token 跟着文字一起换归属
        const tokenSlots = inputTokenDraftsRef.current;
        const nextTokenSlots = writeSlot(writeSlot(tokenSlots, next, tokens), current, EMPTY_INPUT_TOKENS);
        inputTokenDraftsRef.current = nextTokenSlots;
        setInputTokenDrafts(nextTokenSlots);
        moveAttachments(current, next);
        // 在途的发送跟着草稿换槽：发出去的内容搬到了新槽，回收时要在新槽里删。
        // 这里就地改 scopeKey（不换对象）：发送流程手里拿的就是同一个对象，换掉就丢了这次迁移。
        const movedKey = inputDraftScopeKey(current);
        const nextKey = inputDraftScopeKey(next);
        pendingSentDraftsRef.current.forEach(item => {
          if (item.scopeKey === movedKey) item.scopeKey = nextKey;
        });
      }
    }
    setSelectedProjectId(projectId);
  }, [currentAttachments, moveAttachments]);
  const [dragActive, setDragActive] = useState(false);
  const dragDepth = useRef(0);

  // 详情页基准取「左侧主内容区」宽度（不含右侧配置边栏）：
  // 主内容区 = 页面宽 − 左右内边距 32 − 与边栏的间距 16 − 边栏 320；
  // 主内容区 < 800px 时右侧边栏不再常驻，「指令 / 成员」并入「配置」页签。
  // 用固定基准（始终按边栏常驻计算）而非实测主列，避免收起边栏后宽度反增导致反复切换。
  useLayoutEffect(() => {
    const element = detailContentRef.current;
    if (!element) return;
    const update = () => setDetailCompact(element.clientWidth - 368 < 800);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // 清空草稿附件：默认清当前槽，也可以指定槽（发送时清的是「发起发送那一槽」）。
  const clearDraftAttachments = useCallback((revokePreviews: boolean, scope?: InputDraftScope) => {
    const key = inputDraftScopeKey(scope ?? draftScopeRef.current);
    const current = attachmentSlotsRef.current[key] ?? EMPTY_ATTACHMENTS;
    // 只停掉这一槽的上传定时器：别的槽还在上传的附件不能被牵连。
    current.forEach(attachment => {
      const timer = uploadTimers.current.get(attachment.id);
      if (timer) window.clearTimeout(timer);
      uploadTimers.current.delete(attachment.id);
    });
    if (revokePreviews) {
      current.forEach(attachment => {
        if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
      });
    }
    writeAttachments(key, () => EMPTY_ATTACHMENTS);
  }, [writeAttachments]);

  const handleRemoveAttachment = useCallback((id: string) => {
    const timer = uploadTimers.current.get(id);
    if (timer) window.clearTimeout(timer);
    uploadTimers.current.delete(id);
    removeAttachmentEverywhere(id);
  }, [removeAttachmentEverywhere]);

  // 删除会话时回收它那一槽附件：预览地址一起回收，别让删掉的任务还留着文件。
  const forgetAttachmentDrafts = useCallback((ids: readonly number[]) => {
    if (!ids.length) return;
    const scopes = ids.map(id => ({ kind: "conversation", conversationId: id }) as InputDraftScope);
    const slots = attachmentSlotsRef.current;
    scopes.forEach(scope => {
      (slots[inputDraftScopeKey(scope)] ?? []).forEach(attachment => {
        if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
      });
    });
    const updated = dropScopeSlots(slots, scopes);
    attachmentSlotsRef.current = updated;
    setAttachmentSlots(updated);
  }, []);

  const handleAddFiles = useCallback((files: File[]) => {
    const accepted: File[] = [];
    let unsupportedCount = 0;
    let oversizedCount = 0;
    let emptyCount = 0;
    let overLimitCount = 0;

    files.forEach(file => {
      const virtual = readVirtualFile(file);
      if (virtual) {
        // 云盘站点/文件夹等虚拟条目：无真实内容，跳过格式/大小校验，单独构造 ready 附件
        return;
      }
      const validationError = getAttachmentValidationError(file);
      if (validationError === "format") {
        unsupportedCount += 1;
      } else if (validationError === "size") {
        oversizedCount += 1;
      } else if (validationError === "empty") {
        emptyCount += 1;
      } else if (currentAttachments().length + accepted.length >= MAX_ATTACHMENTS) {
        overLimitCount += 1;
      } else {
        accepted.push(file);
      }
    });

    // 本批上传的问题合并成一条提示：同时只允许出现一条 toast，不能一条接一条弹。
    const uploadErrors = [
      unsupportedCount ? `${unsupportedCount} 个文件的格式不支持` : "",
      oversizedCount ? `${oversizedCount} 个文件超过大小限制` : "",
      emptyCount ? `${emptyCount} 个空文件无法上传` : "",
      overLimitCount ? `最多上传 ${MAX_ATTACHMENTS} 个文件` : "",
    ].filter(Boolean);
    if (uploadErrors.length) toast.error(uploadErrors.join("；"));

    const added = accepted.map((file, index): ChatAttachment => {
      const extension = getAttachmentExtension(file.name);
      const image = ["png", "jpg", "jpeg"].includes(extension);
      const meta = readFileMeta(file);
      return {
        id: `${Date.now()}-${index}-${Math.random().toString(36).slice(2)}`,
        file,
        name: file.name,
        size: file.size,
        extension,
        image,
        ...(image ? { previewUrl: URL.createObjectURL(file) } : {}),
        status: "uploading",
        // 来源角标 / 自定义副标题（Outlook 邮件副标题=发件人）/ 云盘条目唯一来源
        ...(meta?.badge ? { badge: meta.badge } : {}),
        ...(meta?.subtitle ? { subtitle: meta.subtitle } : {}),
        ...(meta?.origin ? { origin: meta.origin } : {}),
      };
    });

    // 虚拟条目（站点/文件夹）：直接 ready，带自定义图标与副标题
    const virtuals = files.flatMap((file, index): ChatAttachment[] => {
      const virtual = readVirtualFile(file);
      if (!virtual) return [];
      // 去重：有来源标识时按来源+条目判重（不同站点同名文件夹互不冲突）；否则沿用同名去重
      if (currentAttachments().some(item => virtual.origin
        ? item.origin === virtual.origin
        : item.name === file.name)) return [];
      if (currentAttachments().length + added.length >= MAX_ATTACHMENTS) return [];
      const extension = getAttachmentExtension(file.name);
      return [{
        id: `virtual-${Date.now()}-${index}-${Math.random().toString(36).slice(2)}`,
        file,
        name: file.name,
        size: file.size,
        extension,
        image: false,
        status: "ready",
        icon: virtual.icon,
        subtitle: virtual.subtitle,
        ...(virtual.badge ? { badge: virtual.badge } : {}),
        ...(virtual.origin ? { origin: virtual.origin } : {}),
      }];
    });

    const next = [...added, ...virtuals];
    if (!next.length) return;
    // 附件属于「添加时所在的那一槽」：切到别的任务后上传状态照样推进，回来时是就绪的。
    const scopeKey = inputDraftScopeKey(draftScopeRef.current);
    writeAttachments(scopeKey, current => [...current, ...next]);

    added.forEach(attachment => {
      const markProcessing = window.setTimeout(() => {
        uploadTimers.current.delete(attachment.id);
        // 写回附件当前所在的那一槽：草稿换过归属时，进度要跟着附件走，不能留在旧槽。
        updateAttachmentEverywhere(attachment.id, item => ({ ...item, status: "processing" }));
        const markReady = window.setTimeout(() => {
          uploadTimers.current.delete(attachment.id);
          updateAttachmentEverywhere(attachment.id, item => ({ ...item, status: "ready" }));
        }, 500);
        uploadTimers.current.set(attachment.id, markReady);
      }, 500);
      uploadTimers.current.set(attachment.id, markProcessing);
    });
  }, [currentAttachments, updateAttachmentEverywhere, writeAttachments]);

  useEffect(() => () => {
    uploadTimers.current.forEach(timer => window.clearTimeout(timer));
    // 各槽的预览地址一起回收（切走再回来还要用，所以不能提前回收）。
    Object.values(attachmentSlotsRef.current).flat().forEach(attachment => {
      if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
    });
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
  // 收起后仍不足 640 由 workbenchCompact 切成窄屏铺满页。
  // 窗口变宽或关掉详情栏 / 工作台时，把自己收起的那一次还原（用户手动收起的保持不动）。
  // 会话页里点开的自动化详情栏不参与这条：用户是从会话里的任务卡片点进来的，
  // 这时候左侧导航突然消失会让人以为切走了页面（导航留着，让内容区自己让位）。
  const sidebarOpenRef = useRef(sidebarOpen);
  sidebarOpenRef.current = sidebarOpen;
  const autoCollapsedNav = useRef(false);
  useLayoutEffect(() => {
    if (isMobile) return;
    const workbenchNarrow = window.matchMedia(`(width < ${sidebarWidth + WORKBENCH_SPLIT_MIN_WIDTH}px)`);
    const automationNarrow = window.matchMedia("(max-width: 879px)");
    const sync = () => {
      const needsCollapse = (automationOpen && automationNarrow.matches)
        || (workbenchPanelOpen && workbenchNarrow.matches);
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
  }, [isMobile, automationOpen, workbenchPanelOpen, sidebarWidth]);

  const resetPptFlow = useCallback(() => setStage("idle"), []);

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

  // 审批不能等常规防抖：卡片显示后立即刷新也要保留当前决定。
  const persistLocalApproval = (kind = "审批记录") => {
    const conversations = sanitizeConversationsForPersist(conversationStore.getState().conversations);
    if (!saveJSON(scopedKey(APP_CONVERSATIONS_KEY), conversations)) {
      toast.error(`${kind}未能保存，刷新后可能无法恢复。`, { id: "local-approval-save-failed" });
    }
  };

  // 刷新后需要核验的审批先处于 verifying：向服务端只读核验后决定如何呈现。
  // 核验只查状态，绝不批准 / 恢复 / 执行工具；每次状态需要核验时至多发起一次查询
  // （按 approvalId 同步去重 + 序号防过期响应覆盖），不轮询、不自动重试/恢复；
  // 网络或响应校验失败展示可手动重新查询，不误判成过期。
  const verificationInFlight = useRef(new Set<string>());
  const verificationSeq = useRef(new Map<string, number>());
  const verificationAbort = useRef(new Map<string, AbortController>());
  const applyVerificationResult = useCallback((convId: number, approvalId: string, update: (approval: import("./chat/types").ApprovalMessage) => import("./chat/types").ApprovalMessage) => {
    applyToConversation(convId, prev => prev.map(message => (
      message.approval?.approvalId === approvalId && message.approval.status === "verifying"
        ? { ...message, approval: { ...update(message.approval), submitting: false } }
        : message
    )));
  }, [applyToConversation]);
  const startApprovalVerification = useCallback((convId: number, threadId: string, approvalId: string) => {
    if (verificationInFlight.current.has(approvalId)) return;
    const seq = (verificationSeq.current.get(approvalId) ?? 0) + 1;
    verificationSeq.current.set(approvalId, seq);
    verificationInFlight.current.add(approvalId);
    const controller = new AbortController();
    verificationAbort.current.set(approvalId, controller);
    const isCurrent = () => verificationSeq.current.get(approvalId) === seq;
    void checkApprovalStatus({ threadId, approvalId, signal: controller.signal })
      .then(result => {
        if (!isCurrent()) return;
        if (result.status === "pending") {
          applyVerificationResult(convId, approvalId, approval => ({
            ...approval,
            status: "pending",
            outcome: undefined,
            // 仍待审批时用服务端返回的目标刷新，确保是同一条审批、不伪造新目标。
            ...(result.targetName ? { targetName: result.targetName } : {}),
            ...(result.label ? { label: result.label } : {}),
            ...(result.summary ? { summary: result.summary } : {}),
            ...(result.conversationKey ? { conversationKey: result.conversationKey } : {}),
          }));
        } else if (result.status === "submitted") {
          // 决定已提交、同批危险工具尚未执行：既不能恢复成可点击审批，也不能说成结果未知。
          applyVerificationResult(convId, approvalId, approval => ({ ...approval, status: "submitted", outcome: undefined }));
        } else if (result.status === "consumed") {
          applyVerificationResult(convId, approvalId, approval => ({ ...approval, status: "consumed", outcome: result.outcome ?? "unknown" }));
        } else if (result.status === "expired") {
          applyVerificationResult(convId, approvalId, approval => ({ ...approval, status: "expired", outcome: "not_executed" }));
        } else if (result.status === "in_progress") {
          applyVerificationResult(convId, approvalId, approval => ({ ...approval, status: "in_progress", outcome: undefined }));
        } else if (result.status === "unavailable") {
          applyVerificationResult(convId, approvalId, approval => ({ ...approval, status: "unavailable", outcome: undefined }));
        } else {
          // 200 却返回 invalid：不能当作"记录丢失"这类终态，按核验失败处理供用户重新查询。
          applyVerificationResult(convId, approvalId, approval => ({ ...approval, status: "verify_failed" }));
        }
      })
      .catch(() => {
        if (!isCurrent() || controller.signal.aborted) return;
        applyVerificationResult(convId, approvalId, approval => ({ ...approval, status: "verify_failed" }));
      })
      .finally(() => {
        if (!isCurrent()) return;
        verificationInFlight.current.delete(approvalId);
        if (verificationAbort.current.get(approvalId) === controller) verificationAbort.current.delete(approvalId);
      });
  }, [applyVerificationResult]);
  const retryApprovalVerification = useCallback((convId: number, approvalId: string) => {
    // 只把同一审批重新置为 verifying，由下面的 effect 发起一次新的只读查询；
    // 若还有上一次在途请求先取消，序号 + 去重保证不会并发重复查询或让旧响应覆盖新结果。
    const active = verificationAbort.current.get(approvalId);
    if (active) {
      active.abort();
      verificationAbort.current.delete(approvalId);
      verificationInFlight.current.delete(approvalId);
    }
    applyToConversation(convId, prev => prev.map(message =>
      message.approval?.approvalId === approvalId
        ? { ...message, approval: { ...message.approval, status: "verifying" as const, submitting: false } }
        : message,
    ));
  }, [applyToConversation]);
  useEffect(() => {
    const pending: Array<{ convId: number; threadId: string; approvalId: string }> = [];
    conversationState.conversations.forEach(item => item.messages.forEach(message => {
      if (message.approval?.status === "verifying" && message.approval.threadId && message.approval.approvalId) {
        pending.push({ convId: item.id, threadId: message.approval.threadId, approvalId: message.approval.approvalId });
      }
    }));
    // 有界：本轮只对当前 verifying 且不在途的审批各查一次；不轮询、不自动恢复执行。
    for (const entry of pending) startApprovalVerification(entry.convId, entry.threadId, entry.approvalId);
  }, [conversationState.conversations, startApprovalVerification]);

  // 报告卡片补挂：文件写盘晚于 run.end 时，靠 runId 找回这条回答再挂上去。
  // 找不到（还没落地 / 已被删除 / 这轮被中断）就什么都不做 —— 卡片宁可少挂，也不能挂错消息。
  const attachReportArtifacts = (conversationId: number, forRunId: number, artifacts: TaskArtifact[]) => {
    if (!artifacts.length) return;
    applyToConversation(conversationId, prev => {
      const idx = prev.findIndex(msg => msg.role === "ai" && msg.runId === forRunId);
      if (idx === -1) return prev;
      const existing = prev[idx].artifacts ?? [];
      const added = artifacts.filter(artifact => !existing.some(item => item.id === artifact.id));
      if (!added.length) return prev;
      const next = [...prev];
      next[idx] = { ...next[idx], artifacts: [...existing, ...added] };
      return next;
    });
  };

  const handleSelectHistory = (id: number) => {
    const item = history.find(i => i.id === id);
    if (!item) return;
    setMobileNavigationOpen(false);
    setStage("idle");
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
    if (msg?.role === "user") setInput(msg.text);
  };
  const handleDeleteMessage = (index: number) => {
    const target = messages[index];
    setMessages(prev => prev.filter((_, i) => i !== index));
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
  const handleSend = async (suggestion?: string, sentAttachments: ChatAttachment[] = [], options?: { inputTokens?: Message["inputTokens"]; fromInput?: boolean; automationRun?: boolean; retryFrom?: number; launch?: LaunchAutomationPayload; conversationTitle?: string; forceNewConversation?: boolean; runningLabel?: string; conversationId?: number; intentConfirmationId?: string; continuation?: { token: string; answers: Record<string, unknown>; skipped?: boolean } }) => {
    // 发送目标与草稿清理都绑定「发起发送时」的落点：
    // 拿演示凭证要等一次网络请求，等待期间用户可能切到别的任务并开始输入。
    // 那时既不能清掉新落点的草稿，也不能把这条消息发到新落点去。
    const sendScope = draftScopeRef.current;
    const sendSnapshot = conversationStore.getState();
    const rawText = suggestion ?? input;
    const text = rawText.trim();
    // 发送时移除开头空白，消息中标签的位置也要相应前移。模型仍只接收正文。
    const leading = rawText.length - rawText.trimStart().length;
    const inputTokens = options?.inputTokens?.map(token => ({
      ...token, start: token.start - leading, end: token.end - leading,
    }));
    if (!text) return;
    if (sentAttachments.some(attachment => attachment.status !== "ready")) return;
    // 重试：沿用原用户消息重新跑任务，不追加新消息，也不碰输入框
    const retryFrom = typeof options?.retryFrom === "number" ? options.retryFrom : undefined;
    const isRetry = retryFrom !== undefined;
    const retryConversation = sendSnapshot.conversations.find(item => item.id === (options?.conversationId ?? sendSnapshot.activeId));
    const isIntentAnswer = Boolean(options?.intentConfirmationId) || (retryFrom !== undefined
      && retryConversation?.messages[retryFrom - 1]?.intentConfirmation?.status === "completed");
    const usesDemoUsage = () => getDemoMode() && !isRetry && !options?.automationRun && !options?.launch;
    const blockedUsageMessage = () => usageNotice === "expired" ? t("套餐已过期") : t("演示用量已用完，刷新页面后可继续提问");
    if (usesDemoUsage() && !hasDemoUsage()) {
      toast.error(blockedUsageMessage());
      return;
    }
    const chargeQuestion = () => {
      if (!usesDemoUsage()) return true;
      if (consumeDemoUsage()) return true;
      toast.error(blockedUsageMessage());
      return false;
    };
    // 明确的删除请求和指代在当前浏览器解析，模型不参与目标选择或执行。
    const manual = !isIntentAnswer && !options?.automationRun && !options?.launch
      && !options?.forceNewConversation && options?.conversationId === undefined;
    const deletionReference = manual ? parseLocalDeletionReference(text) : null;
    const conversationDeletion = manual ? parseLocalConversationDeletionIntent(text) : null;
    const fileDeletion = manual && isLocalFileDeletionRequest(text);

    // 本地消息（删除审批 / 文件删除拒绝）共用：未阻止上一轮生成时按暂停同一收尾，
    // 避免迟到事件写入本轮本地消息。
    const interruptLocalPreviousRun = (convId: number) => {
      const previousRun = generationRuns.stateOf(convId);
      if (!isGenerating(previousRun)) return;
      generationRuns.stop(convId);
      generationRuns.clearState(convId, previousRun?.runId);
      applyToConversation(convId, prev => finalizeInterruptedMessages(prev, {
        runId: previousRun?.runId,
        interrupted: true,
      }));
      setStage("idle");
    };

    // 在当前浏览器会话里复用当前会话（没有则新建），并清理本轮输入/模式。
    const prepareLocalConversation = (): number => {
      const live = conversationStore.getState();
      const localProjectId = activeProjectId ?? selectedProjectId;
      let convId: number;
      if (live.activeId === null) {
        convId = nextHistoryId.current++;
        setHistory(h => [{
          id: convId,
          title: text.slice(0, 20),
          createdAt: Date.now(),
          messages: [],
          ...(localProjectId !== null ? { projectId: localProjectId } : {}),
        }, ...h]);
        setActiveHistoryId(convId);
      } else {
        convId = live.activeId;
      }
      interruptLocalPreviousRun(convId);
      return convId;
    };

    if (deletionReference || conversationDeletion || fileDeletion) {
      const live = conversationStore.getState();
      if (isRetry) {
        // 重试不重新建立审批，也不把删除交给模型。
        return;
      }

      if (sentAttachments.length) {
        // 保留未发送的附件与草稿。用户能修改后重新发送。
        toast.error("附件不会作为删除目标。请移除输入框中的附件，再发送要删除的文件或会话完整名称。", { id: "local-delete-attachments" });
        return;
      }
      if (!chargeQuestion()) return;
      const priorMessages = live.conversations.find(item => item.id === live.activeId)?.messages ?? [];
      const demo = getDemoMode();
      const modeSequence = modeSwitchSeq.current;
      const convId = prepareLocalConversation();
      const runId = generationRuns.nextRunId();
      const processId = createLocalConversationDeletionApprovalId();
      setInput("", sendScope);
      clearDraftAttachments(false, sendScope);
      setPptGeneration(false);
      setWorkbenchMode(false);
      setSelectedProjectId(null);
      generationRuns.begin(convId, runId);
      const deletionStarted = Date.now();
      const userMessage: Message = { role: "user", text, inputTokens, at: deletionStarted };
      const process: Message = {
        role: "process", text: "", runId, thinking: true,
        localDeletionProcess: { id: processId, stage: "identify" },
      };
      applyToConversation(convId, prev => [...freezePreviousMessages(prev), userMessage, process]);

      // 两段 UI 布局更新对应两次真实本地检查。查到目标才写入审批并暂停当前任务。
      const sameMode = () => modeSwitchSeq.current === modeSequence && getDemoMode() === demo;
      generationRuns.schedule(convId, runId, () => {
        if (!sameMode()) return;
        applyToConversation(convId, prev => prev.map(message => message.localDeletionProcess?.id === processId
          ? { ...message, localDeletionProcess: { id: processId, stage: "check" } } : message));

        generationRuns.schedule(convId, runId, () => {
          if (!sameMode()) return;
          const current = conversationStore.getState();
          let approval: Message["approval"];
          let notice = LOCAL_DELETION_CLARIFICATION;
          if (deletionReference) {
            approval = resolveLocalDeletionReference(deletionReference, current.conversations, projectsRef.current, live.activeId, priorMessages) ?? undefined;
          } else if (conversationDeletion) {
            const resolution = resolveLocalConversationDeletionTarget(current.conversations, conversationDeletion.targetName);
            if (resolution.kind === "resolved") approval = createLocalConversationDeletionApproval(resolution.target);
            else notice = localDeletionResolutionMessage(resolution);
          } else {
            const targets = findLocalProjectFileTargets(projectsRef.current, localFileDeletionTargetName(text));
            const target = targets.length === 1 ? targets[0] : undefined;
            if (target) approval = createLocalProjectFileDeletionApproval(target.project, target.file);
            else notice = targets.length > 1
              ? "找到多个同名的项目来源文件，文件未删除。请先为目标文件使用唯一名称。"
              : LOCAL_FILE_DELETION_REFUSAL_MESSAGE;
          }
          const stage: LocalDeletionStage = approval ? "waiting" : "needs-target";
          const response: Message = {
            role: "ai",
            text: approval ? "" : notice,
            ...(approval ? { approval } : { needsTypewriter: true, at: Date.now() }),
            instant: true,
          };
          // 等待审批时，Agent 已暂停，不再显示生成中的加载或停止按钮。
          generationRuns.clearState(convId, runId);
          applyToConversation(convId, prev => [
            ...prev.map(message => message.localDeletionProcess?.id === processId
              ? { ...message, thinking: false, waitingApproval: Boolean(approval), processDurationMs: Date.now() - deletionStarted,
                  localDeletionProcess: { id: approval?.approvalId ?? processId, stage } }
              : message),
            response,
          ]);
          persistLocalApproval();
        }, 340);
      }, 240);
      return;
    }
    const workbenchRequest = !isIntentAnswer && !isRetry && workbenchMode ? text : null;
    // 弹窗创建自动化任务时强制开新会话：不能落到用户上一次看的那条任务里
    const forceNew = options?.forceNewConversation === true;
    const targetProjectId = forceNew ? null : (activeProjectId ?? selectedProjectId);
    const shouldGeneratePpt = !isIntentAnswer && !isRetry && (pptGeneration || detectIntent(text).mode === "ppt");
    const runId = generationRuns.nextRunId();
    // 演示入口（模拟失败/模拟提示）、富文本示例、卡片示例都不打真实模型；
    // 其余路径都必须先拿到可用模型 —— 这道拦截放在清空草稿之前，用户输入的内容要原样留在输入框里。
    const sendState: Message["sendState"] = !isIntentAnswer && text.includes("模拟失败") ? "failed" : !isIntentAnswer && text.includes("模拟提示") ? "info" : undefined;
    const isRichSample = !isIntentAnswer && text.includes("富文本示例");
    // 演示模式真实调用智谱：/api/model/demo 换「只允许智谱」的演示凭证（即使浏览器持有完整凭证也不用）；
    // 非演示模式默认 DeepSeek（服务端降级智谱），需已解锁（退出演示模式时验证过）。
    const demoMode = getDemoMode();
    // 快捷入口的示例卡片只在演示模式命中；真实模式这些消息必须走 /api/chat。
    const cardSample = isIntentAnswer ? null : resolveCardSample(text, demoMode);
    // 「立即执行」和普通提问一样真实走模型（演示模式用智谱演示凭证），不发本地模拟流。
    const needsRealModel = !shouldGeneratePpt && !sendState && !isRichSample && !cardSample;
    // 发起发送时草稿槽里是什么，先记一份快照：
    // 等凭证返回时只回收这一份，用户期间新写的字、传的文件、插的 token 都不动。
    // 重试本来就不碰草稿，不用记。
    // 只有「确实来自输入框并且这次真的发出去」的内容才回收：
    // 推荐问题、自动化延迟发送用的都是外部文字，那时输入框里的草稿一个字都不能动。
    const sentScopeKey = inputDraftScopeKey(sendScope);
    const sentText = inputDraftsRef.current[sentScopeKey] ?? "";
    const sentDraftSnapshot: PendingSentDraft | null = (
      !isRetry && options?.fromInput === true
    ) ? {
      scopeKey: sentScopeKey,
      text: sentText,
      tokenIds: (inputTokenDraftsRef.current[sentScopeKey] ?? EMPTY_INPUT_TOKENS)
        .map(token => token.id),
      attachmentIds: (attachmentSlotsRef.current[sentScopeKey] ?? EMPTY_ATTACHMENTS)
        .map(file => file.id),
      // 发送时草稿占的是这一槽的整段文字；之后每次编辑都把这个区间推进一次。
      range: { start: 0, end: sentText.length, reliable: true },
    } : null;
    if (sentDraftSnapshot) pendingSentDraftsRef.current = [...pendingSentDraftsRef.current, sentDraftSnapshot];
    const dropSentDraft = () => {
      if (!sentDraftSnapshot) return;
      pendingSentDraftsRef.current = pendingSentDraftsRef.current.filter(item => item !== sentDraftSnapshot);
    };
    // 演示凭证拿不到时要分清原因：服务端没配签名密钥 / 本机服务没起 / 限流，
    // 都直接说出来，不能只弹一句「暂时不可用」让人反复重试。
    let modelRequest: { model: "zhipu" | "deepseek"; token: string } | null = null;
    let demoFailure: string | null = null;
    if (needsRealModel) {
      if (demoMode) {
        const outcome = await ensureDemoModelResult();
        if ("request" in outcome) modelRequest = outcome.request;
        else demoFailure = outcome.error;
      } else {
        modelRequest = currentModelRequest();
      }
    }
    if (demoMode !== getDemoMode()) {
      // 没发出去：草稿原样留着，凭证请求的结果也不作数。
      dropSentDraft();
      toast.error(t("模式已切换，请重新发送"));
      return;
    }
    if (needsRealModel && !modelRequest) {
      // 没发出去：草稿原样留着，用户改一改还能重试。
      dropSentDraft();
      toast.error(demoMode
        ? (demoFailure || t("演示模式暂时不可用，请稍后重试"))
        : t("模型访问已失效，请重新验证"));
      return;
    }
    const snapshot = conversationStore.getState();
    const explicitConversationId = options?.conversationId;
    if (explicitConversationId !== undefined && !snapshot.conversations.some(item => item.id === explicitConversationId)) {
      dropSentDraft();
      return;
    }
    if (options?.intentConfirmationId && !snapshot.conversations.find(item => item.id === explicitConversationId)?.messages.some(message =>
      message.intentConfirmation && message.intentConfirmation.id === options.intentConfirmationId && message.intentConfirmation.status === "pending")) {
      dropSentDraft();
      return;
    }
    if (!chargeQuestion()) {
      dropSentDraft();
      return;
    }
    // 真实模式下这两条快捷入口涉及尚未接入的能力：交给真实模型说明，不再弹 toast 打断。
    // 重试不应清空用户正在编辑的草稿
    // 等待演示凭证期间用户可能已经切到别的任务并开始输入：
    // 这时只回收「发起发送时那一份」草稿，绝不去动用户当前所在任务的内容。
    // 回收与搬迁都要以「实际落点」为准：
    // 等待期间草稿可能被迁到别的槽（换归属），用户也可能回到原落点写了新的独立草稿。
    // 草稿还在原落点 → 原落点里剩下的就是同一份草稿的后续，可以跟着新会话走；
    // 草稿被搬走了 → 原落点里是用户新写的独立草稿，不能动、不能搬，也不该切走他的页面。
    const sentDraftStillAtOrigin = !sentDraftSnapshot || sentDraftSnapshot.scopeKey === sentScopeKey;
    // 用户还在发起发送时那个落点（模式开关、归属属于这里）。
    const atSendScope = inputDraftScopeKey(draftScopeRef.current) === sentScopeKey;
    // 页面归属要看草稿的实际落点：草稿被搬走时，用户在原落点写的是另一份草稿，
    // 这时切走他的页面就是抢他的界面。
    const stillAtSendScope = atSendScope && sentDraftStillAtOrigin;
    if (!isRetry) {
      // 只回收「发起发送时那一份」：等待期间用户继续编辑的、换归属后迁走的内容都要留住。
      if (sentDraftSnapshot) releaseSentDraft(sentDraftSnapshot);
      // 模式开关是全局状态：用户已经切走时它们属于新落点，不能被这次发送复位。
      if (atSendScope) {
        setPptGeneration(false);
        setWorkbenchMode(false);
      }
      // 发新消息不收起工作台预览：用户可能正对着预览区问下一句，
      // 收起来再被 agent 重新打开会闪一下，也打断了正在看的内容。
    }
    // 自动化任务不再在这里拦截：说「以后每天早上九点提醒我」时，
    // 由模型自己判断是自动化意图 → 条件齐全才调 create_automation 工具，
    // 前端在 tool.result 里落库并挂出任务卡片（条件不齐时模型会先追问，不会走到创建）。
    const historyTitle = options?.conversationTitle?.trim() || text || sentAttachments[0]?.name || "附件会话";
    // 延迟触发的发送（自动化立即执行、失败重试）带显式落点：只写回这个会话，
    // 不看用户此刻在看哪里；原定会话已删除就直接放弃，绝不另建或投到当前会话。
    // 这里只查同步 store：新建会话即使 React 还没提交也已经存在，不会被误判为「已删除」。
    // create a history entry when starting a brand-new conversation
    // 目标会话取「发起发送时」的那一个：等待期间用户切到别的任务，
    // 这条消息也必须回到发起时的落点，不能落到用户后来所在的任务里。
    const isNewConversation = explicitConversationId === undefined && (sendSnapshot.activeId === null || forceNew);
    let conversationId = explicitConversationId ?? (isNewConversation ? null : sendSnapshot.activeId);
    if (conversationId === null) {
      conversationId = nextHistoryId.current++;
      setHistory(h => [{ id: conversationId as number, title: historyTitle.slice(0, 20), createdAt: Date.now(), messages: [], ...(targetProjectId !== null ? { projectId: targetProjectId } : {}) }, ...h]);
      // 用户还在原来的落点：照旧切到新会话。等待期间已经切走就别抢他的界面，
      // 新会话照样建好、消息照样写进去，他在侧栏里点得到。
      if (stillAtSendScope) {
        setActiveHistoryId(conversationId);
        setActiveProjectId(targetProjectId);
      }
    }
    const convId = conversationId;
    if (options?.intentConfirmationId) {
      applyToConversation(convId, prev => prev.map(message => message.intentConfirmation && message.intentConfirmation.id === options.intentConfirmationId
        ? { ...message, intentConfirmation: { ...message.intentConfirmation, status: "completed" as const } }
        : message));
    }
    // 发送把「新任务」变成了会话：剩下没发出去的草稿要跟着进这个会话，
    // 用户在当前会话里能接着写；留在「新任务」那一槽里就成了别的任务的开场白。
    // 只有草稿还在原来那个新任务槽里时才搬：草稿被迁到别的槽时，
    // 原落点里是用户新写的独立草稿，搬过去就是把别的草稿塞进这个会话。
    if (isNewConversation && sentDraftSnapshot && sendScope.kind === "new-task" && sentDraftStillAtOrigin) {
      moveDraftToScope(sendScope, { kind: "conversation", conversationId: convId });
    }
    // 请求上下文在追加本轮消息之前取快照：否则 store 会把刚追加的用户消息也算进去，
    // 请求里就多出一条重复提问。
    const live = conversationStore.getState();
    const ownerMessages = isNewConversation
      ? []
      : (live.conversations.find(item => item.id === convId)?.messages ?? (live.activeId === convId ? live.draft : []));
    // 重试沿用原用户消息：草稿重试要从草稿里取回原消息，不能建完新会话只剩一条空历史。
    const retryBase = isRetry ? (isNewConversation ? snapshot.draft : ownerMessages) : ownerMessages;
    // 该会话的最新运行轮次：切到别的任务不会作废它，只有本会话再发新一轮才会
    generationRuns.claimRun(convId, runId);
    // 弹窗创建自动化任务：这一轮的结构化条件按「会话+轮次」登记，
    // 服务端据此补齐工具参数（模型不用再追问），前端据此保证任务与卡片跟弹窗一致
    if (options?.launch) launchAutomation.current.set(`${convId}:${runId}`, options.launch);
    // 项目选择器属于「用户当前所在落点」：等待期间用户已经切走时，这里复位的是别人的项目。
    if (atSendScope) setSelectedProjectId(null);
    // 演示入口（Figma 9369:50206 用户消息变体）：
    //   「模拟失败」→ 红色感叹号 + 发送失败/重试；「模拟提示」→ info 图标。
    // 二者作为独立消息展示，不进入 AI 流程；其余普通提问保持原样。（sendState 已在前面判定）
    const demoState = sendState;
    // 新一轮消息进来前，先把之前的消息标记成「历史态」（instant）：
    // 旧回答不该再播一次打字 / 卡片入场，否则新消息一落地，上面的 AI 回复看起来像重新加载了一遍。
    // 仍在执行中的 process（thinking）跳过，避免把它切成"恢复进度"态。
    const freezePrevious = freezePreviousMessages;
    if (demoState) {
      const appendUser: (list: Message[]) => Message[] = prev => [...freezePrevious(prev), { role: "user", text, inputTokens, at: Date.now(), attachments: sentAttachments, sendState: demoState }];
      applyToConversation(convId, appendUser);
      return;
    }
    // 富文本示例：跳过 15s 执行过程，直接给出一条覆盖全部标签的 AI 回答
    if (isRichSample) {
      const appendRich: (list: Message[]) => Message[] = prev => [
        ...freezePrevious(prev),
        { role: "user", text, inputTokens, at: Date.now(), attachments: sentAttachments },
        { role: "ai", needsTypewriter: true, at: Date.now(), text: RICH_TEXT_SAMPLE_LEAD, html: RICH_TEXT_SAMPLE_HTML, plainText: RICH_TEXT_SAMPLE_PLAIN, animateRich: true, followUps: RICH_TEXT_FOLLOW_UPS },
      ];
      applyToConversation(convId, appendRich);
      return;
    }
    // 搜索结果卡片示例：和普通提问一样先跑执行过程，结束后再返回 OneDrive / Outlook 卡片
    // 首页推荐问题「找出近一周的邮件」也走 Outlook 邮件卡片演示
    const cardDemo = cardSample;
    const useRealAgent = !shouldGeneratePpt && !cardDemo;
    const processText = text || "处理上传的文件";
    // 同一会话里发起新一轮前，先把上一轮没收尾的残留收掉：断开旧请求、保留已收到的正文、
    // 把没跑完的执行过程标记为「已停止生成」。否则旧轮次会一直转圈，正文也永远打不完。
    // 正文已经发完的上一轮例外：不掐断它的连接，让服务端把剩下的部分（推荐追问）发完；
    // 它迟到的结束事件会被运行号守卫丢弃，不会改到新一轮。
    let keepPreviousStream = false;
    if (!isNewConversation) {
      // 读控制器里的实时状态，不读 React 快照：answer.end 到达即已 phase=idle，
      // 但 React 可能还没提交这一帧，拿旧快照会把「正文已发完、等追问」的上一轮误判成仍在生成，
      // 于是多掐断一条本该自己走完的连接（追问就永远不来了）。与延迟发送同一原则：不等提交。
      const previous = generationRuns.stateOf(convId);
      const wasGenerating = isGenerating(previous);
      const previousRunId = previous?.runId;
      keepPreviousStream = previous?.phase === "idle";
      if (!keepPreviousStream) generationRuns.abort(convId);
      // 上一轮不会再兑现的等待：卡片缓存与弹窗发起参数。真的建出来的卡片挂回上一轮的回答，
      // 没建出来的绝不伪造成功。
      const previousKey = previousRunId !== undefined ? `${convId}:${previousRunId}` : undefined;
      const previousCard = previousKey ? pendingAutomation.current.get(previousKey) : undefined;
      if (previousKey) {
        pendingAutomation.current.delete(previousKey);
        launchAutomation.current.delete(previousKey);
      }
      // 上一轮还在生成中才把它算作「已停止生成」；已经正常结束的轮次保持「任务已完成」。
      applyToConversation(convId, prev => finalizeInterruptedMessages(prev, {
        runId: previousRunId,
        interrupted: wasGenerating,
        automation: previousCard,
      }));
    }
    // 真 agent 链路不预置任何本地工具步骤：模型没发 tool.call 前只显示中性的「正在理解」，
    // 收到真实 tool.call 后才按模型选择的工具追加步骤；若整轮无工具，answer.start 会直接收起这条 process。
    const processStarted = Date.now();
    const initialProcess: Message = shouldGeneratePpt
      ? { role: "process", text: "", thinking: true, variant: "requirement", runId }
      : useRealAgent
        ? {
          role: "process",
          text: "",
          thinking: true,
          variant: "requirement",
          controlledProcess: true,
          runId,
          // 弹窗创建自动化任务：过程里的说话人改成任务口吻（步骤仍由真实工具调用驱动）
          preset: options?.launch
            ? { goal: "好的，我来帮你创建这个自动化任务", running: options.runningLabel ?? "正在思考", actions: [] }
            : { goal: `任务目标：${processText}`, running: options?.runningLabel ?? "正在思考", actions: [] },
        }
        : { role: "process", text: "", thinking: true, variant: "requirement", runId, preset: buildQueryProcess(processText, cardDemo === "onedrive" ? "onedrive" : "outlook") };
    {
      const appendRun: (list: Message[]) => Message[] = prev => {
        // 意图确认提交（含失败后的重试）：把原确认消息的引导文案与回答记录随本轮执行过程一起带走，
        // 过程详情里展示「用户已回答问题」，原确认消息与隐藏回答不再单独占位；
        // 若本轮过程被清掉（如无工具轮或发送失败），旧消息会自动回退独立展示，回答记录不丢。
        const intentSource = isIntentAnswer
          ? [...(isRetry ? prev.slice(0, retryFrom) : prev)].reverse().find(m =>
              m.intentConfirmation && (options?.intentConfirmationId ? m.intentConfirmation.id === options.intentConfirmationId : m.intentConfirmation.status === "completed"))
          : undefined;
        const answeredRound = intentSource?.intentConfirmation
          ? {
              intro: intentSource.plainText || intentSource.text,
              group: { ...intentSource.intentConfirmation, status: "completed" as const },
            }
          : undefined;
        const processWithIntent: Message = answeredRound
          ? { ...initialProcess, answeredIntents: [answeredRound] }
          : initialProcess;
        // 重试：保留原用户消息本身，清掉失败标记后重新挂上执行过程，不追加一条重复提问
        if (isRetry) {
          const source = isNewConversation ? retryBase : prev;
          return retryUserMessages(source, retryFrom!, processWithIntent);
        }
        const hiddenAnswer: Message = { role: "user", text, inputTokens, at: Date.now(), attachments: sentAttachments, ...(isIntentAnswer ? { hidden: true } : {}) };
        // 多轮意图确认：上一轮的同一条执行过程正等着这次确认，回答后继续沿用它，
        // 把本轮引导文案与回答记录追加到过程里（不再另起过程，记录也不会掉到过程外）。
        const waitingIndex = answeredRound
          ? findLastIndex(prev, m => m.role === "process" && m.waitingIntentId === answeredRound.group.id)
          : -1;
        if (waitingIndex !== -1 && answeredRound) {
          const next = freezePrevious(prev);
          const waiting = next[waitingIndex];
          next[waitingIndex] = {
            ...waiting,
            ...initialProcess,
            // freezePrevious 会把等待中的过程标成历史态（instant），但这条过程马上要接着跑新一轮，
            // 退回实时态，新阶段的摘要和步骤才会继续播放打字 / 逐条展示动画。
            instant: false,
            // 等待前的耗时先记着，最后收起时和本轮耗时合在一起显示
            intentElapsedMs: (waiting.intentElapsedMs ?? 0) + (waiting.processDurationMs ?? 0),
            answeredIntents: [...intentRoundsOf(waiting), answeredRound],
            waitingIntentId: undefined,
            // 新一轮重新从空白过程开始记步骤（服务端 round 从 0 重新编号，旧 rounds 留着会串轮）
            rounds: undefined,
            progress: undefined,
            summary: undefined,
            processDurationMs: undefined,
          };
          return [...next, hiddenAnswer];
        }
        return [...freezePrevious(prev), hiddenAnswer, processWithIntent];
      };
      applyToConversation(convId, appendRun);
      if (options?.intentConfirmationId) persistLocalApproval("确认问题");
    }
    // 这一轮进入「生成中」：请求开始 → 正文结束（answer.end）之间，发送按钮是「暂停生成」。
    generationRuns.begin(convId, runId);

    // 普通提问：走真实模型流式输出；PPT / 卡片演示仍保留原模拟链路
    if (useRealAgent) {
      // 上一轮正文已经发完时保留它的连接（让它自己走完）；其余情况在前面已掐断。
      // 旧连接按 runId 单独登记，新一轮登记不会覆盖它，停止/删除/卸载仍能中止。
      realToolMode.current.delete(convId);
      for (const key of [...confirmedByRound.current.keys()]) {
        if (key.startsWith(`${convId}:`)) confirmedByRound.current.delete(key);
      }

      // 上下文要带上这一会话里已经说出口的内容。
      // 正文已结束（answer.end 到了）但这一轮还没收尾（run.end 没到）时，这条回答的状态
      // 还是 streaming，可它其实已经说完了 —— 不能因为状态没收尾就把这段 assistant 正文漏掉，
      // 否则下一轮请求里模型看不到自己上一轮的回答。
      // 重试的上下文截止到原提问之前（原提问作为本轮提问重新附在 messages 末尾）。
      const priorSource = isRetry
        ? retryBase.slice(0, retryFrom!)
        : ownerMessages;
      const prior = priorSource
        .filter(m => (m.role === "user" || m.role === "ai") && !(m.streaming && !m.bodyDone) && !m.sendState)
        // 空白的 assistant 轮次不发给服务端：模型会当成自己说过一句空话。
        .filter(m => m.role === "user" || Boolean((m.plainText || m.text).trim()))
        .map(m => ({ role: (m.role === "ai" ? "assistant" : "user") as "user" | "assistant", content: (m.plainText || m.text).slice(0, 8000) }));
      const attachmentNote = sentAttachments.length ? `[附件：${sentAttachments.map(a => a.name).join("、")}] ` : "";
      const apiMessages = [...prior, { role: "user" as const, content: `${attachmentNote}${text}`.slice(0, 8000) }];

      let aiAppended = false;
      let fullText = "";
      let answerStarted = false;
      let workbenchOpening = Boolean(workbenchRequest);
      // 本轮是不是工作台任务：开关显式发起，或者服务端按用户原话判成工作台意图（intent.mode）。
      // 后者是「说了要做工作台却没进流程」的修复点 —— 面板与卡片都以它为准。
      let workbenchRun = Boolean(workbenchRequest);
      let workbenchDocForRun: WorkbenchDoc | null = null;
      // spec 路径的页面结构：只挂在消息上（刷新即失），不建 Artifact。
      let workbenchSpecForRun: PageSpec | null = null;
      // 新消息只存 artifactId；创建失败时退回旧结构（doc），旧消息本来也只有 doc。
      let workbenchArtifactIdForRun: string | null = null;
      const getWorkbenchCard = (): Message["workbench"] => workbenchRun && (workbenchDocForRun || workbenchSpecForRun)
        ? {
            name: workbenchDocForRun?.name || workbenchSpecForRun?.title || condenseWorkbenchName(workbenchRequest ?? text),
            date: formatWorkbenchDate(new Date()),
            ...(workbenchArtifactIdForRun
              ? { artifactId: workbenchArtifactIdForRun }
              : workbenchSpecForRun
                ? { spec: workbenchSpecForRun }
                : { doc: workbenchDocForRun! }),
          }
        : undefined;
      // 结果自检结论：verify.result 在 answer.start 之前就到，先存着，建消息时带上
      let verifyState: Message["verify"];

      const clearProcessAndFail = () => {
        applyToConversation(convId, prev => {
          const next = prev.filter(m => !(m.role === "process" && m.thinking) && !(m.role === "ai" && m.streaming));
          const lastUser = findLastIndex(next, m => m.role === "user");
          if (lastUser !== -1) next[lastUser] = { ...next[lastUser], sendState: "failed" as const };
          return next;
        });
      };

      // 轮次收尾时如何处置仍在思考的执行过程：
      // - 有真实工具调用 → 收起为已完成的执行过程（「用时 X 秒」，可展开看步骤）；
      // - 没调工具但带着意图确认记录（引导文案 / 用户已回答问题）→ 同样收起保留；
      //   直接删掉过程会让回答记录掉到过程外变成一块裸文本，不再是统一的完成态；
      // - 其余无工具轮 → 直接移除过程，不留下空壳。
      const settleThinkingProcesses = (list: Message[], hadRealTools: boolean, durationMs: number): Message[] => list.flatMap(m => {
        if (!(m.role === "process" && m.thinking)) return [m];
        const intentRounds = intentRoundsOf(m);
        if (!hadRealTools && !intentRounds.length) return [];
        return [{
          ...m,
          thinking: false,
          waitingIntentId: undefined,
          processDurationMs: (m.intentElapsedMs ?? 0) + durationMs,
          // 无工具轮没有 rounds，展开时别把 preset.goal（「任务目标：…」）当过程摘要露出来
          ...(!m.rounds?.length && intentRounds.length ? { summary: m.summary ?? "" } : {}),
        }];
      });

      // 「立即执行」那条运行记录的两种收尾：拿到结果就换成结果预览、落点改到结果消息；
      // 没跑成就标失败并写明原因。绝不能让它停在「成功 + 任务指令」——
      // 那是一条从来没执行过的假记录，图钉点过去也没有结果可定位。
      const settleRunRecord = () => {
        const pending = pendingRunRecord.current.get(convId);
        if (!pending) return;
        pendingRunRecord.current.delete(convId);
        const conversation = conversationStore.getState().conversations.find(item => item.id === convId);
        const answerIndex = conversation ? conversation.messages.length - 1 : -1;
        const answer = answerIndex >= 0 ? conversation!.messages[answerIndex] : undefined;
        if (answer?.role !== "ai") return;
        const text = runResultPreview(answer.text) || "（本轮没有产出正文）";
        applyTasks(current => current.map(item => (item.id !== pending.taskId ? item : {
          ...item,
          records: (item.records ?? []).map(record => record.conversationId === convId && record.messageIndex === pending.messageIndex
            ? { ...record, text, messageIndex: answerIndex }
            : record),
        })));
      };

      const failRunRecord = (reason: string) => {
        const pending = pendingRunRecord.current.get(convId);
        if (!pending) return;
        pendingRunRecord.current.delete(convId);
        applyTasks(current => current.map(item => (item.id !== pending.taskId ? item : {
          ...item,
          records: (item.records ?? []).map(record => record.conversationId === convId && record.messageIndex === pending.messageIndex
            ? { ...record, status: "失败", text: `本轮执行失败：${reason}` }
            : record),
        })));
      };

      // 会话 + runId 守卫和结束事件判定由 agent-stream 服务负责；这里只把事件映射成消息。
      const handleEvent = (event: AgentEvent) => {
        if (event.type === "approval.required") {
          const data = event.data as Record<string, unknown>;
          const approval = { threadId: String(data.threadId), approvalId: String(data.approvalId), label: String(data.label), summary: String(data.summary), status: "pending" as const, targetName: typeof data.targetName === "string" ? data.targetName : undefined, conversationKey: typeof data.conversationKey === "string" ? data.conversationKey : undefined };
          applyToConversation(convId, prev => {
            const existing = findLastIndex(prev, message => message.role === "ai" && message.runId === runId);
            if (existing >= 0) return prev.map((message, index) => index === existing ? { ...message, approval } : message);
            return [...prev, { role: "ai", text: "", approval, runId, instant: true }];
          });
          if (typeof data.conversationKey === "string") setHistory(items => items.map(item => item.id === convId ? { ...item, conversationKey: data.conversationKey as string } : item));
        }
        if (event.type === "tool.result") {
          const result = event.data as Record<string, unknown>;
          if (typeof result.approvalId === "string") applyToConversation(convId, prev => prev.map(message => {
            const current = message.approval;
            if (!current || current.approvalId !== result.approvalId || !current.threadId || !current.label || !current.summary) return message;
            return { ...message, approval: { ...current, status: result.approvalStatus === "rejected" || result.approvalDecision === "reject" ? "rejected" : result.approvalStatus === "failed" || result.ok !== true ? "failed" : "approved", submitting: false } };
          }));
        }
        if (event.type === "run.paused") {
          applyToConversation(convId, prev => prev.map(message => message.role === "process" && message.runId === runId ? { ...message, thinking: false, waitingApproval: true, processDurationMs: Date.now() - processStarted, processStatus: undefined } : message));
        }
        if (event.type === "run.resume") {
          const data = event.data as Record<string, unknown>;
          applyToConversation(convId, prev => prev.map(message => {
            const current = message.approval;
            return current?.approvalId === String(data.approvalId) ? { ...message, approval: { ...current, submitting: true, ...(typeof data.conversationKey === "string" ? { conversationKey: data.conversationKey } : {}) } } : message;
          }));
          if (typeof data.conversationKey === "string") setHistory(items => items.map(item => item.id === convId ? { ...item, conversationKey: data.conversationKey as string } : item));
        }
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
          if (workbenchStarting || event.type === "workbench.build" || event.type === "answer.start") {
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
                date: formatWorkbenchDate(new Date()),
              });
              setWorkbenchFailedRun(null);
            }
          }
        }
        // 预览只属于当前轮次，不能触发消息卡片、导航或 Artifact 写入。
        if (event.type === "workbench.preview" && workbenchRun) {
          if (activeHistoryIdRef.current === convId) {
            const { title, purpose, intent, spec, retry } = event.data;
            const liveIntent = typeof intent === "string" ? intent.trim() : "";
            if (liveIntent.length >= 8) {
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
            setWorkbenchPreview({
              runId,
              title: typeof title === "string" ? title : "",
              purpose: typeof purpose === "string" ? purpose : "",
              spec: readPageSpec(spec),
              retry: retry === true,
            });
          }
          return;
        }
        if (event.type === "workbench.build") {
          setWorkbenchPreview(current => current?.runId === runId ? null : current);
          // 服务端已在正文之前把结构算好（create_workbench 产出，或从正文 h3/li 反推）。
          // 收到就立刻把「正在生成工作台」的动效换成真的页面。
          //
          // 两条路：spec = 模型直接给的组件树（页面形状由它决定，只放内存）；
          //         doc  = 旧的固定骨架（走 Artifact，完全不变）。
          const spec = readPageSpec((event.data as { spec?: unknown } | undefined)?.spec);
          const doc = readWorkbenchDoc(event.data.workbench);
          const specFailed = Boolean((event.data as { debug?: { failed?: unknown } } | undefined)?.debug?.failed);
          if (spec && workbenchRun && specFailed) {
            // 生成失败：自动收起右侧工作台渲染区，不挂工作台卡片，也不建 Artifact / 进导航。
            if (activeHistoryIdRef.current === convId) {
              closeWorkbenchPanel();
            }
            recordPlaygroundRun(event.data, spec);
          } else if (spec && workbenchRun) {
            workbenchDocForRun = { name: spec.title, ...(spec.purpose ? { purpose: spec.purpose } : {}), modules: [] };
            workbenchSpecForRun = spec;
            if (activeHistoryIdRef.current === convId) applyWorkbenchSpec(spec);
            recordPlaygroundRun(event.data, spec);
            const workbench = getWorkbenchCard();
            applyToConversation(convId, prev => prev.map(m =>
              m.role === "ai" && m.streaming && m.runId === runId ? { ...m, workbench } : m,
            ));
            // 工作台是产物：spec 路径同样落一份 Artifact（结构随 Artifact 保存）进资料库，
            // 并记下「生成它的任务」；消息卡片回填 artifactId，后续改名 / 导航 / 定位都以它为准。
            createArtifactFromSpec(artifactStore, spec).then(artifact => {
              workbenchArtifactIdForRun = artifact.id;
              const taskTitle = conversationStore.getState().conversations.find(item => item.id === convId)?.title;
              setWorkbenchSource(artifact.id, { conversationId: convId, ...(taskTitle ? { taskTitle } : {}) });
              if (activeHistoryIdRef.current === convId) {
                applyWorkbenchSpec({ ...spec, title: artifact.title }, artifact.id, artifact.currentVersion);
              }
              applyToConversation(convId, prev => prev.map(m =>
                m.role === "ai" && m.runId === runId && m.workbench
                  ? { ...m, workbench: { name: m.workbench.name, date: m.workbench.date, artifactId: artifact.id } }
                  : m,
              ));
              refreshRecentArtifacts();
            }).catch(() => {});
          }
          if (doc && workbenchRun && !spec) {
            workbenchDocForRun = doc;
            if (activeHistoryIdRef.current === convId) applyWorkbenchDoc(doc);
            // 工作台成为独立 Artifact：消息只持 id，面板改为回放它的操作日志。
            // 存储失败时保留 doc-only 消息，旧渲染路径照常工作。
            createArtifactFromDoc(artifactStore, doc).then(artifact => {
              workbenchArtifactIdForRun = artifact.id;
              const taskTitle = conversationStore.getState().conversations.find(item => item.id === convId)?.title;
              setWorkbenchSource(artifact.id, { conversationId: convId, ...(taskTitle ? { taskTitle } : {}) });
              if (activeHistoryIdRef.current === convId) applyWorkbenchDoc(doc, artifact.id, opsOf(artifact), artifact.currentVersion);
              // 卡片可能已先写入 doc-only 版本，这里回填 id 引用；两种到达顺序都要对。
              applyToConversation(convId, prev => prev.map(m =>
                m.role === "ai" && m.runId === runId && m.workbench
                  ? { ...m, workbench: { name: m.workbench.name, date: m.workbench.date, artifactId: artifact.id } }
                  : m,
              ));
              refreshRecentArtifacts();
            }).catch(() => {});
            const workbench = getWorkbenchCard();
            applyToConversation(convId, prev => prev.map(m =>
              m.role === "ai" && m.streaming && m.runId === runId ? { ...m, workbench } : m,
            ));
          }
        }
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
                const label = finalLabel || action.label;
                roundActions[activeIndex] = event.data.ok === false
                  ? { label: /失败|未完成|未能|已拒绝/.test(label) ? label : `${label}失败`, icon: "react-fail" }
                  : { ...action, label };
              }
              rounds[target] = { ...targetRound, actions: roundActions, progress: { shown: targetRound.progress.shown, batchStart: Math.min(activeIndex + 1, targetRound.progress.shown) } };
            }
            next[idx] = { ...next[idx], rounds, progress: { shown: actions.length, batchStart: actions.length } };
            return next;
          });
          // 模型调了 create_automation 且条件齐全：任务立刻落到「自动化任务」列表，
          // 卡片暂存在 pendingAutomation，等 run.end 落地时挂到这条回答下方。
          // 条件不齐时服务端返回 created:false（只有 question），这里不会建任何任务。
          if (event.data.name === "create_automation" && event.data.ok) {
            const output = event.data.output as AgentAutomationOutput | undefined;
            const created = output?.created ? output.automation : undefined;
            if (created) {
              // 从弹窗发起时，排期 / 任务名以弹窗里填的为准（模型只负责确认 + 给图标关键词）；
              // 纯对话里创建的任务没有 launch，就按模型返回的参数还原。
              const launch = launchAutomation.current.get(`${convId}:${runId}`);
              const base = buildDefaultSchedule();
              const schedule: ScheduleState = launch?.meta.schedule ?? {
                ...base,
                cycle: created.cycle as ScheduleState["cycle"],
                time: created.time,
                weekdays: created.weekdays.length ? created.weekdays : base.weekdays,
                monthDays: created.monthDays.length ? created.monthDays : base.monthDays,
              };
              const summary = summarizeSchedule(schedule);
              // 标题是任务的概括：模型给的（服务端已收敛）优先，其次弹窗里填的名字，
              // 最后才是「就」的内容；到这里再过一次收敛，保证 15 字左右、最多 30 字。
              const goal = launch?.meta.goal ?? created.goal;
              const title = condenseAutomationTitle(created.title, launch?.meta.title || goal);
              const taskId = `automation-${Date.now()}`;
              // 图标优先用服务端到 icons.kubai.design 检索到的那个（/api/icon 代理，统一主色）；
              // 检索失败时按任务语义退回本地图标。
              const icon = resolveAutomationIcon(`${title} ${goal} ${created.icon?.name ?? ""}`);
              const iconUrl = created.icon?.url;
              const targetFields = launch
                ? automationTargetFields(launch.meta.runTarget, launch.meta.newSessionEachRun)
                : {};
              applyTasks(current => [{
                id: taskId,
                title,
                cycle: summary.cycle,
                description: summary.description,
                status: "已启用",
                schedule,
                prompt: goal,
                icon,
                ...(iconUrl ? { iconUrl } : {}),
                // 新建任务没有任何历史执行：运行记录留空，示例记录只属于预置演示种子。
                // 用户主动「立即执行」时才由 makeRunRecord 追加真实（演示为模拟）记录。
                records: [],
                newSessionEachRun: launch?.meta.newSessionEachRun ?? false,
                // 高级设置里选的结束时间 / 时区随任务落库；重复模式从 0 次开始计
                ...(launch?.meta.endConfig ? { endConfig: launch.meta.endConfig } : {}),
                ...(launch?.meta.timezone ? { timezone: launch.meta.timezone } : {}),
                ...(launch?.meta.endConfig?.mode === "重复" ? { repeatRunBase: 0 } : {}),
                sourceConversationId: convId,
                ...targetFields,
                ...(launch?.meta.attachments?.length ? { attachments: launch.meta.attachments } : {}),
              }, ...current]);
              pendingAutomation.current.set(`${convId}:${runId}`, {
                taskId,
                title,
                cycle: summary.cycle,
                description: summary.description,
                icon,
                ...(iconUrl ? { iconUrl } : {}),
                status: "已启用",
                schedule,
                prompt: goal,
              });
            }
          }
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
          verifyState = {
            ok: event.data.ok === true,
            retried: event.data.retried === true,
            note: typeof event.data.note === "string" ? event.data.note : "",
          };
          applyToConversation(convId, prev => {
            const next = [...prev];
            const idx = findLastIndex(next, m => m.role === "process" && m.thinking);
            if (idx === -1) return next;
            const rounds = [...(next[idx].rounds ?? [])];
            if (!rounds.length) return next;
            const last = rounds[rounds.length - 1];
            const actions = [...last.actions];
            if (event.data.ok === false && actions.length) {
              actions[actions.length - 1] = { label: "回答未通过校验", icon: "react-fail" };
            }
            rounds[rounds.length - 1] = { ...last, actions, progress: { shown: actions.length, batchStart: actions.length } };
            next[idx] = { ...next[idx], rounds };
            return next;
          });
        } else if (event.type === "answer.start") {
          // 工具处理全部结束，这一刻才允许正文出现。
          // 没有真实 tool.call 的轮次直接移除 process，不再留下本地预置的假工具步骤；
          // 有真实工具调用时才收起执行过程供展开查看。
          answerStarted = true;
          // 正文开始流式输出：整轮仍在生成中，发送按钮继续是「暂停生成」。
          const hadRealTools = realToolMode.current.get(convId) === true;
          const processDurationMs = Date.now() - processStarted;
          applyToConversation(convId, prev => {
            const next = settleThinkingProcesses(prev, hadRealTools, processDurationMs);
            // 本轮工具已经建好任务时，卡片在这里就先挂上（不等 run.end），
            // 否则操作项会按「无卡片」的 120ms 先冒出来，卡片晚到再插到它上面把操作项顶下去。
            const pendingCard = pendingAutomation.current.get(`${convId}:${runId}`);
            // 从弹窗发起创建时卡片要等 run.end 兜底生成，这期间也别先出操作项。
            const cardPending = !pendingCard && launchAutomation.current.has(`${convId}:${runId}`);
            const workbench = getWorkbenchCard();
            if (!next.some(m => m.role === "ai" && m.streaming)) next.push({ role: "ai", text: "", instant: true, streaming: true, needsTypewriter: true, runId, ...(workbench ? { workbench } : {}), ...(pendingCard ? { automation: pendingCard } : {}), ...(cardPending ? { automationPending: true } : {}), ...(verifyState ? { verify: verifyState } : {}) });
            return next;
          });
          // 指针推进由 ChatView 内部的 ChatMessageRow（打字完成回调 advance）负责，
          // 这里不要再调 advance —— App 作用域里没有该函数，调用会抛错并被 SSE 解析静默吞掉。
        } else if (event.type === "message.delta") {
          const delta = typeof event.data.text === "string" ? event.data.text : "";
          if (!delta) return;
          fullText += delta;
          // answer.start 之前的 delta 一律不渲染（服务端正常情况下不会这样发，这里是防御）
          if (!answerStarted) return;
          applyToConversation(convId, prev => {
            const next = [...prev];
            const idx = findLastIndex(next, m => m.role === "ai" && m.streaming);
            if (idx !== -1) {
              next[idx] = { ...next[idx], text: fullText, instant: true, needsTypewriter: true };
            } else {
              aiAppended = true;
              const pendingCard = pendingAutomation.current.get(`${convId}:${runId}`);
              const cardPending = !pendingCard && launchAutomation.current.has(`${convId}:${runId}`);
              const workbench = getWorkbenchCard();
              next.push({ role: "ai", text: fullText, instant: true, streaming: true, needsTypewriter: true, runId, ...(workbench ? { workbench } : {}), ...(pendingCard ? { automation: pendingCard } : {}), ...(cardPending ? { automationPending: true } : {}), ...(verifyState ? { verify: verifyState } : {}) });
            }
            return next;
          });
        } else if (event.type === "report.file") {
          // 报告文件：字节以 base64 下发，落本机 IndexedDB（复用项目的文件仓库），刷新后仍可下载。
          // 写入是异步的：成功才把卡片挂到这条回答下方；失败就明确提示「没能保存」，不挂卡片。
          const stored = storeReportFile(event.data as ReportFileEvent);
          if (!stored) {
            toast.error(t("报告文件接收失败，请重新生成"));
          } else {
            const key = `${convId}:${runId}`;
            preloadArtifactIcon(stored.artifact.extension);
            void stored.saved.then(saved => {
              if (!saved) {
                if (activeHistoryIdRef.current === convId) toast.error(t("报告已生成，但文件没能保存到本地浏览器，请重新生成"));
                return;
              }
              const list = readyReportFiles.current.get(key) ?? [];
              list.push(stored.artifact);
              readyReportFiles.current.set(key, list);
              // 消息可能已经落地（本轮已收尾）：立刻补挂；还没落地就等 run.end 一起挂。
              attachReportArtifacts(convId, runId, [stored.artifact]);
            });
          }
        } else if (event.type === "answer.end") {
          // 正文已发完，推荐追问还在服务端生成：先标记 bodyDone，
          // 打字机收尾后操作项立即出现，不再跟推荐问题一起出来。
          // 正文结束＝整轮生成结束：恢复发送按钮，不因为推荐追问还在生成就一直是「暂停生成」。
          // 来源随 answer.end 一起提前到达（工具阶段就收齐了）：这里就挂到消息上，
          // 让来源徽标和操作项同时出现，不再等到 run.end（要等推荐追问）才冒出来。
          const sources = Array.isArray(event.data.sources) && event.data.sources.length ? event.data.sources : undefined;
          const answeredAt = Date.now();
          applyToConversation(convId, prev => {
            const next = [...prev];
            const idx = findLastIndex(next, m => m.role === "ai" && m.streaming);
            if (idx !== -1) next[idx] = { ...next[idx], bodyDone: true, at: next[idx].at ?? answeredAt, ...(sources ? { sources } : {}) };
            return next;
          });
        } else if (event.type === "run.end") {
          if (event.data.questionRequired) {
            // 需要用户确认/追问时不开工作台分栏，等确认提交后再进入构建流程
            workbenchOpening = false;
            workbenchRun = false;
            const data = event.data.questionRequired as { id: string; questions: IntentQuestion[]; continuation?: IntentConfirmation["continuation"] };
            const intentConfirmation: IntentConfirmation = { id: data.id, questions: data.questions, answers: {}, current: 0, status: "pending", ...(data.continuation ? { continuation: data.continuation } : {}) };
            applyToConversation(convId, prev => {
              const intro = typeof event.data.text === "string" && event.data.text.trim() ? event.data.text : "好的，我先确认几个细节。";
              const thinkingIndex = findLastIndex(prev, message => message.role === "process" && message.thinking);
              const thinkingProcess = thinkingIndex >= 0 ? prev[thinkingIndex] : undefined;
              // 同一任务的 Agent 流程中途再问一轮：这条已经带着回答记录的过程不删也不另起，
              // 标记为等待这次确认（引导文案与等待态收进过程展示），下一轮回答继续挂回同一条过程。
              if (thinkingProcess && intentRoundsOf(thinkingProcess).length) {
                const next = prev.map((message, i) => i === thinkingIndex
                  ? { ...message, thinking: false, processDurationMs: Date.now() - processStarted, waitingIntentId: data.id }
                  : message);
                return [...next, { role: "ai", text: intro, runId, intentConfirmation }];
              }
              // 首轮就调过工具再弹卡（如 create_automation 缺参）：这条过程也要打上 waitingIntentId，
              // 让提交回答时沿用同一条过程，而不是另起第二条「用时 X 秒」。
              const next = realToolMode.current.get(convId)
                ? prev.map(message => message.role === "process" && message.runId === runId && message.thinking
                  ? { ...message, thinking: false, processDurationMs: Date.now() - processStarted, waitingIntentId: data.id } : message)
                : prev.filter(message => !(message.role === "process" && message.runId === runId && message.thinking));
              return [...next, { role: "ai", text: intro, runId, intentConfirmation }];
            });
            persistLocalApproval("确认问题");
            return;
          }
          const finalText = typeof event.data.text === "string" && event.data.text ? event.data.text : fullText;
          // 本轮调研报告：只挂已经确认写进本地仓库的文件（还没结算的等它成功后自己补挂）。
          const reportKey = `${convId}:${runId}`;
          const reportArtifacts = readyReportFiles.current.get(reportKey) ?? [];
          readyReportFiles.current.delete(reportKey);
          const plainText = typeof event.data.plainText === "string" && event.data.plainText ? event.data.plainText : undefined;
          // 来源只有服务端真实下发且非空时才落到消息；无来源的回答不带此字段，徽标不显示。
          const sources = Array.isArray(event.data.sources) && event.data.sources.length ? event.data.sources : undefined;
          // 推荐追问由服务端按当前回答生成；没有就不显示，不再兜底到万金油模板。
          const followUps = Array.isArray(event.data.followUps)
            ? event.data.followUps.filter((q): q is string => typeof q === "string" && Boolean(q.trim())).slice(0, 3)
            : [];
          const hadRealTools = realToolMode.current.get(convId) === true;
          const processDurationMs = Date.now() - processStarted;
          // 本轮真的创建了自动化任务：卡片挂在回答下方，延展问题换成任务相关那三条
          // （模型生成追问时还不知道卡片的存在，给不出「执行记录在哪看」这类问题）。
          const automationKey = `${convId}:${runId}`;
          let automation = pendingAutomation.current.get(automationKey);
          pendingAutomation.current.delete(automationKey);
          const launch = launchAutomation.current.get(automationKey);
          launchAutomation.current.delete(automationKey);
          // 兜底：从弹窗发起时条件本来就齐全，模型偶尔只回一句话、没真的调工具，
          // 这时按弹窗里的条件把任务补上，避免「点了创建却没生成任务」。
          if (!automation && launch) {
            const summary = summarizeSchedule(launch.meta.schedule);
            const taskId = `automation-${Date.now()}`;
            const seedTitle = condenseAutomationTitle(launch.meta.title, launch.meta.goal);
            const icon = resolveAutomationIcon(`${seedTitle} ${launch.meta.goal}`);
            const targetFields = automationTargetFields(launch.meta.runTarget, launch.meta.newSessionEachRun);
            applyTasks(current => [{
              id: taskId,
              title: seedTitle,
              cycle: summary.cycle,
              description: summary.description,
              status: "已启用",
              schedule: launch.meta.schedule,
              prompt: launch.meta.goal,
              icon,
              // 兜底新建的任务同样没有历史执行记录（示例记录只属于预置演示种子）。
              records: [],
              newSessionEachRun: launch.meta.newSessionEachRun,
              // 兜底创建同样要带上高级设置：重复模式从 0 次开始计，详情回显 N/设置次数
              ...(launch.meta.endConfig ? { endConfig: launch.meta.endConfig } : {}),
              ...(launch.meta.timezone ? { timezone: launch.meta.timezone } : {}),
              ...(launch.meta.endConfig?.mode === "重复" ? { repeatRunBase: 0 } : {}),
              sourceConversationId: convId,
              ...targetFields,
              ...(launch.meta.attachments?.length ? { attachments: launch.meta.attachments } : {}),
            }, ...current]);
            automation = {
              taskId,
              title: seedTitle,
              cycle: summary.cycle,
              description: summary.description,
              icon,
              status: "已启用",
              schedule: launch.meta.schedule,
              prompt: launch.meta.goal,
            };
          }
          // 工作台任务：构建完成后把卡片挂到回答下方（名称取本轮请求，日期取当天）
          const workbenchCard = getWorkbenchCard();
          // 调研报告卡片：本机仓库里已有内容的文件才挂（格式、字节都在 storeReportFile 里校验过）。
          const reportCard: Partial<Message> = reportArtifacts.length ? { artifacts: reportArtifacts } : {};
          applyToConversation(convId, prev => {
            const next = settleThinkingProcesses(prev, hadRealTools, processDurationMs);
            const idx = findLastIndex(next, m => m.role === "ai" && m.streaming);
            const content = finalText || "（模型未返回内容）";
            const follow = automation ? AUTOMATION_FOLLOW_UPS : (followUps.length ? followUps : undefined);
            // AI 回复的完成时间：操作栏「来源」右侧显示（Figma 160:191757）。老历史没有就不补。
            const answeredAt = Date.now();
            if (idx !== -1) {
              next[idx] = { ...next[idx], text: content, plainText: plainText, streaming: false, followUps: follow, followUpsReady: true, instant: true, sources, needsTypewriter: true, runId, automationPending: false, at: next[idx].at ?? answeredAt, ...(automation ? { automation } : {}), ...(workbenchCard ? { workbench: workbenchCard } : {}), ...(reportCard) };
            } else {
              next.push({ role: "ai", text: content, plainText: plainText, followUps: follow, followUpsReady: true, instant: true, sources, needsTypewriter: true, runId, automationPending: false, at: answeredAt, ...(automation ? { automation } : {}), ...(workbenchCard ? { workbench: workbenchCard } : {}), ...(reportCard) });
            }
            return next;
          });
          // 「立即执行」插的那条运行记录：正文是这次 AI 产出的结果（单行预览），
          // 落点换成刚写进会话的这条结果消息 —— 图钉跳回来正好停在结果上。
          // store 是同步算完再推给 React 的，这里读到的就是上面刚写回去的那一份。
          settleRunRecord();
        } else if (event.type === "run.error") {
          const message = typeof event.data.message === "string" ? event.data.message : "模型调用失败";
          const automationKey = `${convId}:${runId}`;
          pendingAutomation.current.delete(automationKey);
          launchAutomation.current.delete(automationKey);
          // 「立即执行」那条记录还没来得及拿到结果就失败了：状态改失败、正文写清原因，
          // 别把这次指令一直留在记录里冒充结果。
          failRunRecord(message);
          clearProcessAndFail();
          if (activeHistoryIdRef.current === convId) toast.error(message);
        }
      };

      // 请求生命周期（AbortController、事件守卫、连接结束后的四种结局）交给服务；
      // 这里只负责把收尾结果写回消息和自动化卡片缓存。
      const takePendingCard = () => {
        const automationKey = `${convId}:${runId}`;
        const card = pendingAutomation.current.get(automationKey);
        pendingAutomation.current.delete(automationKey);
        launchAutomation.current.delete(automationKey);
        return card;
      };
      startAgentStream({
        controller: generationRuns,
        conversationId: convId,
        runId,
        messages: apiMessages,
        model: modelRequest?.model,
        modelToken: modelRequest?.token,
        demoMode,
        automationRun: options?.automationRun === true,
        automationSeed: options?.launch?.seed,
        // 本轮是工作台任务：服务端据此摘掉
        // create_automation 并换用工作台系统提示，不能再把「搭建工作台」答成定时任务。
        workbench: workbenchRun,
        continuation: options?.continuation,
        conversationKey: conversationStore.getState().conversations.find(item => item.id === convId)?.conversationKey,
        // 演示模式也已真实调用模型（只允许智谱），统一走 /api/chat，不再有本地模拟流。
        stream: undefined,
        callbacks: {
          onEvent: handleEvent,
          onBodyOnly: () => {
            // 正文写完、追问没来：正文保留并收尾，不按失败处理。
            const card = takePendingCard();
            applyToConversation(convId, prev => finalizeBodyOnlyMessages(prev, { runId, automation: card }));
            // 正文是真的：记录也换成这段真实结果，别停在任务指令上。
            settleRunRecord();
          },
          onFailed: () => {
            takePendingCard();
            clearProcessAndFail();
          },
          // 连接在事件到达前就失败了（凭证失效 / 服务端报错）：这时没有 run.error，
          // 运行记录还挂着「成功」，必须在这里改成失败并写明原因。
          onError: message => {
            failRunRecord(message);
            if (activeHistoryIdRef.current === convId) toast.error(message);
          },
        },
      });
      return;
    }

    // 以下为演示态：PPT 生成 / OneDrive / Outlook 卡片仍使用本地脚本
    generationRuns.schedule(convId, runId, () => {
      if (shouldGeneratePpt) {
        applyToConversation(convId, prev => {
          const next = [...prev];
          const idx = findLastIndex(next, m => m.role === "process" && m.thinking);
          if (idx !== -1) next[idx] = { ...next[idx], thinking: false, processDurationMs: Date.now() - processStarted };
          next.push({ role: "ai", needsTypewriter: true, at: Date.now(), text: "好的，我来帮您生成PPT。需要先确认演示场景、受众、页数和风格，以便提供针对性的内容结构。", followUps: PPT_FOLLOW_UPS });
          return next;
        });
        generationRuns.schedule(convId, runId, () => { if (activeHistoryIdRef.current === convId) setStage("requirement"); }, 400);
      } else if (cardDemo) {
        applyToConversation(convId, prev => {
          const next = [...prev];
          const idx = findLastIndex(next, m => m.role === "process" && m.thinking);
          if (idx !== -1) next[idx] = { ...next[idx], thinking: false, processDurationMs: Date.now() - processStarted };
          // 搜索卡片本身就是「来源」：用真实返回的条目数作为来源徽标数量，不再写死 9。
          next.push(cardDemo === "outlook"
            ? { role: "ai", needsTypewriter: true, at: Date.now(), text: "查到了以下邮件，共 3 封。", outlookMails: OUTLOOK_SAMPLE, sources: OUTLOOK_SAMPLE.map(m => ({ title: m.title, kind: "outlook" })), followUps: OUTLOOK_FOLLOW_UPS }
            : { role: "ai", needsTypewriter: true, at: Date.now(), text: "在 OneDrive 里找到 3 个相关文件。", oneDriveFiles: ONE_DRIVE_SAMPLE, sources: ONE_DRIVE_SAMPLE.map(f => ({ title: f.name, kind: "onedrive" })), followUps: ONEDRIVE_FOLLOW_UPS });
          return next;
        });
      }
      // 演示链路跑完：这一轮不再生成中，发送按钮恢复。
      generationRuns.clearState(convId, runId);
    }, 15000);
  };

  const handleRequirementConfirm = () => {
    const processStarted = Date.now();
    const runId = generationRuns.nextRunId();
    const convId = activeHistoryIdRef.current;
    setStage("outline_generating");
    setMessages(prev => [...prev, { role: "process", text: "", thinking: true, variant: "outline", runId }]);
    if (convId !== null) generationRuns.begin(convId, runId);
    generationRuns.scheduleGlobal(runId, () => {
      if (convId === null) return;
      applyToConversation(convId, prev => {
        const next = [...prev];
        const idx = findLastIndex(next, m => m.role === "process" && m.thinking);
        if (idx !== -1) next[idx] = { ...next[idx], thinking: false, processDurationMs: Date.now() - processStarted };
        next.push({ role: "ai", needsTypewriter: true, at: Date.now(), text: "需求已确认，大纲生成完成，请确认以下结构。", followUps: PPT_FOLLOW_UPS });
        return next;
      });
      generationRuns.clearState(convId, runId);
      generationRuns.scheduleGlobal(runId, () => setStage("outline"), 400);
    }, 24000);
  };

  const handleOutlineConfirm = () => {
    const processStarted = Date.now();
    const runId = generationRuns.nextRunId();
    const convId = activeHistoryIdRef.current;
    setStage("ppt_generating");
    setMessages(prev => [...prev, { role: "process", text: "", thinking: true, variant: "ppt", runId }]);
    if (convId !== null) generationRuns.begin(convId, runId);
    generationRuns.scheduleGlobal(runId, () => {
      if (convId === null) return;
      // 这里的 PPT 是产品自带的模拟演示流程，不调用模型，不是真实 AI 产物。
      // 不写任何真实模式的来源关联：真实资料库数据源尚未接入，不能用模拟产物冒充真实文件。
      const artifact = { id: `${Date.now()}-pptx`, name: PPT_ARTIFACT_NAME, extension: "pptx" as const, size: "12.6M" };
      applyToConversation(convId, prev => {
        const next = [...prev];
        const idx = findLastIndex(next, m => m.role === "process" && m.thinking);
        if (idx !== -1) next[idx] = { ...next[idx], thinking: false, processDurationMs: Date.now() - processStarted };
        next.push({ role: "result", text: "", artifacts: [artifact] });
        return next;
      });
      generationRuns.clearState(convId, runId);
      generationRuns.scheduleGlobal(runId, () => setStage("preview"), 400);
    }, 20000);
  };

  // 「暂停生成」：中断当前会话这一轮的请求。
  // 保留已经收到的正文和已经记下的执行步骤；没跑完的执行过程显示「已停止生成」，
  // 不显示「任务已完成」，也不当成请求故障（不弹失败提示、不把消息标成发送失败）。
  const handleStop = () => {
    const convId = activeHistoryIdRef.current;
    if (convId === null) return;
    const runId = generationRuns.stateOf(convId)?.runId;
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
  const handleAddLibraryFileToTask = (file: { id: string; name: string; size: string; extension?: string; workbenchId?: string }) => {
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

  // 运行记录右侧图钉：定位到这次执行所在的对话消息。
  // 边界情况：所属对话（任务）已被删除 → 不跳转，toast 提示该任务已删除。
  const handleLocateRunRecord = (task: AutomationTask, record: RunRecord) => {
    const conversationId = record.conversationId ?? task.sourceConversationId;
    const target = conversationId !== undefined ? history.find(item => item.id === conversationId) : undefined;
    if (!target) {
      toast.error("该任务已删除", { id: "automation-locate" });
      return;
    }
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
    applyToConversation(target.id, toInstantMessages);

    const stillCurrent = () => token === runLocateSeq.current
      && modeSwitchSeq.current === modeAtLocate
      && activeViewRef.current === "chat"
      && activeHistoryIdRef.current === target.id;

    // 目标行永远选这次执行的 AI 结果消息：老数据的落点可能指到发出去的提问或执行过程，
    // 索引也可能因为升级插入过程消息而漂移，交给纯函数按「结果正文 / 任务指令」顺延到结果。
    const rowFor = () => {
      const scroller = document.querySelector<HTMLElement>("[data-chat-scroll]");
      if (!scroller) return undefined;
      const elements = [...scroller.querySelectorAll<HTMLElement>("[data-message-index]")];
      const descriptors: RunLocateRow[] = elements.map(el => ({
        index: Number(el.dataset.messageIndex),
        isUser: Boolean(el.querySelector(".user-message")),
        isResult: Boolean(el.querySelector(".ai-locate-body")),
        text: (el.innerText || "").replace(/\s+/g, " "),
      }));
      const target = pickRunResultIndex(descriptors, {
        messageIndex: record.messageIndex,
        resultText: record.text,
        sentText: demoSentText(task),
      });
      if (target === null) return undefined;
      return scroller.querySelector<HTMLElement>(`[data-message-index="${target}"]`) ?? undefined;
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
  const deleteWorkbenchFromLibrary = (file: LibraryFile) => {
    const id = file.workbenchId;
    if (!id) return;
    artifactStore.remove(id).catch(() => {});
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
    toast(t("工作台已删除"));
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
  const handleLocateLibraryFile = (file: LibraryFile) => {
    // 工作台产物：关联表在 workbench-source，按「工作台标识」打开生成它的任务并定位到工作台卡片。
    if (file.workbenchId) {
      const key = file.workbenchId;
      const link = getWorkbenchSource(key);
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
    const read = loadSourceLinks(getDemoMode(), modeStorage);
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
    handleNewChat();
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
  const handleConfirmDeleteProject = () => {
    if (deleteProjectId === null) return;
    const id = deleteProjectId;
    setDeleteProjectId(null);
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
    applyTasks(current => current.filter(item => item.id !== id));
    setChatAutomationId(null);
    toast.success("自动化任务已删除", { id: "automation-task-status" });
  };

  const handleChatAutomationOperate = (label: string, task: AutomationTask) => {
    if (label === "删除") {
      // 先弹风险确认（Figma 9877:63376），确认后才真正删除
      setDeleteAutomationTaskId(task.id);
      return;
    }
    if (label === "暂停") {
      applyTasks(current => current.map(item => item.id === task.id ? { ...item, status: "已暂停" } : item));
      toast.success("任务已暂停", { id: "automation-task-status" });
      return;
    }
    if (label === "启用") {
      applyTasks(current => current.map(item => item.id === task.id ? { ...item, status: "已启用" } : item));
      toast.success("任务已开启", { id: "automation-task-status" });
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
  const activeTaskArtifacts: LocatedTaskArtifact[] = messages.flatMap((message, messageIndex) => (
    (message.artifacts ?? []).map(artifact => ({ ...artifact, messageIndex }))
  ));
  const handleLocateArtifact = (artifact: LocatedTaskArtifact) => {
    const row = document.querySelector<HTMLElement>(`[data-message-index="${artifact.messageIndex}"]`);
    // 和资料库定位保持同一套观感：滚到目标后让文件卡片自身闪烁，不用蓝色描边。
    // 同样先上定位锁：产物面板的定位也可能被聊天视图的锚点/贴底逻辑拉走。
    // 这里不切会话、布局变化更少，锁比资料库定位短一些，尽量不影响随后的正常跟随。
    lockLocateScroll(1500);
    const card = row?.querySelector<HTMLElement>(`[data-artifact-id="${artifact.id}"]`)
      ?? row?.querySelector<HTMLElement>("[data-artifact-id]");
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
  const isFileDrag = (event: React.DragEvent) => Array.from(event.dataTransfer.types).includes("Files");
  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragActive(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length) handleAddFiles(files);
    else toast.error("暂不支持上传文件夹");
  };

  // 当前会话是否在生成中：请求开始 → 正文结束（answer.end）之间为真，
  // 思考、工具执行、正文流式输出三个阶段都能停。
  // 按会话隔离：这里只看当前会话自己的状态，后台会话的生成不会把暂停按钮带过来。
  const agentRunning = activeHistoryId !== null && isGenerating(generationByConversation.get(activeHistoryId));

  // ── 会话域 / 聊天域给组件消费的值 ──────────────────────────────────────────
  // 资料库里的「工作台」产物条目：名称跟 Artifact（工作台改名同步），来源是生成它的任务
  // （任务在项目下显示「项目名/任务名」），更新时间取 Artifact.updatedAt。
  const workbenchSources = useWorkbenchSources();
  const navWorkbenchIcons = useNavWorkbenchIcons();
  const workbenchLibraryFiles = useMemo<LibraryFile[]>(() => recentArtifacts.map(artifact => {
    const link = workbenchSources[artifact.id];
    const conversation = link ? history.find(item => item.id === link.conversationId) : undefined;
    const project = conversation?.projectId !== undefined
      ? projects.find(item => item.id === conversation.projectId)
      : undefined;
    const iconId = navWorkbenchIcons[artifact.id] ?? "app";
    return {
      id: `workbench:${artifact.id}`,
      workbenchId: artifact.id,
      name: artifact.title,
      source: workbenchSourceLabel({ link, conversation, projectName: project?.name }),
      modified: new Date(artifact.updatedAt),
      size: "—",
      format: "其他",
      icon: `workbench-icon-${iconId}`,
    };
  }), [recentArtifacts, workbenchSources, history, projects, navWorkbenchIcons]);
  // 侧栏只拿任务投影（不含 messages）：流式正文每来一个 token，投影内容不变、引用也不变，
  // Context 就不会把整个侧栏带着重渲染。
  const sidebarTasks = useStableValue(useMemo(() => toSidebarTasks(history), [history]), sameSidebarTasks);
  // 当前会话的 messages 可能比 history 回写早一帧，活动会话的生成态单独补进来。
  const activeHasThinking = messages.some(message => message.role === "process" && message.thinking);
  const activeAnswerDoneKey = getAnswerDoneKey(activeHistoryId, messages);
  const activeAnswerPending = activeHistoryId !== null
    && activeAnswerDoneKey !== null
    && !activeHasThinking
    && !messages.some(message => (message.approval?.local || message.approval?.demo) && message.approval.status === "pending")
    && !shownRecommendationKeys.has(activeAnswerDoneKey);
  const runningTaskIds = useStableValue(
    useMemo(
      () => deriveRunningTaskIds(history, activeHistoryId, activeHasThinking || activeAnswerPending),
      [history, activeHistoryId, activeHasThinking, activeAnswerPending],
    ),
    sameIdSet,
  );
  const pendingApprovalTaskIds = useStableValue(useMemo(() => derivePendingApprovalTaskIds(history), [history]), sameIdSet);
  const conversationActions = useMemo<ConversationActions>(() => ({
    togglePinned: (id, pinned) => setHistory(items => items.map(item => (item.id === id ? { ...item, pinned } : item))),
    renameTask: (id, title) => setHistory(items => items.map(item => (item.id === id ? { ...item, title } : item))),
    moveTask: (id, projectId) => setHistory(items => items.map(item => (item.id === id ? { ...item, projectId } : item))),
    archiveTask: (id, archived) => setHistory(items => items.map(item => (item.id === id ? { ...item, archived } : item))),
    archiveProjectTasks: (projectId, archived) => setHistory(items => items.map(item => (item.projectId === projectId ? { ...item, archived } : item))),
    // 删项目内任务同样走「删会话」这一条路径，否则会漏掉生成请求/缓存/会话域状态的回收。
    removeProjectTasks: projectId => forgetConversations(
      conversationStore.getState().conversations.filter(item => item.projectId === projectId).map(item => item.id),
    ),
  }), [setHistory, forgetConversations, conversationStore]);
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
  const liveWorkbenchCard = useMemo(() => workbenchPanelOpen
    && !(workbenchFailedRun !== null && workbenchCardSeed?.runId === workbenchFailedRun)
    && (agentRunning || Boolean(workbenchDoc || workbenchSpec || workbenchArtifactId))
    && (workbenchCardSeed === null || workbenchCardSeed.conversationId === activeHistoryId)
    ? {
        name: workbenchCardSeed
          ? (visiblePreview?.title || workbenchCardSeed.name)
          : (workbenchDoc?.name || workbenchSpec?.title || t("工作台")),
        date: workbenchCardSeed?.date ?? formatWorkbenchDate(new Date()),
        generating: agentRunning,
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
  // 浏览器本地删除的决定与执行均在当前模式下完成。
  // 第一版只接受单次批准；拒绝/成功/失效都是当前浏览器内的终态，刷新后不会再次删除。
  const resolveLocalDeletion = (approval: import("./chat/types").ApprovalMessage, decision: "approve" | "reject") => {
    if (!approval.local || !approval.approvalId) return;
    const convId = activeHistoryIdRef.current;
    if (convId === null) return;
    const live = conversationStore.getState();
    const currentApproval = live.conversations
      .find(item => item.id === convId)
      ?.messages.find(message => message.approval?.approvalId === approval.approvalId)
      ?.approval;
    if (!currentApproval || currentApproval.local !== approval.local || currentApproval.status !== "pending" || currentApproval.submitting) return;
    // 同步锁与服务端恢复的 resumeStartedApprovals 同理：同一 tick 双击也只允许一次决定。
    if (!claimLocalConversationDeletionDecision(localDeletionLocks.current, approval.approvalId)) return;
    const decisionStarted = Date.now();
    const updateApprovalMessage = (text: string, patch: Partial<import("./chat/types").ApprovalMessage>) => {
      const answeredAt = Date.now();
      const stage: LocalDeletionStage = patch.outcome === "executed" ? "deleted" : patch.status === "rejected" ? "kept" : "failed";
      applyToConversation(convId, prev => prev.map(message => {
        if (message.localDeletionProcess?.id === approval.approvalId) {
          return { ...message, thinking: false, waitingApproval: false, processDurationMs: (message.processDurationMs ?? 0) + answeredAt - decisionStarted, localDeletionProcess: { id: approval.approvalId, stage } };
        }
        return message.approval?.approvalId === approval.approvalId
          ? { ...message, text, needsTypewriter: true, at: answeredAt, approval: { ...message.approval, ...patch, submitting: false } }
          : message;
      }));
      persistLocalApproval();
    };
    const targetName = currentApproval.targetName ?? "未知目标";
    const targetKind = currentApproval.local === "project-file" ? "文件" : "会话";
    if (decision === "reject") {
      updateApprovalMessage(`已拒绝删除，${targetKind}「${targetName}」已保留。`, {
        status: "rejected",
        outcome: "not_executed",
      });
      return;
    }
    if (currentApproval.local === "project-file") {
      const result = removeApprovedLocalProjectFile(projectsRef.current, currentApproval);
      if (!result) {
        updateApprovalMessage("目标文件已不存在、已变化或不再唯一，文件未删除。请重新确认。", {
          status: "expired", outcome: "not_executed",
        });
        return;
      }
      const demo = getDemoMode();
      if (!persistProjects(demo, result.projects)) {
        updateApprovalMessage("项目保存失败，文件未删除。请重新发起删除请求。", {
          status: "failed", outcome: "not_executed",
        });
        return;
      }
      projectsRef.current = result.projects;
      setProjects(result.projects);
      // 先持久化项目列表，再回收 IndexedDB 中没有其他项目引用的内容。
      const otherProjects = loadJSON<StoredProjectItem[]>(scopedKeyFor(!demo, APP_PROJECTS_KEY)) ?? [];
      const referenced = [...result.projects, ...otherProjects].some(project =>
        project.files?.sources.some(file => file.id === result.file.id)
        || project.files?.artifacts.some(file => file.id === result.file.id));
      if (!referenced) void deleteFileContent(result.file.id);
      updateApprovalMessage(`已从项目来源删除文件「${result.file.name}」。`, {
        status: "consumed", outcome: "executed",
      });
      return;
    }
    const validation = validateLocalConversationDeletionTarget(live.conversations, currentApproval);
    if (!validation.ok) {
      const text = localDeletionFailureMessage(validation.reason);
      updateApprovalMessage(text, { status: "expired", outcome: "not_executed" });
      toast.error(text);
      return;
    }
    // 先确认删除结果已落盘，立即刷新不会把已删除的会话恢复回来。
    const remaining = live.conversations.filter(item => item.id !== validation.target.id);
    if (!saveJSON(scopedKey(APP_CONVERSATIONS_KEY), sanitizeConversationsForPersist(remaining))) {
      updateApprovalMessage("浏览器保存失败，会话未删除。请重新发起删除请求。", {
        status: "failed", outcome: "not_executed",
      });
      return;
    }
    performDeleteChatTask(validation.target.id);
    const success = `已删除会话「${validation.target.title}」。`;
    if (validation.target.id === convId) {
      toast.success(success);
      return;
    }
    updateApprovalMessage(success, {
      status: "consumed",
      outcome: "executed",
    });
  };
  const resolveLiveDeletionApproval = async (approval: import("./chat/types").ApprovalMessage, decision: "approve" | "reject", scope: "once" | "conversation") => {
    if (approval.demo) {
      const convId = activeHistoryIdRef.current;
      if (!getDemoMode() || convId === null) return;
      const approved = decision === "approve";
      const answeredAt = Date.now();
      const text = !approved ? "已拒绝删除。仅演示审批结果，文件未删除。"
        : scope === "conversation" ? "已允许此对话中的删除。仅演示审批结果，文件未删除。"
        : "已允许本次删除。仅演示审批结果，文件未删除。";
      applyToConversation(convId, prev => {
        if (!prev.some(message => message.approval?.demo && message.approval.approvalId === approval.approvalId
          && message.approval.status === "pending")) return prev;
        return prev.map(message => {
          if (message.localDeletionProcess?.id === approval.approvalId) {
            return { ...message, waitingApproval: false, localDeletionProcess: { id: approval.approvalId, stage: approved ? "simulated" : "kept" } };
          }
          if (message.approval?.demo && message.approval.approvalId === approval.approvalId) {
            return { ...message, text, needsTypewriter: true, at: answeredAt, approval: { ...message.approval, status: approved ? "approved" : "rejected", outcome: "not_executed" } };
          }
          return message;
        });
      });
      persistLocalApproval();
      return;
    }
    if (approval.local) {
      resolveLocalDeletion(approval, decision);
      return;
    }
    if (activeHistoryId === null || approval.status !== "pending" || approval.submitting) return;
    // 同步占位必须先于任何 await：同一 tick 的双击 / 并发点击都走到这里时，
    // submitting 还是旧值，只有这个 ref 能当场拦住第二次请求。
    if (resumeStartedApprovals.current.has(approval.approvalId)) return;
    resumeStartedApprovals.current.add(approval.approvalId);
    // 错误分类必须保守：只有服务端明确给出 outcome=not_executed 且 retryable=true，
    // 才把同一审批恢复成可重试（并释放上面的同步占位）。缺 outcome / unknown /
    // 已执行 / 不可重试的终态一律继续锁死，绝不因为网络故障猜成"没执行、可重试"。
    const classifyResumeFailure = (expired: boolean, rawOutcome: unknown, rawRetryable: unknown) => {
      const outcome: "not_executed" | "executed" | "unknown" =
        rawOutcome === "not_executed" || rawOutcome === "executed" || rawOutcome === "unknown" ? rawOutcome : "unknown";
      const retryable = !expired && outcome === "not_executed" && rawRetryable === true;
      const status: import("./chat/types").ApprovalMessage["status"] = expired
        ? "expired"
        : outcome === "executed"
          ? "approved"
          : outcome === "unknown"
            ? "unknown"
            : retryable ? "pending" : "not_executed";
      const processStatus: Message["processStatus"] = outcome === "executed" ? "executed" : outcome === "unknown" ? "unknown" : expired || !retryable ? "failed" : undefined;
      return { outcome, retryable, status, processStatus };
    };
    const convId = activeHistoryId;
    const demoOutcome = isDemoMode ? await ensureDemoModelResult() : null;
    const request = isDemoMode ? (demoOutcome && "request" in demoOutcome ? demoOutcome.request : null) : currentModelRequest();
    if (!request) {
      // 还没真正发出请求就放弃：释放占位，避免演示模式下一次偶发失败把审批永久锁死。
      resumeStartedApprovals.current.delete(approval.approvalId);
      toast.error(isDemoMode ? "演示模式暂时不可用，请稍后重试" : "模型访问已失效，请重新验证");
      return;
    }
    applyToConversation(convId, prev => prev.map(message => message.approval?.approvalId === approval.approvalId ? { ...message, approval: { ...message.approval, submitting: true } } : message));
    const controller = new AbortController();
    // 只累计执行时间，排除等待用户决定的时间。
    const resumeStarted = Date.now();
    void resumeChat({ threadId: approval.threadId, approvalId: approval.approvalId, decision, scope, model: request.model, modelToken: request.token, signal: controller.signal, onEvent: event => {
      if (event.type === "run.resume" || event.type === "approval.required" || event.type === "answer.start" || event.type === "message.delta" || event.type === "run.end" || event.type === "run.paused" || event.type === "run.error" || event.type === "tool.result") {
        // 交给与首轮相同的 reducer/事件映射：这里在刷新恢复时不依赖旧闭包，按消息的 runId 回填。
        const data = event.data as Record<string, unknown>;
        if (event.type === "run.resume") {
          applyToConversation(convId, prev => prev.map(message => {
            const current = message.approval;
            return current?.approvalId === String(data.approvalId) ? { ...message, approval: { ...current, submitting: true, ...(typeof data.conversationKey === "string" ? { conversationKey: data.conversationKey } : {}) } } : message;
          }).map(message => {
            const targetRunId = prev.find(item => item.approval?.approvalId === String(data.approvalId))?.runId;
            return message.role === "process" && message.runId === targetRunId ? { ...message, thinking: true, waitingApproval: false, processStatus: undefined } : message;
          }));
          if (typeof data.conversationKey === "string") setHistory(items => items.map(item => item.id === convId ? { ...item, conversationKey: data.conversationKey as string } : item));
        } else if (event.type === "approval.required") {
          applyToConversation(convId, prev => [...prev, { role: "ai", text: "", runId: prev.slice().reverse().find(message => message.runId !== undefined)?.runId, instant: true, approval: { threadId: String(data.threadId), approvalId: String(data.approvalId), label: String(data.label), summary: String(data.summary), targetName: typeof data.targetName === "string" ? data.targetName : undefined, status: "pending", conversationKey: typeof data.conversationKey === "string" ? data.conversationKey : undefined } }]);
        } else if (event.type === "tool.result" && typeof data.approvalId === "string") {
          applyToConversation(convId, prev => prev.map(message => {
            const current = message.approval;
            if (!current || current.approvalId !== data.approvalId || !current.threadId || !current.label || !current.summary) return message;
            return { ...message, approval: { ...current, status: data.approvalStatus === "rejected" || data.approvalDecision === "reject" ? "rejected" : data.approvalStatus === "failed" || data.ok !== true ? "failed" : "approved", submitting: false } };
          }));
        } else if (event.type === "run.paused") {
          // 恢复后出现新的 approval.required + run.paused，说明同批还有下一项要审批。
          // 本条决定已提交、但整批工具还没执行：把刚处理的这条从 pending 更新为 submitted，
          // 历史消息显示"决定已提交、等待同批"的内联提示，绝不让它继续像待审批（不给按钮）。
          applyToConversation(convId, prev => {
            const targetRunId = prev.find(item => item.approval?.approvalId === approval.approvalId)?.runId;
            return prev.map(message => message.approval?.approvalId === approval.approvalId
              ? { ...message, approval: { ...message.approval, status: message.approval.status === "pending" ? "submitted" : message.approval.status, submitting: false } }
              : message)
              .map(message => message.role === "process" && message.runId === targetRunId ? { ...message, thinking: false, waitingApproval: true, processDurationMs: (message.processDurationMs ?? 0) + Date.now() - resumeStarted, processStatus: undefined } : message);
          });
        } else if (event.type === "run.error") {
          const expired = data.code === "APPROVAL_EXPIRED";
          const { outcome, retryable, status, processStatus } = classifyResumeFailure(expired, data.outcome, data.retryable);
          // 只有明确可重试才释放同步占位；其余终态保持锁死，避免"按钮回来但点了没反应"。
          if (retryable) resumeStartedApprovals.current.delete(approval.approvalId);
          applyToConversation(convId, prev => {
            const targetRunId = prev.find(item => item.approval?.approvalId === approval.approvalId)?.runId;
            return prev.map(message => message.approval?.approvalId === approval.approvalId ? { ...message, approval: { ...message.approval, status, outcome, submitting: false } } : message)
              .map(message => message.role === "process" && message.runId === targetRunId ? { ...message, thinking: false, waitingApproval: false, processStatus } : message);
          });
          toast.error(String(data.message ?? "审批恢复失败"));
        } else if (event.type === "answer.start") {
          applyToConversation(convId, prev => [...prev, { role: "ai", text: "", streaming: true, needsTypewriter: true, runId: prev.find(message => message.approval?.approvalId === approval.approvalId)?.runId }]);
        } else if (event.type === "message.delta") {
          applyToConversation(convId, prev => { const i = findLastIndex(prev, message => message.role === "ai" && message.streaming); return i < 0 ? prev : prev.map((message, index) => index === i ? { ...message, text: message.text + String(data.text ?? "") } : message); });
        } else if (event.type === "run.end") {
          applyToConversation(convId, prev => {
            const targetRunId = prev.find(item => item.approval?.approvalId === approval.approvalId)?.runId;
            const next = prev.map(message => message.role === "ai" && message.streaming ? { ...message, streaming: false, bodyDone: true, followUps: Array.isArray(data.followUps) ? data.followUps as string[] : [], followUpsReady: true, at: Date.now(), instant: true } : message)
              .map(message => message.role === "process" && message.runId === targetRunId ? { ...message, thinking: false, waitingApproval: false, processDurationMs: (message.processDurationMs ?? 0) + Date.now() - resumeStarted, processStatus: undefined } : message);
            if (!data.questionRequired) return next;
            const question = data.questionRequired as { id: string; questions: IntentQuestion[] };
            const intro = typeof data.text === "string" && data.text.trim() ? data.text : "好的，我先确认几个细节。";
            return [...next, { role: "ai", text: intro, runId: targetRunId, intentConfirmation: { id: question.id, questions: question.questions, answers: {}, current: 0, status: "pending" } }];
          });
          if (data.questionRequired) persistLocalApproval("确认问题");
        }
      }
    }     }).catch(error => {
      const text = String(error?.message ?? "审批恢复失败");
      const failure = error as Error & { status?: number; code?: string; outcome?: "not_executed" | "executed" | "unknown"; retryable?: boolean };
      const expired = Number(failure.status) === 410 || failure.code === "APPROVAL_EXPIRED";
      const { outcome, retryable, status, processStatus } = classifyResumeFailure(expired, failure.outcome, failure.retryable);
      // HTTP 错误同理：仅明确可重试时解锁；缺 outcome 的 4xx/5xx 一律 unknown 锁死。
      if (retryable) resumeStartedApprovals.current.delete(approval.approvalId);
      applyToConversation(convId, prev => {
        const targetRunId = prev.find(item => item.approval?.approvalId === approval.approvalId)?.runId;
        return prev.map(message => message.approval?.approvalId === approval.approvalId ? { ...message, approval: { ...message.approval, status, outcome, submitting: false } } : message)
          .map(message => message.role === "process" && message.runId === targetRunId ? { ...message, thinking: false, waitingApproval: retryable, processStatus } : message);
      });
      toast.error(text);
    });
  };
  // 侧栏工作台导航项的选中态：以右侧当前打开的工作台为准。
  // Artifact 工作台用 artifactId，spec 工作台（走导航里的结构快照）用稳定的 spec key，
  // 与导航项的 workbenchId 同一口径；面板关掉 / 切会话后跟着清空，选中态自然消失。
  const activeWorkbenchId = workbenchPanelOpen
    ? workbenchArtifactId ?? (workbenchSpec ? specWorkbenchKey(workbenchSpec) : null)
    : null;
  // 侧栏的回调引用保持稳定，配合 Sidebar 的 memo：流式正文重渲染不会把整个侧栏带着重渲染。
  const sidebarHandlers = useLatestHandlers({
    onClose: () => { if (isMobile) setMobileNavigationOpen(false); else setSidebarOpen(false); },
    onNewChat: handleNewChat,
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
    onOpenWorkbench: openNavWorkbench,
  });

  return (
    <Sheet open={isMobile && mobileNavigationOpen} onOpenChange={setMobileNavigationOpen}>
    {/* relative：详情栏铺满态（内容区 < 640）要按「前一个兄弟」的偏移定位，
        祖先没有定位容器就只能按视口算，会话页会盖住左侧导航。
        --nav-width：左侧导航实际占掉的宽度（收起或移动端时为 0）。
        PPT 弹层按它对齐到对话区里，不越过导航、也不越过窗口右边缘。 */}
    <div
      className={`app-shell w-screen h-screen flex flex-row overflow-hidden relative ${sidebarDragging ? "app-shell--no-transition" : ""}`}
      style={{ "--nav-width": `${isMobile || !sidebarOpen ? 0 : sidebarWidth}px` } as React.CSSProperties}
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
        projectListOpen={projectListOpen}
        automationOpen={automationOpen}
        libraryOpen={libraryOpen}
        extensionsOpen={extensionsOpen}
        activeProjectId={activeProjectId}
        activeWorkbenchId={activeWorkbenchId}
      />
      </ConversationDomainProvider>
      {/* main content: header always at App level so sidebar can never affect it */}
      <div
        ref={detailContentRef}
        className="chat-layout relative z-20 flex min-h-0 min-w-[320px] flex-1 flex-col bg-white p-0"
        onDragEnter={event => {
          if (!isFileDrag(event)) return;
          event.preventDefault();
          dragDepth.current += 1;
          setDragActive(true);
        }}
        onDragOver={event => {
          if (!isFileDrag(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={event => {
          if (!isFileDrag(event)) return;
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (!dragDepth.current) setDragActive(false);
        }}
        onDrop={handleDrop}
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
          className={`chat-pane relative min-h-0 min-w-[320px] flex-col ${workbenchCompact ? "hidden" : "flex"}`}
          style={{
            flex: "0 0 auto",
            width: workbenchPanelOpen ? `${workbenchRatio * 100}%` : "100%",
            // 展开/收起走缓出曲线；拖拽时关掉过渡，保证跟手。
            // 页面级跳转（新任务/切任务）用 instant：面板瞬间收起时对话区也从 25% 回到 100%，
            // 这里再播 360ms 就是用户看到的「布局从右往左移动」。
            transition: workbenchResizing || workbenchInstantClose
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
          actions={activeProject && !headerTask && !projectListOpen ? (
            <ProjectHeaderActionsHost
              project={activeProject}
              setProjects={setProjects}
              setHistory={setHistory}
              panelOpen={projectConfigurationOpen}
              showPanelToggle={!detailCompact}
              onTogglePanel={() => setProjectConfigurationOpen(open => !open)}
              onOpenProjects={handleOpenProjects}
              onRequestDeleteProject={handleRequestDeleteProject}
              onRequestTransfer={requestTransfer}
            />
          ) : headerTask ? (
            <TaskHeaderActions
              key={headerTask.id}
              task={headerTask}
              projects={projects}
              artifacts={activeTaskArtifacts}
              setHistory={setHistory}
              setProjects={setProjects}
              onLocateArtifact={handleLocateArtifact}
              onRequestDeleteTask={handleRequestDeleteChatTask}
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
          sidebarOpen={!isMobile && (sidebarOpen || workbenchFullscreen)}
          onSidebarToggle={() => setSidebarOpen(o => !o)}
          onNewChat={handleNewChat}
        />
        )}
        {libraryEverOpened && (
        <div className={libraryOpen ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
          <Suspense fallback={null}>
          <LibraryView active={libraryOpen} onAddToTask={handleAddLibraryFileToTask} onLocateMessage={handleLocateLibraryFile} workbenchFiles={workbenchLibraryFiles} onRenameWorkbench={renameWorkbenchFromLibrary} onDeleteWorkbench={deleteWorkbenchFromLibrary} onDownloadWorkbench={downloadWorkbenchFromLibrary} projects={projects.filter(project => !project.archived).map(project => ({ id: project.id, name: project.name }))} onUploadToProject={(file, projectId) => startFileImport([{ name: file.workbenchId ? `${file.name}.json` : file.name, size: parseFileSize(file.workbenchId ? "1KB" : file.size) }], "产物", projectId)} onCreateProject={() => setLibraryCreateProjectOpen(true)} />
          </Suspense>
        </div>
        )}
        {libraryOpen ? null : automationOpen
          ? <Suspense fallback={null}><AutomationView tasks={automationTasks} onTasksChange={applyTasks} onLaunchChat={handleLaunchAutomationChat} onRunTask={handleRunAutomationTask} onLocateRun={handleLocateRunRecord} navCollapsed={!isMobile && !sidebarOpen} onSidebarToggle={() => setSidebarOpen(o => !o)} onNewChat={handleNewChat} conversations={history.map(item => ({ id: item.id, title: item.title }))} projects={projects.filter(project => !project.archived)} onCreateProject={createProject} /></Suspense>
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
              input={input}
              inputTokens={inputTokens}
              onInputChange={handleInputChange}
              onSend={handleSend}
              onQuote={handleQuoteAttachment}
              attachments={attachments}
              onAddFiles={handleAddFiles}
              onRemoveAttachment={handleRemoveAttachment}
              showInput={stage !== "requirement" && stage !== "outline"}
              hasProject={Boolean(activeTaskProject)}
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
              onResolveDeletionApproval={resolveLiveDeletionApproval}
              onRetryApprovalVerification={retryApprovalVerification}
              onChangeIntentConfirmation={(conversationId, group) => {
                applyToConversation(conversationId, prev => prev.map(message =>
                  message.intentConfirmation?.id === group.id && message.intentConfirmation.status === "pending"
                    ? { ...message, intentConfirmation: group }
                    : message));
                persistLocalApproval("确认问题");
                // 关闭带续接凭证的卡片等同跳过：说明无法创建/继续，不补默认值，也不重复弹卡。
                if (group.status === "cancelled" && group.continuation) {
                  void handleSend("已跳过", [], {
                    conversationId,
                    intentConfirmationId: group.id,
                    continuation: { token: group.continuation.token, answers: {}, skipped: true },
                  });
                }
              }}
              onSubmitIntentConfirmation={async (conversationId, group) => {
                applyToConversation(conversationId, prev => prev.map(message =>
                  message.intentConfirmation?.id === group.id && message.intentConfirmation.status === "pending"
                    ? { ...message, intentConfirmation: group }
                    : message));
                persistLocalApproval("确认问题");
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
                onCommitDirectUpload={commitDirectUpload}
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
                }}
              />
          : <HomeView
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
            />
        }
        {workbenchPanelOpen && !workbenchFullscreen && !workbenchCompact && (
          <WorkbenchResizeHandle
            ratio={workbenchRatio}
            onRatioChange={setWorkbenchRatio}
            onResizingChange={setWorkbenchResizing}
          />
        )}
        </div>
        {/* 分栏容器常驻（宽度 0 ↔ 比例%），这样首次展开才有过渡的起始值；
            面板内容按 mounted 延迟卸载，关闭动画播完再销毁。
            全屏时它变成贴右的绝对层（定位参照外层 chat-layout，连顶栏一起盖住），
            只靠动画改宽度：右边缘不动，宽出来的部分朝左吃掉对话区。 */}
        <div
          ref={workbenchPanelRef}
          aria-hidden={!workbenchPanelOpen}
          data-workbench-panel-wrap
          data-workbench-panel-fs={workbenchFsPhase}
          data-workbench-panel-compact={workbenchCompact ? "" : undefined}
          className={`flex min-h-0 min-w-0 flex-col overflow-hidden ${
            workbenchCompact
              ? ""
              : workbenchFsPhase === "on"
                ? workbenchFsEntry === "grow" ? "workbench-fs-grow" : ""
                : workbenchFsPhase === "closing" ? "workbench-fs-shrink" : ""
          }`}
          style={(workbenchCompact ? {
            // 窄屏铺满页：对话区隐藏，工作台占满主内容区
            flex: "1 1 auto",
            width: "100%",
            opacity: 1,
            pointerEvents: "auto",
            transition: "none",
          } : workbenchFsPhase === "off" ? {
            flex: "0 0 auto",
            // 百分比是相对分栏容器算的，但对话区还有 320px 最小宽度：
            // 窗口不够宽时 25%/75% 会被左栏最小宽顶出容器，把面板右侧（更多/关闭）推出视口。
            // 用 min() 让右栏在窄窗口下让出那部分，两侧合计始终等于容器宽。
            width: workbenchPanelOpen
              ? `min(${(1 - workbenchRatio) * 100}%, calc(100% - ${WORKBENCH_MIN_WIDTH}px))`
              : "0%",
            opacity: workbenchPanelOpen ? 1 : 0,
            pointerEvents: workbenchPanelOpen ? "auto" : "none",
            // 展开：先把宽度推出来，内容晚 140ms 淡入；收起：内容先退场
            transition: workbenchResizing || workbenchInstantClose
              ? "none"
              : workbenchPanelOpen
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
            width: workbenchFsPhase === "on"
              ? "100%"
              : `min(${(1 - workbenchRatio) * 100}%, calc(100% - ${WORKBENCH_MIN_WIDTH}px))`,
            opacity: 1,
            pointerEvents: "auto",
            transition: "none",
            "--wb-fs-from": `${workbenchFsFrom}px`,
            "--wb-fs-to": `min(${(1 - workbenchRatio) * 100}%, calc(100% - ${WORKBENCH_MIN_WIDTH}px))`,
          }) as CSSProperties}
          // 收起动画播完才回分栏：中途切回 flex 会看到一次宽度硬切
          onAnimationEnd={event => {
            if (event.target !== event.currentTarget) return;
            if (event.animationName !== "workbench-fs-shrink") return;
            setWorkbenchFsPhase("off");
          }}
        >
          {workbenchMounted && (
            <WorkbenchPanel
              preview={visiblePreview}
              onDrawingStep={recordDrawing}
              doc={workbenchDoc}
              ops={workbenchOps}
              spec={workbenchSpec}
              artifactId={workbenchArtifactId}
              version={workbenchVersion}
              compact={workbenchCompact}
              fullscreen={workbenchFullscreenActive}
              navCollapsed={!isMobile && !sidebarOpen}
              onSidebarToggle={() => setSidebarOpen(o => !o)}
              onToggleFullscreen={toggleWorkbenchFullscreen}
              onRename={renameArtifact}
              onSave={saveArtifact}
              onDelete={deleteArtifact}
              onClose={() => setWorkbenchPanelOpen(false)}
              loading={agentRunning}
            />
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
          <div className="pointer-events-none absolute inset-0 z-[100] flex items-center justify-center bg-white/80 backdrop-blur-[1px]">
            <div className="flex flex-col items-center gap-[8px] rounded-[16px] border-2 border-dashed border-[#1e63f5] px-[40px] py-[32px] text-center text-[16px] text-[rgba(0,0,0,0.88)]">
              <span className="text-[28px] leading-none text-[#1e63f5]">+</span>
              <span>{t("文件拖放到此处即可上传")}</span>
              <span className="text-[12px] text-[rgba(0,0,0,0.38)]">{t("支持图片、PDF、Office 文档及常见文本文件")}</span>
            </div>
          </div>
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
        visible={stage === "requirement"}
        onClose={resetPptFlow}
        onConfirm={handleRequirementConfirm}
        initialPages={pptPages}
      />
      </Suspense>
      <Suspense fallback={null}>
      <OutlinePanel
        visible={stage === "outline"}
        onClose={resetPptFlow}
        onConfirm={handleOutlineConfirm}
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
        onClose={() => setImportTasks(null)}
      />
      </Suspense>
    )}
    <Toaster position="top-center" />
    </Sheet>
  );
}

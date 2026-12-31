import { AnswerQuoteTray } from "./AnswerQuoteTray";
import { AnswerSelectionMenu } from "./AnswerSelectionMenu";
import type { AnswerQuote } from "./answer-quotes.mjs";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, memo } from "react";
import type { ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { toast } from "../toast";
import { ArtifactFileCard, SmallTip } from "../components/task-artifacts";
import { ArtifactCardLayout } from "../components/artifact-card-layout";
import { Button } from "../components/ui/button";
import { downloadWithToast } from "./report-file";
import { actOnReportJob, type ReportJob } from "./report-jobs";
import { AgentProcess } from "../components/agent-process";
import { ThinkingLoader } from "../components/thinking-loader";
import type { ReportMessageProjection } from "./report-message-projection";
import type { TaskArtifact } from "../components/task-artifacts";
import { flashLocatedMessageRow } from "../components/locate-animation";
import { isLocateScrollLocked } from "../components/locate-scroll-lock";
import { AttachmentTray, MessageAttachments } from "../components/attachment-tray";
import type { ChatAttachment } from "../components/attachment-tray";
import { KubaiIcon, kubaiNameFromUrl } from "../components/kubai-icon";
import { OneDriveCard, OutlookCard, RESULT_CARD_CSS } from "../components/result-cards";
import type { QuotePayload } from "../components/result-cards";
import { DotmCircular2 } from "../components/dotm-circular-2";
import { PptResultMessage, PPT_RESULT_TEXT, PPT_RESULT_TEXT_LENGTH } from "../components/ppt-result";
import type { ProjectFiles } from "../components/project-files";
import { OperationMenu } from "../components/operation-menu";
import { RichText, RICH_TEXT_CSS, normalizeAiHtml, visibleTextLength, truncateHtmlByVisibleText } from "../components/rich-text";
import { TASK_OPERATIONS } from "../components/automation/constants";
import { automationIconSrc, cardSubtitle, cardSubtitleFromSummary } from "../components/automation/utils";
import { useDismissOnOutside } from "../components/automation/hooks";
import type { AutomationIcon, AutomationCardStatus, ScheduleState } from "../components/automation/types";
import { PROCESS_ANSWER_SPACING, hasMeasuredProcessDuration } from "../components/agent-process";
import { ExecutionProcess, PptRunProcess, MergedProcess, PriorIntentStages, PROCESS_PRESETS, Typewriter } from "./execution-process";
import { ChatInput } from "./ChatInput";
import type { ExtensionsTab } from "../extensions/tabs";
import { useChatDomain } from "./chat-domain";
import { buildMessageTimeline } from "./message-timeline";
import { useScopedRowHandlers } from "./use-scoped-row-handlers";
import { cloudConversationAccount } from "./cloud-conversations";
import { getAnswerDoneKey } from "./conversation-state";
import { formatMessageTime } from "./message-time";
import { ANCHOR_GAP, FOLLOW_THRESHOLD, USER_SCROLL_INTENT_MS, findLastUserIndex, resolveFollowMode } from "./follow-mode";
import type { FollowMode } from "./follow-mode";
import { ChatTimelineNavigator } from "./chat-timeline-navigator";
import { TIMELINE_JUMP_GAP, TIMELINE_SCROLL_DURATION, collectUserRounds, easeOutCubic } from "./timeline-navigator-core";
import { copyMessage } from "./token-clipboard";
import { needsTokenLeadingGap, tokenParts } from "./input-tokens";
import type { InputToken } from "./input-tokens";
import type { DraftEditHint } from "./draft-edit";
import type { ApprovalMessage, ChatInputSend, Message } from "./types";
import { SourceBadges } from "./source-badges";
import type { WorkbenchCardRef } from "../workbench/artifact-bridge";
import type { PptPageCount } from "../ppt/types";
import { useLocale } from "../i18n";
import { useDemoMode } from "../demo-mode";
import { UsageNoticeBanner } from "../components/usage-notice-banner";
import { specWorkbenchKey, useNavWorkbenchIcon } from "../workbench/navigation-store";
import { workbenchIconSrc } from "../components/workbench-info-dialog";
import { WorkbenchMoreActions } from "../components/workbench-more-actions";
import { ConnectorRequestCard } from "./connector-request-card";
import { isConnectorWaiting } from "./connector-request";
import { CONNECTORS } from "../components/connectors-store";
import { DeletionApprovalCard } from "./approval-card";
import { IntentConfirmationCard, IntentAnsweredQuestions, intentRoundsOf } from "./intent-confirmation";
import type { IntentConfirmation } from "./types";
import type { ApprovalScope } from "./approval-card";

const AUTOMATION_CARD_CSS = `
@keyframes ac-bg{from{opacity:0}to{opacity:1}}
@keyframes ac-icon{from{opacity:0;transform:scale(.6)}60%{opacity:1}to{opacity:1;transform:none}}
@keyframes ac-title{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
@keyframes ac-sub{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
@keyframes ac-sweep{0%{opacity:0;transform:translateX(-90%) skewX(-14deg)}22%{opacity:1}80%{opacity:.9}100%{opacity:0;transform:translateX(340%) skewX(-14deg)}}
@keyframes ac-auto-actions{from{opacity:0;transform:translateY(2px)}to{opacity:1;transform:none}}
.ac-bg{animation:ac-bg .24s cubic-bezier(.33,1,.68,1) both}
.ac-icon{animation:ac-icon .30s cubic-bezier(.22,1.25,.42,1) .16s both;transform-origin:left center}
.ac-title{animation:ac-title .24s cubic-bezier(.33,1,.68,1) .30s both}
.ac-sub{animation:ac-sub .24s cubic-bezier(.33,1,.68,1) .40s both}
.ac-sweep{animation:ac-sweep .78s cubic-bezier(.4,0,.2,1) .60s both}
.ac-auto-actions{animation:ac-auto-actions .22s cubic-bezier(.33,1,.68,1) both}
@media (prefers-reduced-motion: reduce){
  .ac-bg,.ac-icon,.ac-title,.ac-sub,.ac-auto-actions{animation:none;opacity:1;transform:none}
  .ac-sweep{animation:none;opacity:0}
}
/* 历史消息：卡片直接呈现，不重播入场与扫光（切换对话回来时不应像重新加载） */
.ac-static,.ac-static .ac-icon,.ac-static .ac-title,.ac-static .ac-sub{animation:none;opacity:1;transform:none}
.ac-static .ac-sweep{animation:none;opacity:0}
`;

// --user-bubble-bg 注册成 <color>：定位闪烁要在这个变量上做颜色插值，
// 未注册的自定义属性只能离散跳变，闪烁会变成一级一级的台阶。
// 未注册时 var(--user-bubble-bg, var(--bc-bg-gray-default-opaque)) 里的兜底值仍然是灰色，不影响其它表现。
const USER_BUBBLE_CSS = `
@property --user-bubble-bg{syntax:'<color>';inherits:true;initial-value:transparent}
.user-message{--user-bubble-bg:var(--bc-bg-gray-default-opaque)}
`;

// conversation-messages 的底部留白（对应 JSX 里的 pb-[80px]）。
// 它和钉顶补白 spacer 都是空白，不是「内容」；算「内容被遮住多少」时要先扣掉。
const MESSAGE_BOTTOM_GUTTER = 80;
// 真实内容被视口下沿遮住超过这个距离，才显示「回到底部」按钮。
const BACK_TO_BOTTOM_THRESHOLD = 80;
const EMPTY_INTENT_BLOCKS: ReactNode[] = [];

// 时间轴跳转落位后，目标提问气泡闪烁。
// 与资料库 / 产物面板的定位共用同一套观感（浅蓝 → 灰 → 浅蓝 → 灰），
// 不再各写一份：色值与节奏都来自 components/locate-animation。
function flashUserMessage(row: HTMLElement) {
  flashLocatedMessageRow(row);
}

function AutomationCard({ automation, onOpen, onOperate, instant = false }: {
  automation: NonNullable<Message["automation"]>;
  onOpen?: (taskId: string) => void;
  // hover 操作项（暂停/启用、更多菜单），与自动化任务列表卡片的交互一致
  onOperate?: (label: string, taskId: string) => void;
  // 历史消息（instant）：不播入场/扫光动画，避免切换对话回来像「重新加载」
  instant?: boolean;
}) {
  const { t } = useLocale();
  const [moreAnchor, setMoreAnchor] = useState<HTMLButtonElement | null>(null);
  useDismissOnOutside(moreAnchor, setMoreAnchor);
  // 卡片四态（Figma 9908:45451）：已启用/已暂停 显示「时间 · 任务内容」；
  // 已结束 只显示「已结束」；已删除 标题加删除线并降到 26% 黑，副标题换成「已删除」且整卡不再可点。
  const deleted = automation.status === "已删除";
  const ended = automation.status === "已结束";
  const paused = automation.status === "已暂停";
  // 已删除 / 已结束的卡片不再给操作项（与列表页一致：任务已不可操作）
  const actionable = !deleted && !ended && Boolean(onOperate);
  // 副标题由 schedule + 「就」的内容拼成（Figma 9925:54915），不再把 cycle 和 description 硬拼
  const subtitle = deleted
    ? ` ${t("已删除")}`
    : ended
      ? ` ${t("已结束")}`
      : automation.schedule
        // 已暂停时副标题前缀换成「已暂停 ·」，与任务列表卡片一致
        ? cardSubtitle(automation.schedule, automation.prompt ?? "", paused ? "已暂停" : undefined, automation.title, t)
        : cardSubtitleFromSummary(automation.cycle, automation.description, t);
  return (
    <>
      <style>{AUTOMATION_CARD_CSS}</style>
      <div
        role="button"
        tabIndex={deleted ? -1 : 0}
        data-automation-card={automation.taskId}
        data-automation-status={automation.status ?? "已启用"}
        data-kubai-trigger="true"
        data-menu-open={moreAnchor ? "true" : undefined}
        aria-disabled={deleted || undefined}
        onClick={() => { if (!deleted) onOpen?.(automation.taskId); }}
        onKeyDown={event => {
          if (deleted) return;
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          onOpen?.(automation.taskId);
        }}
        className={`ac-bg group/card relative flex w-full shrink-0 items-center gap-[var(--bc-space-8)] overflow-hidden rounded-[var(--bc-radius-8)] bg-[var(--bc-bg-gray-default)] p-[var(--bc-space-8)] text-left transition-colors ${deleted ? "cursor-default" : "cursor-pointer hover:bg-[var(--bc-bg-gray-hover)] data-[menu-open=true]:bg-[var(--bc-bg-gray-hover)]"}${instant ? " ac-static" : ""}`}
      >
        <KubaiIcon
          name={kubaiNameFromUrl(automation.iconUrl) || automation.icon}
          src={automation.iconUrl}
          fallbackSrc={automationIconSrc(automation.icon)}
          size={32}
          className="ac-icon"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-[var(--bc-space-4)]">
          <span className={`ac-title truncate  text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${deleted ? "text-[color:var(--bc-content-quaternary)] line-through" : "text-[color:var(--bc-content-primary)]"}`}>
            {automation.title}
          </span>
          <span className="ac-sub truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)]">
            {t(subtitle)}
          </span>
        </div>
        {/* 右侧操作项：与自动化任务列表卡片一致（默认隐藏，hover 卡片或菜单展开时显现） */}
        {actionable && (
          <div className="flex shrink-0 items-center gap-[var(--bc-space-8)] opacity-0 transition-opacity group-hover/card:opacity-100 group-data-[menu-open=true]/card:opacity-100">
            <button
              type="button"
              aria-label={`${t(paused ? "启用" : "暂停")} ${automation.title}`}
              title={t(paused ? "启用" : "暂停")}
              onClick={event => {
                event.stopPropagation();
                onOperate?.(paused ? "启用" : "暂停", automation.taskId);
              }}
              className="flex size-[32px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] hover:bg-[var(--bc-bg-gray-hover)]"
            >
              <img src={paused ? "/assets/automation-start.svg" : "/assets/automation-pause.svg"} alt="" className="size-[20px]" />
            </button>
            <button
              type="button"
              aria-label={`${t("更多操作")} ${automation.title}`}
              title={t("更多")}
              onClick={event => {
                event.stopPropagation();
                setMoreAnchor(current => current ? null : event.currentTarget);
              }}
              className="flex size-[32px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] hover:bg-[var(--bc-bg-gray-hover)]"
            >
              <img src="/assets/automation-more.svg" alt="" className="size-[20px]" />
            </button>
          </div>
        )}
        {/* 最后扫过一道高光（只在任务还活着的时候播） */}
        {!deleted && !ended && (
          <span
            aria-hidden
            className="ac-sweep pointer-events-none absolute inset-y-[-20%] left-0 w-[42%]"
            style={{ backgroundImage: "linear-gradient(90deg, rgba(255,255,255,0) 0%, rgba(255,255,255,0.55) 34%, rgba(255,255,255,1) 52%, rgba(255,255,255,0.5) 70%, rgba(255,255,255,0) 100%)" }}
          />
        )}
      </div>
      {moreAnchor && (
        <OperationMenu
          anchor={moreAnchor}
          gap={8}
          align="end"
          className="flex w-[192px] flex-col rounded-[var(--bc-radius-12)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] px-[var(--bc-space-8)] py-[var(--bc-space-4)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
          onClick={event => event.stopPropagation()}
          onPointerDown={event => event.stopPropagation()}
        >
          <div className="flex flex-col gap-[var(--bc-space-none)] py-[var(--bc-space-4)]">
            {TASK_OPERATIONS.map(operation => (
              <button
                key={operation.label}
                type="button"
                onClick={event => {
                  event.stopPropagation();
                  setMoreAnchor(null);
                  onOperate?.(operation.label, automation.taskId);
                }}
                className="flex h-[40px] shrink-0 cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]"
              >
                <img src={`/assets/${operation.icon}`} alt="" className="size-[16px] shrink-0" />
                <span className="whitespace-nowrap">{t(operation.label)}</span>
              </button>
            ))}
          </div>
        </OperationMenu>
      )}
    </>
  );
}

// 工作台构建完成后挂在回答下方的卡片（Figma 10310:68244 / 10427:67458）：
// #F7F7F7 底、r8、p8/12、g8，宽度撑满消息列（10427:67458 为 horizontal: fill / alignSelf: stretch）；
// 左侧 32×32 白色方块（r8）里放 16×16 图标；
// 标题「工作台名称」14/22 Medium 0.88，副标题「生成中 / 日期」14/22 Regular 0.6。整卡可点，重新展开右侧预览。
// hover 卡片右侧浮现「更多」，菜单功能与工作台面板标题栏「更多」完全一致。
// 图标不是写死的：取「更多 → 编辑信息」里选的那个（见 navigation-store 的图标表），换图标卡片跟着变。
function WorkbenchCard({ workbench, onOpen, onRename, onDelete, instant = false, pending = false }: {
  workbench: NonNullable<Message["workbench"]>;
  onOpen?: (card?: WorkbenchCardRef) => void;
  onRename?: (card: NonNullable<Message["workbench"]>, name: string, icon: string) => void;
  onDelete?: (card: NonNullable<Message["workbench"]>) => void;
  instant?: boolean;
  pending?: boolean;
}) {
  const { t } = useLocale();
  const [menuOpen, setMenuOpen] = useState(false);
  // 已删除的工作台卡片留在原位：标题降到 26% 黑、副标题换成「已删除」，整卡不可点、不再给操作项
  const deleted = Boolean(workbench.deleted);
  // 与工作台面板同口径：有 artifact 用 artifactId，spec 路径用结构哈希
  const navKey = workbench.artifactId ?? (workbench.spec ? specWorkbenchKey(workbench.spec) : null);
  const iconId = useNavWorkbenchIcon(navKey);
  return (
    <div
      role={deleted ? undefined : "button"}
      tabIndex={deleted ? -1 : 0}
      aria-disabled={deleted || undefined}
      data-workbench-card
      data-workbench-deleted={deleted ? "" : undefined}
      data-workbench-pending={pending ? "true" : undefined}
      data-menu-open={menuOpen ? "true" : undefined}
      onClick={() => { if (!deleted) onOpen?.(workbench); }}
      onKeyDown={event => {
        if (deleted) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        onOpen?.(workbench);
      }}
      className={`group/workbench-card flex h-[56px] w-full items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] bg-[var(--bc-bg-gray-default)] px-[var(--bc-space-12)] py-[var(--bc-space-none)] text-left transition-colors ${deleted ? "cursor-default" : "cursor-pointer hover:bg-[var(--bc-bg-gray-hover)] data-[menu-open=true]:bg-[var(--bc-bg-gray-hover)]"}`}
    >
      {/* 白底 32 方块 + 16 图标（Figma 10310:68244 里的 Icon 层），不再是蓝青渐变 */}
      <span aria-hidden data-workbench-card-icon className={`flex size-[32px] shrink-0 items-center justify-center rounded-[var(--bc-radius-8)] bg-white ${deleted ? "opacity-30" : ""}`}>
        <img src={workbenchIconSrc(iconId)} alt="" className="size-[16px]" />
      </span>
      {/* 标准 14/22 + 12/20，行间无额外间距，56 高卡片内垂直居中 */}
      <div className="flex min-w-0 flex-1 flex-col gap-[var(--bc-space-none)]">
        <span className={`truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] ${deleted ? "text-[color:var(--bc-content-quaternary)] line-through" : "text-[color:var(--bc-content-primary)]"}`}>
          {workbench.name || t("工作台")}
        </span>
        <span className={`truncate text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.014px] ${deleted ? "text-[color:var(--bc-content-tertiary)]" : "text-[color:var(--bc-content-secondary)]"}`}>
          {deleted ? t("已删除") : workbench.date}
        </span>
      </div>
      {/* 与面板「更多」共用一套操作；默认隐藏，hover 卡片 / 键盘聚焦 / 菜单打开时显现。
          生成中挂出的 pending 卡片还没有可操作的结构，不显示「更多」；已删除卡片不可操作。 */}
      {!pending && !deleted && (
        <span
          className={`flex shrink-0 items-center transition-opacity ${
            menuOpen
              ? "opacity-100"
              : "pointer-events-none opacity-0 group-hover/workbench-card:pointer-events-auto group-hover/workbench-card:opacity-100 group-focus-within/workbench-card:pointer-events-auto group-focus-within/workbench-card:opacity-100"
          }`}
        >
          <WorkbenchMoreActions
            scope="card"
            workbenchKey={navKey}
            name={workbench.name || t("工作台")}
            spec={workbench.spec}
            onRename={(name, nextIcon) => onRename?.(workbench, name, nextIcon)}
            onDelete={() => onDelete?.(workbench)}
            onMenuChange={setMenuOpen}
          />
        </span>
      )}
    </div>
  );
}

// 用户消息长文本折叠（Figma 7631:98626 折叠态 / 7976:38094 展开态）：
// 正文宽屏 16px/26px、窄屏 14px/24px，超过 7 行折叠；折叠时底部渐变遮罩（透明→#F7F7F7）+「展开」向下箭头，
// 展开后完整文字 + 静态渐变条 +「收起」向上箭头。气泡需 relative 以承载绝对定位的遮罩。
const USER_TEXT_MAX_LINES = 7;

// 折叠遮罩的渐变色必须跟着气泡当前底色走：定位闪烁时气泡变浅蓝，遮罩也要变浅蓝，
// 否则下半截（含「展开」行）会停在灰色，看起来只亮了一半。
const USER_FADE_GRADIENT = "linear-gradient(180deg, transparent 0%, var(--user-bubble-bg, var(--bc-bg-gray-default-opaque)) 50%)";

function UserMessageText({ text, inputTokens }: Pick<Message, "text" | "inputTokens">) {
  const { t } = useLocale();
  const textRef = useRef<HTMLParagraphElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const measure = () => {
      const el = textRef.current;
      if (!el) return;
      const prev = el.style.maxHeight;
      el.style.maxHeight = "none";
      const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight);
      setOverflow(el.scrollHeight > USER_TEXT_MAX_LINES * lineHeight + 1);
      el.style.maxHeight = prev;
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (textRef.current) observer.observe(textRef.current);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [text, inputTokens]);

  const collapsed = overflow && !expanded;
  return (
    <>
      <p
        ref={textRef}
        className="chat-html-body text-[color:var(--bc-content-primary)] whitespace-pre-wrap break-words"
        style={collapsed ? { maxHeight: `calc(${USER_TEXT_MAX_LINES} * var(--chat-html-line-height))`, overflow: "hidden" } : undefined}
      >
        {inputTokens?.length ? tokenParts(text, inputTokens).map(part => {
          if (part.type === "text") return part.text;
          const { token } = part;
          return [
            needsTokenLeadingGap(text, token) && (
              <span key={`gap-${token.id}`} aria-hidden
                className="whitespace-normal text-[0px] leading-none tracking-normal [word-spacing:4px] before:content-['_']" />
            ),
            <span
              key={token.id}
              data-message-token={token.kind}
              className="inline-flex items-center gap-[var(--bc-space-4)] whitespace-nowrap align-top tracking-[0.014px]"
              style={{ color: token.color }}
            >
              <img src={token.icon} alt="" draggable={false} className="size-[18px] shrink-0" />
              {token.name}
            </span>,
          ];
        }) : text}
      </p>
      {overflow && collapsed && (
        <div
          className="absolute inset-x-0 bottom-0 flex flex-col gap-[10px] rounded-b-[var(--bc-radius-8)] pl-[var(--bc-space-8)] pr-[var(--bc-space-12)] pb-[var(--bc-space-8)] pt-[var(--bc-space-32)]"
          style={{ background: USER_FADE_GRADIENT }}
        >
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="flex w-fit cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-4)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] transition-colors hover:bg-[var(--bc-bg-gray-hover)]"
          >
            {t("展开")}
            <img src="/assets/msg-fold-down.svg" alt="" className="size-[16px]" />
          </button>
        </div>
      )}
      {overflow && !collapsed && (
        <div className="flex flex-col gap-[10px]" style={{ background: USER_FADE_GRADIENT }}>
          <button
            type="button"
            onClick={() => setExpanded(false)}
            className="-ml-[var(--bc-space-4)] flex w-fit cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-4)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] transition-colors hover:bg-[var(--bc-bg-gray-hover)]"
          >
            {t("收起")}
            <img src="/assets/msg-fold-up.svg" alt="" className="size-[16px]" />
          </button>
        </div>
      )}
    </>
  );
}

// 每条消息的入场：挂载时从「下 32px + 透明」滑到原位（300ms），只播一次。
// play 在挂载那一刻定下并存进 ref：正文流式变长、推荐问题后到都只是重渲染，不会重播也不会被撤销。
// 不播时直接返回 children（不额外套一层 div），历史消息的 DOM 结构与原来完全一致。
function MessageEnter({ play, onEntered, children }: { play: boolean; onEntered?: () => void; children: ReactNode }) {
  const played = useRef(play).current;
  const latest = useRef(onEntered);
  latest.current = onEntered;
  useEffect(() => { if (played) latest.current?.(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!played) return <>{children}</>;
  return <div className="msg-enter">{children}</div>;
}

// 发送状态图标 + 提示（Figma 9369:50206）：红色感叹号=发送失败，info=信息提示。
// 失败且可以重试时，提示里才出现「重试」按钮；点击图标本身不触发重试。
// 提示用受控 open：鼠标从图标移到提示上时保持展开，点「重试」后立刻收起。
function SendStateTip({ state, retryable = false, onRetry }: { state: "failed" | "info"; retryable?: boolean; onRetry?: () => void }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  // 按在「重试」上时错误图标会失焦，Radix 会顺手关闭提示；这次关闭要忽略，等 click 自己收，
  // 否则按钮在 pointerdown 后就被卸掉，click 事件根本发不出来。
  const pressRetryRef = useRef(false);
  const handleOpenChange = (next: boolean) => {
    if (!next && pressRetryRef.current) return;
    setOpen(next);
  };
  const canRetry = state === "failed" && retryable;
  return (
    <SmallTip
      side="bottom"
      align="end"
      open={open}
      onOpenChange={handleOpenChange}
      ariaLabel={t(state === "failed" ? "发送失败" : "信息提示")}
      label={state === "failed" ? (
        <span className="flex items-center gap-[var(--bc-space-8)]">
          <span>{t("发送失败")}</span>
          {canRetry && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={t("重试")}
              onPointerDown={() => { pressRetryRef.current = true; }}
              onPointerUp={() => { pressRetryRef.current = false; }}
              onPointerLeave={() => { pressRetryRef.current = false; }}
              onClick={() => { pressRetryRef.current = false; setOpen(false); onRetry?.(); }}
              className="h-[24px] rounded-[var(--bc-radius-4)] bg-transparent px-[var(--bc-space-4)] py-[2px] text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-color-default)] transition-colors hover:bg-[var(--bc-bg-color-low-hover)] hover:text-[color:var(--bc-content-color-default)] active:bg-[var(--bc-bg-color-low-pressed)] focus-visible:ring-0 focus-visible:ring-offset-0"
            >
              {t("重试")}
            </Button>
          )}
        </span>
      ) : t("信息提示")}
    >
      <button
        type="button"
        aria-label={t(state === "failed" ? "发送失败" : "信息提示")}
        className="flex size-[16px] shrink-0 cursor-default items-center justify-center"
      >
        <img src={state === "failed" ? "/assets/msg-error-fill.svg" : "/assets/msg-info-fill.svg"} alt="" className="size-[16px]" />
      </button>
    </SmallTip>
  );
}

// 被折叠隐藏的消息（意图确认的自动回答、已并入过程的确认记录）不渲染内容，
// 但仍要让逐条揭示指针越过它，后面追加的过程/回答才会照常出现。
function HiddenMessageReveal({ index, advance }: { index: number; advance: (i: number) => void }) {
  useEffect(() => { advance(index); }, [advance, index]);
  return null;
}

// 尚待确认或回退展示（后续过程被移除）的意图确认消息：显示引导文案与等待态/回答记录。
// 它不走 ChatMessageRow，渲染后也要自己推进逐条揭示指针，否则确认后追加的消息会被挡住。
function IntentConfirmationMessage({ msg, index, className, advance, instant = false }: { msg: Message; index: number; className: string; advance: (i: number) => void; instant?: boolean }) {
  const { t } = useLocale();
  const reduced = useReducedMotion();
  const group = msg.intentConfirmation!;
  const introText = group.intro ?? (msg.plainText || (msg.text || "").replace(/<[^>]*>/g, "").trim() || t("好的，我先确认几个细节。"));
  useEffect(() => { advance(index); }, [advance, index]);
  return (
    <div data-message-index={index} data-intent-status={group.status} className={`flex w-full flex-col ${className}`}>
      <div className="flex flex-col gap-[10px] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">
        {introText && <p className="whitespace-pre-wrap"><Typewriter instant={instant || !!reduced} text={introText} speed={24} /></p>}
        {group.status === "pending" && <ExecutionProcess running={false} waitingConfirmation instant />}
        {group.status === "completed" && <IntentAnsweredQuestions group={group} />}
      </div>
    </div>
  );
}

// 成功 AI 回复（含 PPT 产物）的同一操作栏：复制、实际来源、消息时间；失败重试仍由原失败消息入口负责。
function AiMessageActions({ copied, onCopy, sources, timeLabel, isLastAi, shouldType, testId }: {
  copied: boolean; onCopy: () => void; sources: Message["sources"]; timeLabel: string;
  isLastAi?: boolean; shouldType: boolean; testId?: string;
}) {
  const { t } = useLocale();
  return (
            <div
              // 历史消息（重新进入/切换对话）不播入场动画：仅保留 hover 的 opacity 过渡
              data-testid={testId}
              style={{ animation: shouldType ? undefined : "none" }}
              // 操作项距回答统一 12px（容器 gap），卡片回答与其它回答一致
              className={`ac-actions flex items-center gap-[var(--bc-space-8)] transition-opacity ${isLastAi ? "" : "opacity-0 group-hover/ai:opacity-100"}`}
            >
              <SmallTip label={t(copied ? "已复制" : "复制")} side="top">
                <button
                  type="button"
                  aria-label={t("复制")}
                  onClick={onCopy}
                  className="flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] opacity-60 transition-colors hover:bg-[var(--bc-bg-gray-hover)] hover:opacity-100"
                >
                  <img src={copied ? "/assets/msg-copy-success.svg" : "/assets/msg-copy.svg"} alt="" className={copied ? "size-[16px]" : "size-[24px]"} />
                </button>
              </SmallTip>
              {/* 来源：每条来源 20px 徽标（16px logo / favicon / 文件 icon），最多 3 个重叠 -8px +「N个来源」。
                  只有消息带真实来源（检索工具 / 搜索卡片）时才显示；纯模型回答不显示。 */}
              {Boolean(sources?.length) && <SourceBadges sources={sources!} />}
              {/* 回答时间：来源右侧，统一格式 YYYY-MM-DD HH:mm，空值显示 -- 占位；与来源同排、随操作项一起出现。 */}
              {timeLabel && (
                <span className="whitespace-nowrap text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.001em] text-[color:var(--bc-content-tertiary)] tabular-nums">
                  {timeLabel}
                </span>
              )}
            </div>
  );
}

function BackgroundResearchProgress({job}:{job:ReportJob}) {
  const {t}=useLocale();
  const [cancelling,setCancelling]=useState(false);
  const progress=job.researchProgress!;
  const running=job.state==="queued"||job.state==="running";
  const summary=job.state==="failed"?"后台调研未完成，可重试":
    job.state==="cancelled"?"后台调研已取消":job.state==="succeeded"?"调研文件已生成":
    progress.stage==="search"?"检索公开资料":progress.stage==="read"?"读取公开原文":
    progress.stage==="synthesize"?"整理并核对研究结果":"生成研究报告";
  const actions=progress.searches.map(r=>({icon:r.ok?"search" as const:"fail" as const,label:r.query+"（"+(r.ok?r.count+" 条":"未取得资料")+"）"}));
  return <div className="flex flex-col gap-[var(--bc-space-8)]">
    <AgentProcess key={job.id} running={running} stopped={job.state==="cancelled"} instant
      stages={[{summary:summary+" · "+progress.searches.length+"/"+progress.queryTotal+" 次检索，"+progress.readSuccess+"/"+progress.reads+" 篇正文",actions}]}/>
    {running&&<button type="button" aria-label={t("取消")} disabled={cancelling}
      className="self-start cursor-pointer rounded-[var(--bc-radius-4)] px-[var(--bc-space-8)] py-[var(--bc-space-4)] text-[length:var(--bc-font-size-default-s2)] text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)] disabled:cursor-not-allowed"
      onClick={()=>{const owner=cloudConversationAccount();if(!owner)return;setCancelling(true);void actOnReportJob(owner,job.id,"cancel").catch(()=>toast.error(t("未能取消，可能正在交付报告，请刷新后检查"))).finally(()=>setCancelling(false));}}>{t("取消")}</button>}
  </div>;
}

function ChatMessageStyles() { return <style>{`@keyframes followUpIn{0%{opacity:0;transform:translateY(10px)}100%{opacity:1;transform:translateY(0)}}@keyframes msgEnter{0%{opacity:0;transform:translateY(32px)}100%{opacity:1;transform:translateY(0)}}.msg-enter{animation:msgEnter 300ms cubic-bezier(0.22,1,0.36,1) backwards}@media (prefers-reduced-motion: reduce){.msg-enter{animation:none}}${RICH_TEXT_CSS}${RESULT_CARD_CSS}${USER_BUBBLE_CSS}`}</style>; }

const ChatMessageRow = memo(function ChatMessageRow({ msg, index, isLastAi, instant, advance, onProcessClosed, onOpenPpt, onRegeneratePpt, onDownloadArtifact, onQuoteArtifact, onDeleteArtifact, onOpenAutomation, onAutomationOperate, onOpenWorkbench, onRenameWorkbenchCard, onDeleteWorkbenchCard, onFollowUp, onQuote, quoteScope, onEditMessage, onDeleteMessage, onRetryMessage, onProcessProgress, recommendationKey, onRecommendationsShown, retryable, intentBlocks, waitingIntent, reportPending, researchJob, onConfirmedWorkbenchToolVisible, onWorkbenchResultVisible }: {
  msg: Message; index: number; isLastAi?: boolean; instant?: boolean; advance: (i: number) => void; onProcessClosed: (runId: number) => void;
  intentBlocks?: ReactNode[]; waitingIntent?: { intro: string; pending: boolean };
  onOpenPpt?: () => void; onRegeneratePpt?: () => void;
  onDownloadArtifact: (artifact: TaskArtifact) => void;
  onQuoteArtifact?: (artifact: TaskArtifact) => void;
  onDeleteArtifact?: (artifact: TaskArtifact) => void;
  onOpenAutomation?: (taskId: string) => void;
  onAutomationOperate?: (label: string, taskId: string) => void;
  onOpenWorkbench?: (card?: WorkbenchCardRef) => void;
  onRenameWorkbenchCard?: (card: NonNullable<Message["workbench"]>, name: string, icon: string) => void;
  onDeleteWorkbenchCard?: (card: NonNullable<Message["workbench"]>) => void;
  onFollowUp?: (text: string) => void;
  onQuote?: (payload: QuotePayload) => void;
  quoteScope?: string;
  onEditMessage?: (index: number) => void;
  onDeleteMessage?: (index: number) => void;
  onRetryMessage?: (index: number) => void;
  onProcessProgress?: (index: number, progress: { shown: number; batchStart: number }) => void;
  recommendationKey?: string | null;
  onRecommendationsShown?: (key: string) => void;
  retryable?: boolean;
  reportPending?: boolean;
  researchJob?: ReportJob;
  onConfirmedWorkbenchToolVisible?: (runId:number)=>void;
  onWorkbenchResultVisible?: (runId:number)=>void;
}) {
  const { t } = useLocale();
  // messages without a running typewriter advance the reveal pointer on mount;
  // process messages advance via onGoalDone once their goal finishes typing
  // 复制：短暂提示已复制
  // 历史消息 instant=true 直接显示全文，不播打字机
  const [localInstant, setLocalInstant] = useState(Boolean(instant));
  useEffect(() => { setLocalInstant(Boolean(instant)); }, [instant]);
  const [copied, setCopied] = useState(false);
  // 操作栏时间：用户消息（Figma 9369:50206）与 AI 回复（Figma 160:191757 来源右侧）都显示。
  // 老历史没有 at 就不显示，绝不拿「现在」冒充。
  const timeLabel = msg.role === "user" || msg.role === "ai" || msg.role === "result" ? formatMessageTime(msg.at) : "";
  // 复制：Figma 2459:8219 .copy Icon 有 Default（copy-line）与 success（勾）两态，
  // 点击后先切勾并保持 1.5s 再复位；写入剪贴板失败则立刻收回，不假装成功。
  const handleCopy = () => {
    void copyMessage(msg.role === "result" ? PPT_RESULT_TEXT : msg.plainText ?? msg.text ?? "", msg.inputTokens).then(()=>{
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => {setCopied(false);toast.error(t("复制失败"));});
  };
  // 富文本打字机：按可见字符数逐字揭示 HTML，既保留 Figma 2759:15863 标签样式（列表圆点/加粗/标题），
  // 又恢复「打完字才算完成」的链路 —— 卡片、操作项、推荐问题、侧栏 loading 都依赖 textDone。
  const fullHtml = useMemo(() => msg.role === "ai" ? (msg.html ?? normalizeAiHtml(msg.text ?? "")) : "", [msg.role, msg.html, msg.text]);
  // 历史消息直接展示全文。只有当前逐字展示的消息需要计算可见字数，
  // 且相同正文不因定时器、审批或资料库状态更新被重复解析。
  const shouldType = Boolean(msg.needsTypewriter);
  const targetLen = useMemo(() => msg.role === "result" ? PPT_RESULT_TEXT_LENGTH
    : shouldType ? visibleTextLength(fullHtml) : 0, [msg.role, shouldType, fullHtml]);
  const [revealed, setRevealed] = useState(() => shouldType ? 0 : Number.MAX_SAFE_INTEGER);
  const [textDone, setTextDone] = useState(!shouldType);
  // 流式正文会不断增长；定时器读取最新长度，不随每个分片重建。
  const targetLenRef = useRef(targetLen);
  targetLenRef.current = targetLen;
  useEffect(() => {
    if (!shouldType || textDone) return;
    const id = window.setInterval(() => {
      setRevealed(current => Math.min(current + 2, targetLenRef.current));
    }, 30);
    return () => window.clearInterval(id);
  }, [shouldType, textDone]);
  // 正文打完（revealed 追上目标）且流已结束 → 标记完成，驱动操作项/推荐问题/侧栏 loading
  // bodyDone：服务端 answer.end 已到（正文发完、推荐追问还在生成），此时也算正文完成，
  // 操作项不必等 run.end（生成追问要好几秒，会跟推荐问题一起冒出来）。
  const bodyFinished = !msg.streaming || Boolean(msg.bodyDone);
  useEffect(() => {
    if (shouldType && revealed >= targetLen && bodyFinished) setTextDone(true);
  }, [shouldType, revealed, targetLen, bodyFinished]);
  useLayoutEffect(() => { if(msg.workbench && textDone && msg.runId != null) onWorkbenchResultVisible?.(msg.runId); }, [msg.workbench, textDone, msg.runId, onWorkbenchResultVisible]);
  // 打完字推进全局 revealed 指针（消息逐条显示），只推进一次
  const doneAdvanced = useRef(false);
  useEffect(() => {
    if (textDone && !doneAdvanced.current) { doneAdvanced.current = true; advance(index); }
  }, [textDone, advance, index]);
  // 卡片内容（底色/图标/标题/副标题/扫光）全部演完，才出现下方操作项
  const [actionsShown, setActionsShown] = useState(Boolean(instant && !shouldType));
  // 顺序铁律：正文 → 产物（自动化卡片 / OneDrive、Outlook 卡片 / 产物文件）→ 操作项。
  // 操作项永远最后出现：正文打完不够，还要等所有产物都渲染出来。
  // 目前只有自动化卡片是异步到达的（从弹窗发起时卡片要等 run.end 兜底生成），
  // 它没到位就先压住操作项，否则卡片晚到会插到操作项上方把它顶下去。
  const productsPending = Boolean(msg.automationPending && !msg.automation) || Boolean(reportPending);
  useEffect(() => {
    // 真实流式输出期间不显示操作项，等正文收束且打字完成后统一出现
    if (!bodyFinished || !textDone) { setActionsShown(false); return; }
    // 产物还没到位（自动化卡片待生成）：先不出操作项，等卡片落地再排队
    if (productsPending) { setActionsShown(false); return; }
    // 历史消息（无打字标记）直接显示操作项，不再等延时淡入
    if (instant && !shouldType) { setActionsShown(true); return; }
    // 自动化卡片需等扫光动画演完再显示操作项；普通回答打字结束即可显示
    const delay = msg.automation ? 1400 : 120;
    const id = window.setTimeout(() => setActionsShown(true), delay);
    return () => window.clearTimeout(id);
  }, [msg.automation?.taskId, productsPending, textDone, instant, msg.streaming, bodyFinished]);
  // 延展问题真的挂到 DOM 上了才通知外层：这一刻才算「问题执行完成」，侧栏 loading 同时消失
  useEffect(() => {
    if (recommendationKey && isLastAi && actionsShown) onRecommendationsShown?.(recommendationKey);
  }, [recommendationKey, isLastAi, actionsShown, onRecommendationsShown]);
  const autoAdvance = msg.role === "user" || (msg.role === "result" && !shouldType) || (msg.role === "ai" && (Boolean(msg.thinking) || Boolean(msg.streaming)));
  useEffect(() => { if (autoAdvance) advance(index); }, [autoAdvance, advance, index]);
  if (msg.role === "user" && msg.hidden && msg.sendState) {
    return <div role="status" data-testid="intent-submit-failure" className="flex w-full items-center gap-[var(--bc-space-8)] text-[length:var(--bc-font-size-default-s2)] text-[color:var(--bc-content-secondary)]">
      <SendStateTip state={msg.sendState} retryable={retryable} onRetry={()=>onRetryMessage?.(index)} />
      <span>{t("回答提交失败")}</span>
    </div>;
  }
  if (msg.role === "user") {
    return (
      <div className="group/user flex w-full flex-col items-end">
        {/* 附件区（Figma 9369:50206「引用slot → .上传区」）：独立于气泡、位于气泡上方；响应式规则与输入框 AttachmentTray 完全一致 */}
        {!!msg.answerQuotes?.length && <AnswerQuoteTray quotes={msg.answerQuotes} />}
        {msg.attachments && msg.attachments.length > 0 && <MessageAttachments attachments={msg.attachments} />}
        <div className="flex w-full items-center justify-end gap-[var(--bc-space-12)]">
          {/* 发送状态图标（Figma 9369:50206）：红色感叹号=发送失败，info=信息提示；位于气泡左侧。
              hover 图标才出 SmallTip；重试按钮在提示里，用户之后再发新对话时旧消息不再提供重试。 */}
          {msg.sendState && <SendStateTip state={msg.sendState} retryable={retryable} onRetry={() => onRetryMessage?.(index)} />}
          {/* 底色取自 --user-bubble-bg：定位闪烁时同一变量既驱动气泡底色，也驱动底部渐变遮罩，
              折叠态的下半截不会停在旧底色上。 */}
          <div
            className="user-message relative min-w-0 px-[var(--bc-space-12)] py-[var(--bc-space-8)] rounded-tl-[var(--bc-radius-8)] rounded-br-[var(--bc-radius-8)] rounded-bl-[var(--bc-radius-8)]"
            style={{ backgroundColor: "var(--user-bubble-bg, var(--bc-bg-gray-default-opaque))" }}
          >
            {msg.text && <UserMessageText text={msg.text} inputTokens={msg.inputTokens} />}
          </div>
        </div>
        {/* 用户消息操作项（Figma 917:11666）：编辑 / 复制，hover 消息（含状态图标）时显示，右对齐；图标 hover 复用 SmallTip */}
        <div className="flex items-center justify-end gap-[var(--bc-space-8)] pt-[var(--bc-space-12)] opacity-0 transition-opacity group-hover/user:opacity-100">
          {/* 发送时间：在三个图标左侧，随操作项一起 hover 出现；统一格式 YYYY-MM-DD HH:mm，空值显示 -- 占位 */}
          {timeLabel && (
            <span className="mr-[var(--bc-space-4)] whitespace-nowrap text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-tertiary)] tabular-nums">
              {timeLabel}
            </span>
          )}
          {onEditMessage && <SmallTip label={t("编辑")} side="top">
            <button
              type="button"
              aria-label={t("编辑")}
              onClick={() => onEditMessage?.(index)}
              className="flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] opacity-60 transition-colors hover:bg-[var(--bc-bg-gray-hover)] hover:opacity-100"
            >
              <img src="/assets/msg-edit.svg" alt="" className="size-[16px]" />
            </button>
          </SmallTip>}
          <SmallTip label={t(copied ? "已复制" : "复制")} side="top">
            <button
              type="button"
              aria-label={t("复制")}
              onClick={handleCopy}
              className="flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] opacity-60 transition-colors hover:bg-[var(--bc-bg-gray-hover)] hover:opacity-100"
            >
              {/* Figma 2459:8219 .copy Icon：默认 copy-line，点击复制后切 success（勾） */}
              <img src={copied ? "/assets/msg-copy-success.svg" : "/assets/msg-copy-user.svg"} alt="" className="size-[16px]" />
            </button>
          </SmallTip>
        </div>
      </div>
    );
  }
  if (msg.role === "process") return (
    <div className="w-full max-w-[768px]"><ExecutionProcess key={msg.runId} running={Boolean(msg.thinking)} connectorRequest={msg.connectorRequest} stopped={Boolean(msg.stopped)} waitingApproval={Boolean(msg.waitingApproval)} processStatus={msg.processStatus} localDeletionStage={msg.localDeletionProcess?.stage} instant={instant} progress={msg.progress} controlled={Boolean(msg.controlledProcess)} summary={msg.summary} rounds={msg.rounds} durationMs={msg.processDurationMs} intentBlocks={intentBlocks} waitingIntent={waitingIntent} onProgress={p => onProcessProgress?.(index, p)} variant={msg.variant ?? "requirement"} preset={msg.preset} onVisibleStageAction={onConfirmedWorkbenchToolVisible && msg.runId != null ? round => {if(round===0)onConfirmedWorkbenchToolVisible(msg.runId!);} : undefined} onGoalDone={() => { advance(index); if (msg.processDurationMs != null && msg.runId != null && !instant) onProcessClosed(msg.runId); }} /></div>
  );
  if (msg.role === "result") return (
    <div className="group/ai w-full max-w-[768px]"><PptResultMessage onOpen={() => onOpenPpt?.()} visibleChars={textDone ? PPT_RESULT_TEXT_LENGTH : revealed} showFile={textDone}
      actions={actionsShown && <AiMessageActions copied={copied} onCopy={handleCopy} sources={msg.sources} timeLabel={timeLabel} isLastAi={isLastAi} shouldType={shouldType} testId="ppt-result-actions" />} /></div>
  );
  return (
    <div className="group/ai w-full max-w-[768px]">
      {msg.thinking ? (
        <ThinkingLoader />
      ) : (
        <div className="flex w-full flex-col gap-[var(--bc-space-12)]">
          {/* 运行记录图钉定位的高亮范围：只包正文 + 产物，操作项 / 延展问题都在容器外。
              -m-[var(--bc-space-8)] + p-[var(--bc-space-8)] 让定位闪烁的底色四周外扩 8px，但正文与产物位置不动；r8 与卡片圆角一致。 */}
          <div className="ai-locate-body -m-[var(--bc-space-8)] flex flex-col gap-[var(--bc-space-12)] rounded-[var(--bc-radius-8)] p-[var(--bc-space-8)]">
          {/* 所有 AI 回复正文统一走 Figma 2759:15863 HTML 标签样式：模型给 HTML 就用 HTML，
              给 markdown 就归一化成白名单标签（如 1. 2. 3. → <ol><li>）。
              打字期间按可见字符数截断 HTML 逐字揭示，标签结构始终完整，富文本样式不退化。 */}
          <div data-answer-quote-source={quoteScope && !msg.thinking && textDone ? `ai:${msg.replyToOperationId ?? msg.runId ?? msg.at ?? index}:${index}` : undefined} data-answer-quote-scope={quoteScope}>
            <RichText html={textDone ? fullHtml : truncateHtmlByVisibleText(fullHtml, revealed)} animate={Boolean(msg.animateRich && !localInstant)} />
          </div>
          {/* 结果自检属于工具执行步骤，统一只出现在上方执行过程里（verify.start 已追加到最后一轮），
              绝不能再在正文与产物之间插一行，否则会打断「正文 → 产物 → 操作项」的顺序。
              没通过时服务端已把没对上的地方写在正文开头，这里不重复。 */}
          {textDone && researchJob && <BackgroundResearchProgress job={researchJob} />}
          {/* 搜索结果卡片（Figma OneDrive 7297:71832 / Outlook 7287:69977）：引用回填输入框 */}
          {textDone && msg.oneDriveFiles && msg.oneDriveFiles.length > 0 && (
            <OneDriveCard files={msg.oneDriveFiles} onQuote={onQuote} />
          )}
          {textDone && msg.outlookMails && msg.outlookMails.length > 0 && (
            <OutlookCard mails={msg.outlookMails} onQuote={onQuote} />
          )}
          {/* 自动化卡片（Figma 9925:54896）：#F7F7F7 底、r8、p8、g8，32 图标 + 标题/副标题 */}
          {msg.automation && textDone && (
            <AutomationCard automation={msg.automation} onOpen={onOpenAutomation} onOperate={onAutomationOperate} instant={localInstant} />
          )}
          {/* 工作台卡片（Figma 10310:68244）：构建完成后挂出，点击重新展开右侧工作台预览 */}
          {msg.workbench && textDone && (
            <WorkbenchCard workbench={msg.workbench} onOpen={onOpenWorkbench} onRename={onRenameWorkbenchCard} onDelete={onDeleteWorkbenchCard} instant={localInstant} />
          )}
          {bodyFinished && textDone && msg.artifacts && msg.artifacts.length > 0 && (
            <ArtifactCardLayout>
              {msg.artifacts.map(artifact => <ArtifactFileCard key={artifact.id} artifact={artifact} onDownload={onDownloadArtifact} onQuote={onQuoteArtifact} onDelete={onDeleteArtifact} />)}
            </ArtifactCardLayout>
          )}
          </div>
          {/* 回答下方的操作项（Figma MessageActions）：复制 / 来源 / 时间。
              所有 AI 回答都有复制/来源；最后一条消息常显，之后降为 hover 显示 */}
          {actionsShown && <AiMessageActions copied={copied} onCopy={handleCopy} sources={msg.sources} timeLabel={timeLabel} isLastAi={isLastAi} shouldType={shouldType} />}
          {/* 延展问题（Figma 9925:54837 / 9787:71282）：白底、#F2F2F2 描边、r8、p 8/12；hover 变 #F2F2F2 灰底并去描边；短问句贴内容宽，长问句自动撑满换行。仅消息流末尾（最新）AI 回答显示推荐问题，发新消息后旧回答的推荐问题消失 */}
          {msg.followUps && isLastAi && actionsShown && (
            <div className="flex flex-col gap-[var(--bc-space-12)]">
              {msg.followUps.map((question, qi) => (
                <button
                  key={question}
                  type="button"
                  onClick={() => onFollowUp?.(question)}
                  // 本轮新回答播放错峰入场；历史消息直接呈现
                  style={{ animation: shouldType ? `followUpIn 320ms cubic-bezier(0.22,1,0.36,1) ${qi * 110}ms both` : "none" }}
                  className="w-fit max-w-full cursor-pointer rounded-[var(--bc-radius-8)] border border-[var(--bc-line-gray-light)] bg-white px-[var(--bc-space-12)] py-[var(--bc-space-8)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)] transition-colors hover:border-transparent hover:bg-[var(--bc-bg-gray-hover)]"
                >
                  {question}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

// 入场动画用来判断「这条消息是不是第一次出现」的身份 key：
// 会话 + 下标 + 角色，再带上本轮 runId（新一轮回答才算新的一条）。
function enterKeyOf(conversationId: number | null, msg: Message, index: number): string {
  const base = `${conversationId ?? "draft"}-${index}-${msg.role}`;
  return msg.runId === undefined ? base : `${base}#${msg.runId}`;
}

// 审批终态 / 核验状态的内联历史说明：只说明事实与安全边界，不提供原审批按钮、不自动重试。
// 特别地：记录丢失（unavailable）与结果未知（unknown）绝不能提示用户"重新发起删除 / 直接重试"，
// 因为原删除可能已经执行或正在执行。
function approvalNoticeText(approval: ApprovalMessage): string | undefined {
  // 浏览器本地会话删除的审批结果直接写回消息正文；不展示服务端核验/恢复提示。
  if (approval.local || approval.demo) return undefined;
  switch (approval.status) {
    case "verifying":
      return "正在核验审批状态…";
    case "consumed":
      if (approval.outcome === "executed") return "该审批已处理：删除操作已执行。";
      if (approval.outcome === "not_executed") return "该审批已处理：删除操作未执行。";
      return "该审批已处理，但执行结果无法确认；请勿重复执行原删除，请先确认实际数据。";
    case "in_progress":
      return "该操作正在处理中，结果尚未确认，暂不能重复确认，也不要重复发起删除。";
    case "submitted":
      return "您的决定已提交，正在等待同批其他操作确认后统一执行，删除尚未执行；无需重复确认，也不要重复发起删除。";
    case "expired":
      return "该审批已过期，未执行删除；如仍需删除，请重新确认目标后发起。";
    case "unavailable":
      return "原审批记录已丢失（服务可能已重启），无法确认删除是否已执行或正在进行，请不要直接重复删除；请先确认实际结果。";
    case "unknown":
      return "删除结果未知，无法确认是否已执行；已禁止重试，请不要直接重复删除，请先确认实际数据。";
    case "verify_failed":
      return "暂时无法确认审批状态，请重新查询";
    default:
      return undefined;
  }
}

// 意图确认卡的错帧：引导文案按 24ms/字逐字打完、等待态行出现后，卡片再晚 120ms 挂出，
// 让「回复 → 工具行 → 确认卡」有先后层次，而不是一起蹦出来。
const INTENT_TYPEWRITER_MS = 24;
const INTENT_CARD_APPEAR_GAP_MS = 120;

function ChatView({ input, onInputChange, inputTokens, onSend, onQuote, onQuoteArtifact, onDeleteArtifact, answerQuotes, onAddAnswerQuote, onRemoveAnswerQuote, attachments, onAddFiles, onRemoveAttachment, hasProject, projectId, projectFiles, showInput = true, onOpenPpt, onRegeneratePpt, pptGeneration, onPptGenerationChange, pptPages, onPptPagesChange, workbenchMode, onWorkbenchModeChange, liveWorkbenchCard, pendingConfirmedWorkbenchRun, onConfirmedWorkbenchToolVisible, onConfirmedWorkbenchCardVisible, onStop, onOpenAutomation, onAutomationOperate, onOpenWorkbench, onRenameWorkbenchCard, onDeleteWorkbenchCard, onOpenConnectors, onManageExtensions, onResolveDeletionApproval, onRetryApprovalVerification, onChangeIntentConfirmation, onSubmitIntentConfirmation, onConnectorDecision, reportProjection }: {
  input: string;
  onInputChange: (v: string, tokens: InputToken[], hint?: DraftEditHint) => void;
  /** 输入框里的内联 token（技能 / 专家 / 连接器）：随草稿一起保存。 */
  inputTokens: InputToken[];
  onSend: ChatInputSend;
  onQuote?: (payload: QuotePayload) => void;
  onQuoteArtifact?: (artifact: TaskArtifact) => void;
  onDeleteArtifact?: (artifact: TaskArtifact) => void;
  answerQuotes: AnswerQuote[];
  onAddAnswerQuote: (q: Omit<AnswerQuote,"id">) => void;
  onRemoveAnswerQuote: (id: string) => void;
  attachments: ChatAttachment[];
  onAddFiles: (files: File[]) => void;
  onRemoveAttachment: (id: string) => void;
  hasProject: boolean;
  projectId?: number;
  projectFiles?: ProjectFiles;
  showInput?: boolean;
  onOpenPpt?: () => void; onRegeneratePpt?: () => void;
  pptGeneration: boolean; onPptGenerationChange: (selected: boolean) => void;
  pptPages: PptPageCount; onPptPagesChange: (pages: PptPageCount) => void;
  workbenchMode: boolean; onWorkbenchModeChange: (selected: boolean) => void;
  /** 侧栏一打开就挂出的生成中工作台卡片；消息里已有真实卡片时不再重复渲染。 */
  liveWorkbenchCard?: { name: string; date: string; generating?: boolean; confirmedRunId?:number };
  pendingConfirmedWorkbenchRun?: number;
  onConfirmedWorkbenchToolVisible?: (runId:number)=>void;
  onConfirmedWorkbenchCardVisible?: (runId:number)=>void;
  onStop: () => void;
  onOpenAutomation?: (taskId: string) => void;
  onAutomationOperate?: (label: string, taskId: string) => void;
  onOpenWorkbench?: (card?: WorkbenchCardRef) => void;
  onRenameWorkbenchCard?: (card: NonNullable<Message["workbench"]>, name: string, icon: string) => void;
  onDeleteWorkbenchCard?: (card: NonNullable<Message["workbench"]>) => void;
  onOpenConnectors?: () => void;
  onManageExtensions?: (tab: ExtensionsTab) => void;
  onResolveDeletionApproval?: (approval: ApprovalMessage, decision: "approve" | "reject", scope: "once" | "conversation") => void;
  onRetryApprovalVerification?: (conversationId: number, approvalId: string) => void;
  onChangeIntentConfirmation: (conversationId: number, group: IntentConfirmation) => void;
  onSubmitIntentConfirmation: (conversationId: number, group: IntentConfirmation) => Promise<void>;
  onConnectorDecision: (conversationId: number, requestId: string, decision: "connect" | "cancel") => void;
  reportProjection: ReportMessageProjection;
}) {
  const { t } = useLocale();
  const { usageNotice, isDemoMode } = useDemoMode();
  // 会话与生成属于聊天域：从 Context 取，不再由 App 一层层传下来。
  const { conversationId, messages, running: agentRunning, actions } = useChatDomain();
  const {
    editMessage: onEditMessage,
    deleteMessage: onDeleteMessage,
    retryMessage: onRetryMessage,
    processProgress: onProcessProgress,
    recommendationsShown: onRecommendationsShown,
  } = actions;
  // Keep historical row action references stable without freezing captured App
  // state. Optional actions retain their original availability.
  const rowHandlers = useScopedRowHandlers({
    onOpenPpt, onRegeneratePpt,
    onDownloadArtifact: (artifact: TaskArtifact) => void downloadWithToast(artifact, t),
    onQuoteArtifact, onDeleteArtifact,
    onOpenAutomation, onAutomationOperate, onOpenWorkbench, onRenameWorkbenchCard,
    onDeleteWorkbenchCard, onFollowUp: onSend, onQuote, onEditMessage,
    onDeleteMessage, onRetryMessage, onProcessProgress, onRecommendationsShown,
  }, conversationId, isDemoMode ? "demo" : `real:${cloudConversationAccount() ?? ""}`);
  const quoteScope = `${isDemoMode ? "demo" : cloudConversationAccount() ?? "real"}:${conversationId ?? "draft"}`;
  const scrollRef = useRef<HTMLDivElement>(null);
  // 消息容器（含底部 80px 留白）：定位到「真实内容底部」要用它的下边缘。
  const contentRef = useRef<HTMLDivElement>(null);
  // 「当前这一轮」＝最近一条用户提问。发消息后这一轮钉在视口顶部，之前那轮的回答
  // 被整体推到上面（要回头看可以往上滚）——用户每次都像在开一个新对话。
  // 但本轮内容超过一屏后就不再钉了：交还给贴底跟随，提问自然滚出视口，正文一直在视野里。
  const followModeRef = useRef<FollowMode>("anchor");
  // 时间轴程序跳转期间：平滑滚动启动瞬间位置还在锚点附近，handleScroll 会把模式误判回
  // anchor 并让 useLayoutEffect 把页面拉回当前轮。跳转期间屏蔽跟随判定，滚动落定后恢复。
  const timelineJumpRef = useRef(false);
  const timelineJumpAnimRef = useRef<number | null>(null); // 时间轴跳转的 rAF，重复点击时取消上一段
  // 新消息平滑贴底的 rAF 与监听清理（见 smoothFollowNewMessage）
  const smoothTailRef = useRef<number | null>(null);
  const smoothTailCleanupRef = useRef<(() => void) | null>(null);
  // 流式跟随的持续 rAF（见 startTailFollow）：内容每长高一点就朝新底部缓动一帧
  const tailFollowRef = useRef<number | null>(null);
  // 用户主动上滚后暂停自动跟随；滚回底部附近或发下一条消息时恢复
  const userPausedRef = useRef(false);
  // 上一次 scroll 事件的位置，用来判断这一下是「往上翻」还是「往下走」
  const lastScrollTopRef = useRef(0);
  // 用户「手动上滚」的意图时间戳（滚轮向上 / 触摸 / 方向键 / 按下鼠标）。
  // 只凭 scrollTop 变小会误判：执行过程收起、占位块被替换时内容变短，浏览器会把
  // scrollTop 夹紧往下，看起来像上滚，跟随就会被永久暂停——真实预览里「回复很长却
  // 不跟着滚」正是这么来的。
  const lastUserScrollIntentRef = useRef(0);

  // 流式跟随用的常驻缓动：内容每长高一次就启动，每帧把 scrollTop 往「内容最底部」
  // 推进剩余距离的 30%（下限 1px），所以逐字输出时看起来是被底部轻轻拽着走，
  // 而不是每来一段就「跳」一下。已经在跟的时候不重复起帧——新高度下一帧自然会读到。
  const stopTailFollow = () => {
    if (tailFollowRef.current !== null) {
      cancelAnimationFrame(tailFollowRef.current);
      tailFollowRef.current = null;
    }
  };
  const startTailFollow = () => {
    const el = scrollRef.current;
    // 定位期间不启动贴底跟随：这次滚动是定位发起的，不能被拽回会话底部。
    if (!el || tailFollowRef.current !== null || isLocateScrollLocked()) return;
    // 关掉动效偏好时不做缓动，直接贴底
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      if (isLocateScrollLocked()) return;
      el.scrollTop = el.scrollHeight;
      return;
    }
    const step = () => {
      tailFollowRef.current = null;
      const scroller = scrollRef.current;
      // 用户已上滚、或已经不在贴底姿态：立刻停帧，绝不把人拽回底部
      if (!scroller || isLocateScrollLocked() || followModeRef.current !== "tail" || userPausedRef.current) return;
      const target = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const distance = target - scroller.scrollTop;
      if (distance <= 0.5) { scroller.scrollTop = target; return; }
      scroller.scrollTop = Math.min(target, scroller.scrollTop + Math.max(1, distance * 0.3));
      tailFollowRef.current = requestAnimationFrame(step);
    };
    tailFollowRef.current = requestAnimationFrame(step);
  };
  // 新消息入场时那段一次性缓动（280ms）的取消入口；与常驻的 tailFollow 互斥使用。
  const cancelSmoothTail = useCallback(() => {
    if (smoothTailRef.current !== null) { cancelAnimationFrame(smoothTailRef.current); smoothTailRef.current = null; }
    smoothTailCleanupRef.current?.();
    smoothTailCleanupRef.current = null;
  }, []);
  const anchorElRef = useRef<HTMLElement | null>(null);
  const anchorIndexRef = useRef(-1);
  // 把锚点顶到视口顶部时用的 scrollTop（内容不够长时浏览器会夹紧，这里记实际值）。
  const anchorScrollTopRef = useRef(0);
  // 本轮回答超过一屏后，把「钉住提问」交还给「贴底跟随」：提问自然滚出视口。
  // 一旦交出，本轮不再重新钉顶（否则执行过程收起、内容变短时会把人拽回提问位置）。
  const anchorReleasedRef = useRef(false);
  // 仅「打开/切换会话」的贴底不补白；会话内发消息导致的贴底仍保留原有补白，
  // 否则时间轴 Scroll Spy 会把底部视图判到更早的轮次（回归见浏览器测试）。
  const openedConversationTailRef = useRef(false);
  // 从「新任务」页点进任务时 ChatView 是重新挂载的，conversationId 一开始就是目标会话；
  // 用「是否已挂载的历史消息（全部 instant）」识别「这次挂载=打开已有任务」，
  // 把 prevConversationRef 置空，让首帧走与「直接切换任务」相同的 conversationSwitched 分支（贴底）。
  // 新会话发出第一条消息时挂载的消息带 typing/执行过程、没有 instant，不会误判。
  const initialOpenedHistoryRef = useRef(
    conversationId !== null && messages.length > 0 && messages.every(msg => msg.instant),
  );
  const prevConversationRef = useRef<number | null>(
    initialOpenedHistoryRef.current ? null : conversationId,
  );
  const prevLastUserIndexRef = useRef(-1);
  const lastUserIndex = useMemo(() => findLastUserIndex(messages), [messages]);
  // 常驻 ref：ResizeObserver 的回调捕获首次渲染的 syncSpacer，读 ref 才能拿到最新轮次
  const lastUserIndexRef = useRef(lastUserIndex);
  lastUserIndexRef.current = lastUserIndex;
  // 当前这一轮撑不满一屏时补的空白高度。
  const spacerRef = useRef<HTMLDivElement>(null);
  const [spacerHeight, setSpacerHeight] = useState(0);
  // 计算时要读「当前渲染出来的补白高度」（不放进 effect 依赖：它每帧在变，effect 会跟着重跑）
  const spacerHeightRef = useRef(0);
  spacerHeightRef.current = spacerHeight;

  // 当前这一轮（锚点 → 本轮末尾）的高度不够一屏就补一段空白：
  // 这样这一轮永远能被滚到视口顶部，之前那轮的回答也就被顶上去了。
  // 首轮（只有一条用户提问）没有「上一轮」要顶，补白只会凭空造出可滚动区域和「回到底部」按钮，直接跳过。
  // 补白高度按「内容底部正好落在钉顶后的视口底部」精确算：多一像素就能往下滚进空白，
  // 少一像素这一轮就贴不到顶。回答结束后也不撤——新消息要一直停在视口起点。
  const syncSpacer = () => {
    const el = scrollRef.current;
    const spacer = spacerRef.current;
    const anchor = anchorElRef.current;
    if (!el || !spacer) return;
    // 打开/切换会话后贴底不需要补白：补白是为了把当前轮钉到视口顶部，
    // 贴底时它会变成消息下方的一段空白，让最新一条离输入框老远。
    // 会话内发消息导致的贴底不在其中——那一路仍按原来的补白逻辑走。
    if (openedConversationTailRef.current) {
      setSpacerHeight(prev => (prev === 0 ? prev : 0));
      return;
    }
    if (!anchor || !anchor.isConnected || lastUserIndexRef.current <= 0) {
      setSpacerHeight(prev => (prev === 0 ? prev : 0));
      return;
    }
    // 锚点在内容坐标系里的位置：与当前 scrollTop 无关，钉顶后它就是 scrollTop 的目标值。
    const anchorOffset =
      anchor.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
    const pinnedTop = Math.max(0, anchorOffset - ANCHOR_GAP);
    // 减掉当前补白，得到「不含补白」的内容总高（含本轮末尾的底部内边距）。
    const contentHeight = el.scrollHeight - spacerHeightRef.current;
    const next = Math.max(0, Math.round(pinnedTop + el.clientHeight - contentHeight));
    setSpacerHeight(prev => (prev === next ? prev : next));
  };

  // 把当前这一轮钉到视口顶部，之前那轮的回答就被推到上面去了。
  const scrollToAnchor = () => {
    const el = scrollRef.current;
    const anchor = anchorElRef.current;
    // 定位锁定期内不钉顶：定位已经把视图滚到目标文件上，钉顶会把它顶走。
    if (!el || !anchor || !anchor.isConnected || isLocateScrollLocked()) return;
    const offset = anchor.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
    el.scrollTop = Math.max(0, offset - ANCHOR_GAP);
    anchorScrollTopRef.current = el.scrollTop;
  };

  // 这一轮（提问 → 本轮末尾）是否已经超过一屏。超过就说明「钉住提问」已经没意义了：
  // 提问硬留在顶部只会让正文一路长出屏幕，用户得手动追。
  // 底部用消息容器的下边缘（含 pb-[80px] 留白）：补白元素的上沿会漏掉这段 padding，
  // 导致超屏判定偏小 80px、定位落点也差 80px，随后贴底缓动再追上来，
  // 用户就看到消息流自己往上滚一下。
  const roundExceedsViewport = () => {
    const el = scrollRef.current;
    const anchor = anchorElRef.current;
    const content = contentRef.current;
    if (!el || !anchor || !anchor.isConnected || !content) return false;
    const anchorTop = anchor.getBoundingClientRect().top;
    const contentBottom = content.getBoundingClientRect().bottom;
    return contentBottom - anchorTop + ANCHOR_GAP >= el.clientHeight;
  };

  // useLayoutEffect：切会话或新的一轮开始时，在绘制前就把这一轮定位到视口顶部，
  // 用 useEffect 会先画出「停在旧滚动位置」的一帧，看起来像内容重新加载了一次。
  // 图标/字体高度在下一帧才最终确定，补一次 rAF 校正，避免停在差十几像素的位置。
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const conversationSwitched = conversationId !== prevConversationRef.current;
    const newRoundStarted = lastUserIndex !== prevLastUserIndexRef.current;
    // 打开/切换任务 → 直接贴底，最新一条距输入框 80px、上方自然露出上一轮；
    // 会话内发了新消息（新的一轮）→ 仍钉住这一轮的提问在视口顶部。
    // 定位发起的会话切换例外：定位已自行滚到目标文件，让出滚动条（free）。
    if (conversationSwitched || newRoundStarted) {
      prevConversationRef.current = conversationId;
      prevLastUserIndexRef.current = lastUserIndex;
      followModeRef.current = isLocateScrollLocked() ? "free" : conversationSwitched ? "tail" : "anchor";
      openedConversationTailRef.current = conversationSwitched && followModeRef.current === "tail";
      // 重新开始跟：清掉「用户上滚暂停」的标记
      userPausedRef.current = false;
      stopTailFollow();
      anchorIndexRef.current = -1;
      anchorElRef.current = null;
      anchorScrollTopRef.current = 0;
      anchorReleasedRef.current = false;
    }
    if (lastUserIndex < 0) return;
    // 打开任务：绘制前一步落到真实内容底部（不含钉顶补白），不等 ResizeObserver 缓动，
    // 免得先画出钉顶那一帧、再慢慢滚下去。spacer 的 state 更新滞后一帧，
    // 这里用同步的 spacerHeightRef 把它从 scrollHeight 里扣掉。
    if (conversationSwitched && followModeRef.current === "tail" && !isLocateScrollLocked()) {
      const spacerH = spacerRef.current?.getBoundingClientRect().height ?? 0;
      el.scrollTop = Math.max(0, el.scrollHeight - spacerH - el.clientHeight);
      lastScrollTopRef.current = el.scrollTop;
      anchorReleasedRef.current = true;
      setSpacerHeight(prev => (prev === 0 ? prev : 0));
      return;
    }
    if (lastUserIndex !== anchorIndexRef.current || !anchorElRef.current?.isConnected) {
      // 锚点可能还在逐条揭示中，没渲染出来就等下一帧再找。
      const anchor = el.querySelector<HTMLElement>(`[data-round-start="${lastUserIndex}"]`);
      if (!anchor) return;
      anchorIndexRef.current = lastUserIndex;
      anchorElRef.current = anchor;
    }
    syncSpacer();
    // 已经交给贴底跟随了（本轮超过一屏），就不要再把提问拽回视口顶部
    if (timelineJumpRef.current || followModeRef.current !== "anchor" || anchorReleasedRef.current) return;
    // 长会话的最终姿态是贴底。以前这里先钉住提问，等 ResizeObserver 发现本轮超过一屏
    // 再切贴底，中间会看到消息流往上跳一截。现在在绘制前一步到位：取消息容器下边缘
    // （含底部留白）对应的滚动位置，一次落到真正的底部，不让后续缓动再补那一段。
    if (roundExceedsViewport()) {
      anchorReleasedRef.current = true;
      followModeRef.current = "tail";
      const contentBottom = contentRef.current!.getBoundingClientRect().bottom
        - el.getBoundingClientRect().top + el.scrollTop;
      el.scrollTop = Math.max(0, contentBottom - el.clientHeight);
      lastScrollTopRef.current = el.scrollTop;
      return;
    }
    scrollToAnchor();
    const id = requestAnimationFrame(() => {
      if (!timelineJumpRef.current && followModeRef.current === "anchor" && !anchorReleasedRef.current) scrollToAnchor();
    });
    return () => cancelAnimationFrame(id);
  });

  // 流式回答真正长高的是「消息行内部的打字机」，messages 引用不变，靠上面的 effect 跟不到。
  // 直接观察内容高度：钉在当前这一轮时重新贴一次锚点，贴底时继续跟到底，
  // 用户自己在翻历史时不打扰。
  useEffect(() => {
    const el = scrollRef.current;
    const inner = contentRef.current;
    if (!el || !inner) return;
    const observer = new ResizeObserver(() => {
      syncSpacer();
      // 定位期间内容重排（字体/图标/补白变化）不抢滚动位置：这一次滚动是定位发起的。
      if (isLocateScrollLocked()) return;
      if (timelineJumpRef.current) return; // 时间轴跳转中，别抢滚动条
      const mode = followModeRef.current;
      if (mode === "anchor") {
        // 本轮回答已经超过一屏：提问不再钉在视口顶部，交给贴底跟随，
        // 提问随之被自然滚出视口（用户想回看往上滚即可）。
        if (roundExceedsViewport()) {
          anchorReleasedRef.current = true;
          followModeRef.current = "tail";
          if (smoothTailRef.current === null && !userPausedRef.current) startTailFollow();
          return;
        }
        stopTailFollow();
        // 内容长高都在当前这一轮下面，锚点位置不变，重新贴一次即可。
        scrollToAnchor();
        return;
      }
      if (mode !== "tail" || userPausedRef.current) { stopTailFollow(); return; }
      // 新消息的平滑贴底正在跑：让它自己把长高的部分追完，别另起一段缓动
      if (smoothTailRef.current !== null) return;
      // 逐字输出时内容会一路长高：起一段缓动逐帧追底部，而不是瞬时吸附，
      // 视觉上是被底部轻轻拽着走；用户上滚时 startTailFollow 内部会自行停帧。
      startTailFollow();
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);

  // 回到底部按钮：真实内容被遮住超过 80px 时才显示。
  // scrollHeight 末端还压着「底部留白 pb-[80px]」和「钉顶补白 spacer」，它们不是内容；
  // 直接从 distanceToBottom 判 >80，滚过留白时内容其实还完整可见，按钮就过早冒出来了。
  const [showBackToBottom, setShowBackToBottom] = useState(false);
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    const anchor = anchorElRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const hiddenContent = distanceToBottom - MESSAGE_BOTTOM_GUTTER - spacerHeightRef.current;
    setShowBackToBottom(hiddenContent > BACK_TO_BOTTOM_THRESHOLD);
    // 这一下是往上翻还是往下走：拿上一次 scroll 的位置比较（程序自己的滚动也是 scroll 事件，
    // 但它朝下、且会落在底部附近，不会被误判成「用户上滚」）。
    const delta = el.scrollTop - lastScrollTopRef.current;
    lastScrollTopRef.current = el.scrollTop;
    // 时间轴跳转期间不改写跟随模式：平滑滚动刚启动时仍停在锚点附近，
    // 若此时判成 anchor，下面的 useLayoutEffect 会把页面拉回当前轮，跳转就失效了。
    // 定位期间同理：定位把视图滚到目标文件后，不能被重新判成 anchor / tail 再拉回去。
    if (timelineJumpRef.current || isLocateScrollLocked()) return;
    // scrollTop 变小有两种来路：用户自己往上翻，或者内容变短（执行过程收起、占位块被替换）
    // 后浏览器把滚动位置夹紧。只有紧接着真实输入的那一下才算「用户上滚」。
    const userUp = delta < -1 && performance.now() - lastUserScrollIntentRef.current < USER_SCROLL_INTENT_MS;
    if (userUp) {
      // 用户主动向上滚（哪怕只滚一小段就进了 80px 判定带）：立刻暂停自动跟随，绝不拽回底部。
      userPausedRef.current = true;
      cancelSmoothTail();
      stopTailFollow();
    } else if (delta < -1) {
      // 内容变短导致的夹紧：不算上滚，也不解除跟随——正在贴底就重新贴回去。
      if (anchorReleasedRef.current && !userPausedRef.current) startTailFollow();
    } else if (delta > 1 && distanceToBottom <= FOLLOW_THRESHOLD) {
      // 自己滚回底部附近：恢复跟随，之后内容继续长高就跟到底
      userPausedRef.current = false;
    }
    // 拿「上次把锚点顶到顶部时记下的位置」做比较，而不是现场量：
    // 上面那一轮的高度会变（执行过程收起等），现场量会把程序自己的滚动误判成用户滚动。
    const anchorDelta = anchor ? el.scrollTop - anchorScrollTopRef.current : null;
    // 本轮已经交出钉顶（回答超过一屏）后不再回到 anchor：否则往回滚到提问位置时
    // 又会被重新钉在顶部，跟贴底跟随来回打架。
    // 交出后也不拿「距底 > 80px」判 free —— 内容长高快于缓动时距离会短暂超过阈值，
    // 那是在追，不是用户离开；只有用户上滚（delta < -1，上面已置暂停）才停下来。
    if (anchorReleasedRef.current) {
      followModeRef.current = userPausedRef.current ? "free" : "tail";
      return;
    }
    // 停在锚点附近＝还在「当前这一轮」上；贴底＝在读最新一段；其余＝用户自己在翻历史。
    followModeRef.current = resolveFollowMode({ anchorDelta, distanceToBottom });
  }, [cancelSmoothTail]);
  // 记录真实的「用户想往上翻」输入：滚轮向上、触摸、方向键、按下鼠标（含拖滚动条）。
  // handleScroll 靠这个时间戳区分「用户上滚」和「内容变短被夹紧」，不靠 scrollTop 差值猜。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const mark = () => { lastUserScrollIntentRef.current = performance.now(); };
    const onWheel = (event: WheelEvent) => { if (event.deltaY < 0) mark(); };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home") mark();
    };
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", mark, { passive: true });
    el.addEventListener("touchmove", mark, { passive: true });
    el.addEventListener("pointerdown", mark);
    el.addEventListener("keydown", onKeyDown);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", mark);
      el.removeEventListener("touchmove", mark);
      el.removeEventListener("pointerdown", mark);
      el.removeEventListener("keydown", onKeyDown);
    };
  }, []);
  // 新消息出现时平滑贴底：原生 smooth 会被「内容继续变高」时的 scrollTop 赋值打断，
  // 这里自己缓动，每帧重读 scrollHeight（回答还在长高也跟着走）。
  // 只在「已经贴底」的跟随姿态下接手——钉住当前轮（anchor）/ 用户翻历史（free）都不抢滚动条。
  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    followModeRef.current = "tail";
    // 点「回到底部」＝用户明确要跟最新内容，解除上滚暂停
    userPausedRef.current = false;
    cancelSmoothTail();
    stopTailFollow();
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [cancelSmoothTail]);
  const smoothFollowNewMessage = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    // 定位期间不跟随新消息贴底：这次视图位置由定位决定。
    if (isLocateScrollLocked()) return;
    if (followModeRef.current !== "tail" || userPausedRef.current) return;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion) { el.scrollTop = el.scrollHeight; return; }
    // 入场缓动与流式跟随不并存：这一段自己会把长高的部分追完
    stopTailFollow();
    cancelSmoothTail();
    const from = el.scrollTop;
    const start = performance.now();
    // 用户自己滚轮/触摸就立即让出滚动条，不跟用户抢
    const interrupt = () => cancelSmoothTail();
    el.addEventListener("wheel", interrupt, { passive: true });
    el.addEventListener("touchstart", interrupt, { passive: true });
    smoothTailCleanupRef.current = () => {
      el.removeEventListener("wheel", interrupt);
      el.removeEventListener("touchstart", interrupt);
    };
    const step = (now: number) => {
      smoothTailRef.current = null;
      const scroller = scrollRef.current;
      if (!scroller || followModeRef.current !== "tail") { smoothTailCleanupRef.current?.(); smoothTailCleanupRef.current = null; return; }
      const p = Math.min(1, (now - start) / 280);
      const target = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      scroller.scrollTop = from + (target - from) * easeOutCubic(p);
      if (p < 1) { smoothTailRef.current = requestAnimationFrame(step); return; }
      scroller.scrollTop = scroller.scrollHeight;
      smoothTailCleanupRef.current?.();
      smoothTailCleanupRef.current = null;
    };
    smoothTailRef.current = requestAnimationFrame(step);
  }, [cancelSmoothTail]);
  useEffect(() => () => { cancelSmoothTail(); stopTailFollow(); }, [cancelSmoothTail]);

  // 时间轴跳转：屏蔽锚点跟随，避免「钉住当前轮」的逻辑把滚动位置抢回去
  //（尤其点击上方历史轮次时，滚动启动瞬间仍在锚点附近，最容易被误判成 anchor）。
  // 用固定 240ms 的 rAF 缓动代替原生 smooth：后者时长随距离变化，远距离可达 500ms+，
  // 且自定义动画不触发 scrollend，因此收口统一由动画完成回调（onDone）驱动。
  // 滚到该提问气泡上方留 20px；结束/被打断后解除屏蔽，保持 free 让用户自由浏览历史。
  const jumpToTimelineRound = useCallback((messageIndex: number, onDone?: () => void) => {
    const el = scrollRef.current;
    const target = el?.querySelector<HTMLElement>(`[data-message-index="${messageIndex}"]`);
    if (!el || !target) { onDone?.(); return; }
    const scroller = el;
    const targetRow = target;

    // 连点不同刻度时取消上一段动画（只清理，不触发它的 onDone）
    if (timelineJumpAnimRef.current !== null) cancelAnimationFrame(timelineJumpAnimRef.current);

    const offset = target.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
    const to = Math.max(0, offset - TIMELINE_JUMP_GAP);
    const from = el.scrollTop;
    const delta = to - from;

    timelineJumpRef.current = true;
    followModeRef.current = "free";

    let rafId = 0;
    let fallbackId = 0;
    let settled = false;

    function cleanup() {
      if (rafId) cancelAnimationFrame(rafId);
      window.clearTimeout(fallbackId);
      scroller.removeEventListener("wheel", interrupt);
      scroller.removeEventListener("touchstart", interrupt);
      timelineJumpAnimRef.current = null;
    }
    function interrupt() { finish(); } // 用户手动滚轮/触摸：立即让出滚动条
    function finish() {
      if (settled) return;
      settled = true;
      timelineJumpRef.current = false;
      // 跳到历史轮后保持自由浏览：动画期间 handleScroll 被屏蔽，最后写入的
      // 可能仍是启动瞬间的 anchor；这里显式置 free，避免解除屏蔽后被拉回当前轮。
      followModeRef.current = "free";
      anchorScrollTopRef.current = scroller.scrollTop;
      cleanup();
      flashUserMessage(targetRow); // 落位后目标提问气泡两次浅蓝闪烁，与其它定位入口同一套动画
      onDone?.();
    }

    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (Math.abs(delta) < 0.5 || reduceMotion) {
      el.scrollTop = to;
      finish();
      return;
    }

    el.addEventListener("wheel", interrupt, { passive: true });
    el.addEventListener("touchstart", interrupt, { passive: true });
    const start = performance.now();
    const step = (now: number) => {
      if (settled) return;
      const p = Math.min(1, (now - start) / TIMELINE_SCROLL_DURATION);
      el.scrollTop = from + delta * easeOutCubic(p);
      if (p < 1) {
        rafId = requestAnimationFrame(step);
        timelineJumpAnimRef.current = rafId;
      } else {
        finish();
      }
    };
    rafId = requestAnimationFrame(step);
    timelineJumpAnimRef.current = rafId;
    // rAF 在后台标签页会被暂停，兜底直接落位并收口，避免标志卡死
    fallbackId = window.setTimeout(() => { el.scrollTop = to; finish(); }, TIMELINE_SCROLL_DURATION + 200);
  }, []);

  // 时间轴刻度所依据的用户提问轮次（只取 role=user 且有文本的消息）。
  const timelineRounds = useMemo(() => collectUserRounds(messages), [messages]);

  // reveal messages one at a time: the next message renders only after the
  // current one has finished its typewriter / entrance
  const [closedRun, setClosedRun] = useState<number>();
  const [visibleWorkbenchResult, setVisibleWorkbenchResult] = useState<number>();
  const confirmedCardRun = liveWorkbenchCard?.confirmedRunId;
  const confirmedCardRef = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(confirmedCardRun===undefined || (!confirmedCardRef.current && visibleWorkbenchResult!==confirmedCardRun)) return;
    let second=0;
    const first=requestAnimationFrame(()=>{second=requestAnimationFrame(()=>{
      if(confirmedCardRef.current || visibleWorkbenchResult===confirmedCardRun) onConfirmedWorkbenchCardVisible?.(confirmedCardRun);
    });});
    return ()=>{cancelAnimationFrame(first);cancelAnimationFrame(second);};
  },[confirmedCardRun,visibleWorkbenchResult,onConfirmedWorkbenchCardVisible]);

  const [revealedState, setRevealedState] = useState(0);
  const advance = useCallback((i: number) => setRevealedState(r => Math.max(r, i + 1)), []);
  const msgCount = messages.length;
  // 切换会话载入的历史整批带 instant：渲染这一帧就全部显示。
  // 以前靠 useLayoutEffect 里的 setState 推揭示指针，那一帧锚点还没挂载，
  // 滚动定位要等下一次渲染才发生——点进长会话就会看到消息流往上跳一截。
  const bulkHistory = msgCount > 0 && messages.every(msg => msg.instant);
  const revealed = bulkHistory ? msgCount : revealedState;
  useLayoutEffect(() => {
    if (bulkHistory) setRevealedState(msgCount);
  }, [bulkHistory, msgCount, conversationId]);

  // 历史消息靠消息自身的 instant 标记判断（handleSelectHistory 载入时打标），
  // 新发送的消息不带标记 → 仍有打字与执行过程动画。不再按会话切换推断，避免误判新消息。

  // 新 PPT 同轮的执行过程从首条需求记录开始就保持一个容器；后续阶段只追加数据，不另挂「用时」。
  const livePptGroups = new Map<number, { items: { message: Message; index: number; after?: ReactNode }[]; resultIndex?: number }>();
  const livePptMembers = new Set<number>();
  const livePptResults = new Map<number, number>();
  let pptOwner: number | undefined;
  messages.forEach((message, index) => {
    if (message.role === "user") pptOwner = undefined;
    if (message.role === "process" && message.pptRun) {
      pptOwner = index;
      livePptGroups.set(index, { items: [{ message, index }] });
      return;
    }
    if (pptOwner === undefined || message.runId !== messages[pptOwner].runId) return;
    const group = livePptGroups.get(pptOwner)!;
    if (message.role === "process" && message.variant && !message.controlledProcess) {
      group.items.push({ message, index });
      livePptMembers.add(index);
    } else if (message.role === "ai" && message.pptOutline) {
      group.items[group.items.length - 1].after = <p>{message.text}</p>;
      livePptMembers.add(index);
    } else if (message.role === "result") {
      group.resultIndex = index;
      livePptResults.set(index, message.runId!);
      pptOwner = undefined;
    }
  });
  // 只合并同一次 PPT 生成的阶段，避免把会话中其他轮次的真实过程也收进去。
  const pptGroups = new Map<number, Message[]>();
  let pendingPpt: number[] = [];
  messages.forEach((message, index) => {
    if (message.role === "user") pendingPpt = [];
    if (message.role === "process" && message.variant && !message.controlledProcess && !message.localDeletionProcess && !message.pptRun && !livePptMembers.has(index)) {
      pendingPpt.push(index);
    }
    if (message.role === "result" && pendingPpt.length) {
      const group = pendingPpt.map(i => messages[i]);
      pendingPpt.forEach((i, pos) => pptGroups.set(i, pos === 0 ? group : []));
      pendingPpt = [];
    }
  });
  // 已归属到后续执行过程的意图确认不再单独渲染成消息（引导文案与回答记录都在过程详情里）；
  // 若那一轮执行过程被移除（如发送失败），没有消息携带它，旧消息自动回退独立展示，回答记录不丢。
  const absorbedIntentIds = new Set(messages.flatMap(message => intentRoundsOf(message).map(round => round.group.id)));
  // 正在等待下一轮确认的执行过程：对应的确认消息引导文案与等待态收在过程里，不再单独渲染。
  const waitingIntentOwners = new Set(messages.flatMap(message => message.role === "process" && (message.waitingIntentId || message.cancelledIntentId) ? [message.waitingIntentId ?? message.cancelledIntentId!] : []));
  // 折叠消息不参与相邻间距判定：隐藏的回答、已并入过程 / 被过程接管的确认记录跳过，跟上一条可见消息取间距。
  const isCollapsedMessage = (message: Message): boolean => (message.hidden && !message.sendState) || Boolean(message.intentConfirmation?.pptRequirement)
    || Boolean(message.intentConfirmation && (waitingIntentOwners.has(message.intentConfirmation.id)
      || (message.intentConfirmation.status === "completed" && absorbedIntentIds.has(message.intentConfirmation.id))));
  // 执行过程里展示的意图确认记录：每轮「引导文案 + 用户已回答问题」按顺序排进过程（gap 12px）。
  const introTextOf = (intro: string | undefined): string => (intro || "").replace(/<[^>]*>/g, "").trim() || t("好的，我先确认几个细节。");
  const intentBlocksOf = (message: Message): ReactNode[] => {
    const rounds = intentRoundsOf(message);
    if (!rounds.length) return EMPTY_INTENT_BLOCKS;
    return rounds.flatMap((round, i) => [
    ...(round.precedingRounds?.length ? [<PriorIntentStages key={`intent-stages-${round.group.id}`} rounds={round.precedingRounds} />] : []),
    ...(round.group.pptRequirement || round.group.intro==="" ? [] : [<p key={`intent-intro-${i}`} className="whitespace-pre-wrap">{round.group.intro??introTextOf(round.intro)}</p>]),
    <IntentAnsweredQuestions key={`intent-answered-${i}`} group={round.group} variant="process" />,
    ]);
  };
  // 过程正在等待下一轮确认：沿用对应确认消息的引导文案与等待状态，收进过程一起展示。
  const intentOwners = new Map<string, Message>();
  for (const message of messages) {
    const id = message.intentConfirmation?.id;
    if (id !== undefined && !intentOwners.has(id)) intentOwners.set(id, message);
  }
  const waitingIntentOf = (message: Message): { intro: string; pending: boolean; cancelled?: boolean } | undefined => {
    const id = message.waitingIntentId ?? message.cancelledIntentId;
    if (!id) return undefined;
    const owner = intentOwners.get(id);
    return { intro: owner?.intentConfirmation?.intro??introTextOf(owner?.text), pending: owner?.intentConfirmation?.status === "pending", cancelled: Boolean(message.cancelledIntentId) };
  };
  // 间距：执行过程/任务完成 → 回答 = 12px（Figma _AIMessage 内部 gap，紧凑贴合）；其余消息之间 = 32px
  const timeline = buildMessageTimeline(messages, isCollapsedMessage, livePptResults);
  const spacingBefore = (i: number): string => timeline.spacing[i] === "process-answer"
    ? PROCESS_ANSWER_SPACING : timeline.spacing[i] === "separate" ? "mt-[var(--bc-space-32)]" : "";
  // 操作项常显、推荐问题都只看「最后一条消息」：
  // 用户一发新消息，旧回答立即降为 hover 显示、推荐问题也消失。
  const lastAiIndex = messages.length - 1;
  const answerDoneKey = getAnswerDoneKey(conversationId, messages);
  // 入场动画的「新消息」判定：比对上一次提交里已经出现过的消息 key。
  // 切会话是整表替换、挂载时已在的历史消息是整批揭示，先把它们记为「已出现」，
  // 不播入场；同一会话里新追加、并且第一次出现在页面上的那一条才播一次。
  // 空会话拿到 id（首条提问）不算切换，否则第一次发消息不播入场。
  const enterStateRef = useRef<{ conv: number | null; keys: Set<string> }>({
    conv: conversationId,
    // 挂载时就已存在的历史消息（带 instant 标记）先记为「已出现」：
    // 它们可能因为 revealed 落后而晚一帧才挂载，不能被当成新消息滑进来。
    keys: new Set(messages.flatMap((msg, i) => (msg.instant ? [enterKeyOf(conversationId, msg, i)] : []))),
  });
  const enterState = enterStateRef.current;
  // 从历史载入的会话整批消息都带 instant（handleSelectHistory 用 toInstantMessages 打的标）。
  // 空会话发第一条消息也会让 id 从 null 变成新值，但那条消息没有 instant 标记，
  // 靠这一点区分「打开历史会话」和「在新会话里发第一条消息」。
  const conversationSwitched = enterState.conv !== conversationId && !(enterState.conv === null && !bulkHistory);
  const canEnter = !conversationSwitched;
  // 本次提交里真正渲染出来的消息 key（渲染阶段收集，布局阶段并进已出现集合）
  const enteredKeys = new Set<string>();
  useLayoutEffect(() => {
    const keys = conversationSwitched ? new Set<string>() : new Set(enterState.keys);
    if (conversationSwitched) {
      // 历史消息可能还在逐条揭示（revealed 落后），这里把整批 key 先记为已出现，
      // 免得它们下一帧挂载时才被当成「新消息」滑进来。
      messages.forEach((msg, i) => { if (msg.instant) keys.add(enterKeyOf(conversationId, msg, i)); });
    }
    enteredKeys.forEach(key => keys.add(key));
    enterStateRef.current = { conv: conversationId, keys };
  });
  const pendingDeletionApproval = [...messages].reverse().find(message => message.approval?.status === "pending")?.approval;
  const pendingIntentMessage = [...messages].reverse().find(message => message.intentConfirmation?.status === "pending");
  const pendingIntentConfirmation = pendingIntentMessage?.intentConfirmation;
  const pendingIntentIntro = pendingIntentMessage
    ? (pendingIntentConfirmation?.intro??(pendingIntentMessage.plainText || (pendingIntentMessage.text || "").replace(/<[^>]*>/g, "").trim() || t("好的，我先确认几个细节。")))
    : "";
  // 记录已经允许挂出卡片的意图 id：新卡片就绪前不渲染，避免先挂出卡片再隐身闪一下。
  const prefersReducedMotion = useReducedMotion();
  const [readyIntentCardId, setReadyIntentCardId] = useState<string | null>(null);
  useEffect(() => {
    if (!pendingIntentConfirmation || pendingIntentConfirmation.pptRequirement) return;
    if (pendingIntentMessage?.instant || prefersReducedMotion || !pendingIntentIntro) { setReadyIntentCardId(pendingIntentConfirmation.id); return; }
    const delay = pendingIntentIntro.length * INTENT_TYPEWRITER_MS + INTENT_CARD_APPEAR_GAP_MS;
    const timer = window.setTimeout(() => setReadyIntentCardId(pendingIntentConfirmation.id), delay);
    return () => window.clearTimeout(timer);
  }, [pendingIntentConfirmation?.id, pendingIntentMessage?.instant, pendingIntentIntro, prefersReducedMotion]);
  const intentCardReady = Boolean(pendingIntentConfirmation
    && (readyIntentCardId === pendingIntentConfirmation.id || pendingIntentMessage?.instant || prefersReducedMotion));
  // 终态 / 核验说明只作为历史消息旁边的内联提示渲染（随消息流滚动），
  // 绝不占据底部输入区、不遮挡后续新消息；有它时输入框照常可用。
  // 允许继续聊天不等于允许重试原删除：只有 pending 才渲染审批按钮，其余状态一律不提供。
  const pendingConnectorRequest = [...messages].reverse().find(message => message.connectorRequest
    && message.connectorRequest.demo === isDemoMode && isConnectorWaiting(message.connectorRequest))?.connectorRequest;
  const pendingConnector = CONNECTORS.find(item => item.id === pendingConnectorRequest?.connectorId);
  const showComposer = showInput && !pendingDeletionApproval && !pendingIntentConfirmation && !pendingConnectorRequest;
  return (
    <div className="relative flex-1 min-h-0 bg-white flex flex-col">
      <ChatMessageStyles />
      {/* 时间轴定位层：relative 只包住对话滚动区（不含输入框），导航条 right-0 + top-1/2 贴右边缘垂直居中 */}
      <div className="relative min-h-0 flex-1">
        <div ref={scrollRef} data-chat-scroll data-conversation-id={conversationId ?? "draft"} onScroll={handleScroll} className="h-full min-h-0 overflow-y-auto [overflow-anchor:none]">
          <div className="conversation-gutter min-h-full pt-[var(--bc-space-16)]">
          <div className="conversation-content mx-auto w-full">
            {/* 底部留白 80px：输入框是滚动区外面的兄弟节点（结构上不重叠），
                但这 80px 还要避开悬浮在输入框上方的「回到底部」按钮（40px 高 + 距输入框 32px），
                免得最新一行字压在它下面。 */}
            <div ref={contentRef} className="conversation-messages flex flex-col pt-[var(--bc-space-16)] pb-[80px]"
              onClickCapture={event => {
                // 主动展开查看明细时保留阅读位置。滚回底部或发新消息时恢复跟随。
                if (!(event.target instanceof Element) || !event.target.closest('[data-process-phase] button[aria-expanded="false"]')) return;
                userPausedRef.current = true;
                followModeRef.current = "free";
                cancelSmoothTail();
                stopTailFollow();
              }}>
              {messages.map((msg, i) => {
                if (livePptMembers.has(i)) return <HiddenMessageReveal key={`${conversationId ?? "draft"}-${i}-ppt-merged`} index={i} advance={advance} />;
                const livePptResultRun = livePptResults.get(i);
                if (livePptResultRun !== undefined && !msg.instant && closedRun !== livePptResultRun) return null;
                if (msg.intentConfirmation) {
                  // 确认完成后（或被等待中的执行过程接管时）引导文案与回答记录都在 Agent 执行过程里，这里只推进揭示指针。
                  const intentId = msg.intentConfirmation.id;
                  if (msg.intentConfirmation.pptRequirement || waitingIntentOwners.has(intentId) || (msg.intentConfirmation.status === "completed" && absorbedIntentIds.has(intentId))) return (
                    <HiddenMessageReveal key={`${conversationId ?? "draft"}-${i}-intent-absorbed`} index={i} advance={advance} />
                  );
                  if (!msg.intentConfirmation.pptRequirement) return (
                    <IntentConfirmationMessage key={`${conversationId ?? "draft"}-${i}-intent-waiting`} msg={msg} index={i} className={spacingBefore(i)} advance={advance} instant={Boolean(msg.instant)} />
                  );
                }
                // 隐藏消息（意图确认的自动回答）：照常进入请求与历史，但不铺成用户气泡；
                // 发送失败时只显示状态，保住重试入口而不重复渲染回答气泡。
                if (msg.hidden && !msg.sendState) return (
                  <HiddenMessageReveal key={`${conversationId ?? "draft"}-${i}-hidden`} index={i} advance={advance} />
                );
                if ((msg.approval?.local || msg.approval?.demo) && msg.approval.status === "pending") return null;
                const approvalNotice = msg.approval ? approvalNoticeText(msg.approval) : undefined;
                // 带审批状态提示的消息即使还在逐条揭示也要渲染提示本身（审批消息是空的 AI 行），
                // 否则刷新核验期间用户看不到"正在核验"。其它未揭示消息照旧跳过。
                if (i > revealed && !approvalNotice) return null;
                // 流仍可写入正文。即使揭示指针已越过这里，也要等本轮收起完成。
                const prior = messages[i - 1];
                if (msg.role === "ai" && !msg.approval && prior?.role === "process" && prior.processDurationMs != null
                  && !prior.instant && !prior.stopped && prior.runId !== closedRun && !pptGroups.has(i - 1) && i === messages.length - 1) return null;
                // key 带上会话 id + 消息角色：切换会话、以及同一 index 上 process→ai 替换时都强制重挂。
                // 否则无工具轮里 process 被移除、ai 补到同一 index，React 会复用 process 的 ChatMessageRow
                // 实例（revealed 仍是 MAX_SAFE_INTEGER），正文就会整段蹦出来而不是逐字打字。
                const rowKey = `${conversationId ?? "draft"}-${i}-${msg.role}`;
                const displayMessage = reportProjection.messages[i] ?? msg;
                const reportPending = reportProjection.pendingRows.has(i);
                // 入场动画：这条消息第一次出现在页面上时播一次（300ms 上滑 32px + 渐显）。
                // 挂载后正文继续流式变长只是重渲染，不会重播；动画放在行内层，
                // 外层 data-message-index / data-round-start 的布局盒子不受 transform 影响，滚动定位照旧。
                const enterKey = enterKeyOf(conversationId, msg, i);
                const enter = canEnter && !enterState.keys.has(enterKey);
                enteredKeys.add(enterKey);
                const livePpt = livePptGroups.get(i);
                if (livePpt) return (
                  <div key={rowKey} data-message-index={i} className={`w-full ${spacingBefore(i)}`}>
                    <MessageEnter play={enter} onEntered={smoothFollowNewMessage}>
                      <PptRunProcess items={livePpt.items} finished={livePpt.resultIndex !== undefined}
                        waitingIntent={waitingIntentOf(msg)} intentBlocks={intentBlocksOf(msg)}
                        onProgress={onProcessProgress} onClosed={() => {
                          advance(livePpt.resultIndex !== undefined ? livePpt.resultIndex - 1 : i);
                          if (msg.runId != null) setClosedRun(msg.runId);
                        }} />
                    </MessageEnter>
                  </div>
                );
                const group = pptGroups.get(i);
                if (group) {
                  if (!group.length) return null;
                  const presets = group.map(m => m.preset ?? PROCESS_PRESETS[m.variant ?? "requirement"]);
                  const durationMs = group.every(m => hasMeasuredProcessDuration(m.processDurationMs))
                    ? group.reduce((total, m) => total + (m.processDurationMs ?? 0), 0) : undefined;
                  return <div key={rowKey} className={`w-full ${spacingBefore(i)}`}><MergedProcess presets={presets} durationMs={durationMs} intro={group.flatMap(intentBlocksOf)} /></div>;
                }
                const approval = msg.approval;
                return (
                  <div key={rowKey} data-message-index={i} data-round-start={msg.role === "user" ? i : undefined} className={`flex w-full flex-col ${spacingBefore(i)}`}>
                    <MessageEnter play={enter} onEntered={smoothFollowNewMessage}>
                      <ChatMessageRow key={msg.needsTypewriter ? `typing-${enterKey}` : "static"} msg={displayMessage} index={i} isLastAi={i === lastAiIndex} retryable={timeline.retryableIndex === i} instant={Boolean(msg.instant)} reportPending={reportPending} researchJob={reportProjection.researchRows?.get(i)} intentBlocks={msg.role === "process" ? intentBlocksOf(msg) : undefined} waitingIntent={msg.role === "process" ? waitingIntentOf(msg) : undefined} advance={advance} onProcessClosed={setClosedRun} onOpenPpt={onOpenPpt ? rowHandlers.onOpenPpt : undefined} onRegeneratePpt={onRegeneratePpt ? rowHandlers.onRegeneratePpt : undefined} onDownloadArtifact={rowHandlers.onDownloadArtifact} onQuoteArtifact={showInput && usageNotice === null && onQuoteArtifact ? rowHandlers.onQuoteArtifact : undefined} onDeleteArtifact={onDeleteArtifact ? rowHandlers.onDeleteArtifact : undefined} onOpenAutomation={onOpenAutomation ? rowHandlers.onOpenAutomation : undefined} onAutomationOperate={onAutomationOperate ? rowHandlers.onAutomationOperate : undefined} onOpenWorkbench={onOpenWorkbench ? rowHandlers.onOpenWorkbench : undefined} onRenameWorkbenchCard={onRenameWorkbenchCard ? rowHandlers.onRenameWorkbenchCard : undefined} onDeleteWorkbenchCard={onDeleteWorkbenchCard ? rowHandlers.onDeleteWorkbenchCard : undefined} onFollowUp={rowHandlers.onFollowUp} onQuote={onQuote ? rowHandlers.onQuote : undefined} quoteScope={showInput && usageNotice === null ? quoteScope : undefined} onEditMessage={rowHandlers.onEditMessage} onDeleteMessage={rowHandlers.onDeleteMessage} onRetryMessage={rowHandlers.onRetryMessage} onProcessProgress={rowHandlers.onProcessProgress} onConfirmedWorkbenchToolVisible={msg.runId!==undefined&&msg.runId===pendingConfirmedWorkbenchRun ? onConfirmedWorkbenchToolVisible : undefined} onWorkbenchResultVisible={msg.runId===confirmedCardRun ? setVisibleWorkbenchResult : undefined} recommendationKey={i === lastAiIndex ? answerDoneKey : null} onRecommendationsShown={rowHandlers.onRecommendationsShown} />
                    </MessageEnter>
                    {approval && approvalNotice ? (
                      <div
                        role="status"
                        aria-live="polite"
                        data-testid="approval-verification-status"
                        data-approval-id={approval.approvalId}
                        data-approval-status={approval.status}
                        className="mt-[var(--bc-space-8)] flex w-full max-w-[768px] flex-wrap items-center gap-x-[var(--bc-space-12)] gap-y-[var(--bc-space-8)] rounded-[var(--bc-radius-16)] border border-[var(--bc-line-gray-default)] bg-white p-[var(--bc-space-16)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)]"
                      >
                        <span>{approvalNotice}</span>
                        {["verify_failed", "in_progress", "unknown", "unavailable"].includes(approval.status) && onRetryApprovalVerification && (
                          <button
                            type="button"
                            onClick={() => onRetryApprovalVerification(conversationId ?? -1, approval.approvalId)}
                            className="rounded-[var(--bc-radius-4)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-12)] py-[5px] text-[length:var(--bc-font-size-default-s2)] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)]"
                          >
                            重新查询
                          </button>
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}
              {/* 侧栏打开即在对话下方挂工作台卡片：不等定稿、不等正文打完；
                  定稿后消息里带真实 workbench 卡片，这里自动撤掉，避免重复。 */}
              {liveWorkbenchCard && (confirmedCardRun===undefined ? !messages.some(m=>m.workbench) : visibleWorkbenchResult!==confirmedCardRun) && (
                <div ref={confirmedCardRun===undefined ? undefined : confirmedCardRef} className={`w-full ${messages[messages.length - 1]?.role === "process" || messages[messages.length - 1]?.role === "ai" ? "mt-[var(--bc-space-12)]" : "mt-[var(--bc-space-32)]"}`}>
                  <WorkbenchCard
                    workbench={liveWorkbenchCard.generating
                      ? { ...liveWorkbenchCard, date: t("生成中") }
                      : liveWorkbenchCard}
                    onOpen={() => {if(confirmedCardRun===undefined)onOpenWorkbench?.(liveWorkbenchCard);}}
                    instant
                    pending
                  />
                </div>
              )}
              {/* 本轮生成中补的空白：让这一轮能被顶到视口顶部；run.end 后撤掉，避免回答下方留一屏空白 */}
              <div ref={spacerRef} data-spacer aria-hidden style={{ height: spacerHeight }} />
            </div>
          </div>
        </div>
      </div>
        {/* 对话时间轴导航条：固定悬浮在对话流右侧，垂直居中；显示条件与滚动联动都在组件内部处理 */}
        <ChatTimelineNavigator scrollRef={scrollRef} rounds={timelineRounds} onJump={jumpToTimelineRound} />
      </div>
      {pendingDeletionApproval ? (
        <div className="conversation-gutter absolute bottom-[22px] left-1/2 z-20 w-full -translate-x-1/2">
          <div className="conversation-content mx-auto w-full">
            {pendingDeletionApproval.targetName?.trim() ? (
              <DeletionApprovalCard
                targetName={pendingDeletionApproval.targetName}
                targetKind={pendingDeletionApproval.local === "project-file" ? "file" : pendingDeletionApproval.local ?? "content"}
                description={pendingDeletionApproval.demo
                  ? "这是演示示例，批准或拒绝都不会删除文件。"
                  : pendingDeletionApproval.local === "project-file"
                  ? `将从项目「${pendingDeletionApproval.targetProjectName}」的来源移除此文件。`
                  : pendingDeletionApproval.local === "conversation"
                  ? "仅会删除当前浏览器中的这个会话，删除后不可恢复；你也可以拒绝"
                  : undefined}
                allowConversationScope={!pendingDeletionApproval.local}
                disabled={Boolean(pendingDeletionApproval.submitting)}
                onApprove={scope => onResolveDeletionApproval?.(pendingDeletionApproval, "approve", scope)}
                onReject={() => onResolveDeletionApproval?.(pendingDeletionApproval, "reject", "once")}
              />
            ) : (
              <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-[var(--bc-space-16)] text-sm text-amber-950">
                无法安全识别待删除目标，操作已阻止。请重新描述目标后再试。
              </div>
            )}
          </div>
        </div>
      ) : pendingConnectorRequest && pendingConnector && conversationId !== null ? (
        <div className="conversation-gutter shrink-0">
          <div className="conversation-content mx-auto w-full">
            <ConnectorRequestCard key={pendingConnectorRequest.id} connector={pendingConnector} request={pendingConnectorRequest}
              onConnect={() => onConnectorDecision(conversationId, pendingConnectorRequest.id, "connect")}
              onCancel={() => onConnectorDecision(conversationId, pendingConnectorRequest.id, "cancel")} />
          </div>
        </div>
      ) : pendingIntentConfirmation && !pendingIntentConfirmation.pptRequirement && conversationId !== null ? (
        <div className="conversation-gutter shrink-0">
          <div className="conversation-content mx-auto w-full">
            {intentCardReady && (
              <IntentConfirmationCard
                key={pendingIntentConfirmation.id}
                group={pendingIntentConfirmation}
                onChange={group => onChangeIntentConfirmation(conversationId, group)}
                onSubmit={group => onSubmitIntentConfirmation(conversationId, group)}
                onCancel={() => onChangeIntentConfirmation(conversationId, { ...pendingIntentConfirmation, status: "cancelled" })}
              />
            )}
          </div>
        </div>
      ) : (
      <div aria-hidden={!showComposer} className={`conversation-gutter shrink-0 transition-opacity duration-200 ${showComposer ? "opacity-100" : "opacity-0 pointer-events-none"}`}>
        <div className="conversation-content relative mx-auto w-full">
            {/* 回到底部按钮（Figma 122:1719）：输入框上方 32px 居中；出现动画 缩放 0.8→1、透明度 0→1 */}
            <button
              type="button"
              aria-label={t("回到底部")}
              title={t("回到底部")}
              onClick={scrollToBottom}
              className={`group/scroll-bottom absolute bottom-[calc(100%+32px)] left-1/2 z-10 flex size-[40px] -translate-x-1/2 items-center justify-center rounded-[var(--bc-radius-full)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] shadow-[0_0_12px_rgba(0,0,0,0.08)] transition-[opacity,translate,scale,box-shadow] duration-200 hover:shadow-[0_0_24px_rgba(0,0,0,0.16)] ${showBackToBottom ? "translate-y-0 scale-100 opacity-100" : "pointer-events-none translate-y-[32px] scale-0 opacity-0"}`}
            >
              {showBackToBottom && agentRunning && (
                <span aria-hidden className="group-hover/scroll-bottom:hidden group-focus-visible/scroll-bottom:hidden">
                  <DotmCircular2 className="text-[color:var(--bc-content-primary)]" size={16} dotSize={2.4} speed={1.8} opacityBase={0.12} opacityMid={0.42} opacityPeak={1} />
                </span>
              )}
              <img src="/assets/back-to-bottom.svg" alt="" className={`size-[20px] ${showBackToBottom && agentRunning ? "hidden group-hover/scroll-bottom:block group-focus-visible/scroll-bottom:block" : ""}`} />
            </button>
            {usageNotice !== null ? <UsageNoticeBanner /> : (
            <ChatInput
              value={input}
              tokens={inputTokens}
              hasProject={hasProject}
              projectId={projectId}
              draftId={conversationId}
              projectFiles={projectFiles}
              onChange={onInputChange}
              onSend={onSend}
              answerQuotes={answerQuotes}
              onRemoveAnswerQuote={onRemoveAnswerQuote}
              attachments={attachments}
              onAddFiles={onAddFiles}
              onRemoveAttachment={onRemoveAttachment}
              pptGeneration={pptGeneration}
              onPptGenerationChange={onPptGenerationChange}
              pptPages={pptPages}
              onPptPagesChange={onPptPagesChange}
              workbenchMode={workbenchMode}
              onWorkbenchModeChange={onWorkbenchModeChange}
              agentRunning={agentRunning}
              onStop={onStop}
              onOpenConnectors={onOpenConnectors}
              onManageExtensions={onManageExtensions}
              shadowed
              showModeTools={false}
            />
            )}
        </div>
      </div>
      )}
      {showInput && usageNotice === null && <AnswerSelectionMenu key={quoteScope} scope={quoteScope} onQuote={onAddAnswerQuote} />}
      <div className="shrink-0 flex items-center justify-center p-[var(--bc-space-4)]">
        <span className="text-[10px] text-[color:var(--bc-content-quaternary)]">{t("内容由AI生成，请注意核实")}</span>
      </div>
    </div>
  );
}

export { ChatView, ChatMessageRow, ChatMessageStyles };

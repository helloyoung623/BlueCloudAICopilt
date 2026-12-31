import { SystemIcon } from "../components/ui/system-icon";
import { AnswerQuoteTray } from "./AnswerQuoteTray";
import type { AnswerQuote } from "./answer-quotes.mjs";
import { readClipboardTokens, tokenClipboardHtml } from "./token-clipboard";
import type { ChatInputSend } from "./types";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { getInputFocusGeneration, subscribeInputFocus } from "./input-focus";
import { consumeInputPrefill } from "./input-prefill";
import { AddContentMenu } from "../components/add-content-menu";
import { AttachmentPicker } from "../components/attachment-picker";
import type { AttachmentSource } from "../components/attachment-picker";
import { AttachmentTray } from "../components/attachment-tray";
import type { ChatAttachment } from "../components/attachment-tray";
import { Popover, PopoverAnchor } from "../components/ui/popover";
import type { ProjectFiles } from "../components/project-files";
import { PptGenerationToggle, WorkbenchToggle } from "../ppt/panels";
import type { PptPageCount } from "../ppt/types";
import { useLocale } from "../i18n";
import { ExtensionsPalette } from "../components/extensions-palette";
import type { ExtensionsTab } from "../extensions/tabs";
import {
  deleteTokenRange,
  insertToken as insertInputToken,
  needsTokenLeadingGap,
  reconcileTokens,
  replaceTokenRange,
  removeToken as removeInputToken,
  slashTrigger,
  stepTokenCaret,
  tokenEndOffset,
  tokenHoverBackground,
  tokenParts,
  type InputToken,
  type InputTokenStyle,
} from "./input-tokens";
import type { DraftEditHint } from "./draft-edit";
import { useDictation, nativeDictation } from "./dictation";
import { DictationButton, DictationWave } from "./DictationControls";
import { toast } from "../toast";

// 内联 token 的 id 必须全局唯一：切任务会重挂载输入框，组件内的计数器会归零，
// 新加的 token 会和草稿里存着的旧 token 撞同一个 id —— 删除其中一个会连带删掉另一个。
// 计数器放在模块作用域：所有输入框实例共用，重挂载也不会回到起点。
let inputTokenSeq = 0;
const nextInputTokenId = () => `input-token-${++inputTokenSeq}`;

function CloseFillIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden className={className}>
      <path
        d="M12 22C6.477 22 2 17.523 2 12C2 6.477 6.477 2 12 2C17.523 2 22 6.477 22 12C22 17.523 17.523 22 12 22ZM12 10.586L9.172 7.757L7.757 9.172L10.586 12L7.757 14.828L9.172 16.243L12 13.414L14.828 16.243L16.243 14.828L13.414 12L16.243 9.172L14.828 7.757L12 10.586Z"
        fill="currentColor"
      />
    </svg>
  );
}

// 取文本节点某偏移处（光标位置）的矩形；collapsed range 在行尾/空行时可能返回 0 尺寸，退化为量相邻字符
function collapsedRangeRect(node: Text, offset: number): DOMRect | null {
  const length = node.data.length;
  const pos = Math.max(0, Math.min(length, offset));
  const range = document.createRange();
  range.setStart(node, pos);
  range.collapse(true);
  let rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    if (length === 0) return null;
    const index = pos >= length ? length - 1 : pos;
    range.setStart(node, index);
    range.setEnd(node, index + 1);
    const charRect = range.getBoundingClientRect();
    rect = new DOMRect(
      pos >= length ? charRect.right : charRect.left,
      charRect.top,
      0,
      charRect.height,
    );
  }
  return rect;
}

// 把 textarea 的光标偏移映射到镜像层 DOM 上量出真实坐标（token 图标会比文字更宽）
function measureCaretRect(root: HTMLElement | null, offset: number): DOMRect | null {
  if (!root) return null;
  const elements = Array.from(
    root.querySelectorAll<HTMLElement>("[data-part-start], [data-token-start]"),
  );
  for (const el of elements) {
    if (el.hasAttribute("data-token-start")) {
      const start = Number(el.dataset.tokenStart);
      const end = Number(el.dataset.tokenEnd);
      const nameNode = el.querySelector<HTMLElement>("[data-token-name]")?.firstChild;
      if (offset === start) return el.getBoundingClientRect();
      if (offset === end) {
        if (nameNode?.nodeType === Node.TEXT_NODE) {
          const rect = collapsedRangeRect(nameNode as Text, end - start);
          if (rect) return rect;
        }
        return el.getBoundingClientRect();
      }
      if (offset > start && offset < end) {
        if (nameNode?.nodeType === Node.TEXT_NODE) {
          const rect = collapsedRangeRect(nameNode as Text, offset - start);
          if (rect) return rect;
        }
        return el.getBoundingClientRect();
      }
    } else {
      const start = Number(el.dataset.partStart);
      const end = Number(el.dataset.partEnd);
      if (offset >= start && offset <= end && el.firstChild?.nodeType === Node.TEXT_NODE) {
        const rect = collapsedRangeRect(el.firstChild as Text, offset - start);
        if (rect) return rect;
      }
    }
  }
  const mirror = root.querySelector<HTMLElement>("[data-input-mirror]");
  if (!mirror) return null;
  const rect = mirror.getBoundingClientRect();
  return new DOMRect(offset <= 0 ? rect.left : rect.right, rect.top, 0, 22);
}

// 选区沿镜像层逐行绘制，避免 textarea 的纯文本换行位置与图标混排不一致。
function measureSelection(mirror: HTMLElement, start: number, end: number) {
  const origin = mirror.getBoundingClientRect();
  const boxes: { left: number; top: number; width: number; height: number }[] = [];
  const range = document.createRange();
  for (const el of mirror.querySelectorAll<HTMLElement>("[data-part-start], [data-token-start]")) {
    const from = Number(el.dataset.partStart ?? el.dataset.tokenStart);
    const to = Number(el.dataset.partEnd ?? el.dataset.tokenEnd);
    if (to <= start || from >= end) continue;
    const name = el.querySelector("[data-token-name]");
    const node = (name ?? el).firstChild;
    if (!node) continue;
    range.setStart(node, Math.max(0, start - from));
    range.setEnd(node, Math.min(end, to) - from);
    for (const rect of range.getClientRects()) {
      const left = (name && start <= from ? el.getBoundingClientRect().left : rect.left) - origin.left;
      const right = rect.right - origin.left;
      const top = rect.top - origin.top;
      const previous = boxes[boxes.length - 1];
      // 行内 4px 间距不属于文字 Range，同一行合并绘制，折行后另起一块。
      if (previous && Math.abs(previous.top - top) < 1) {
        const endX = Math.max(previous.left + previous.width, right);
        previous.left = Math.min(previous.left, left);
        previous.width = endX - previous.left;
      } else {
        boxes.push({ left, top, width: right - left, height: rect.height });
      }
    }
  }
  return boxes;
}

// 鼠标点击时按镜像层的排版换算文本偏移（textarea 自身的排版不含 token 图标宽度）
function offsetFromPoint(
  root: HTMLElement | null,
  clientX: number,
  clientY: number,
  value: string,
): number | null {
  if (!root) return null;
  const mirror = root.querySelector<HTMLElement>("[data-input-mirror]");
  if (!mirror) return null;
  const valueLength = value.length;
  if (valueLength === 0) return 0;
  const mirrorRect = mirror.getBoundingClientRect();
  if (clientY < mirrorRect.top) return 0;
  if (clientY > mirrorRect.bottom) return valueLength;

  const previousPointerEvents = mirror.style.pointerEvents;
  mirror.style.pointerEvents = "auto";
  let range: Range | null = null;
  try {
    const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
    if (doc.caretRangeFromPoint) range = doc.caretRangeFromPoint(clientX, clientY);
    if (!range && document.caretPositionFromPoint) {
      const position = document.caretPositionFromPoint(clientX, clientY);
      if (position) {
        range = document.createRange();
        range.setStart(position.offsetNode, position.offset);
      }
    }
  } finally {
    mirror.style.pointerEvents = previousPointerEvents;
  }
  if (!range) return null;

  const container = range.startContainer;
  if (container.nodeType === Node.TEXT_NODE) {
    const text = container as Text;
    const tokenName = text.parentElement?.closest<HTMLElement>("[data-token-name]");
    if (tokenName) {
      const tokenEl = tokenName.closest<HTMLElement>("[data-token-start]");
      if (!tokenEl) return null;
      // 光标不能切入标签名称内部：点为左半区吸附到标签左侧，右半区吸附到标签右侧（含自动空格）
      const nameRect = tokenName.getBoundingClientRect();
      if (clientX < nameRect.left + nameRect.width / 2) return Number(tokenEl.dataset.tokenStart);
      return tokenEndOffset(value, { end: Number(tokenEl.dataset.tokenEnd) });
    }
    const part = text.parentElement?.closest<HTMLElement>("[data-part-start]");
    if (part) {
      const partLength = part.textContent?.length ?? 0;
      return Number(part.dataset.partStart) + Math.min(partLength, range.startOffset);
    }
  }
  // 鼠标拖过图标或行内间距时，按相邻标签的起点定位。
  const element = container instanceof Element ? container : container.parentElement;
  const token = element?.closest<HTMLElement>("[data-token-start]");
  if (token) return Number(token.dataset.tokenStart);
  if (element?.hasAttribute("data-token-gap")) return Number(element.getAttribute("data-token-gap"));
  if (container === mirror) {
    const child = mirror.childNodes[range.startOffset];
    if (child instanceof HTMLElement) {
      if (child.dataset.tokenGap != null) return Number(child.dataset.tokenGap);
      if (child.dataset.tokenStart != null) return Number(child.dataset.tokenStart);
      if (child.dataset.partStart != null) return Number(child.dataset.partStart);
    }
    if (range.startOffset >= mirror.childNodes.length) return valueLength;
    return 0;
  }
  return clientY > mirrorRect.top + 11 ? valueLength : 0;
}

function SendButton({ canSend, agentRunning = false, onSend, onStop }: {
  canSend: boolean;
  agentRunning?: boolean;
  onSend: () => void;
  onStop?: () => void;
}) {
  const { t } = useLocale();
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (agentRunning) setLoading(false);
  }, [agentRunning]);

  const handleClick = () => {
    if (agentRunning) {
      onStop?.();
      return;
    }
    if (!canSend || loading) return;
    setLoading(true);
    onSend();
    window.setTimeout(() => setLoading(false), 560);
  };

  return (
    <button
      type="button"
      aria-label={t(agentRunning ? "暂停生成" : "发送消息")}
      aria-disabled={!agentRunning && !canSend}
      disabled={!agentRunning && !canSend}
      onClick={handleClick}
      className={`group ml-auto shrink-0 rounded-[var(--bc-radius-full)] border-0 bg-transparent p-[var(--bc-space-none)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--bc-line-color-default)] focus-visible:ring-offset-2 ${agentRunning || canSend ? "cursor-pointer" : "cursor-default"}`}
    >
      {agentRunning ? (
        <div className="flex size-[30px] items-center justify-center rounded-[var(--bc-radius-full)] bg-[var(--bc-bg-color-low-default)] group-hover:bg-[var(--bc-bg-color-low-hover)] group-active:bg-[var(--bc-bg-color-low-pressed)]">
          <span className="block size-[12px] rounded-[var(--bc-radius-2)] bg-[#1e63f5]" />
        </div>
      ) : loading ? (
        <div className="flex size-[30px] items-center justify-center rounded-[var(--bc-radius-full)] bg-[var(--bc-bg-gray-disabled)]" aria-hidden>
          <SystemIcon src="/assets/send-loading.svg" alt="" className="size-[16px] animate-spin" />
        </div>
      ) : (
        <div className={`flex size-[30px] items-center justify-center overflow-hidden rounded-[var(--bc-radius-full)] ${canSend ? "bg-[var(--bc-bg-color-full-default)] group-hover:bg-[var(--bc-bg-color-full-hover)] group-active:bg-[var(--bc-bg-color-full-pressed)]" : "bg-[var(--bc-bg-gray-disabled)]"}`}>
          <img src={canSend ? "/assets/051ee.svg" : "/assets/9b290.svg"} alt="" className="size-[16px]" />
        </div>
      )}
    </button>
  );
}

function ChatInput({ value, onChange, tokens, onSend, answerQuotes = [], onRemoveAnswerQuote, attachments, onAddFiles, onRemoveAttachment, hasProject = false, projectId, draftId, projectFiles, pptGeneration, onPptGenerationChange, pptPages, onPptPagesChange, workbenchMode = false, onWorkbenchModeChange, agentRunning = false, onStop, onOpenConnectors, onManageExtensions, shadowed = false, showModeTools = true, showSlashHint = true, placeholder = "描述任务" }: {
  value: string;
  /**
   * 文字与内联 token 一起回调：两者必须同时更新，token 区间才不会错位。
   * hint 带上这次编辑的线索（编辑后的光标 + 编辑前的选区）：
   * 上层要靠它分清「用户新写的字」和「已经发出去的那一段」。
   */
  onChange: (v: string, tokens: InputToken[], hint?: DraftEditHint) => void;
  /** 内联 token（技能 / 专家 / 连接器）：由上层随草稿一起保存，切任务再回来还是彩色标记。 */
  tokens: InputToken[];
  onSend: ChatInputSend;
  answerQuotes?: AnswerQuote[];
  onRemoveAnswerQuote?: (id: string) => void;
  attachments: ChatAttachment[];
  onAddFiles: (files: File[]) => void;
  onRemoveAttachment: (id: string) => void;
  hasProject?: boolean;
  projectId?: number;
  draftId?: number | null;
  projectFiles?: ProjectFiles;
  pptGeneration: boolean;
  onPptGenerationChange: (selected: boolean) => void;
  pptPages: PptPageCount;
  onPptPagesChange: (pages: PptPageCount) => void;
  workbenchMode?: boolean;
  onWorkbenchModeChange?: (selected: boolean) => void;
  agentRunning?: boolean;
  onStop?: () => void;
  onOpenConnectors?: () => void;
  onManageExtensions?: (tab: ExtensionsTab) => void;
  /** 输入框本体自带阴影（首页由外层容器统一投影，对话页单独开启） */
  shadowed?: boolean;
  /** 对话页（发送消息后）隐藏 PPT 生成 / 构建工作台按钮 */
  showModeTools?: boolean;
  /** 是否显示带斜杠图标的富文本 placeholder；项目页等自定义场景传 false */
  showSlashHint?: boolean;
  placeholder?: string;
}) {
  const { t, locale } = useLocale();
  const slashPrefix = t("描述任务；");
  // 中文全角标点（；）字身右侧自带留白，图标左侧不再叠加 4px；英文半角分号保留 4px
  const slashIconTightLeft = /[，。；：、！？]$/.test(slashPrefix.trimEnd());
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);
  // 新建任务（handleNewChat）发出聚焦请求时，让当前显示的输入框获得焦点
  const focusGeneration = useSyncExternalStore(subscribeInputFocus, getInputFocusGeneration, getInputFocusGeneration);
  useEffect(() => {
    if (focusGeneration > 0) textareaRef.current?.focus();
  }, [focusGeneration]);
  const [attachmentSource, setAttachmentSource] = useState<AttachmentSource | null>(null);
  // 「拓展 plan」大面板：菜单三个入口与输入框的 / 共用。source 区分两种唤起方式——
  // slash 随输入框内容变化（/ 开头才显示，后面文字作为过滤词）；menu 打开后固定，直到手动关闭。
  const [palette, setPalette] = useState<{
    tab: ExtensionsTab;
    query: string;
    source: "slash" | "menu";
    /** source === "slash" 时被替换的 /查询词 区间 */
    slashStart?: number;
    slashEnd?: number;
  } | null>(null);
  const paletteWrapRef = useRef<HTMLDivElement>(null);
  const [paletteVisible, setPaletteVisible] = useState(false);
  // 输入框内联 token：value 仍是纯文本，tokens 记住每个名称在文本中的区间。
  // token 由上层（App）跟草稿一起保管：切到别的任务再回来，标记还是彩色的。
  const lastValueRef = useRef(value);
  const pendingCaretRef = useRef<number | null>(null);
  const dictationBaseline = useRef<{ value: string; tokens: InputToken[] } | null>(null);
  const dictation = useDictation({
    draftId, lang: locale === "en" ? "en-US" : "zh-CN",
    onText(text) {
      const base = dictationBaseline.current;
      if (!base) return;
      const separator = base.value && text && !/\s$/.test(base.value) ? " " : "";
      const next = base.value + separator + text;
      lastValueRef.current = next;
      pendingCaretRef.current = next.length;
      onChange(next, base.tokens);
    },
    onCancel() {
      const base = dictationBaseline.current;
      if (!base) return;
      lastValueRef.current = base.value;
      pendingCaretRef.current = base.value.length;
      onChange(base.value, base.tokens);
      dictationBaseline.current = null;
    },
    onError(code) {
      const message = ["not-allowed", "service-not-allowed", "permission-denied"].includes(code)
        ? nativeDictation() ? "请在系统设置中开启麦克风及语音识别权限" : "请在浏览器网站设置中开启麦克风权限"
        : code === "dictation-disabled" ? "请在系统设置 → 键盘中开启听写" : code === "audio-capture" ? "未检测到可用麦克风" : code === "network" ? "浏览器语音识别服务连接失败，请重试" : code === "no-speech" ? "未识别到语音，请重试" : code === "unavailable" ? "当前设备暂不支持听写" : "听写失败，请重试";
      toast.error(t(message));
    },
  });
  const beginDictation = () => {
    dictationBaseline.current = { value, tokens };
    setPalette(null);
    setAttachmentSource(null);
    setArmedTokenId(null);
    textareaRef.current?.blur();
    dictation.start();
  };

  useLayoutEffect(() => {
    if (!dictation.active) return;
    const editor = editorRef.current;
    if (editor) editor.scrollTop = editor.scrollHeight;
  }, [dictation.active, value]);

  const mountedRef = useRef(false);
  // 预填（技能 / 专家页点「创建」→ 首页输入框）：把文本里的助手名称渲染成内联 token，光标停在末尾
  const prefillAppliedRef = useRef(false);
  useLayoutEffect(() => {
    if (prefillAppliedRef.current) return;
    prefillAppliedRef.current = true;
    const prefill = consumeInputPrefill(value);
    if (!prefill) return;
    const { token } = prefill;
    if (token.start < 0 || token.end > value.length || value.slice(token.start, token.end) !== token.name) return;
    onChange(value, [{ ...token, id: nextInputTokenId() }]);
    pendingCaretRef.current = value.length;
  }, [value]);
  const [armedTokenId, setArmedTokenId] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  // IME 组合输入期间原生 textarea 会画高亮底/下划线（透明文字压不住），暂时隐藏原生层、只由镜像层显示
  const [composing, setComposing] = useState(false);
  const [selectionTick, setSelectionTick] = useState(0);
  const [selectionBoxes, setSelectionBoxes] = useState<ReturnType<typeof measureSelection>>([]);
  const dragAnchor = useRef<number | null>(null);
  const [caret, setCaret] = useState<{ left: number; top: number } | null>(null);
  const [maxInputHeight, setMaxInputHeight] = useState(228);
  // 输入框最大高度跟随窗口高度收缩：矮窗口（如约 400px 高的预览面板）里，
  // 固定 328px 会把底部工具栏和发送按钮顶到窗口外
  const [cardMaxHeight, setCardMaxHeight] = useState(() => Math.min(328, Math.max(200, window.innerHeight - 220)));
  const hasText = value.trim().length > 0;
  // 必须输入文字才可发送；仅有附件（无文字）时禁用发送按钮
  const canSend = hasText && attachments.every(attachment => attachment.status === "ready");
  const dictationStart = dictation.active ? dictationBaseline.current?.value.length ?? value.length : value.length;
  const parts = tokenParts(value, tokens).flatMap(part => part.type === "text" && part.start < dictationStart && part.end > dictationStart
    ? [{ ...part, end: dictationStart, text: part.text.slice(0, dictationStart - part.start) },
       { ...part, start: dictationStart, text: part.text.slice(dictationStart - part.start) }]
    : [part]);

  useEffect(() => {
    if (!hasProject && attachmentSource === "项目资料") setAttachmentSource(null);
  }, [hasProject, attachmentSource]);

  // 点击大面板与输入框之外的地方收起面板
  useEffect(() => {
    if (!palette) return;
    const closeOnOutside = (event: MouseEvent) => {
      const target = event.target as Element;
      if (target?.closest?.("[data-palette-connector-dialog]")) return;
      const inside = paletteWrapRef.current?.contains(target);
      if (!inside || (palette.source === "menu" && !target?.closest?.("[data-extension-palette-shell], [data-add-content-trigger]"))) setPalette(null);
    };
    document.addEventListener("mousedown", closeOnOutside);
    return () => document.removeEventListener("mousedown", closeOnOutside);
  }, [palette]);

  useEffect(() => {
    // 输入区始终贴在会话/首页底部，卡片下边界位置稳定：以它向上量出可用高度，
    // 卡片再高也不会把底部工具栏顶出窗口（矮至 400px 的预览面板同样成立）
    const syncCardMax = () => {
      const card = cardRef.current;
      const bottom = card ? card.getBoundingClientRect().bottom : window.innerHeight - 22;
      setCardMaxHeight(Math.max(200, Math.min(328, bottom - 96)));
    };
    syncCardMax();
    window.addEventListener("resize", syncCardMax);
    return () => window.removeEventListener("resize", syncCardMax);
  }, []);

  // 外部回填 value（切任务恢复草稿、发送后清空）：token 由上层一起带过来，这里只管光标。
  // 恢复出来的草稿，光标要停在文字末尾，用户接着就能继续写；
  // 自己敲的字不走这里（updateValue 已经把 lastValueRef 更新过了）。
  useLayoutEffect(() => {
    const external = value !== lastValueRef.current;
    const firstRun = !mountedRef.current;
    lastValueRef.current = value;
    mountedRef.current = true;
    if ((external || firstRun) && value) pendingCaretRef.current = value.length;
  }, [value]);

  // 可用高度：用实际布局量出输入框上方已占用的高度（附件行），再减去下方
  // 「36 占位 + 12 内容下内边距 + 工具栏 + 2 边框」，避免固定数值在附件多/矮窗口时失准
  useLayoutEffect(() => {
    const editor = editorRef.current;
    const card = cardRef.current;
    const topOffset = editor && card ? editor.getBoundingClientRect().top - card.getBoundingClientRect().top : 12;
    const reserved = 36 + 12 + (toolbarRef.current?.offsetHeight ?? 38) + 2;
    const next = Math.max(22, Math.min(228, cardMaxHeight - topOffset - reserved));
    setMaxInputHeight(prev => (Math.abs(prev - next) > 0.5 ? next : prev));
  }, [value, tokens, attachments.length, cardMaxHeight]);

  // 选区：用户「选中一段再替换」时，textarea 的选区在输入之后就被折叠了，
  // 事件里只剩光标 —— 光标推不出「替换了哪一段」。
  // 这里把选区单独记下来，下一次输入事件才知道被替换的是哪一段。
  const selectionRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const rememberSelection = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    selectionRef.current = { start: textarea.selectionStart ?? 0, end: textarea.selectionEnd ?? 0 };
  }, []);
  // 选区变化本身没有可靠的同步事件：select / selectionchange 都是异步派发的，
  // 这里把能拿到的地方都记一遍，保证下一次输入事件能拿到替换前的选区。
  useEffect(() => {
    const onSelectionChange = () => {
      const textarea = textareaRef.current;
      if (!textarea || document.activeElement !== textarea) return;
      rememberSelection();
    };
    document.addEventListener("selectionchange", onSelectionChange);
    const textarea = textareaRef.current;
    // 输入发生前记一次：此刻选区还没被折叠，就是被替换的那一段
    textarea?.addEventListener("beforeinput", rememberSelection);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      textarea?.removeEventListener("beforeinput", rememberSelection);
    };
  }, [rememberSelection]);

  const updateValue = (nextValue: string, nextTokens?: InputToken[], hint?: DraftEditHint) => {
    if (dictation.active) dictation.commit();
    const previous = lastValueRef.current;
    lastValueRef.current = nextValue;
    onChange(nextValue, nextTokens ?? reconcileTokens(previous, nextValue, tokens), hint);
  };

  // 输入 / 唤起大面板：不限于开头，光标前任意位置出现 /查询词 都触发；改掉 / 或空白隔断则关闭面板。
  const handleValueChange = (next: string, caret: number, inputType: string) => {
    // inputType 是浏览器真实输入才有的：脚本派发的 input 事件没有它，
    // 那种事件里的光标推不出编辑位置（选中替换和追加算出来一样）。
    updateValue(next, undefined, {
      caret,
      selection: selectionRef.current,
      trusted: Boolean(inputType),
    });
    setArmedTokenId(null);
    const trigger = slashTrigger(next, caret);
    if (trigger) {
      setPalette(prev => ({
        tab: prev?.source === "slash" ? prev.tab : "skills",
        query: trigger.query,
        source: "slash",
        slashStart: trigger.start,
        slashEnd: trigger.end,
      }));
    } else {
      setPalette(prev => (prev?.source === "slash" ? null : prev));
    }
  };

  // 光标移动时同步 / 面板：离开 /查询词 或查询词变化就更新/关闭（不因普通移动重新唤起）
  const syncSlashPalette = (currentValue: string, caret: number) => {
    setPalette(prev => {
      if (prev?.source !== "slash") return prev;
      const trigger = slashTrigger(currentValue, caret);
      if (!trigger) return null;
      if (
        trigger.start === prev.slashStart &&
        trigger.end === prev.slashEnd &&
        trigger.query === prev.query
      ) return prev;
      return { ...prev, query: trigger.query, slashStart: trigger.start, slashEnd: trigger.end };
    });
  };

  const openPalette = (tab: ExtensionsTab) => {
    setPalette({ tab, query: "", source: "menu" });
  };

  const closePalette = () => setPalette(null);

  // 从大面板选中技能 / 专家 / 连接器：插入为内联 token，名称后自动补一个空格
  const applyExtension = (selection: InputTokenStyle) => {
    const textarea = textareaRef.current;
    const source = palette?.source;
    let range = { start: value.length, end: value.length };
    if (source === "slash") {
      range = {
        start: palette?.slashStart ?? 0,
        end: palette?.slashEnd ?? value.length,
      };
    } else if (textarea) {
      const start = Math.max(0, Math.min(textarea.selectionStart ?? value.length, value.length));
      const end = Math.max(start, Math.min(textarea.selectionEnd ?? start, value.length));
      range = { start, end };
    }
    const id = nextInputTokenId();
    const result = insertInputToken(value, tokens, range, selection, id);
    pendingCaretRef.current = result.caret;
    setArmedTokenId(null);
    setPalette(null);
    updateValue(result.value, result.tokens, {
      caret: result.caret,
      selection: { start: range.start, end: range.end },
      trusted: true,
    });
  };

  const deleteToken = (tokenId: string) => {
    const result = removeInputToken(value, tokens, tokenId);
    if (!result) return;
    pendingCaretRef.current = result.caret;
    setArmedTokenId(null);
    updateValue(result.value, result.tokens, { caret: result.caret, trusted: true });
  };

  // 焦点 / 选区变化时重新量出光标位置（token 图标宽度与 textarea 内文字排版不同，需按镜像层量）
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    const content = contentRef.current;
    if (!textarea || !content) return;
    if (pendingCaretRef.current != null) {
      const position = Math.max(0, Math.min(pendingCaretRef.current, value.length));
      pendingCaretRef.current = null;
      textarea.focus();
      textarea.setSelectionRange(position, position);
      setSelectionTick(tick => tick + 1);
    }
    const { selectionStart, selectionEnd } = textarea;
    if (!focused || selectionStart !== selectionEnd) {
      setSelectionBoxes(focused && mirrorRef.current
        ? measureSelection(mirrorRef.current, selectionStart, selectionEnd)
        : []);
      setCaret(null);
      return;
    }
    setSelectionBoxes(previous => previous.length ? [] : previous);
    const rect = measureCaretRect(content, textarea.selectionStart ?? value.length);
    if (!rect) return;
    const contentRect = content.getBoundingClientRect();
    const next = { left: rect.left - contentRect.left, top: rect.top - contentRect.top };
    setCaret(previous =>
      previous && Math.abs(previous.left - next.left) < 0.5 && Math.abs(previous.top - next.top) < 0.5
        ? previous
        : next,
    );
    // 原生 textarea 不再负责滚动，由外层容器滚到光标可见位置
    const scroller = editorRef.current;
    if (scroller) {
      if (next.top < scroller.scrollTop) scroller.scrollTop = next.top;
      else if (next.top + 22 > scroller.scrollTop + scroller.clientHeight) {
        scroller.scrollTop = next.top + 22 - scroller.clientHeight;
      }
    }
  }, [value, tokens, selectionTick, focused, maxInputHeight]);

  useEffect(() => {
    if (!focused) return;
    const bump = () => setSelectionTick(tick => tick + 1);
    const resize = new ResizeObserver(bump);
    if (mirrorRef.current) resize.observe(mirrorRef.current);
    document.addEventListener("selectionchange", bump);
    return () => {
      resize.disconnect();
      document.removeEventListener("selectionchange", bump);
    };
  }, [focused]);

  // 正文和标签共用一个锚点，拖出输入框后仍能继续选择或结束拖动。
  useEffect(() => {
    if (!focused) return;
    const finish = () => { dragAnchor.current = null; };
    const move = (event: MouseEvent) => {
      const anchor = dragAnchor.current;
      const textarea = textareaRef.current;
      const editor = editorRef.current;
      if (anchor == null || !textarea || !editor) return;
      if (!(event.buttons & 1)) return finish();
      const bounds = editor.getBoundingClientRect();
      const x = Math.max(bounds.left + 1, Math.min(bounds.right - 1, event.clientX));
      const y = Math.max(bounds.top + 1, Math.min(bounds.bottom - 1, event.clientY));
      if (y !== event.clientY) editor.scrollTop += event.clientY - y;
      const offset = offsetFromPoint(contentRef.current, x, y, textarea.value);
      if (offset == null) return;
      textarea.setSelectionRange(Math.min(anchor, offset), Math.max(anchor, offset),
        offset < anchor ? "backward" : "forward");
      setSelectionTick(tick => tick + 1);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", finish);
    window.addEventListener("blur", finish);
    return () => {
      finish();
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", finish);
      window.removeEventListener("blur", finish);
    };
  }, [focused]);

  const handleSelectionStart = (event: React.MouseEvent) => {
    if (dictation.active) { event.preventDefault(); return; }
    const textarea = textareaRef.current;
    if (event.button !== 0 || !textarea) return;
    event.preventDefault();
    textarea.focus();
    if (event.detail >= 2) {
      dragAnchor.current = null;
      textarea.select();
    } else {
      const offset = offsetFromPoint(contentRef.current, event.clientX, event.clientY, value);
      if (offset == null) return;
      const anchor = event.shiftKey
        ? (textarea.selectionDirection === "backward" ? textarea.selectionEnd : textarea.selectionStart)
        : offset;
      dragAnchor.current = anchor;
      textarea.setSelectionRange(Math.min(anchor, offset), Math.max(anchor, offset),
        offset < anchor ? "backward" : "forward");
    }
    setSelectionTick(tick => tick + 1);
  };

  const replaceClipboardSelection = (textarea: HTMLTextAreaElement, text: string, pasted: InputToken[]) => {
    const { selectionStart: start, selectionEnd: end } = textarea;
    const result = replaceTokenRange(value, tokens, { start, end }, text, pasted);
    pendingCaretRef.current = result.caret;
    setArmedTokenId(null);
    setPalette(null);
    updateValue(result.value, result.tokens, { caret: result.caret, selection: { start, end }, trusted: true });
  };

  const handleCopyOrCut = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (dictation.active && event.type === "cut") { event.preventDefault(); return; }
    const { selectionStart: start, selectionEnd: end } = event.currentTarget;
    const html = tokenClipboardHtml(value, tokens, start, end);
    if (!html) return;
    event.clipboardData.setData("text/plain", value.slice(start, end));
    event.clipboardData.setData("text/html", html);
    event.preventDefault();
    // 自定义剪贴板后浏览器不会自动删除选区，只移除实际剪切的内容。
    if (event.type === "cut") replaceClipboardSelection(event.currentTarget, "", []);
  };

  // fromInput：这次发送的文字来自输入框。发送完成后只回收这一份，
  // 其他来源的发送（推荐问题、自动化延迟发送、重试）不会碰输入框里的草稿。
  const sendInput = () => { dictation.commit(); return onSend(value, attachments, {
    fromInput: true,
    ...(tokens.length ? { inputTokens: tokens } : {}),
    ...(answerQuotes.length ? { answerQuotes } : {}),
  }); };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (dictation.active) { if (e.key !== "Tab") e.preventDefault(); return; }
    if (e.nativeEvent.isComposing || composing) return;
    // 方向键按整枚标签跨过，光标不能停在名称内部
    if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const textarea = e.currentTarget;
      const direction = e.key === "ArrowLeft" ? "left" : "right";
      const { selectionStart: start, selectionEnd: end, selectionDirection } = textarea;
      if (!e.shiftKey) {
        if (start === end) {
          const next = stepTokenCaret(value, tokens, start, direction);
          if (next !== start) {
            e.preventDefault();
            setArmedTokenId(null);
            textarea.setSelectionRange(next, next);
            setSelectionTick(tick => tick + 1);
          }
        }
        return;
      }
      const anchor = selectionDirection === "backward" ? end : start;
      const active = selectionDirection === "backward" ? start : end;
      const nextActive = stepTokenCaret(value, tokens, active, direction);
      if (nextActive !== active) {
        e.preventDefault();
        setArmedTokenId(null);
        textarea.setSelectionRange(
          Math.min(anchor, nextActive),
          Math.max(anchor, nextActive),
          nextActive < anchor ? "backward" : "forward",
        );
        setSelectionTick(tick => tick + 1);
      }
      return;
    }
    if (e.key === "Backspace" || e.key === "Delete") {
      const { selectionStart, selectionEnd } = e.currentTarget;
      const result = deleteTokenRange(value, tokens, selectionStart, selectionEnd, e.key === "Backspace");
      if (!result) return;
      e.preventDefault();
      pendingCaretRef.current = result.caret;
      setArmedTokenId(null);
      updateValue(result.value, result.tokens, { caret: result.caret, trusted: true });
      syncSlashPalette(result.value, result.caret);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (canSend) sendInput();
    }
  };

  const addMenu = () => (
        <AddContentMenu
          onCancelDictation={dictation.active ? dictation.cancel : undefined}
          hasProject={hasProject}
          onAddFiles={onAddFiles}
          onSelectSource={setAttachmentSource}
          onOpenChange={open => { if (open) { setAttachmentSource(null); setPalette(null); } }}
          onOpenConnectors={onOpenConnectors}
          onOpenExtensions={openPalette}
          extensionsOpen={palette !== null && paletteVisible}
          onCloseExtensions={closePalette}
          menuClassName="w-[240px]"
        />
  );

  return (
    <Popover open={attachmentSource !== null} onOpenChange={open => {
      if (!open) setAttachmentSource(null);
    }}>
    <div ref={paletteWrapRef} className="relative w-full">
    {palette && (
      <div className="absolute bottom-[calc(100%+8px)] left-0 z-20 w-full">
        <ExtensionsPalette activeTab={palette.tab} query={palette.query} source={palette.source} onClose={closePalette} onSelect={applyExtension} onManage={onManageExtensions} onVisibilityChange={setPaletteVisible} />
      </div>
    )}
    <PopoverAnchor asChild>
    <div ref={cardRef} className={`relative isolate flex w-full flex-col overflow-hidden rounded-[var(--bc-radius-20)] border border-[var(--bc-line-gray-default)] bg-[var(--bc-bg-gray-container)] ${shadowed ? "shadow-[0_0_12px_rgba(0,0,0,0.08)]" : "shadow-none"}`} style={{ maxHeight: cardMaxHeight }}>
      <div
        className="flex min-h-0 flex-1 flex-col px-[var(--bc-space-12)] pt-[var(--bc-space-12)] pb-[var(--bc-space-12)]"
        onPointerDown={event => {
          const target = event.target as HTMLElement;
          if (dictation.active || target.tagName === "TEXTAREA" || target.closest("button")) return;
          textareaRef.current?.focus();
        }}
      >
        <AnswerQuoteTray quotes={answerQuotes} onRemove={onRemoveAnswerQuote} />
        <AttachmentTray attachments={attachments} onRemove={onRemoveAttachment} />
        <div
          ref={editorRef}
          data-chat-input-editor
          className={`relative -mx-[2px] overflow-y-auto px-[2px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${dictation.active ? "cursor-not-allowed" : ""}`}
          style={{ maxHeight: maxInputHeight }}
        >
          <div ref={contentRef} className="relative min-h-[22px]">
            {!dictation.active && selectionBoxes.map((box, index) => (
              <span key={index} data-input-selection aria-hidden
                className="pointer-events-none absolute bg-[#99c3ff]" style={box} />
            ))}
            {/* 镜像层：渲染普通文字 + 图标/彩色名称 token；文字部分透传给下面的 textarea 编辑 */}
            <div
              ref={mirrorRef}
              data-input-mirror
              className="pointer-events-none relative z-20 min-h-[22px] select-none whitespace-pre-wrap break-words text-[length:var(--bc-font-size-default-s3)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]"
            >
              {parts.map(part => {
                if (part.type === "text") {
                  return (
                    <span key={`text-${part.start}`} data-part-start={part.start} data-part-end={part.end} aria-hidden data-dictation-pending={dictation.active && part.start >= dictationStart ? "" : undefined} className={dictation.active && part.start >= dictationStart ? "text-[color:var(--bc-content-secondary)]" : undefined}>
                      {part.text}
                    </span>
                  );
                }
                const { token } = part;
                const armed = armedTokenId === token.id;
                // 用可折叠空格提供行内间距，自动折行时浏览器会丢弃行边缘的空格。
                // 伪元素不改变镜像文本与 textarea 的字符偏移。
                return [
                  needsTokenLeadingGap(value, token) && (
                    <span
                      key={`gap-${token.id}`}
                      data-token-gap={token.start}
                      aria-hidden
                      className="whitespace-normal text-[0px] leading-none tracking-normal [word-spacing:4px] before:content-['_']"
                    />
                  ),
                  <span
                    key={token.id}
                    data-token-id={token.id}
                    data-input-token={token.kind}
                    data-token-start={token.start}
                    data-token-end={token.end}
                    className={`group relative inline-flex h-[22px] items-center gap-[var(--bc-space-4)] whitespace-nowrap align-top ${dictation.active ? "pointer-events-none cursor-not-allowed" : "pointer-events-auto cursor-text"}`}
                    style={{ color: token.color }}
                    onMouseDown={event => {
                      if (dictation.active || event.button !== 0) return;
                      if ((event.target as HTMLElement).closest("[data-token-close]")) return;
                      // 已进入待删除态（第一下点了 close）后，点 token 任意位置都确认删除，避免第二下略微点偏落到名称上
                      if (armed) {
                        event.preventDefault();
                        event.stopPropagation();
                        deleteToken(token.id);
                        return;
                      }
                      handleSelectionStart(event);
                    }}
                    onMouseLeave={() => {
                      if (armed) setArmedTokenId(null);
                    }}
                  >
                    {/* hover 出现背景：对应图标底色的圆角块，左右各外扩 2px，不改变 token 排版（Figma 11195:211070） */}
                    <span
                      aria-hidden
                      data-token-hover-bg
                      className="pointer-events-none absolute inset-y-0 -left-[2px] -right-[2px] rounded-[var(--bc-radius-4)] opacity-0 transition-opacity duration-100 group-hover:opacity-100"
                      style={{ backgroundColor: tokenHoverBackground(token) }}
                    />
                    {/* hover 整个 token（含 icon/logo）出现同色 close 图标，覆盖在 icon 位置；点两下才删除 */}
                    <button
                      type="button"
                      aria-label={`${t(armed ? "再次点击删除" : "移除")}${t(token.name)}`}
                      data-token-close={token.id}
                      disabled={dictation.active}
                      data-token-armed={armed ? "true" : undefined}
                      onMouseDown={event => {
                        event.preventDefault();
                        event.stopPropagation();
                      }}
                      onClick={event => {
                        event.preventDefault();
                        event.stopPropagation();
                        if (dictation.active) return;
                        if (armed) deleteToken(token.id);
                        else setArmedTokenId(token.id);
                      }}
                      className="relative flex size-[18px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-full)] border-0 bg-transparent p-[var(--bc-space-none)] outline-none focus-visible:ring-2 focus-visible:ring-current"
                    >
                      <img
                        src={token.icon}
                        alt=""
                        draggable={false}
                        className="size-full transition-opacity duration-100 group-hover:opacity-0"
                      />
                      <CloseFillIcon className="absolute inset-0 size-full opacity-0 transition-opacity duration-100 group-hover:opacity-100" />
                    </button>
                    <span
                      data-token-name
                      className="relative text-[length:var(--bc-font-size-default-s3)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px]"
                      aria-hidden
                    >
                      {token.name}
                    </span>
                  </span>,
                ];
              })}
            </div>
            <textarea
              ref={textareaRef}
              value={value}
              readOnly={dictation.active}
              tabIndex={dictation.active ? -1 : undefined}
              aria-readonly={dictation.active || undefined}
              onChange={e => !dictation.active && handleValueChange(
                e.target.value,
                e.target.selectionStart ?? e.target.value.length,
                (e.nativeEvent as InputEvent).inputType ?? "",
              )}
              onKeyDown={handleKeyDown}
              onMouseDown={handleSelectionStart}
              onFocus={() => { setFocused(true); setSelectionTick(tick => tick + 1); }}
              onBlur={() => { setFocused(false); setArmedTokenId(null); }}
              onSelect={() => {
                if (dictation.active) return;
                setSelectionTick(tick => tick + 1);
                rememberSelection();
                const textarea = textareaRef.current;
                if (textarea) syncSlashPalette(textarea.value, textarea.selectionStart ?? textarea.value.length);
              }}
              onMouseUp={rememberSelection}
              onKeyUp={rememberSelection}
              onClick={rememberSelection}
              onCompositionStart={() => { setComposing(true); setSelectionTick(tick => tick + 1); }}
              onCompositionUpdate={() => setSelectionTick(tick => tick + 1)}
              onCompositionEnd={() => { setComposing(false); setSelectionTick(tick => tick + 1); }}
              onCopy={handleCopyOrCut}
              onCut={handleCopyOrCut}
              onPaste={event => {
                if (dictation.active) { event.preventDefault(); return; }
                const text = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
                const pasted = readClipboardTokens(event.clipboardData.getData("text/html"), text, nextInputTokenId);
                if (pasted.length) {
                  event.preventDefault();
                  replaceClipboardSelection(event.currentTarget, text, pasted);
                  return;
                }
                const files = Array.from(event.clipboardData.items)
                  .filter(item => item.kind === "file")
                  .map(item => item.getAsFile())
                  .filter((file): file is File => file !== null);
                if (files.length) onAddFiles(files);
              }}
              placeholder={t(dictation.active ? "正在聆听..." : placeholder)} rows={1}
              className={`absolute inset-0 z-10 block h-full min-h-[22px] w-full resize-none overflow-hidden bg-transparent p-[var(--bc-space-none)] text-[length:var(--bc-font-size-default-s3)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-transparent caret-transparent outline-none selection:bg-transparent selection:text-transparent ${dictation.active ? "cursor-not-allowed" : ""} ${composing ? "opacity-0" : ""} ${showSlashHint && !dictation.active ? "placeholder:text-transparent" : "placeholder:text-[color:var(--bc-content-quaternary)]"}`}
            />
            {!dictation.active && focused && caret && (
              // 光标放在 overflow-hidden 的独立覆盖层里：自绘光标比行盒低 1px，
              // 直接放在滚动容器里会把 scrollHeight 撑大 1px，聚焦/失焦时内容上下抖 1px
              <div aria-hidden className="pointer-events-none absolute inset-0 z-30 overflow-hidden">
                <span
                  key={selectionTick}
                  data-input-caret
                  className="absolute w-px bg-[rgba(0,0,0,0.88)]"
                  style={{ left: caret.left, top: caret.top, height: 22 }}
                />
              </div>
            )}
            {/* 原生 placeholder 无法嵌入图标，用覆盖层实现「文字 + 4px + 斜杠图标 + 4px + 文字」 */}
            {showSlashHint && !dictation.active && value === "" && (
              <div data-input-placeholder className="pointer-events-none absolute left-0 top-0 z-40 flex h-[22px] w-full items-center gap-[var(--bc-space-4)] whitespace-nowrap text-[length:var(--bc-font-size-default-s3)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-quaternary)]" aria-hidden>
                <span>{slashPrefix}</span>
                <img src="/assets/input-slash.svg" alt="" className={`size-[18px] shrink-0${slashIconTightLeft ? " -ml-[var(--bc-space-4)]" : ""}`} />
                <span>{t("调用技能、专家或连接器")}</span>
              </div>
            )}
            {/* 输入单个 / 唤起大面板、尚未输入过滤词时，/ 后面显示搜索占位文字；面板收起后一并隐藏 */}
            {showSlashHint && value === "/" && palette?.source === "slash" && (
              <div className="pointer-events-none absolute left-0 top-0 z-40 flex h-[22px] w-full items-center whitespace-nowrap text-[length:var(--bc-font-size-default-s3)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-quaternary)]" aria-hidden>
                <span className="invisible">/</span>
                <span>{t("搜索技能、专家或连接器")}</span>
              </div>
            )}
          </div>
        </div>
        <div className="h-[36px] shrink-0" />
      </div>
      <div ref={toolbarRef} className="flex shrink-0 items-center gap-[var(--bc-space-32)] px-[var(--bc-space-8)] pb-[var(--bc-space-8)] pr-[84px]">
        <div className={`relative flex min-w-0 items-center gap-[var(--bc-space-8)] ${dictation.active ? "flex-1" : ""}`}>
        {addMenu()}
        {dictation.active ? <DictationWave levels={dictation.levels} /> : <>
        {/* PPT 生成与构建工作台互斥：选中一个时另一个消失，取消选中后两个都回来；对话页不显示 */}
        {showModeTools && !workbenchMode && (
          <div className="shrink-0">
            <PptGenerationToggle
              selected={pptGeneration}
              onChange={selected => {
                onPptGenerationChange(selected);
                if (selected) onWorkbenchModeChange?.(false);
              }}
              borderless
            />
          </div>
        )}
        {showModeTools && !pptGeneration && onWorkbenchModeChange && (
          <div className="shrink-0">
            <WorkbenchToggle
              selected={workbenchMode}
              onChange={selected => {
                onWorkbenchModeChange(selected);
                if (selected) onPptGenerationChange(false);
              }}
              borderless
            />
          </div>
        )}
        </>}
        </div>
      </div>
      {/* 发送按钮绝对定位在输入框右下角内侧：工具栏再挤也不会把按钮挤到边框外 */}
      <div className="absolute bottom-[8px] right-[8px] flex items-center gap-[var(--bc-space-8)]">
        <DictationButton kind={dictation.active ? "done" : "mic"} onClick={dictation.active ? dictation.finish : beginDictation} finishing={dictation.finishing} loading={dictation.loading} />
        <SendButton
          canSend={canSend}
          agentRunning={agentRunning}
          onSend={sendInput}
          onStop={onStop}
        />
      </div>
    </div>
    </PopoverAnchor>
    </div>
    {attachmentSource && (
      <AttachmentPicker
        source={attachmentSource}
        hasProject={hasProject}
        projectId={projectId}
        draftId={draftId}
        projectFiles={projectFiles}
        onSourceChange={setAttachmentSource}
        attachments={attachments}
        onAddFiles={onAddFiles}
        onRemove={onRemoveAttachment}
        onClose={() => textareaRef.current?.focus()}
      />
    )}
    </Popover>
  );
}

export { ChatInput };

import { validAnswerQuotes, type AnswerQuote } from "./answer-quotes.mjs";
import { bindAttachment } from "./materials.ts";
import { cloudConversationAccount } from "./cloud-conversations";
import { getDemoMode } from "../mode-data";
import { useState, useRef, useEffect, useCallback } from "react";
import { MAX_ATTACHMENTS, getAttachmentExtension, getAttachmentValidationError, readFileMeta, readVirtualFile } from "../components/attachment-tray";
import type { ChatAttachment } from "../components/attachment-tray";
import { toast } from "../toast";
import type { InputToken } from "./input-tokens";
import {
  dropScopeSlots, inputDraftScopeKey, readSlot, resolveInputDraftScope,
  shouldCarryDraft, writeSlot, type DraftSlots, type InputDraftScope,
} from "./input-drafts";
import { applyEditToRange, deriveEdit, removeSpansById, type DraftEdit, type DraftEditHint, type TrackedRange } from "./draft-edit";

// 空附件列表的稳定引用：作为分槽默认值，避免每次渲染新建数组。
export const EMPTY_ATTACHMENTS: ChatAttachment[] = [];
// 空 token 列表的稳定引用：同上，作为内联 token 槽的默认值。
export const EMPTY_INPUT_TOKENS: InputToken[] = [];
export const EMPTY_ANSWER_QUOTES: AnswerQuote[] = [];

// 一次发送在「发起」时留在草稿槽里的内容快照。
// 拿凭证要等一次网络请求，等待期间用户可能继续编辑同一槽，也可能把草稿迁到别的槽（换归属）。
// 发送完成时不能整槽清空：那样会删掉用户新写的内容，或者把已经发出去的内容留在新槽里。
// 只能按这份快照精确删除：文字去掉已发送的前缀，token 与附件按 id 删。
export type PendingSentDraft = {
  /** 内容当前所在的槽（草稿被迁走时跟着更新） */
  scopeKey: string;
  /** 发送时槽里的原文 */
  text: string;
  /** 发送时槽里的 token id */
  tokenIds: string[];
  /** 发送时槽里的附件 id */
  attachmentIds: string[];
  quoteIds?: string[];
  /**
   * 已发送内容在当前文字里的区间。
   * 发送时草稿占的是整段文字（[0, 长度)），等待期间用户每次编辑都把它推进一次；
   * reliable = false 表示用户改动了它本身，已经分不清哪一段才是发出去的。
   */
  range: TrackedRange;
};

export function useChatDrafts({
    activeHistoryId, activeProjectId, selectedProjectId, setSelectedProjectId
}: {
  activeHistoryId: number | null;
  activeProjectId: number | null;
  selectedProjectId: number | null;
  setSelectedProjectId: (id: number | null) => void;
}) {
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
  // Quoted answer text belongs only to the task and owner/mode where it was selected.
  const namespace = getDemoMode() ? "demo" : `real:${cloudConversationAccount() ?? ""}`;
  const namespaceRef = useRef(namespace);
  const [quoteSlots, setQuoteSlots] = useState<DraftSlots<AnswerQuote[]>>({});
  const quoteSlotsRef = useRef(quoteSlots);
  if (namespaceRef.current !== namespace) {
    namespaceRef.current = namespace;
    quoteSlotsRef.current = {};
    setQuoteSlots({});
  }
  const answerQuotes = readSlot(quoteSlotsRef.current, draftScope, EMPTY_ANSWER_QUOTES);
  const replaceQuotes = useCallback((next: AnswerQuote[], scope?: InputDraftScope) => {
    const updated = writeSlot(quoteSlotsRef.current, scope ?? draftScopeRef.current, next);
    quoteSlotsRef.current = updated;
    setQuoteSlots(updated);
  }, []);
  const addAnswerQuote = useCallback((quote: Omit<AnswerQuote,"id">) => {
    const target = draftScopeRef.current;
    const current = readSlot(quoteSlotsRef.current, target, EMPTY_ANSWER_QUOTES);
    if (current.some(q => q.sourceMessageId === quote.sourceMessageId && q.text === quote.text)) {
      toast.info("已引用"); return;
    }
    const next = [...current, { ...quote, id: crypto.randomUUID() }];
    if (!validAnswerQuotes(next)) { toast.error("引用数量或文字长度超过限制，请缩短引用"); return; }
    replaceQuotes(next, target);
  }, [replaceQuotes]);
  const removeAnswerQuote = useCallback((id: string) => {
    const target = draftScopeRef.current;
    replaceQuotes(readSlot(quoteSlotsRef.current,target,EMPTY_ANSWER_QUOTES).filter(q => q.id !== id),target);
  }, [replaceQuotes]);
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
    const currentQuotes = quoteSlotsRef.current[key] ?? EMPTY_ANSWER_QUOTES;
    const keptQuotes = currentQuotes.filter(q => !sent.quoteIds?.includes(q.id));
    if (keptQuotes.length !== currentQuotes.length) {
      const updated = { ...quoteSlotsRef.current, [key]: keptQuotes };
      quoteSlotsRef.current = updated; setQuoteSlots(updated);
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
    const remainingQuotes = dropScopeSlots(quoteSlotsRef.current, scopes);
    quoteSlotsRef.current = remainingQuotes; setQuoteSlots(remainingQuotes);
    const updated = dropScopeSlots(slots, scopes);
    attachmentSlotsRef.current = updated;
    setAttachmentSlots(updated);
  }, []);

  const handleAddFiles = useCallback((files: File[], scope?: InputDraftScope) => {
    const scopeKey = inputDraftScopeKey(scope ?? draftScopeRef.current);
    const targetAttachments = () => attachmentSlotsRef.current[scopeKey] ?? EMPTY_ATTACHMENTS;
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
      } else if (targetAttachments().length + accepted.length >= MAX_ATTACHMENTS) {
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
      const image = ["png", "jpg", "jpeg", "webp"].includes(extension);
      const meta = readFileMeta(file);
      return {
        id: `${Date.now()}-${index}-${Math.random().toString(36).slice(2)}`,
        file: bindAttachment(file, getDemoMode(), cloudConversationAccount()),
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
        ...(meta?.projectScope ? { projectScope: meta.projectScope } : {}),
      };
    });

    // 虚拟条目（站点/文件夹）：直接 ready，带自定义图标与副标题
    const virtuals = files.flatMap((file, index): ChatAttachment[] => {
      const virtual = readVirtualFile(file);
      if (!virtual) return [];
      // 去重：有来源标识时按来源+条目判重（不同站点同名文件夹互不冲突）；否则沿用同名去重
      if (targetAttachments().some(item => virtual.origin
        ? item.origin === virtual.origin
        : item.name === file.name)) return [];
      if (targetAttachments().length + added.length >= MAX_ATTACHMENTS) return [];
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
  }, [updateAttachmentEverywhere, writeAttachments]);

  useEffect(() => () => {
    uploadTimers.current.forEach(timer => window.clearTimeout(timer));
    // 各槽的预览地址一起回收（切走再回来还要用，所以不能提前回收）。
    Object.values(attachmentSlotsRef.current).flat().forEach(attachment => {
      if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
    });
  }, []);

  return {
    setInput, currentAttachments, writeAttachments, draftScopeRef, input, clearDraftAttachments,
    inputDraftsRef, inputTokenDraftsRef, attachmentSlotsRef, pendingSentDraftsRef,
    releaseSentDraft, moveDraftToScope, replaceAttachments, setInputDrafts, setInputTokenDrafts,
    forgetAttachmentDrafts, setDragActive, handleAddFiles, inputTokens,
    handleInputChange, attachments, handleRemoveAttachment, selectHomeProject,
    dragActive, answerQuotes, addAnswerQuote, removeAnswerQuote, replaceQuotes, quoteSlotsRef,
  };
}

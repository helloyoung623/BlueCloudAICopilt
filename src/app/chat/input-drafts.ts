// 输入区草稿分槽：切到别的任务再回来，这一槽里没发出去的内容还在。
//
// 一个槽对应一个「落点」：
//   - 已建会话（任务）：按会话 id 分槽。切走再回来还是同一份内容。
//   - 还没建会话的新任务：按项目分槽。项目内的新任务与首页的新任务互不串，
//     根目录（不属于任何项目）的新任务单独一槽。
//
// 槽与槽之间不共享内容：A 任务的内容不会漏到 B 任务，也不会被 B 任务覆盖。
// 这里只管分槽的读写与回收；槽里放什么（文本 / 附件数组）由调用方决定。

export type InputDraftScope =
  | { kind: "conversation"; conversationId: number }
  | { kind: "new-task"; projectId: number | null };

/** 根目录（不属于任何项目）的新任务槽 */
export const ROOT_NEW_TASK_SCOPE: InputDraftScope = { kind: "new-task", projectId: null };

export function inputDraftScopeKey(scope: InputDraftScope): string {
  return scope.kind === "conversation"
    ? `conversation:${scope.conversationId}`
    : `new-task:${scope.projectId ?? "root"}`;
}

/**
 * 当前界面属于哪个槽：打开了会话就是会话槽，否则是新任务槽（按项目归属分）。
 * 项目归属与发送时的落点一致（activeProjectId ?? selectedProjectId），
 * 草稿才会跟着这个任务真正创建到的项目走。
 */
export function resolveInputDraftScope(
  activeHistoryId: number | null,
  projectId: number | null,
): InputDraftScope {
  return activeHistoryId !== null
    ? { kind: "conversation", conversationId: activeHistoryId }
    : { kind: "new-task", projectId };
}

/**
 * 换项目时要不要把草稿带过去：
 * - 「还没归项目 ↔ 归到某个项目」：同一个新任务换了归属，草稿（文字 + 附件）跟着走；
 * - 「项目 A ↔ 项目 B」：两个不同的新任务，各留各的，互不携带。
 */
export function shouldCarryDraft(from: InputDraftScope, to: InputDraftScope): boolean {
  if (from.kind !== "new-task" || to.kind !== "new-task") return false;
  return (from.projectId === null) !== (to.projectId === null);
}

/** 按槽存放的草稿：键是槽位键，值是这一槽的内容（文本 / 附件数组 …）。 */
export type DraftSlots<T> = Readonly<Record<string, T>>;

export function readSlot<T>(slots: DraftSlots<T>, scope: InputDraftScope, fallback: T): T {
  const value = slots[inputDraftScopeKey(scope)];
  return value === undefined ? fallback : value;
}

export function writeSlot<T>(slots: DraftSlots<T>, scope: InputDraftScope, value: T): DraftSlots<T> {
  const key = inputDraftScopeKey(scope);
  if (slots[key] === value) return slots;
  return { ...slots, [key]: value };
}

/** 删除会话时顺手回收它那一槽草稿：删掉的任务不该还留着输入内容。 */
export function dropScopeSlots<T>(
  slots: DraftSlots<T>,
  scopes: readonly InputDraftScope[],
): DraftSlots<T> {
  if (!scopes.length) return slots;
  const doomed = new Set(scopes.map(inputDraftScopeKey));
  const next: Record<string, T> = {};
  let changed = false;
  for (const [key, value] of Object.entries(slots)) {
    if (doomed.has(key)) {
      changed = true;
      continue;
    }
    next[key] = value;
  }
  return changed ? next : slots;
}

// 发送在途时的文字编辑定位。
//
// 发送要等一次网络请求（拿凭证），等待期间用户可以继续编辑同一份草稿。
// 发送完成后要把「已经发出去的那一段」从草稿里去掉，但不能误删用户新写的内容。
//
// 关键：不能拿原文去 indexOf 找位置 —— 用户可能新写了和原文一样的字
// （比如原文是 "alpha"，用户在开头又打了 "alpha NEW "），
// indexOf 找到的可能是用户刚写的那一份。这里按「这次编辑动到了哪里」来跟踪区间。

/** 一次编辑：把编辑前的 [start, start + removed) 换成 inserted 个新字符 */
export type DraftEdit = {
  /** 编辑起点（编辑前文字里的下标） */
  start: number;
  /** 被替换掉的旧文字长度 */
  removed: number;
  /** 替换进来的新文字长度 */
  inserted: number;
  /**
   * 位置是否可信。
   * 脚本直接改写输入框的值再派发事件时，光标和文本差异分不出
   * 「选中一段替换掉」和「在后面追加」—— 两者算出来的文字一模一样，
   * 结果却相反。这种情况下位置不可信，回收时宁可保留用户内容。
   */
  precise: boolean;
};

/**
 * 这次编辑的线索。
 *
 * 光标只是编辑「之后」的位置，选中并替换时靠它推不出「替换了哪一段」：
 * 原文 "alpha" 被整体替换成 "alpha NEW " 时，光标同样落在末尾。
 * 所以还要带上「编辑前的选区」，替换的区间才能定准。
 */
export type DraftEditHint = {
  /** 编辑后的光标位置 */
  caret?: number;
  /** 编辑前选中的区间（用户选中后替换掉的那一段） */
  selection?: { start: number; end: number };
  /**
   * 光标是否可信。
   * 浏览器真实产生的输入事件可信；脚本派发的 input 事件没有 inputType，
   * 那样的事件里光标只是「值被整体改写后落在末尾」，推不出编辑位置。
   */
  trusted?: boolean;
};

/** 已发送内容在当前文字里的区间；reliable = false 表示用户改动了它本身，无法可靠区分 */
export type TrackedRange = {
  start: number;
  end: number;
  reliable: boolean;
};

/**
 * 推出这次编辑的位置。
 *
 * 有光标时优先用光标：编辑后的光标落在新写入的文字之后，
 * 于是插入点 = 光标 - 插入长度，删除点 = 光标。两者都能唯一定位，
 * 不会因为内容重复而认错位置。
 *
 * 没有光标（或光标推出来的位置对不上）时退回公共前后缀：
 * 这时位置只是近似值，后续定位不到就会退回「不删」，不会误删用户内容。
 */
export function deriveEdit(prev: string, next: string, hint?: DraftEditHint): DraftEdit | null {
  if (prev === next) return null;
  const delta = next.length - prev.length;
  const caret = hint?.caret;
  const selection = hint?.selection;

  // 选区替换：知道被替换的是哪一段，就能精确算出「删了哪些、插了哪些」。
  // 光标在这类编辑里只会落在末尾，分不出「替换」和「追加」——
  // 两者算出来的文字一模一样，结果却相反，所以必须看选区。
  if (
    selection
    && selection.end > selection.start
    && selection.start >= 0
    && selection.end <= prev.length
  ) {
    const removed = selection.end - selection.start;
    const inserted = delta + removed;
    if (inserted >= 0) {
      const start = selection.start;
      const insertedText = next.slice(start, start + inserted);
      // 校验：按这个编辑回放一次，必须正好得到新文字，否则选区是过期的
      if (prev.slice(0, start) + insertedText + prev.slice(selection.end) === next) {
        return { start, removed, inserted, precise: true };
      }
    }
  }

  // 按光标推：插入点在光标之前（光标 - 插入长度），删除区间从光标处开始。
  if (caret !== undefined && caret >= 0 && caret <= next.length) {
    if (delta > 0) {
      const start = caret - delta;
      if (
        start >= 0
        && prev.slice(0, start) === next.slice(0, start)
        && prev.slice(start) === next.slice(start + delta)
      ) {
        return { start, removed: 0, inserted: delta, precise: hint?.trusted !== false };
      }
    } else if (delta < 0) {
      const removed = -delta;
      if (
        caret + removed <= prev.length
        && prev.slice(0, caret) === next.slice(0, caret)
        && prev.slice(caret + removed) === next.slice(caret)
      ) {
        return { start: caret, removed, inserted: 0, precise: hint?.trusted !== false };
      }
    }
  }
  // 兜底：公共前后缀推出的编辑区间。只是近似值，位置不可信。
  let prefix = 0;
  const maxPrefix = Math.min(prev.length, next.length);
  while (prefix < maxPrefix && prev[prefix] === next[prefix]) prefix += 1;
  let suffix = 0;
  const maxSuffix = Math.min(prev.length - prefix, next.length - prefix);
  while (
    suffix < maxSuffix
    && prev[prev.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) suffix += 1;
  return {
    start: prefix,
    removed: prev.length - prefix - suffix,
    inserted: next.length - prefix - suffix,
    precise: false,
  };
}

/**
 * 把已发送内容的区间跟着这次编辑推进。
 *
 * - 插在区间左边（含正好插在区间开头）→ 区间整体右移；
 * - 插在区间右边 → 区间不动；
 * - 删在区间左边 → 区间整体左移；
 * - 动到了区间内部（改了已发送内容本身）→ 无法可靠区分，标记为不可靠，
 *   之后回收时一个字都不删（宁可留着用户写的内容，也不误删）。
 */
export function applyEditToRange(range: TrackedRange, edit: DraftEdit): void {
  if (!range.reliable) return;
  if (edit.removed === 0) {
    // 纯插入
    if (edit.start <= range.start) {
      // 插在区间前面（含正好插在开头）：已发送的内容整体后移
      range.start += edit.inserted;
      range.end += edit.inserted;
      return;
    }
    if (edit.start >= range.end) return;
    // 插进了已发送内容中间：分不清哪一段才是发出去的
    range.reliable = false;
    return;
  }
  // 删除 / 替换
  const editEnd = edit.start + edit.removed;
  if (editEnd <= range.start) {
    const delta = edit.inserted - edit.removed;
    range.start += delta;
    range.end += delta;
    return;
  }
  if (edit.start >= range.end) return;
  range.reliable = false;
}

/**
 * 按 id 精确删掉若干段（内联 token 就是这种「有 id 的文字段」），并把文字一起删掉。
 *
 * 位置不可靠时用它兜底：只删 id 对得上、位置也对得上的那几段，
 * 其余内容一个字都不动。
 */
export function removeSpansById<T extends { id: string; start: number; end: number }>(
  text: string,
  spans: T[],
  ids: readonly string[],
): { text: string; spans: T[] } {
  const doomed = new Set(ids.filter(id => spans.some(span => span.id === id)));
  if (!doomed.size) return { text, spans };
  const removed = spans
    .filter(span => doomed.has(span.id))
    .sort((a, b) => b.start - a.start);
  let nextText = text;
  for (const span of removed) {
    nextText = nextText.slice(0, span.start) + nextText.slice(span.end);
  }
  const kept = spans
    .filter(span => !doomed.has(span.id))
    .map(span => {
      let shift = 0;
      for (const gone of removed) {
        if (gone.end <= span.start) shift += gone.end - gone.start;
      }
      return { ...span, start: span.start - shift, end: span.end - shift };
    });
  return { text: nextText, spans: kept };
}

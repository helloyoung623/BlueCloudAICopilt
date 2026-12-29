// 输入框内联 token（技能 / 专家 / 连接器）的纯文本模型：
// textarea 的 value 保持纯文本（token 以名称 + 一个空格写入，发送与校验逻辑不用改），
// tokens 只记录每个名称在文本中的区间，渲染时按区间把图标 + 彩色名称叠在输入框上方。
export type InputTokenKind = "skill" | "expert" | "connector";

export type InputTokenStyle = {
  kind: InputTokenKind;
  /** 已按当前语言翻译后的显示名称 */
  name: string;
  icon: string;
  /** 名称文字与 hover / close 图标统一的颜色 */
  color: string;
};

export type InputToken = InputTokenStyle & {
  id: string;
  start: number;
  end: number;
};

export type TokenPart =
  | { type: "text"; start: number; end: number; text: string }
  | { type: "token"; token: InputToken };

/** 技能与专家图标的 7 色循环（蓝/青/绿/红/黄/紫/橙），与 palette-doc/cap-01..07 一致 */
export const EXTENSION_PALETTE_COLORS = [
  "#1E63F5",
  "#13C2C2",
  "#22C55E",
  "#F5222D",
  "#FADB14",
  "#8B5CF6",
  "#F97316",
] as const;

/** 与 7 个图标颜色一一对应的 hover 背景色（取自技能卡片图标的底色） */
export const EXTENSION_PALETTE_BACKGROUNDS = [
  "var(--bc-color-base-blue-soft)",
  "var(--bc-color-base-cyan-soft)",
  "var(--bc-color-base-green-soft)",
  "var(--bc-color-base-red-soft)",
  "var(--bc-color-base-yellow-soft)",
  "var(--bc-color-base-violet-soft)",
  "var(--bc-color-base-orange-soft)",
] as const;

/** 连接器图标是多色 logo，名称统一用品牌蓝（Figma 文本色 #1C61F1） */
export const CONNECTOR_TOKEN_COLOR = "#1C61F1";

/** 连接器 token 的 hover 背景固定用第一色（蓝色） */
export const CONNECTOR_TOKEN_BACKGROUND = EXTENSION_PALETTE_BACKGROUNDS[0];

/**
 * token hover 时显示的背景色：技能 / 专家按名称颜色对应到 7 个图标底色，
 * 连接器固定第一色蓝色（Figma 11195:211070）。
 */
export function tokenHoverBackground(token: Pick<InputTokenStyle, "kind" | "color">): string {
  if (token.kind === "connector") return CONNECTOR_TOKEN_BACKGROUND;
  const color = token.color.toUpperCase();
  const index = EXTENSION_PALETTE_COLORS.findIndex(item => item.toUpperCase() === color);
  return EXTENSION_PALETTE_BACKGROUNDS[index >= 0 ? index : 0];
}

export function insertToken(
  value: string,
  tokens: InputToken[],
  range: { start: number; end: number },
  style: InputTokenStyle,
  id: string,
): { value: string; tokens: InputToken[]; caret: number } {
  return replaceTokenRange(value, tokens, range, `${style.name} `, [
    { ...style, id, start: 0, end: style.name.length },
  ]);
}

// 粘贴时使用选区的相对偏移，保留原有换行和空格，不给每个标签重复补空格。
export function replaceTokenRange(
  value: string,
  tokens: InputToken[],
  range: { start: number; end: number },
  inserted: string,
  relativeTokens: InputToken[],
) {
  const start = Math.max(0, Math.min(range.start, value.length));
  const end = Math.max(start, Math.min(range.end, value.length));
  const nextValue = value.slice(0, start) + inserted + value.slice(end);
  const delta = inserted.length - (end - start);

  // 被替换区间覆盖的旧 token 直接丢弃，其后的 token 整体平移
  const kept = tokens
    .filter(token => token.end <= start || token.start >= end)
    .map(token => (token.start >= end ? { ...token, start: token.start + delta, end: token.end + delta } : token));

  const added = relativeTokens.map(token => ({ ...token, start: start + token.start, end: start + token.end }));
  const nextTokens = [...kept, ...added].sort((a, b) => a.start - b.start);
  return { value: nextValue, tokens: nextTokens, caret: start + inserted.length };
}

export function removeToken(
  value: string,
  tokens: InputToken[],
  tokenId: string,
): { value: string; tokens: InputToken[]; caret: number } | null {
  const token = tokens.find(item => item.id === tokenId);
  if (!token) return null;
  if (value.slice(token.start, token.end) !== token.name) return null;

  return deleteTokenRange(value, tokens, token.start, token.end, false);
}

// 自动空格由原生退格单独删除，光标紧贴名称时才删除标签。部分选中名称也按整枚标签处理。
export function deleteTokenRange(
  value: string,
  tokens: InputToken[],
  start: number,
  end: number,
  backward: boolean,
): { value: string; tokens: InputToken[]; caret: number } | null {
  const collapsed = start === end;
  let from = start;
  let to = end;
  let matched = false;
  for (const token of tokens) {
    const after = token.end + (value[token.end] === " " ? 1 : 0);
    const hit = collapsed
      ? backward
        ? start > token.start && start <= token.end
        : start >= token.start && start < token.end
      : start < token.end && end > token.start;
    if (!hit || value.slice(token.start, token.end) !== token.name) continue;
    from = Math.min(from, token.start);
    to = Math.max(to, after);
    matched = true;
  }
  if (!matched) return null;
  const kept = tokens
    .filter(token => token.end <= from || token.start >= to)
    .map(token => token.start >= to
      ? { ...token, start: token.start - (to - from), end: token.end - (to - from) }
      : token);
  return { value: value.slice(0, from) + value.slice(to), tokens: kept, caret: from };
}

/**
 * 输入框内容变化后校正 token 区间：改动完全在 token 之前/之后时平移，
 * 改动碰到 token 名称内部时取消该 token 的富文本样式（回退为普通文字）。
 */
export function reconcileTokens(prevValue: string, nextValue: string, tokens: InputToken[]): InputToken[] {
  if (!tokens.length) return tokens;
  if (prevValue === nextValue) return tokens;

  let prefix = 0;
  const maxPrefix = Math.min(prevValue.length, nextValue.length);
  while (prefix < maxPrefix && prevValue[prefix] === nextValue[prefix]) prefix += 1;
  let suffix = 0;
  const maxSuffix = Math.min(prevValue.length - prefix, nextValue.length - prefix);
  while (
    suffix < maxSuffix &&
    prevValue[prevValue.length - 1 - suffix] === nextValue[nextValue.length - 1 - suffix]
  ) suffix += 1;

  const editStart = prefix;
  const prevEditEnd = prevValue.length - suffix;
  const delta = nextValue.length - prevValue.length;

  const nextTokens: InputToken[] = [];
  for (const token of tokens) {
    let start = token.start;
    let end = token.end;
    if (prevEditEnd <= token.start) {
      start += delta;
      end += delta;
    } else if (editStart >= token.end) {
      // token 完全在改动之前，保持原位
    } else {
      continue;
    }
    if (start < 0 || end > nextValue.length) continue;
    if (nextValue.slice(start, end) !== token.name) continue;
    nextTokens.push({ ...token, start, end });
  }
  return nextTokens;
}

/**
 * token 左侧是否需要 4px 间距：输入框已有内容（token 不在开头、也不在行首）才需要，
 * 输入框为空时直接添加的技能 / 专家 / 连接器左边不留空隙。
 */
export function needsTokenLeadingGap(value: string, token: Pick<InputToken, "start">): boolean {
  return token.start > 0 && value[token.start - 1] !== "\n";
}

/** token 右边界偏移：名称后紧跟的自动空格一并算作标签右侧，光标停在空格之后 */
export function tokenEndOffset(value: string, token: Pick<InputToken, "end">): number {
  return token.end + (value[token.end] === " " ? 1 : 0);
}

/**
 * 方向键以整枚标签为单位移动光标：从标签右侧按左键直接到标签左侧，
 * 从标签左侧按右键直接到标签右侧（含自动空格），不允许光标停在名称内部。
 */
export function stepTokenCaret(
  value: string,
  tokens: InputToken[],
  offset: number,
  direction: "left" | "right",
): number {
  if (direction === "left") {
    const token = tokens.find(item => offset === tokenEndOffset(value, item) || offset === item.end);
    if (token) return token.start;
    const next = Math.max(0, offset - 1);
    const inside = tokens.find(item => next > item.start && next < item.end);
    return inside ? inside.start : next;
  }
  const token = tokens.find(item => offset === item.start);
  if (token) return tokenEndOffset(value, token);
  const next = Math.min(value.length, offset + 1);
  const inside = tokens.find(item => next > item.start && next < item.end);
  return inside ? tokenEndOffset(value, inside) : next;
}

/** 把 value 按 token 区间切成「普通文本 / token」片段，无效或重叠的 token 会被忽略 */
export function tokenParts(value: string, tokens: InputToken[]): TokenPart[] {
  const valid = tokens
    .filter(
      token =>
        token.start >= 0 &&
        token.end <= value.length &&
        token.start < token.end &&
        value.slice(token.start, token.end) === token.name,
    )
    .sort((a, b) => a.start - b.start);

  const parts: TokenPart[] = [];
  let cursor = 0;
  for (const token of valid) {
    if (token.start < cursor) continue;
    if (token.start > cursor) {
      parts.push({ type: "text", start: cursor, end: token.start, text: value.slice(cursor, token.start) });
    }
    parts.push({ type: "token", token });
    cursor = token.end;
  }
  if (cursor < value.length) {
    parts.push({ type: "text", start: cursor, end: value.length, text: value.slice(cursor) });
  }
  return parts;
}

/** 光标前若处于 `/查询词` 片段中，返回斜杠区间与查询词；用于在任意位置输入 / 唤起大面板 */
export type SlashTrigger = { start: number; end: number; query: string };

export function slashTrigger(value: string, caret: number): SlashTrigger | null {
  const end = Math.max(0, Math.min(value.length, caret));
  // 从光标向前扫到最近的空白，斜杠与查询词必须在这一段内（允许紧贴在中文后面，如「的/」）
  let segmentStart = end;
  while (segmentStart > 0 && !/\s/.test(value[segmentStart - 1])) segmentStart -= 1;
  const slashIndex = value.lastIndexOf("/", end - 1);
  if (slashIndex < segmentStart) return null;
  // 仅开头，或前面是空白（有空格）时才唤起；紧贴在普通文字后面（如「企业微信的/」）不触发
  if (slashIndex !== 0 && !/\s/.test(value[slashIndex - 1])) return null;
  return { start: slashIndex, end, query: value.slice(slashIndex + 1, end) };
}

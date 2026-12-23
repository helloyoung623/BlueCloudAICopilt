import type { InputTokenStyle } from "./input-tokens";

// 跨页面预填输入框（如技能 / 专家页点「创建」→ 首页输入框带提示词与内联 token）：
// 由发起方写入待应用内容，新挂载的 ChatInput 取出并转成内联 token。
// 用模块级单次消费而不是层层传 props：发起时输入框所在的页面还没挂载。
export type InputPrefill = {
  /** 输入框最终文本（token 名称已包含在 value 中） */
  value: string;
  /** 内联 token 的样式与在 value 中的区间 */
  token: InputTokenStyle & { start: number; end: number };
};

let pending: InputPrefill | null = null;

export function requestInputPrefill(prefill: InputPrefill) {
  pending = prefill;
}

/**
 * 仅当待应用内容与当前输入框文本一致时返回并清空（一次性），
 * 避免旧请求被之后挂载的无关输入框误用。
 */
export function consumeInputPrefill(value: string): InputPrefill | null {
  if (!pending || pending.value !== value) return null;
  const prefill = pending;
  pending = null;
  return prefill;
}

/** 只插入一枚技能 / 专家 token（技能详情「使用」或卡片「+」添加）：文本为 `名称 `，光标停在末尾 */
export function buildInputTokenPrefill(style: InputTokenStyle): InputPrefill {
  const value = `${style.name} `;
  return {
    value,
    token: { ...style, start: 0, end: style.name.length },
  };
}

/** 测试 / 切换页面时清理未消费的预填请求 */
export function clearInputPrefill() {
  pending = null;
}

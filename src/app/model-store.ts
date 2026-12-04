import { useSyncExternalStore } from "react";

// 用户菜单「模型」的开关状态（Figma 10369:24885）。
//
// 规则（2026-12-04 用户明确）：
// ・智谱 / DeepSeek 两个开关默认都关闭，刷新页面回到全部关闭（只放内存，不做持久化）
// ・打开任意一个都要先输入 6 位密码；关闭不需要密码
// ・两个都打开时用 DeepSeek
//
// 密码不在前端保存，连「已验证」也不保存：每次打开开关都要重新请求服务端换凭证，
// 关闭时把凭证一起丢掉，避免关掉之后还能偷偷用。
export type ModelId = "zhipu" | "deepseek";

export type ModelSelection = {
  zhipu: boolean;
  deepseek: boolean;
  // 服务端签发的短期凭证：/api/chat 必须带上它，否则一律被拒
  token: string | null;
  expiresAt: number | null;
};

const INITIAL: ModelSelection = { zhipu: false, deepseek: false, token: null, expiresAt: null };

// 仅浏览器回归用：页面脚本运行前把 window.__wbModelAutostart 置真，跳过「输入密码」这一步。
// 凭证只是本地占位，真实服务端仍会校验，不会开后门。
function autostart(): boolean {
  return typeof window !== "undefined"
    && (window as unknown as { __wbModelAutostart?: boolean }).__wbModelAutostart === true;
}

let state: ModelSelection = autostart()
  ? { zhipu: true, deepseek: false, token: "browser-test-token", expiresAt: null }
  : INITIAL;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function getSnapshot() { return state; }

export function useModelSelection() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** 当前真正生效的模型：两个都开用 DeepSeek；都没开返回 null（此时不允许发请求）。 */
export function activeModel(value: ModelSelection = state): ModelId | null {
  if (!value.token) return null;
  if (value.deepseek) return "deepseek";
  if (value.zhipu) return "zhipu";
  return null;
}

/** 发请求时取的凭证 + 模型。 */
export function currentModelRequest(): { model: ModelId; token: string } | null {
  const model = activeModel();
  if (!model || !state.token) return null;
  return { model, token: state.token };
}

/** 只用于发送链路：SSR / 测试环境里没有 store 也能拿到 null。 */
export function getModelToken(): string | null {
  return state.token;
}

/** 关闭开关：不需要密码，顺手把凭证清掉（两个都关就等于这一轮解锁作废）。 */
export function disableModel(id: ModelId) {
  if (!state[id]) return;
  const next = { ...state, [id]: false };
  if (!next.zhipu && !next.deepseek) {
    next.token = null;
    next.expiresAt = null;
  }
  state = next;
  emit();
}

/** 重新打开模型后必须重新输密码，所以这里只做「重置到默认」用。 */
export function resetModels() {
  state = INITIAL;
  emit();
}

export type UnlockResult = { ok: true } | { ok: false; error: string };

/**
 * 校验 6 位密码并打开某个模型。
 * 校验成功才置为开启；失败保持关闭并把服务端文案带回去给弹窗展示。
 */
export async function unlockModel(id: ModelId, password: string): Promise<UnlockResult> {
  let response: Response;
  try {
    response = await fetch("/api/model", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
  } catch {
    return { ok: false, error: "网络异常，请重试" };
  }

  const data = await response.json().catch(() => ({} as { ok?: boolean; token?: string; expiresAt?: number; error?: string }));
  if (!response.ok || !data?.token) {
    return { ok: false, error: data?.error ?? `服务返回 ${response.status}` };
  }

  state = {
    ...state,
    [id]: true,
    token: data.token,
    expiresAt: typeof data.expiresAt === "number" ? data.expiresAt : null,
  };
  emit();
  return { ok: true };
}

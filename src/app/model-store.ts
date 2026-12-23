import { useSyncExternalStore } from "react";

// 非演示模式的访问凭证（原来「用户菜单「模型」开关」的密码换来的凭证）。
//
// 规则（2026-12-11 用户明确）：
// ・「模型」入口已从头像菜单移除；密码验证挪到「退出演示模式」上
// ・退出演示模式必须先用现有 6 位字母数字密码弹窗验证，验证成功才切换；取消 / 失败保持演示模式
// ・验证成功后服务端签发短期 HMAC 凭证，前端把它连同过期时间持久化到 localStorage，
//   这样「有效期内刷新页面」无需重新输密码；凭证过期即清除，回到演示模式
// ・凭证缺少 / 损坏 / 过期的 expiresAt 一律视为无效并清除，绝不当作永久有效
// ・验证过程中关闭弹窗（取消）时，即使请求随后成功也不能切换模式或保存凭证
//
// 密码和签名密钥只存在服务端，前端永远拿不到明文，也拿不到「已解锁」的开关状态：
// 校验通过后签发的凭证不透明、有时效，/api/chat 必须带着它才允许调用模型。
// 非演示模式默认走 DeepSeek 优先、失败降级智谱（由服务端 resolveChatModels 决定）。

export type ModelAccess = {
  token: string | null;
  expiresAt: number | null;
};

const STORAGE_KEY = "wb:model-access";

/** expiresAt 必须是「未来的有限数字」：缺失 / NaN / 字符串 / 过期都算无效。 */
function isValidExpiresAt(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > Date.now();
}

// 仅浏览器回归用：页面脚本运行前把 window.__wbModelAutostart 置真，跳过「输入密码」这一步。
// 凭证只是本地占位，真实服务端仍会校验，不会开后门。
function autostart(): boolean {
  return typeof window !== "undefined"
    && (window as unknown as { __wbModelAutostart?: boolean }).__wbModelAutostart === true;
}

/** 从 localStorage 读取持久化凭证；过期 / 损坏 / 缺失都视为无凭证并顺手清理。 */
function readPersisted(): ModelAccess {
  if (typeof window === "undefined") return { token: null, expiresAt: null };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { token: null, expiresAt: null };
    const parsed = JSON.parse(raw) as { token?: unknown; expiresAt?: unknown };
    const token = typeof parsed.token === "string" && parsed.token ? parsed.token : null;
    const expiresAt = parsed.expiresAt;
    if (!token || !isValidExpiresAt(expiresAt)) {
      window.localStorage.removeItem(STORAGE_KEY);
      return { token: null, expiresAt: null };
    }
    return { token, expiresAt };
  } catch (error) {
    console.error("Failed to read model access:", error);
    try { window.localStorage.removeItem(STORAGE_KEY); } catch (storageError) { console.error("Failed to clear model access:", storageError); }
    return { token: null, expiresAt: null };
  }
}

function writePersisted(next: ModelAccess): void {
  try {
    if (next.token) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ token: next.token, expiresAt: next.expiresAt }));
    } else {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // 隐私模式 / 配额满：忽略，不打断主流程。
  }
}

let state: ModelAccess = autostart()
  ? { token: "browser-test-token", expiresAt: Date.now() + 3600_000 }
  : readPersisted();

// 演示模式凭证：服务端 /api/model/demo 签发、scope:"demo"（只允许智谱）、无需密码。
// 与完整凭证分开存储，刷新后仍有缓存，过期自动重新签发。
// 即使浏览器持有完整凭证（非演示解锁），演示模式也只认这份 demo 凭证，不会因此调 DeepSeek。
const DEMO_STORAGE_KEY = "wb:demo-model-access";

function readDemoPersisted(): ModelAccess {
  if (typeof window === "undefined") return { token: null, expiresAt: null };
  try {
    const raw = window.localStorage.getItem(DEMO_STORAGE_KEY);
    if (!raw) return { token: null, expiresAt: null };
    const parsed = JSON.parse(raw) as { token?: unknown; expiresAt?: unknown };
    const token = typeof parsed.token === "string" && parsed.token ? parsed.token : null;
    const expiresAt = parsed.expiresAt;
    if (!token || !isValidExpiresAt(expiresAt)) {
      window.localStorage.removeItem(DEMO_STORAGE_KEY);
      return { token: null, expiresAt: null };
    }
    return { token, expiresAt };
  } catch (error) {
    console.error("Failed to read demo model access:", error);
    try { window.localStorage.removeItem(DEMO_STORAGE_KEY); } catch (storageError) { console.error("Failed to clear demo model access:", storageError); }
    return { token: null, expiresAt: null };
  }
}

function writeDemoPersisted(next: ModelAccess): void {
  try {
    if (next.token) {
      window.localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify({ token: next.token, expiresAt: next.expiresAt }));
    } else {
      window.localStorage.removeItem(DEMO_STORAGE_KEY);
    }
  } catch {
    // 隐私模式 / 配额满：忽略，不打断主流程。
  }
}

let demoState: ModelAccess = autostart()
  ? { token: "browser-test-token", expiresAt: Date.now() + 3600_000 }
  : readDemoPersisted();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function getSnapshot() { return state; }

export function useModelAccess() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** 凭证是否仍有效（token 存在且 expiresAt 是未来的有限数字）。 */
export function hasValidModelAccess(): boolean {
  if (!state.token) return false;
  return isValidExpiresAt(state.expiresAt);
}

/** 发请求时取的凭证 + 默认模型（非演示模式默认 DeepSeek，服务端会降级到智谱）。 */
export function currentModelRequest(): { model: "deepseek"; token: string } | null {
  if (!hasValidModelAccess() || !state.token) return null;
  return { model: "deepseek", token: state.token };
}

/** 只用于发送链路：SSR / 测试环境里没有 store 也能拿到 null。 */
export function getModelToken(): string | null {
  return hasValidModelAccess() ? state.token : null;
}

export type DemoModelRequest = { model: "zhipu"; token: string };

/** 演示凭证是否仍有效（token 存在且 expiresAt 是未来的有限数字）。 */
export function hasDemoModelAccess(): boolean {
  if (!demoState.token) return false;
  return isValidExpiresAt(demoState.expiresAt);
}

/** 演示模式下要发的请求：只允许智谱，凭证来自 /api/model/demo。 */
export function currentDemoModelRequest(): DemoModelRequest | null {
  if (!hasDemoModelAccess() || !demoState.token) return null;
  return { model: "zhipu", token: demoState.token };
}

/** 演示凭证的拿取结果：要么拿到请求，要么带着失败原因返回，方便界面说清为什么跑不了。 */
export type DemoModelOutcome = { request: DemoModelRequest } | { error: string };

/**
 * 确保演示凭证可用：命中缓存直接返回，否则请求 /api/model/demo（无需密码）并持久化。
 * 服务端凭证 scope:"demo"，/api/chat 校验后只允许智谱；即使浏览器持有完整凭证也不会被这里采用。
 * 失败（网络 / 服务端未配置签名密钥 / 限流 / 过期）一律不落 fallback 凭证，并把服务端给的原因带回去——
 * 只弹一句「暂时不可用」的话，服务端少配一个变量都会变成一个查不出来的死循环。
 */
export async function ensureDemoModelResult(options?: { signal?: AbortSignal }): Promise<DemoModelOutcome> {
  if (hasDemoModelAccess() && demoState.token) {
    return { request: { model: "zhipu", token: demoState.token } };
  }
  let response: Response;
  try {
    response = await fetch("/api/model/demo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: options?.signal,
    });
  } catch {
    return { error: "网络异常，未连上服务端" };
  }
  const data = await response.json().catch(() => ({} as { ok?: boolean; token?: string; expiresAt?: unknown; error?: string }));
  if (options?.signal?.aborted) return { error: "已取消" };
  const token = data.token;
  const expiresAt = data.expiresAt;
  if (!response.ok || !token || !isValidExpiresAt(expiresAt)) {
    // 服务端已经写清原因（未配置签名密钥 / 限流秒数 / 签发失败），原样带出去。
    return { error: typeof data.error === "string" && data.error ? data.error : `服务返回 ${response.status}` };
  }
  demoState = { token, expiresAt };
  writeDemoPersisted(demoState);
  emit();
  return { request: { model: "zhipu", token } };
}

/** 只要请求、不关心原因的老入口；新代码用 ensureDemoModelResult 以便把失败原因告诉用户。 */
export async function ensureDemoModelRequest(options?: { signal?: AbortSignal }): Promise<DemoModelRequest | null> {
  const outcome = await ensureDemoModelResult(options);
  return "request" in outcome ? outcome.request : null;
}

/** 清掉凭证：回到演示模式 / 退出登录 / 过期时用。 */
export function clearModelAccess() {
  state = { token: null, expiresAt: null };
  writePersisted(state);
  emit();
}

/** 清掉演示凭证（主要供测试与退出登录时彻底重置）。 */
export function clearDemoModelAccess() {
  demoState = { token: null, expiresAt: null };
  writeDemoPersisted(demoState);
  emit();
}

export type UnlockResult = { ok: true } | { ok: false; error: string };

/**
 * 校验 6 位字母数字密码并解锁非演示模式。
 * 校验成功才返回 ok 并把服务端凭证持久化（刷新后有效期内免输密码）；
 * 失败保持现状，把服务端文案带回去给弹窗展示。
 * 传入 signal 后，验证中途取消（弹窗关闭）就不会再落凭证 / 返回成功。
 */
export async function unlockRealMode(password: string, options?: { signal?: AbortSignal }): Promise<UnlockResult> {
  const signal = options?.signal;
  let response: Response;
  try {
    response = await fetch("/api/model", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
      signal,
    });
  } catch {
    if (signal?.aborted) return { ok: false, error: "已取消" };
    return { ok: false, error: "网络异常，请重试" };
  }

  const data = await response.json().catch(() => ({} as { ok?: boolean; token?: string; expiresAt?: unknown; error?: string }));
  // 中途取消：不落凭证、不返回成功
  if (signal?.aborted) return { ok: false, error: "已取消" };
  if (!response.ok || !data?.token || !isValidExpiresAt(data?.expiresAt)) {
    return { ok: false, error: data?.error ?? `服务返回 ${response.status}` };
  }

  state = { token: data.token, expiresAt: data.expiresAt };
  writePersisted(state);
  emit();
  return { ok: true };
}

// 多标签页同步：另一个标签页验证成功后写入凭证，本标签页的模块级 state 也要跟着刷新，
// 否则本页处理「wb:demo-mode=off」的 storage 事件时，会拿着过期内存态误判成「没有凭证」，
// 又把演示模式写回去，把刚验证成功的标签页也拽回演示模式。
if (typeof window !== "undefined") {
  window.addEventListener("storage", event => {
    if (event.storageArea !== window.localStorage) return;
    if (event.key !== STORAGE_KEY && event.key !== DEMO_STORAGE_KEY && event.key !== null) return;
    state = readPersisted();
    demoState = readDemoPersisted();
    emit();
  });
}

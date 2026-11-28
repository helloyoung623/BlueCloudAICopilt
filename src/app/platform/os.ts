/**
 * 平台探测：只关心「Windows 与否」，供 CSS 变量按系统切换字重。
 * 优先使用 navigator.userAgentData.platform（Chromium 提供），没有或无法识别时回退 userAgent。
 */

export type DetectedOs = "win" | "mac" | "ios" | "android" | "linux" | "unknown";

function fromPlatform(platform: string): DetectedOs {
  if (/windows/i.test(platform)) return "win";
  if (/macos|mac os/i.test(platform)) return "mac";
  if (/ios/i.test(platform)) return "ios";
  if (/android/i.test(platform)) return "android";
  if (/linux/i.test(platform)) return "linux";
  return "unknown";
}

function fromUserAgent(ua: string): DetectedOs {
  if (/windows/i.test(ua)) return "win";
  // iPadOS 桌面模式 UA 自称 Macintosh，先判断触屏设备
  if (/iphone|ipad|ipod/i.test(ua)) return "ios";
  if (/android/i.test(ua)) return "android";
  if (/macintosh|mac os x/i.test(ua)) return "mac";
  if (/linux|x11/i.test(ua)) return "linux";
  return "unknown";
}

/** 纯函数：根据 UA 信息识别系统，不做任何 DOM 操作。 */
export function detectOs(userAgent: string | undefined | null, uaDataPlatform: string | undefined | null): DetectedOs {
  const platformResult = fromPlatform(String(uaDataPlatform ?? ""));
  if (platformResult !== "unknown") return platformResult;
  return fromUserAgent(String(userAgent ?? ""));
}

type NavigatorWithUaData = Navigator & { userAgentData?: { platform?: string } };

/** 在 React 渲染前调用：Windows 时在 html 上打标记，其余平台不设置。 */
export function applyOsMarker(): void {
  if (typeof document === "undefined") return;
  const nav = typeof navigator === "undefined" ? undefined : (navigator as NavigatorWithUaData);
  const os = detectOs(nav?.userAgent, nav?.userAgentData?.platform);
  if (os === "win") document.documentElement.dataset.os = "win";
}

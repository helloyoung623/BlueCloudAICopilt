// 「定位到消息位置」的目标高亮：资料库文件卡片、任务产物面板、聊天消息、自动化运行记录共用这一套观感。
//
// 统一的闪烁节奏：浅蓝 → 原底色 → 浅蓝 → 原底色（落位瞬间就是浅蓝），两次柔和呼吸。
// 高亮蓝与「导航定位消息」的高亮同色（#EBF4FF），只改 LOCATE_FLASH_BG 即可全局生效。
// 同一时刻只允许一处高亮：连点 / 两个定位入口先后触发时，后来者接管，前一处立即熄灭。
//
// 聊天气泡的底色由 CSS 变量 --user-bubble-bg 驱动（折叠遮罩的渐变也用它），
// 所以闪烁同时动画这个变量，保证气泡与折叠处下半截一起变色。

/** 定位高亮色：与导航定位消息的高亮一致，不要在这里之外再硬编码别的蓝。 */
export const LOCATE_FLASH_BG = "#EBF4FF";
/** 文件卡片 / 聊天气泡未高亮时的底灰。 */
export const LOCATE_CARD_REST_BG = "var(--bc-bg-gray-default)";
/** The bubble and its fold gradient must be opaque. */
export const LOCATE_BUBBLE_REST_BG = "var(--bc-bg-gray-default-opaque)";
/** 行内没有气泡时（例如落在 AI 产物行）退回整行闪烁，未高亮时就是页面白底。 */
export const LOCATE_SURFACE_REST_BG = "#ffffff";
/** 一次完整闪烁（两次呼吸）的时长。 */
export const LOCATE_FLASH_MS = 1800;
/** 两次亮起之间，关键帧按总时长计的原底色停留。 */
const LOCATE_FLASH_PAUSE_MS = 120;

/** 聊天气泡当前底色（折叠遮罩的渐变也读它）。 */
const BUBBLE_BG_VAR = "--user-bubble-bg";

const LOCATE_BLINK_OPTIONS: KeyframeAnimationOptions = { duration: LOCATE_FLASH_MS, easing: "ease-in-out" };

// 节奏（定位到就位后立刻开始）：蓝 → 灰 → 蓝 → 灰。
// 落位瞬间必须已经是浅蓝，不能先闪一下原来的灰再变蓝。
const BLINK_STEPS: Array<[number, "flash" | "rest"]> = [
  [0, "flash"],
  [0.28, "flash"],
  [0.42, "rest"],
  [0.42 + LOCATE_FLASH_PAUSE_MS / LOCATE_FLASH_MS, "rest"],
  [0.64, "flash"],
  [0.86, "flash"],
  [1, "rest"],
];

function blinkKeyframes(restColor: string): Keyframe[] {
  return BLINK_STEPS.map(([offset, state]) => {
    const color = state === "flash" ? LOCATE_FLASH_BG : restColor;
    return {
      offset,
      backgroundColor: color,
      [BUBBLE_BG_VAR]: color,
    };
  });
}

type ActiveFlash = {
  element: HTMLElement;
  animation?: Animation;
  restTimer?: number;
  inlineApplied: boolean;
};

/** 同一时刻只保留一处高亮，后来者接管。 */
let activeFlash: ActiveFlash | null = null;

function resetFlash(flash: ActiveFlash | null) {
  if (!flash) return;
  flash.animation?.cancel();
  if (flash.restTimer !== undefined) window.clearTimeout(flash.restTimer);
  if (flash.inlineApplied) flash.element.style.backgroundColor = "";
}

function reducedMotion(): boolean {
  return typeof window !== "undefined"
    && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

function blink(target: Element | null | undefined, restColor: string): boolean {
  // 先熄掉上一次：连点两个文件、或自动化与资料库先后定位时，不能两处同时亮。
  resetFlash(activeFlash);
  activeFlash = null;

  if (!target || typeof (target as HTMLElement).animate !== "function") return false;
  const element = target as HTMLElement;

  if (reducedMotion()) {
    // 不做闪烁：直接停在浅蓝底同样时长，再回到原样，保证「定位到了」仍然可感知。
    element.style.backgroundColor = LOCATE_FLASH_BG;
    const flash: ActiveFlash = { element, inlineApplied: true };
    flash.restTimer = window.setTimeout(() => {
      element.style.backgroundColor = "";
      if (activeFlash === flash) activeFlash = null;
    }, LOCATE_FLASH_MS);
    activeFlash = flash;
    return true;
  }

  const flash: ActiveFlash = {
    element,
    // fill 保持 none：动画结束后自动回到元素自身样式，不给元素留内联样式。
    animation: element.animate(blinkKeyframes(restColor), LOCATE_BLINK_OPTIONS),
    inlineApplied: false,
  };
  activeFlash = flash;
  return true;
}

/** 给目标文件卡片播一次定位闪烁；元素不可用或环境不支持动画时静默跳过。 */
export function flashLocatedFileCard(card: Element | null | undefined): boolean {
  return blink(card, LOCATE_CARD_REST_BG);
}

/**
 * 给被定位的聊天消息播同一套闪烁——时间轴（导航）定位与自动化运行记录定位都用它。
 * 传消息行即可，内部取行内的 .user-message 气泡容器：亮的是气泡本身（右对齐、圆角、内容宽度），
 * 不会把整行铺成一条蓝带；行内没有气泡时才退回整行。
 */
export function flashLocatedMessageRow(row: Element | null | undefined): boolean {
  if (!row) return false;
  const bubble = row.querySelector<HTMLElement>(".user-message");
  return blink(bubble ?? (row as HTMLElement), bubble ? LOCATE_BUBBLE_REST_BG : LOCATE_SURFACE_REST_BG);
}

/** 运行记录图钉定位的闪烁目标：AI 消息取「正文 + 产物」容器，用户消息取气泡，都没有则整行。 */
export function resolveRunLocateTarget(row: Element): { element: HTMLElement; restColor: string } {
  const body = row.querySelector<HTMLElement>(".ai-locate-body");
  if (body) return { element: body, restColor: LOCATE_SURFACE_REST_BG };
  const bubble = row.querySelector<HTMLElement>(".user-message");
  if (bubble) return { element: bubble, restColor: LOCATE_BUBBLE_REST_BG };
  return { element: row as HTMLElement, restColor: LOCATE_SURFACE_REST_BG };
}

/**
 * 自动化运行记录图钉定位专用：AI 消息只高亮「正文 + 产物」容器（.ai-locate-body），
 * 容器已用 -m-8 / p-[var(--bc-space-32)] 把底色四周外扩 8px，操作项与延展问题都在容器外、不进高亮。
 * 只有时间轴 / 资料库等其它定位入口仍走 flashLocatedMessageRow（整行或气泡）。
 * 用户消息没有正文容器，仍高亮气泡；都没有时退回整行。
 */
export function flashLocatedRunMessage(row: Element | null | undefined): boolean {
  if (!row) return false;
  const { element, restColor } = resolveRunLocateTarget(row);
  return blink(element, restColor);
}

/** 主动熄灭当前高亮（切换会话、离开视图时用），避免高亮残留在别处。 */
export function clearLocatedFlash() {
  resetFlash(activeFlash);
  activeFlash = null;
}

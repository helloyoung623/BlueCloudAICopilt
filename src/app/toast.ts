import { toast as sonner, type ExternalToast } from "sonner";

// 全局只保留一条状态提示 toast：所有调用共用同一个 id，新提示直接替换旧的那条，
// 不会再出现两条 toast 同时挂在页面上的情况。调用方传进来的分组 id 会被忽略。
export const SINGLE_TOAST_ID = "app-status-toast";

// 默认停留时长与 sonner 一致（4s）。替换同 id toast 时 sonner 不会自己重置倒计时，
// 这里让每次调用的 duration 略有变化，强制它按完整时长重新计时。
const DEFAULT_DURATION = 4000;
let sequence = 0;

function singleToastOptions(options?: ExternalToast): ExternalToast {
  sequence += 1;
  const baseDuration = options?.duration ?? DEFAULT_DURATION;
  return {
    // Sonner 会合并同 id 的选项，下一条状态不能保留上一条的操作按钮。
    action: undefined,
    ...options,
    id: SINGLE_TOAST_ID,
    duration: baseDuration + (sequence % 1000) / 1000,
  };
}

// Capture the currently displayed status; a completed asynchronous retry
// may clear its own old error but must not clear a newer unrelated status.
export function currentToastDismissal(): () => void {
  const captured = sequence;
  return () => { if (captured === sequence) sonner.dismiss(SINGLE_TOAST_ID); };
}

type Message = Parameters<typeof sonner>[0];

export const toast = Object.assign(
  (message: Message, options?: ExternalToast) => sonner(message, singleToastOptions(options)),
  {
    success: (message: Message, options?: ExternalToast) => sonner.success(message, singleToastOptions(options)),
    error: (message: Message, options?: ExternalToast) => sonner.error(message, singleToastOptions(options)),
    info: (message: Message, options?: ExternalToast) => sonner.info(message, singleToastOptions(options)),
    warning: (message: Message, options?: ExternalToast) => sonner.warning(message, singleToastOptions(options)),
    message: (message: Message, options?: ExternalToast) => sonner.message(message, singleToastOptions(options)),
    loading: (message: Message, options?: ExternalToast) => sonner.loading(message, singleToastOptions(options)),
    custom: (jsx: Parameters<typeof sonner.custom>[0], options?: ExternalToast) => sonner.custom(jsx, singleToastOptions(options)),
    dismiss: sonner.dismiss,
  },
);

import { toast } from "../toast";

/**
 * 白底胶囊通知 + 一个蓝色文字操作（Figma 9244:31284「Action toast」）。
 *
 * 归档的「撤销」和加入导航的「自定义导航」都用这一份：
 * 绿色对勾 24、文字 14/22、右侧蓝色按钮，圆形描边 #38E38A，
 * 少写一份就不会出现两处样式慢慢漂移。
 */
export function showActionToast({
  message,
  actionLabel,
  onAction,
  duration = 5000,
}: {
  message: string;
  actionLabel: string;
  onAction: () => void;
  duration?: number;
}) {
  const id = toast.custom(() => (
    <div
      data-action-toast
      className="flex h-[44px] items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-full)] border border-[var(--bc-functional-success-default)] bg-[var(--bc-bg-gray-container)] pl-[var(--bc-space-s2)] pr-[var(--bc-space-s4)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
    >
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" className="shrink-0" aria-hidden>
        <circle cx="12" cy="12" r="10" fill="var(--bc-functional-success-default)" />
        <path d="M7.6 12.3l2.9 2.9 5.9-6.4" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="min-w-0 flex-1 whitespace-nowrap text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">
        {message}
      </span>
      <button
        type="button"
        data-action-toast-action
        onClick={() => { toast.dismiss(id); onAction(); }}
        className="-mx-[var(--bc-space-s1)] shrink-0 cursor-pointer rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s1)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-color-default)] transition-colors hover:bg-[var(--bc-bg-color-low-hover)]"
      >
        {actionLabel}
      </button>
    </div>
  ), { duration });
  return id;
}

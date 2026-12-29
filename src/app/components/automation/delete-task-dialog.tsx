import { Dialog, DialogClose, DialogContent, DialogTitle } from "../ui/dialog";
import { useLocale } from "../../i18n";

// ============================================================================
// 删除自动化任务确认弹窗（Figma 9877:63376）：风险提示
// 480 宽 / 8 圆角；标题行（24 删除图标 + 20/28 Medium「确定删除？」+ 右上关闭）、
// 风险文案左缩进 48 与标题文字对齐、底部右对齐「取消 / 确定」。
// 确认后由上层真正删除任务。
// ============================================================================
export function DeleteTaskDialog({ open, taskTitle, onOpenChange, onConfirm }: {
  open: boolean;
  taskTitle: string;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const { t, locale } = useLocale();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="w-[480px] max-w-[calc(100%-32px)] gap-[var(--bc-space-none)] overflow-hidden rounded-[var(--bc-radius-r3)] border-0 bg-white p-[var(--bc-space-none)] shadow-[0_0_12px_rgba(0,0,0,0.08)] sm:max-w-[calc(100%-32px)] [&>button]:hidden"
      >
        <div className="flex items-center gap-[var(--bc-space-s2)] px-[var(--bc-space-s4)] pt-[var(--bc-space-s6)]">
          <img src="/assets/dialog-delete-icon.svg" alt="" className="size-[24px] shrink-0" />
          <DialogTitle className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s4)] font-medium leading-[var(--bc-line-height-default-h4)] tracking-[0.001em] text-[color:var(--bc-content-primary)]">
            {locale === "en" ? "Delete this task?" : "确定删除？"}
          </DialogTitle>
          <DialogClose asChild>
            <button
              type="button"
              aria-label={t("关闭删除任务弹窗")}
              className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]"
            >
              <img src="/assets/search-dialog-close.svg" alt="" className="size-[20px]" />
            </button>
          </DialogClose>
        </div>
        <p className="px-[var(--bc-space-s4)] pb-[var(--bc-space-none)] pl-[var(--bc-space-s8)] pt-[var(--bc-space-s4)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">
          {locale === "en"
            ? `Are you sure you want to delete “${taskTitle}”? This action cannot be undone. It will no longer run automatically.`
            : `确定要删除「${taskTitle}」吗？此操作无法撤销。删除后不再自动执行。`}
        </p>
        <div className="flex items-center justify-end gap-[var(--bc-space-s6)] px-[var(--bc-space-s4)] pb-[var(--bc-space-s4)] pt-[var(--bc-space-s4)]">
          <DialogClose asChild>
            <button
              type="button"
              className="cursor-pointer rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s1)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)]"
            >
              {t("取消")}
            </button>
          </DialogClose>
          <DialogClose asChild>
            <button
              type="button"
              onClick={onConfirm}
              className="cursor-pointer rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-s4)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)]"
            >
              {t("确定")}
            </button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}


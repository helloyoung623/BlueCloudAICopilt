import { useLocale } from "../i18n";
import { DialogClose, DialogTitle } from "./ui/dialog";
import "./library-view.css";

// The Library and project lists share exactly the same confirmation UI.
export const fileDeleteDialogClass = "library-surface library-dialog w-[calc(100%-32px)] max-w-[480px] gap-[var(--bc-space-none)] overflow-hidden border-0 bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-none)] shadow-[0_0_12px_rgba(0,0,0,0.08)] rounded-[var(--bc-radius-r3)]";

export function FileDeleteConfirmation({ name, source = false, onConfirm }: {
  name: string;
  source?: boolean;
  onConfirm: () => void;
}) {
  const { t, locale } = useLocale();
  return <>
    <div className="flex items-center gap-[var(--bc-space-s2)] px-[var(--bc-space-s4)] pt-[var(--bc-space-s6)]">
      <img src="/assets/dialog-delete-icon.svg" alt="" className="size-[24px] shrink-0" />
      <DialogTitle className="flex-1 text-[length:var(--bc-font-size-default-s4)] font-medium leading-[var(--bc-line-height-default-h4)] tracking-[0.001em] text-[color:var(--bc-content-primary)]">{t(source ? "确认删除？" : "确定删除？")}</DialogTitle>
      <DialogClose aria-label={t("关闭")} className="relative flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]">
        <img src="/assets/search-dialog-close.svg" alt="" className="size-[20px]" />
      </DialogClose>
    </div>
    <p className="px-[var(--bc-space-s4)] pb-[var(--bc-space-none)] pl-[var(--bc-space-s8)] pt-[var(--bc-space-s4)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{source ? t("删除“{name}”吗？删除后，项目内所有成员将无法再引用此文件，且操作不可恢复。").replace("{name}", () => name) : locale === "en" ? `${t("确认删除文件")}${name}${t("删除后将不可恢复。")}` : `确认删除“${name}”吗？删除后将不可恢复。`}</p>
    <div className="flex items-center justify-end gap-[var(--bc-space-s6)] px-[var(--bc-space-s4)] pb-[var(--bc-space-s4)] pt-[var(--bc-space-s6)]">
      <DialogClose asChild><button type="button" className="rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s1)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)]">{t("取消")}</button></DialogClose>
      <button type="button" onClick={onConfirm} className="rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-s4)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)]">{t("确定")}</button>
    </div>
  </>;
}

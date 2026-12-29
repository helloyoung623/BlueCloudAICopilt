import { useEffect, useRef, useState, type FormEvent } from "react";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "./ui/dialog";
import { useLocale } from "../i18n";
import { clampWorkbenchName, WORKBENCH_NAME_MAX_LENGTH } from "../workbench/navigation-store";

/**
 * 工作台「编辑信息」弹窗 — Figma 10427:65959 / 10427:66750。
 *
 * 720 宽、12 圆角；标题「编辑信息」16/24 Medium + 右上关闭；
 * 内容区只有「名称」一项：图标按钮（点开 16 宫格图标面板）+ 输入框（10 字上限）；
 * 底部取消 / 确定。名字为空时确定禁用（设计稿里的浅蓝态）。
 */

export const WORKBENCH_ICONS = [
  { id: "app", label: "应用", src: "/assets/workbench-icon-app.svg" },
  { id: "book", label: "文档", src: "/assets/workbench-icon-book.svg" },
  { id: "user", label: "个人", src: "/assets/workbench-icon-user.svg" },
  { id: "group", label: "小组", src: "/assets/workbench-icon-group.svg" },
  { id: "team", label: "团队", src: "/assets/workbench-icon-team.svg" },
  { id: "table", label: "表格", src: "/assets/workbench-icon-table.svg" },
  { id: "date", label: "日期", src: "/assets/workbench-icon-date.svg" },
  { id: "region", label: "地区", src: "/assets/workbench-icon-region.svg" },
  { id: "goods", label: "商品", src: "/assets/workbench-icon-goods.svg" },
  { id: "phone", label: "电话", src: "/assets/workbench-icon-phone.svg" },
  { id: "mail", label: "邮件", src: "/assets/workbench-icon-mail.svg" },
  { id: "webhook", label: "集成", src: "/assets/workbench-icon-webhook.svg" },
  { id: "upload", label: "上传", src: "/assets/workbench-icon-upload.svg" },
  { id: "company", label: "公司", src: "/assets/workbench-icon-company.svg" },
  { id: "global", label: "全球", src: "/assets/workbench-icon-global.svg" },
  { id: "bot", label: "智能体", src: "/assets/workbench-icon-bot.svg" },
] as const;

export function workbenchIconSrc(icon?: string | null) {
  return WORKBENCH_ICONS.find(item => item.id === icon)?.src ?? WORKBENCH_ICONS[0].src;
}

export function WorkbenchInfoDialog({ open, onOpenChange, name, icon, onConfirm }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  icon?: string | null;
  onConfirm: (name: string, icon: string) => void;
}) {
  const { t } = useLocale();
  const [draftName, setDraftName] = useState("");
  const [draftIcon, setDraftIcon] = useState<string>(WORKBENCH_ICONS[0].id);
  const [iconPanelOpen, setIconPanelOpen] = useState(false);
  const iconButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    setDraftName(clampWorkbenchName(name));
    setDraftIcon(icon ?? WORKBENCH_ICONS[0].id);
    setIconPanelOpen(false);
    // 只在打开时重置草稿：输入过程中父组件的 name 不会变
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!iconPanelOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (iconButtonRef.current?.contains(target) || target.closest("[data-workbench-icon-panel]")) return;
      setIconPanelOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setIconPanelOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [iconPanelOpen]);

  // 名字一律压到 10 字内（模型起的长标题打开弹窗时也先截断），计数器不会超过上限
  const valid = draftName.trim().length > 0;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!valid) return;
    onConfirm(draftName.trim(), draftIcon);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="w-[720px] max-w-[calc(100%-32px)] gap-[var(--bc-space-none)] overflow-visible rounded-[var(--bc-radius-r4)] border-0 bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-none)] shadow-[0_0_12px_rgba(0,0,0,0.08)] sm:max-w-[calc(100%-32px)] [&>button]:hidden"
      >
        <form onSubmit={submit}>
          {/* 标题 */}
          <div className="flex items-center justify-between px-[var(--bc-space-s6)] py-[var(--bc-space-s4)]">
            <DialogTitle className="text-[length:var(--bc-font-size-default-s3)] font-medium leading-[var(--bc-line-height-default-h3)] tracking-[0.001em] text-[color:var(--bc-content-primary)]">
              {t("编辑信息")}
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                aria-label={t("关闭编辑信息弹窗")}
                className="flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]"
              >
                <img src="/assets/search-dialog-close.svg" alt="" className="size-[16px]" />
              </button>
            </DialogClose>
          </div>

          {/* 名称字段：图标面板打开时底部让出空间，避免盖住取消 / 确定 */}
          <div className="px-[var(--bc-space-s3)] pt-[var(--bc-space-s4)]">
            <div className={iconPanelOpen ? "pb-[120px]" : "pb-[var(--bc-space-s6)]"}>
              <p className="pl-[var(--bc-space-s3)] text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] tracking-[0.001em] text-[color:var(--bc-content-secondary)]">
                {t("名称")}
              </p>
              <div className="relative flex items-center gap-[var(--bc-space-s2)] px-[var(--bc-space-s3)] pt-[var(--bc-space-s2)]">
                <button
                  ref={iconButtonRef}
                  type="button"
                  aria-label={t("选择图标")}
                  aria-expanded={iconPanelOpen}
                  onClick={() => setIconPanelOpen(open => !open)}
                  className="flex size-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] bg-white hover:bg-[var(--bc-bg-gray-hover)]"
                >
                  <img src={workbenchIconSrc(draftIcon)} alt="" className="size-[16px]" />
                </button>
                {iconPanelOpen && (
                  <div
                    data-workbench-icon-panel=""
                    className="absolute left-[12px] top-[44px] z-[60] rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-s4)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
                  >
                    <div className="grid grid-cols-8 gap-[var(--bc-space-s3)]">
                      {WORKBENCH_ICONS.map(item => (
                        <button
                          key={item.id}
                          type="button"
                          title={t(item.label)}
                          aria-label={t(item.label)}
                          aria-pressed={draftIcon === item.id}
                          onClick={() => { setDraftIcon(item.id); setIconPanelOpen(false); }}
                          className={`flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)] ${draftIcon === item.id ? "bg-[var(--bc-bg-gray-hover)]" : ""}`}
                        >
                          <img src={item.src} alt="" className="size-[16px]" />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="flex h-[32px] min-w-0 flex-1 items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] px-[var(--bc-space-s3)] focus-within:border-[var(--bc-line-color-default)]">
                  <input
                    autoFocus
                    value={draftName}
                    onChange={event => setDraftName(clampWorkbenchName(event.target.value))}
                    maxLength={WORKBENCH_NAME_MAX_LENGTH}
                    placeholder={t("请输入工作台名称")}
                    aria-label={t("工作台名称")}
                    className="min-w-0 flex-1 bg-transparent text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] outline-none placeholder:text-[color:var(--bc-content-quaternary)]"
                  />
                  <span className="shrink-0 text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-tertiary)]">
                    {Array.from(draftName).length}/{WORKBENCH_NAME_MAX_LENGTH}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* 底部操作区 */}
          <div className="flex items-center justify-end gap-[var(--bc-space-s6)] border-t border-[var(--bc-line-gray-light)] px-[var(--bc-space-s6)] py-[var(--bc-space-s6)]">
            <DialogClose asChild>
              <button
                type="button"
                className="cursor-pointer rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s1)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)]"
              >
                {t("取消")}
              </button>
            </DialogClose>
            <button
              type="submit"
              disabled={!valid}
              className={`cursor-pointer rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s4)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] ${
                valid
                  ? "bg-[var(--bc-bg-color-full-default)] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)]"
                  : "cursor-not-allowed bg-[var(--bc-bg-color-full-disabled)] text-[color:var(--bc-content-fixed-white-secondary)]"
              }`}
            >
              {t("确定")}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

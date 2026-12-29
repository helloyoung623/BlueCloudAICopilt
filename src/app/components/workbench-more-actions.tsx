import { cloudConversationAccount } from "../chat/cloud-conversations";
import { getDemoMode } from "../mode-data";
import { toast } from "../toast";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale } from "../i18n";
import { OperationMenu } from "./operation-menu";
import { SmallTip } from "./task-artifacts";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "./ui/dialog";
import { WorkbenchInfoDialog } from "./workbench-info-dialog";
import { playWorkbenchAddToNavFly } from "./workbench-nav-fly";
import {
  addNavWorkbench,
  clampWorkbenchName,
  hasNavWorkbench,
  removeNavWorkbench,
  renameNavWorkbenchSpec,
  setMoreNavSelected,
  setNavFlyActive,
  updateNavWorkbench,
  useNavWorkbenchIcon,
  useNavWorkbenches,
} from "../workbench/navigation-store";
import type { PageSpec } from "../workbench/spec";

/**
 * 工作台「更多」操作（Figma 10427:66147）：编辑信息 / 添加到导航（已加入则取消导航） / 删除。
 *
 * 右侧工作台面板标题栏与回答下方的工作台卡片共用这一套菜单与弹窗：
 * 两边用各自的数据属性区分（panel / card），菜单文案、图标、导航与删除语义完全一致。
 */
type Scope = "panel" | "card";
type MoreItem = { id: string; label: string; icon: string; onSelect: () => void };

export function WorkbenchMoreActions({
  scope,
  workbenchKey,
  name,
  spec,
  onRename,
  onDelete,
  hidden = false,
  triggerClassName = "",
  onMenuChange,
}: {
  scope: Scope;
  /** artifactId，或 spec 路径下由结构算出的稳定 key */
  workbenchKey: string | null;
  name: string;
  /** spec 路径：加入导航时把结构快照一起存进去 */
  spec?: PageSpec | null;
  /** 编辑信息确定：改标题 / 图标，由调用方同步 Artifact 与面板 */
  onRename?: (name: string, icon: string) => void;
  /** 删除确认后：调用方清 Artifact / 消息卡片 / 面板 */
  onDelete?: () => void;
  /** 生成中 / 编辑态不出现「更多」 */
  hidden?: boolean;
  /** 卡片 hover 显现用 */
  triggerClassName?: string;
  onMenuChange?: (open: boolean) => void;
}) {
  const { t } = useLocale();
  const moreRef = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [infoDialogOpen, setInfoDialogOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const navWorkbenches = useNavWorkbenches();
  const inNavigation = Boolean(workbenchKey && navWorkbenches.some(item => item.id === workbenchKey));
  const icon = useNavWorkbenchIcon(workbenchKey) ?? "app";

  const closeMore = useCallback(() => {
    setMoreOpen(false);
    onMenuChange?.(false);
  }, [onMenuChange]);
  const toggleMore = useCallback(() => {
    setMoreOpen(current => {
      const next = !current;
      onMenuChange?.(next);
      return next;
    });
  }, [onMenuChange]);

  useEffect(() => {
    if (hidden) closeMore();
  }, [hidden, closeMore]);

  // 换了一份工作台：收起菜单与弹窗，避免把状态带到下一个卡片
  useEffect(() => {
    closeMore();
    setInfoDialogOpen(false);
    setConfirmDelete(false);
  }, [workbenchKey, closeMore]);

  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (moreRef.current?.contains(target) || target.closest("[data-workbench-more-menu], [data-workbench-card-more-menu]")) return;
      closeMore();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      closeMore();
      moreRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [moreOpen, closeMore]);

  /** 编辑信息确定：改标题（Artifact 走调用方的 renameArtifact，spec 路径改内存结构），同步导航面板名字与图标。 */
  const commitInfo = (nextName: string, nextIcon: string) => {
    const resolved = clampWorkbenchName(nextName);
    onRename?.(resolved, nextIcon);
    if (workbenchKey) {
      updateNavWorkbench(workbenchKey, { name: resolved, icon: nextIcon });
      renameNavWorkbenchSpec(workbenchKey, resolved);
    }
  };

  /** 加入 / 取消导航：spec 路径把结构快照一起存进导航项，点条目时才能重新打开。 */
  const toggleNavigation = () => {
    if (!workbenchKey) return;
    const cloud=Boolean(!getDemoMode()&&cloudConversationAccount());
    if(cloud&&!workbenchKey.startsWith("artifact-")){toast.error("工作台尚未保存，请稍后再试");return;}
    if (hasNavWorkbench(workbenchKey)) {
      removeNavWorkbench(workbenchKey);
      return;
    }
    // 卡片上的「添加到导航」：记下当前卡片的图标块，播放飞向侧栏「更多」icon 的动效
    const sourceIcon = scope === "card"
      ? moreRef.current?.closest<HTMLElement>("[data-workbench-card]")?.querySelector<HTMLElement>("[data-workbench-card-icon]")
      : document.querySelector<HTMLElement>("[data-workbench-card-icon]");
    addNavWorkbench({
      id: workbenchKey,
      name,
      icon,
      ...(!cloud && spec ? { spec } : {}),
    });
    // 动效（滚动回顶 → 图标飞入替换 → 回弹同时换成工作台名称并描边扫光）期间压住选中灰底，
    // 全部结束后再选中「更多」并记住新工作台；不自动展开浮层，等 hover「更多」时再高亮这条工作台
    setNavFlyActive(true);
    void playWorkbenchAddToNavFly(sourceIcon, { label: name, workbenchKey }).catch(() => {}).then(() => {
      setNavFlyActive(false);
      setMoreNavSelected(workbenchKey);
    });
  };

  const moreItems: MoreItem[] = [
    {
      id: "edit",
      label: t("编辑信息"),
      icon: "/assets/workbench-menu-edit.svg",
      onSelect: () => setInfoDialogOpen(true),
    },
    {
      id: "navigation",
      label: t(inNavigation ? "取消导航" : "添加到导航"),
      icon: inNavigation ? "/assets/workbench-menu-unsubscribe.svg" : "/assets/workbench-menu-subscribe.svg",
      onSelect: toggleNavigation,
    },
    {
      id: "delete",
      label: t("删除"),
      icon: "/assets/workbench-menu-delete.svg",
      onSelect: () => setConfirmDelete(true),
    },
  ];

  const menuAttr = scope === "panel" ? "data-workbench-more-menu" : "data-workbench-card-more-menu";
  const itemAttr = scope === "panel" ? "data-workbench-more-item" : "data-workbench-card-more-item";
  const confirmAttr = scope === "panel" ? "data-workbench-delete-confirm" : "data-workbench-card-delete-confirm";

  return (
    <>
      {!hidden && (
        <SmallTip label={t("更多")}>
          <button
            ref={moreRef}
            type="button"
            onClick={event => {
              // 卡片整张可点，点「更多」不能顺手展开工作台
              event.stopPropagation();
              toggleMore();
            }}
            onKeyDown={event => {
              if (event.key === "Enter" || event.key === " ") event.stopPropagation();
            }}
            aria-label={t("更多")}
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            data-workbench-more={scope === "panel" ? "" : undefined}
            data-workbench-card-more={scope === "card" ? "" : undefined}
            className={`flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)] ${triggerClassName}`}
          >
            <img src="/assets/automation-more.svg" alt="" className="size-[16px]" />
          </button>
        </SmallTip>
      )}
      {moreOpen && !hidden && (
        <OperationMenu
          anchor={moreRef.current}
          align="end"
          gap={4}
          role="menu"
          aria-label={t("更多")}
          {...{ [menuAttr]: "" }}
          className="w-[192px] overflow-visible rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] px-[var(--bc-space-s2)] py-[var(--bc-space-s1)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        >
          <div className="flex flex-col py-[var(--bc-space-s1)]">
            {moreItems.map(item => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                {...{ [itemAttr]: item.id }}
                onClick={event => {
                  event.stopPropagation();
                  closeMore();
                  item.onSelect();
                }}
                className="flex w-full cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[calc((44px_-_var(--bc-line-height-default-h2))_/_2)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] hover:bg-[var(--bc-bg-gray-hover)]"
              >
                <img src={item.icon} alt="" className="size-[16px] shrink-0" />
                <span className="whitespace-nowrap text-[color:var(--bc-content-primary)]">{item.label}</span>
              </button>
            ))}
          </div>
        </OperationMenu>
      )}

      {/* 编辑信息：改名称 / 图标，确定后同步 Artifact 标题、消息卡片与导航面板 */}
      <WorkbenchInfoDialog
        open={infoDialogOpen}
        onOpenChange={setInfoDialogOpen}
        name={name}
        icon={icon}
        onConfirm={commitInfo}
      />

      {/* 删除确认 — Figma 10433:69236：480 宽 / 24px 16px 0 / 红色取消圆 +「确定删除？」20/28 + 右上关闭 */}
      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent
          aria-describedby={undefined}
          className="w-[480px] max-w-[calc(100%-32px)] gap-[var(--bc-space-none)] overflow-hidden rounded-[var(--bc-radius-r3)] border-0 bg-white p-[var(--bc-space-none)] shadow-[0_0_12px_rgba(0,0,0,0.08)] sm:max-w-[calc(100%-32px)] [&>button]:hidden"
        >
          <div className="flex items-center gap-[var(--bc-space-s2)] px-[var(--bc-space-s4)] pt-[var(--bc-space-s6)]">
            <img src="/assets/workbench-delete-error.svg" alt="" className="size-[24px] shrink-0" />
            <DialogTitle className="min-w-0 flex-1 text-[length:var(--bc-font-size-default-s4)] font-medium leading-[var(--bc-line-height-default-h4)] tracking-[0.001em] text-[color:var(--bc-content-primary)]">
              {t("确定删除？")}
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                aria-label={t("关闭删除工作台弹窗")}
                className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]"
              >
                <img src="/assets/search-dialog-close.svg" alt="" className="size-[20px]" />
              </button>
            </DialogClose>
          </div>
          <p className="px-[var(--bc-space-s4)] pb-[var(--bc-space-none)] pl-[var(--bc-space-s7)] pt-[var(--bc-space-s4)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.001em] text-[color:var(--bc-content-primary)]">
            {t("确认删除“{name}”吗？删除后将不可恢复。").replace("{name}", name || t("工作台"))}
          </p>
          <div className="flex items-center justify-end gap-[var(--bc-space-s6)] px-[var(--bc-space-s4)] pb-[var(--bc-space-s4)] pt-[var(--bc-space-s4)]">
            <DialogClose asChild>
              <button
                type="button"
                className="cursor-pointer rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s1)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)]"
              >
                {t("取消")}
              </button>
            </DialogClose>
            <button
              type="button"
              {...{ [confirmAttr]: "" }}
              onClick={() => {
                setConfirmDelete(false);
                onDelete?.();
              }}
              className="cursor-pointer rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-s4)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)]"
            >
              {t("确定")}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

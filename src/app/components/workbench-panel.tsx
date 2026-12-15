import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale } from "../i18n";
import { OperationMenu } from "./operation-menu";
import { SmallTip } from "./task-artifacts";
import { Ripple } from "./ripple";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "./ui/dialog";
import { WorkbenchInfoDialog } from "./workbench-info-dialog";
import { WorkspaceRenderer } from "../workbench/workspace-renderer";
import { WorkbenchDocEditor } from "../workbench/doc-editor";
import { cloneDoc, normalizeDoc, sameDoc } from "../workbench/doc-edit";
import { addNavWorkbench, clampWorkbenchName, hasNavWorkbench, removeNavWorkbench, setNavEditorOpen, updateNavWorkbench, useNavWorkbenches, useNavWorkbenchIcon, specWorkbenchKey, renameNavWorkbenchSpec, WORKBENCH_NAME_MAX_LENGTH } from "../workbench/navigation-store";
import { showActionToast } from "./action-toast";
import type { ArtifactOperation } from "../workbench/artifact";
import type { PageSpec } from "../workbench/spec";
import type { WorkbenchDoc } from "../chat/types";

/**
 * 工作台预览面板（Figma 10328:65346 右侧「工作台」）。
 * agent 构建工作台期间与对话区分栏出现：
 *   生成中 → Ripple 点阵球（Fabric Kit 浅色）+「生成中」；
 *   结构到位 → 页面交给 WorkspaceRenderer（CopilotKit surface，Artifact 的操作日志驱动）；
 *   编辑中 → 交给 WorkbenchDocEditor 编草稿，保存后追加新版本再回到 surface。
 * 标题栏：生成中只有「关闭」；结构到位后才出现「编辑」「更多」。
 *
 * 旧消息带来的 doc 仍然能画（兼容路径）；新消息只有 artifactId，由 App 传入 ops。
 * 两条路径在 WorkspaceRenderer 里收敛成同一份输出，不会画两遍。
 */

type WorkbenchMoreItem = { id: string; label: string; icon?: string; onSelect: () => void };

function WorkbenchPanel({
  doc,
  ops,
  spec,
  artifactId,
  version,
  loading = false,
  fullscreen = false,
  onClose,
  onToggleFullscreen,
  onRename,
  onSave,
  onDelete,
}: {
  doc?: WorkbenchDoc | null;
  /** Artifact 的操作日志；有它时优先回放，不用 doc 重新生成。 */
  ops?: ArtifactOperation[] | null;
  /** 模型直接给的页面结构（G1）：有它时优先于 doc / ops。 */
  spec?: PageSpec | null;
  /** 有 id 说明当前打开的是独立 Artifact，可重命名 / 编辑 / 保存。 */
  artifactId?: string | null;
  /** 当前已保存的版本号，编辑态显示「当前 v2」，让「保存」有明确落点。 */
  version?: number | null;
  loading?: boolean;
  /** 全屏：面板铺满整个主区域（对话区被盖住），标题栏右侧的「全屏」换成「收起」 */
  fullscreen?: boolean;
  onClose: () => void;
  /** 全屏 / 退出全屏。没有它时不画这个按钮（分栏以外的调用方不用感知） */
  onToggleFullscreen?: () => void;
  onRename?: (title: string) => void;
  /** 保存草稿：追加新版本后由 App 填新的 doc / ops。 */
  onSave?: (doc: WorkbenchDoc) => Promise<void> | void;
  /** 删除当前 Artifact：App 层负责确认与清状态，这里只负责发起。 */
  onDelete?: () => void;
}) {
  const { t } = useLocale();
  const generating = loading && !doc && !spec;
  // 点阵球「不动」只在真浏览器里复现（headless 里一切正常），所以让前端自己看一眼：
  // 进加载态 4s 后如果 600ms 内一帧都没出，把引擎状态报给 /api/client-diag，日志里能看原因。
  const rippleApi = useRef<{ snapshot: () => Record<string, unknown> } | null>(null);
  useEffect(() => {
    if (!generating) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const api = rippleApi.current;
      if (!api || cancelled) return;
      const before = api.snapshot() as { frames?: number };
      window.setTimeout(() => {
        if (cancelled) return;
        const after = api.snapshot() as { frames?: number };
        if ((after.frames ?? 0) - (before.frames ?? 0) > 1) return;
        void fetch("/api/client-diag", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind: "ripple-frozen", before, after, ua: navigator.userAgent }),
        }).catch(() => {});
      }, 600);
    }, 4000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [generating]);
  const moreRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const closeMore = useCallback(() => setMoreOpen(false), []);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  // 编辑态：draft 为 null 表示只读。保存 / 撤销后回到只读。
  const [draft, setDraft] = useState<WorkbenchDoc | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  // 「更多」菜单三项：编辑信息 / 添加到导航 / 删除（Figma 10411:64018 / 10427:66147）
  const [infoDialogOpen, setInfoDialogOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const navWorkbenches = useNavWorkbenches();
  // spec 路径（模型直接给页面结构）不会落成 Artifact，没有 artifactId；
  // 用结构算出的稳定 key 顶上，改名 / 加入导航对两条路径行为一致。
  const workbenchKey = artifactId ?? (spec ? specWorkbenchKey(spec) : null);
  const inNavigation = Boolean(workbenchKey && navWorkbenches.some(item => item.id === workbenchKey));
  // 图标以导航 store 的图标表为准（未加入导航的工作台也有记录），别用本地 state，
  // 否则「编辑信息」弹窗里的图标会和卡片 / 导航项对不上。
  const icon = useNavWorkbenchIcon(workbenchKey) ?? "app";

  const editing = draft !== null && Boolean(doc);
  // 与「已保存内容」逐字段比较，决定保存按钮是否可用、状态条显示什么
  const dirty = editing && doc ? !sameDoc(draft, doc) : false;

  // 换了一份 Artifact：丢掉上一条的草稿和临时状态
  useEffect(() => {
    setDraft(null);
    setSaveError(false);
    setEditingTitle(false);
    setConfirmClose(false);
    setMoreOpen(false);
    setConfirmDelete(false);
  }, [workbenchKey]);

  useEffect(() => {
    if (doc && !editing) setTitleDraft(doc.name);
  }, [doc, editing]);

  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (moreRef.current?.contains(target) || target.closest("[data-workbench-more-menu]")) return;
      setMoreOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMoreOpen(false);
      moreRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [moreOpen]);

  useEffect(() => {
    if (!confirmClose) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (closeRef.current?.contains(target) || target.closest("[data-workbench-close-confirm]")) return;
      setConfirmClose(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setConfirmClose(false);
    };
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [confirmClose]);

  const commitTitle = () => {
    setEditingTitle(false);
    const next = clampWorkbenchName(titleDraft.trim());
    if (next !== titleDraft) setTitleDraft(next);
    if (artifactId && next && next !== doc?.name) onRename?.(next);
    else setTitleDraft(doc?.name ?? "");
  };

  const startEditing = () => {
    if (!doc) return;
    setDraft(cloneDoc(doc));
    setSaveError(false);
  };
  void startEditing;

  /** 编辑信息确定：改标题（Artifact 走 App 的 renameArtifact，spec 路径改内存结构），同步导航面板名字与图标。 */
  const commitInfo = (nextName: string, nextIcon: string) => {
    const name = clampWorkbenchName(nextName);
    if (name !== doc?.name) onRename?.(name);
    if (workbenchKey) {
      updateNavWorkbench(workbenchKey, { name, icon: nextIcon });
      renameNavWorkbenchSpec(workbenchKey, name);
    }
  };

  /** 加入 / 取消导航：spec 路径把结构快照一起存进导航项，点条目时才能重新打开。 */
  const toggleNavigation = () => {
    if (!workbenchKey) return;
    if (hasNavWorkbench(workbenchKey)) {
      removeNavWorkbench(workbenchKey);
      return;
    }
    addNavWorkbench({
      id: workbenchKey,
      name: doc?.name || t("工作台"),
      icon,
      ...(artifactId ? {} : spec ? { spec } : {}),
    });
    // 新加进来的项默认排在最后、落进「更多」，所以提示里直接说在「更多」中，
    // 并给一个直达「自定义导航」（拖动排序那个弹窗）的入口。
    showActionToast({
      message: t("已添加到导航菜单「更多」中"),
      actionLabel: t("自定义导航"),
      onAction: () => setNavEditorOpen(true),
    });
  };
  const cancelEditing = () => {
    setDraft(null);
    setSaveError(false);
  };

  const commitDraft = async () => {
    if (!draft || !onSave || saving) return;
    setSaving(true);
    setSaveError(false);
    try {
      await onSave(normalizeDoc(draft));
      setDraft(null);
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  const requestClose = () => {
    if (dirty) {
      setConfirmClose(true);
      return;
    }
    setDraft(null);
    setSaveError(false);
    onClose();
  };

  // 菜单固定三项（Figma 10411:64018）：编辑信息 / 添加到导航（已加入则取消） / 删除。
  const moreItems: WorkbenchMoreItem[] = [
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

  const liveCount = doc ? doc.modules.reduce((sum, module) => sum + (module.metrics ?? []).filter(metric => metric.value).length, 0) : 0;
  return (
    <aside
      className={`flex h-full min-h-0 w-full flex-col bg-white ${fullscreen ? "" : "border-l border-[#f2f2f2]"}`}
      data-workbench-panel-fullscreen={fullscreen ? "" : undefined}
    >
      <div className="flex h-[48px] shrink-0 items-center justify-between border-b border-[#f2f2f2] px-[16px]">
        {editing ? (
          <input
            aria-label={t("工作台名称")}
            data-workbench-edit-title
            value={draft.name}
            maxLength={WORKBENCH_NAME_MAX_LENGTH}
            onChange={event => setDraft({ ...draft, name: clampWorkbenchName(event.target.value) })}
            className="min-w-0 flex-1 rounded-[4px] border border-[#e6e6e6] px-[4px] text-[14px] font-medium leading-[22px] text-[rgba(0,0,0,0.88)] outline-none"
          />
        ) : editingTitle ? (
          <input
            autoFocus
            aria-label={t("工作台名称")}
            data-workbench-title-input
            value={titleDraft}
            maxLength={WORKBENCH_NAME_MAX_LENGTH}
            onChange={event => setTitleDraft(clampWorkbenchName(event.target.value))}
            onBlur={commitTitle}
            onKeyDown={event => {
              if (event.key === "Enter") commitTitle();
              if (event.key === "Escape") {
                setTitleDraft(doc?.name ?? "");
                setEditingTitle(false);
              }
            }}
            className="min-w-0 flex-1 rounded-[4px] border border-[#e6e6e6] px-[4px] text-[14px] font-medium leading-[22px] text-[rgba(0,0,0,0.88)] outline-none"
          />
        ) : (
          <span className="min-w-0 flex-1 truncate text-[14px] font-medium leading-[22px] text-[rgba(0,0,0,0.88)]">
            {doc?.name || t("工作台")}
          </span>
        )}
        <div className="flex shrink-0 items-center gap-[8px]">
          {/* 生成中不出现「更多」：这时菜单里没有任何能作用的东西，等结构画出来再给 */}
          {!editing && doc && (
            <SmallTip label={t("更多")}>
              <button
                ref={moreRef}
                type="button"
                onClick={() => setMoreOpen(open => !open)}
                aria-label={t("更多")}
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                data-workbench-more
                className="flex size-[24px] cursor-pointer items-center justify-center rounded-[4px] hover:bg-[#e6e6e6]"
              >
                <img src="/assets/automation-more.svg" alt="" className="size-[16px]" />
              </button>
            </SmallTip>
          )}
          {/* 全屏 / 收起：和「更多」同一组，全屏时图标换成朝内的双箭头，不显示「关闭」 */}
          {onToggleFullscreen && (
            <SmallTip label={t(fullscreen ? "退出全屏" : "全屏")}>
              <button
                type="button"
                onClick={onToggleFullscreen}
                aria-label={t(fullscreen ? "退出全屏" : "全屏")}
                aria-pressed={fullscreen}
                data-workbench-fullscreen={fullscreen ? "on" : "off"}
                className="flex size-[24px] cursor-pointer items-center justify-center rounded-[4px] hover:bg-[#e6e6e6]"
              >
                <img
                  // 注意仓库里这两个素材的名字和内/外是反的：taskpanel-collapse 是朝外的「全屏」，
                  // taskpanel-expand 是朝内的「收起」（import-task-panel 里也是这么用的）
                  src={fullscreen ? "/assets/taskpanel-expand.svg" : "/assets/taskpanel-collapse.svg"}
                  alt=""
                  className="size-[16px]"
                />
              </button>
            </SmallTip>
          )}
          {!fullscreen && (
            <SmallTip label={t("关闭")}>
              <button
                ref={closeRef}
                type="button"
                onClick={requestClose}
                aria-label={t("关闭")}
                className="flex size-[24px] cursor-pointer items-center justify-center rounded-[4px] hover:bg-[#e6e6e6]"
              >
                <img src="/assets/automation-close.svg" alt="" className="size-[16px]" />
              </button>
            </SmallTip>
          )}
        </div>
      </div>
      {doc && moreOpen && (
        <OperationMenu
          anchor={moreRef.current}
          align="end"
          gap={4}
          role="menu"
          aria-label={t("更多")}
          data-workbench-more-menu=""
          className="w-[192px] overflow-visible rounded-[12px] border border-[#f2f2f2] bg-white px-[8px] py-[4px] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        >
          <div className="flex flex-col py-[4px]">
            {moreItems.map(item => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                data-workbench-more-item={item.id}
                onClick={() => {
                  closeMore();
                  item.onSelect();
                }}
                className="flex w-full cursor-pointer items-center gap-[8px] rounded-[8px] px-[8px] py-[11px] text-left text-[14px] font-normal leading-[22px] hover:bg-[#f7f7f7]"
              >
                {item.icon && <img src={item.icon} alt="" className="size-[16px] shrink-0" />}
                <span className="whitespace-nowrap text-[rgba(0,0,0,0.88)]">{item.label}</span>
              </button>
            ))}
          </div>
        </OperationMenu>
      )}

      {/* 编辑信息：改名称 / 图标，确定后同步 Artifact 标题与导航面板 */}
      <WorkbenchInfoDialog
        open={infoDialogOpen}
        onOpenChange={setInfoDialogOpen}
        name={doc?.name ?? t("工作台")}
        icon={icon}
        onConfirm={commitInfo}
      />

      {/* 删除确认 — Figma 10433:69236：480 宽 / 24px 16px 0 / 红色取消圆 +「确定删除？」20/28 + 右上关闭 */}
      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent
          aria-describedby={undefined}
          className="w-[480px] max-w-[calc(100%-32px)] gap-0 overflow-hidden rounded-[8px] border-0 bg-white p-0 shadow-[0_0_12px_rgba(0,0,0,0.08)] sm:max-w-[calc(100%-32px)] [&>button]:hidden"
        >
          <div className="flex items-center gap-[8px] px-[16px] pt-[24px]">
            <img src="/assets/workbench-delete-error.svg" alt="" className="size-[24px] shrink-0" />
            <DialogTitle className="min-w-0 flex-1 text-[20px] font-medium leading-[28px] tracking-[0.001em] text-[rgba(0,0,0,0.88)]">
              {t("确定删除？")}
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                aria-label={t("关闭删除工作台弹窗")}
                className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] hover:bg-[#f2f2f2]"
              >
                <img src="/assets/search-dialog-close.svg" alt="" className="size-[20px]" />
              </button>
            </DialogClose>
          </div>
          <p className="px-[16px] pb-0 pl-[32px] pt-[16px] text-[14px] font-normal leading-[22px] tracking-[0.001em] text-[rgba(0,0,0,0.88)]">
            {t("确认删除“{name}”吗？删除后将不可恢复。").replace("{name}", doc?.name || t("工作台"))}
          </p>
          <div className="flex items-center justify-end gap-[24px] px-[16px] pb-[16px] pt-[16px]">
            <DialogClose asChild>
              <button
                type="button"
                className="cursor-pointer rounded-[4px] px-[4px] py-[3px] text-[14px] font-normal leading-[22px] text-[rgba(0,0,0,0.6)] hover:bg-[#f2f2f2]"
              >
                {t("取消")}
              </button>
            </DialogClose>
            <button
              type="button"
              data-workbench-delete-confirm
              onClick={() => {
                setConfirmDelete(false);
                if (workbenchKey) removeNavWorkbench(workbenchKey);
                onDelete?.();
              }}
              className="cursor-pointer rounded-[4px] bg-[#1e63f5] px-[16px] py-[5px] text-[14px] font-normal leading-[22px] text-[rgba(255,255,255,0.98)] hover:bg-[#1554d1]"
            >
              {t("确定")}
            </button>
          </div>
        </DialogContent>
      </Dialog>
      {!fullscreen && confirmClose && (
        <OperationMenu
          anchor={closeRef.current}
          align="end"
          gap={4}
          role="menu"
          aria-label={t("关闭工作台")}
          data-workbench-close-confirm=""
          className="w-[200px] overflow-visible rounded-[12px] border border-[#f2f2f2] bg-white px-[8px] py-[4px] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        >
          <div className="px-[8px] py-[6px] text-[12px] font-normal leading-[18px] text-[rgba(0,0,0,0.6)]">
            {t("有未保存的修改，关闭后会丢失。")}
          </div>
          <button
            type="button"
            role="menuitem"
            data-workbench-close-resume
            onClick={() => setConfirmClose(false)}
            className="flex w-full cursor-pointer items-center rounded-[8px] px-[8px] py-[7px] text-left text-[13px] leading-[20px] text-[rgba(0,0,0,0.88)] hover:bg-[#f7f7f7]"
          >
            {t("继续编辑")}
          </button>
          <button
            type="button"
            role="menuitem"
            data-workbench-close-discard
            onClick={() => {
              setConfirmClose(false);
              setDraft(null);
              setSaveError(false);
              onClose();
            }}
            className="flex w-full cursor-pointer items-center rounded-[8px] px-[8px] py-[7px] text-left text-[13px] leading-[20px] text-[#d93025] hover:bg-[#f7f7f7]"
          >
            {t("放弃修改并关闭")}
          </button>
        </OperationMenu>
      )}
      {editing && (
        <div
          className="flex shrink-0 items-center justify-between border-b border-[#f2f2f2] px-[16px] py-[3px]"
          data-workbench-edit-bar
          data-workbench-edit-state={dirty ? "dirty" : "saved"}
        >
          <span className={`flex items-center gap-[6px] text-[11px] font-normal leading-[16px] ${dirty ? "text-[#b26a00]" : "text-[rgba(0,0,0,0.38)]"}`}>
            <span aria-hidden className={`size-[6px] rounded-full ${dirty ? "bg-[#f5a623]" : "bg-[#34c759]"}`} />
            {dirty ? t("有未保存的修改") : t("已保存")}
          </span>
          <div className="flex shrink-0 items-center gap-[4px]">
            <span className="text-[11px] font-normal leading-[16px] text-[rgba(0,0,0,0.38)]">
              {saveError ? t("保存失败，请重试") : version ? `${t("当前")} v${version}` : ""}
            </span>
            {/* 撤销 / 保存只在编辑态出现；只读态的标题栏保持原样（只有「更多」「关闭」） */}
            <button
              type="button"
              data-workbench-edit-cancel
              onClick={cancelEditing}
              className="cursor-pointer rounded-[4px] px-[6px] py-[2px] text-[12px] font-normal leading-[18px] text-[rgba(0,0,0,0.6)] hover:bg-[#e6e6e6]"
            >
              {t("撤销")}
            </button>
            <button
              type="button"
              data-workbench-edit-save
              disabled={!dirty || saving}
              onClick={() => void commitDraft()}
              className="cursor-pointer rounded-[4px] px-[6px] py-[2px] text-[12px] font-medium leading-[18px] text-[#1E63F5] hover:bg-[#e6e6e6] disabled:cursor-not-allowed disabled:text-[rgba(0,0,0,0.38)] disabled:hover:bg-transparent"
            >
              {saving ? t("保存中") : t("保存")}
            </button>
          </div>
        </div>
      )}
      {generating ? (
        <div
          className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-[16px] overflow-hidden bg-white"
          data-workbench-loading
        >
          <Ripple
            state="thinking"
            size={240}
            aria-hidden
            onEngine={(api) => {
              rippleApi.current = api;
              // 浏览器回归用：直接观测引擎帧数，锁「球卡住不动」这类问题
              (window as unknown as { __wbRipple?: { snapshot(): { frames: number } } }).__wbRipple = api;
            }}
          />
          <span className="text-[13px] font-normal leading-[20px] text-[rgba(0,0,0,0.38)]">
            {t("生成中")}
          </span>
        </div>
      ) : (doc || ops?.length || spec) ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-[16px] py-[16px]">
          {/* 编辑态只改草稿，不碰已保存的 Artifact；只读态仍由单一渲染入口回放操作 */}
          {editing ? (
            <WorkbenchDocEditor doc={draft} onChange={setDraft} />
          ) : (
            <WorkspaceRenderer doc={doc ?? null} ops={ops} spec={spec} />
          )}
          {!editing && !spec && (
            <p className="mt-[12px] text-[11px] font-normal leading-[16px] text-[rgba(0,0,0,0.38)]">
              {liveCount > 0
                ? t("数值来自公开数据源，打开面板时刷新")
                : t("接入数据源后，这里的字段会显示实时数值")}
            </p>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-[4px] px-[24px] text-center" data-workbench-empty>
          <span className="text-[13px] font-medium leading-[20px] text-[rgba(0,0,0,0.6)]">{t("还没有生成工作台")}</span>
          <span className="text-[12px] font-normal leading-[18px] text-[rgba(0,0,0,0.38)]">
            {t("在对话框里描述你要盯的数据，这里会显示模块结构")}
          </span>
        </div>
      )}
    </aside>
  );
}

export { WorkbenchPanel };

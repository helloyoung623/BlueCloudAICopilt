import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocale } from "../i18n";
import { OperationMenu } from "./operation-menu";
import { SmallTip } from "./task-artifacts";
import { drawPreview } from "../workbench/draw-preview";
import { Ripple } from "./ripple";
import { WorkbenchMoreActions } from "./workbench-more-actions";
import { WorkspaceRenderer } from "../workbench/workspace-renderer";
import { WorkbenchDocEditor } from "../workbench/doc-editor";
import { cloneDoc, normalizeDoc, sameDoc } from "../workbench/doc-edit";
import { clampWorkbenchName, specWorkbenchKey, WORKBENCH_NAME_MAX_LENGTH } from "../workbench/navigation-store";
import type { ArtifactOperation } from "../workbench/artifact";
import type { PageSpec } from "../workbench/spec";
import type { DrawingGroup, WorkbenchDoc } from "../chat/types";

/**
 * 工作台预览面板（Figma 10328:65346 右侧「工作台」）。
 * agent 构建工作台期间与对话区分栏出现：
 *   生成中 → 点阵球，首个分区或内容块到达后切换为流式预览；
 *   结构到位 → 页面交给 WorkspaceRenderer（CopilotKit surface，Artifact 的操作日志驱动）；
 *   编辑中 → 交给 WorkbenchDocEditor 编草稿，保存后追加新版本再回到 surface。
 * 标题栏：生成中只有「关闭」；结构到位后才出现「编辑」「更多」。
 *
 * 旧消息带来的 doc 仍然能画（兼容路径）；新消息只有 artifactId，由 App 传入 ops。
 * 两条路径在 WorkspaceRenderer 里收敛成同一份输出，不会画两遍。
 */

export type WorkbenchPreview = {
  title: string;
  purpose: string;
  spec: PageSpec | null;
  retry: boolean;
};

function WorkbenchPanel({
  preview,
  onDrawingStep,
  doc,
  ops,
  spec,
  artifactId,
  version,
  loading = false,
  fullscreen = false,
  compact = false,
  navCollapsed = false,
  onSidebarToggle,
  onClose,
  onToggleFullscreen,
  onRename,
  onSave,
  onDelete,
  onEditingChange,
}: {
  preview?: WorkbenchPreview & { runId: number };
  onDrawingStep?: (runId: number, groups: DrawingGroup[]) => void;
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
  /** 窄屏铺满页（Figma 11301:77566）：对话区与预览区放不下 640px 时，面板独占主区域，
      标题栏左侧换成返回箭头，隐藏全屏/退出全屏与关闭按钮，只保留「更多」 */
  compact?: boolean;
  /** 桌面端导航已收起：全屏层盖住了顶栏，由标题栏左侧补「展开侧边栏」入口 */
  navCollapsed?: boolean;
  onSidebarToggle?: () => void;
  onClose: () => void;
  onEditingChange?: (editing: boolean) => void;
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
  const draftPage = generating ? preview : undefined;
  const building = Boolean(draftPage?.spec?.nodes.some(node =>
    (node.component === "Section" && node.props?.title) || node.component.endsWith("Block"),
  ));
  const waiting = generating && !building;
  const surface = useRef<HTMLDivElement>(null);
  // 定稿可能紧跟最后一个预览，保留同一个画布，让指针画完最后几行。
  const drawingSurface = building || Boolean(spec);
  const wasWaiting = useRef(false);
  useLayoutEffect(() => {
    const root = surface.current;
    const fromLoading = wasWaiting.current;
    wasWaiting.current = waiting;
    if (!drawingSurface || !root || (!fromLoading && !root.hasAttribute("data-workbench-loading"))) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const runId = draftPage?.runId;
    return drawPreview(root, runId === undefined ? undefined : groups => onDrawingStep?.(runId, groups));
  }, [drawingSurface, waiting, onDrawingStep]);
  // 点阵球「不动」只在真浏览器里复现（headless 里一切正常），所以让前端自己看一眼：
  // 进加载态 4s 后如果 600ms 内一帧都没出，把引擎状态报给 /api/client-diag，日志里能看原因。
  const rippleApi = useRef<{ snapshot: () => Record<string, unknown> } | null>(null);
  useEffect(() => {
    if (!waiting) return;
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
  }, [waiting]);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  // 编辑态：draft 为 null 表示只读。保存 / 撤销后回到只读。
  const [draft, setDraft] = useState<WorkbenchDoc | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  // spec 路径（模型直接给页面结构）不会落成 Artifact，没有 artifactId；
  // 用结构算出的稳定 key 顶上，改名 / 加入导航对两条路径行为一致。
  const workbenchKey = artifactId ?? (spec ? specWorkbenchKey(spec) : null);

  const editing = draft !== null && Boolean(doc);
  useLayoutEffect(() => {
    onEditingChange?.(editing || editingTitle || saving);
    return () => onEditingChange?.(false);
  }, [editing, editingTitle, saving, onEditingChange]);
  // 与「已保存内容」逐字段比较，决定保存按钮是否可用、状态条显示什么
  const dirty = editing && doc ? !sameDoc(draft, doc) : false;

  // 换了一份 Artifact：丢掉上一条的草稿和临时状态
  useEffect(() => {
    setDraft(null);
    setSaveError(false);
    setEditingTitle(false);
    setConfirmClose(false);
  }, [workbenchKey]);

  useEffect(() => {
    if (doc && !editing) setTitleDraft(doc.name);
  }, [doc, editing]);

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

  const liveCount = doc ? doc.modules.reduce((sum, module) => sum + (module.metrics ?? []).filter(metric => metric.value).length, 0) : 0;
  return (
    <aside
      className={`flex h-full min-h-0 w-full flex-col bg-white ${fullscreen || compact ? "" : "border-l border-[var(--bc-line-gray-light)]"}`}
      data-workbench-panel-fullscreen={fullscreen ? "" : undefined}
      data-workbench-panel-compact={compact ? "" : undefined}
    >
      <div className="flex h-[48px] shrink-0 items-center justify-between gap-[var(--bc-space-s2)] border-b border-[var(--bc-line-gray-light)] px-[var(--bc-space-s4)]">
        <div className="flex min-w-0 flex-1 items-center gap-[var(--bc-space-s2)]">
          {/* 窄屏铺满页：左侧返回箭头回到对话（Figma 11301:77566），等价于关闭面板 */}
          {compact && (
            <button
              type="button"
              data-workbench-compact-back
              onClick={onClose}
              aria-label={t("返回")}
              className="relative flex size-[24px] shrink-0 cursor-pointer items-start rounded-[var(--bc-radius-r2)] p-[var(--bc-space-s1)] hover:bg-[var(--bc-bg-gray-hover)]"
            >
              <span aria-hidden className="relative size-[16px] shrink-0">
                <img alt="" className="absolute inset-0 block size-full max-w-none" src="/assets/automation-back-left.svg" />
              </span>
            </button>
          )}
          {/* 全屏时本层盖住了全局顶栏（展开侧边栏按钮长在那里），导航收起后
              由标题栏左侧补回同款入口，样式与 ChatHeader 收起态一致 */}
          {!compact && fullscreen && navCollapsed && onSidebarToggle && (
            <button
              type="button"
              data-sidebar-expand-trigger
              onClick={onSidebarToggle}
              aria-label={t("展开侧边栏")}
              className="relative ml-[var(--bc-space-s1)] flex size-[24px] shrink-0 cursor-pointer items-start rounded-[var(--bc-radius-r2)] p-[var(--bc-space-s1)] hover:bg-[var(--bc-bg-gray-hover)]"
            >
              <span aria-hidden className="relative size-[16px] shrink-0">
                <img alt="" className="absolute inset-0 block size-full max-w-none" src="/assets/0c886.svg" />
              </span>
            </button>
          )}
          {editing ? (
            <input
              aria-label={t("工作台名称")}
              data-workbench-edit-title
              value={draft.name}
              maxLength={WORKBENCH_NAME_MAX_LENGTH}
              onChange={event => setDraft({ ...draft, name: clampWorkbenchName(event.target.value) })}
              className="min-w-0 flex-1 rounded-[var(--bc-radius-r2)] border border-[var(--bc-line-gray-default)] px-[var(--bc-space-s1)] text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] outline-none"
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
              className="min-w-0 flex-1 rounded-[var(--bc-radius-r2)] border border-[var(--bc-line-gray-default)] px-[var(--bc-space-s1)] text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] outline-none"
            />
          ) : (
            <span className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">
              {doc?.name || (building && draftPage?.title) || t("工作台")}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-[var(--bc-space-s2)]">
          {/* 生成中 / 编辑态不出现「更多」：这时菜单里没有任何能作用的东西 */}
          <WorkbenchMoreActions
            scope="panel"
            workbenchKey={workbenchKey}
            name={doc?.name || t("工作台")}
            spec={spec}
            hidden={editing || !doc}
            onRename={onRename}
            onDelete={onDelete}
          />
          {/* 全屏 / 收起：和「更多」同一组，全屏时图标换成朝内的双箭头，不显示「关闭」。
              窄屏铺满页没有全屏态，按钮隐藏（Figma 11301:77566） */}
          {!compact && onToggleFullscreen && (
            <SmallTip label={t(fullscreen ? "退出全屏" : "全屏")}>
              <button
                type="button"
                onClick={onToggleFullscreen}
                aria-label={t(fullscreen ? "退出全屏" : "全屏")}
                aria-pressed={fullscreen}
                data-workbench-fullscreen={fullscreen ? "on" : "off"}
                className="flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]"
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
          {!fullscreen && !compact && (
            <SmallTip label={t("关闭")}>
              <button
                ref={closeRef}
                type="button"
                onClick={requestClose}
                aria-label={t("关闭")}
                className="flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]"
              >
                <img src="/assets/automation-close.svg" alt="" className="size-[16px]" />
              </button>
            </SmallTip>
          )}
        </div>
      </div>
      {!fullscreen && confirmClose && (
        <OperationMenu
          anchor={closeRef.current}
          align="end"
          gap={4}
          role="menu"
          aria-label={t("关闭工作台")}
          data-workbench-close-confirm=""
          className="w-[200px] overflow-visible rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] px-[var(--bc-space-s2)] py-[var(--bc-space-s1)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        >
          <div className="px-[var(--bc-space-s2)] py-[6px] text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] text-[color:var(--bc-content-secondary)]">
            {t("有未保存的修改，关闭后会丢失。")}
          </div>
          <button
            type="button"
            role="menuitem"
            data-workbench-close-resume
            onClick={() => setConfirmClose(false)}
            className="flex w-full cursor-pointer items-center rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[calc((34px_-_var(--bc-line-height-default-h2))_/_2)] text-left text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]"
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
            className="flex w-full cursor-pointer items-center rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[calc((34px_-_var(--bc-line-height-default-h2))_/_2)] text-left text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[#d93025] hover:bg-[var(--bc-bg-gray-hover)]"
          >
            {t("放弃修改并关闭")}
          </button>
        </OperationMenu>
      )}
      {editing && (
        <div
          className="flex shrink-0 items-center justify-between border-b border-[var(--bc-line-gray-light)] px-[var(--bc-space-s4)] py-[3px]"
          data-workbench-edit-bar
          data-workbench-edit-state={dirty ? "dirty" : "saved"}
        >
          <span className={`flex items-center gap-[6px] text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] ${dirty ? "text-[#b26a00]" : "text-[color:var(--bc-content-tertiary)]"}`}>
            <span aria-hidden className={`size-[6px] rounded-[var(--bc-radius-full)] ${dirty ? "bg-[#f5a623]" : "bg-[#34c759]"}`} />
            {dirty ? t("有未保存的修改") : t("已保存")}
          </span>
          <div className="flex shrink-0 items-center gap-[var(--bc-space-s1)]">
            <span className="text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] text-[color:var(--bc-content-tertiary)]">
              {saveError ? t("保存失败，请重试") : version ? `${t("当前")} v${version}` : ""}
            </span>
            {/* 撤销 / 保存只在编辑态出现；只读态的标题栏保持原样（只有「更多」「关闭」） */}
            <button
              type="button"
              data-workbench-edit-cancel
              onClick={cancelEditing}
              className="cursor-pointer rounded-[var(--bc-radius-r2)] px-[6px] py-[calc((22px_-_var(--bc-line-height-default-h1))_/_2)] text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)]"
            >
              {t("撤销")}
            </button>
            <button
              type="button"
              data-workbench-edit-save
              disabled={!dirty || saving}
              onClick={() => void commitDraft()}
              className="cursor-pointer rounded-[var(--bc-radius-r2)] px-[6px] py-[calc((22px_-_var(--bc-line-height-default-h1))_/_2)] text-[length:var(--bc-font-size-default-s1)] font-medium leading-[var(--bc-line-height-default-h1)] text-[color:var(--bc-content-color-default)] hover:bg-[var(--bc-bg-gray-hover)] disabled:cursor-not-allowed disabled:text-[color:var(--bc-content-tertiary)] disabled:hover:bg-transparent"
            >
              {saving ? t("保存中") : t("保存")}
            </button>
          </div>
        </div>
      )}
      {waiting ? (
        <div
          className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-[var(--bc-space-s4)] overflow-hidden bg-white"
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
          <span className="text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-tertiary)]">
            {draftPage?.retry ? t("正在重新编排页面") : t("生成中")}
          </span>
        </div>
      ) : (building || doc || ops?.length || spec) ? (
        <div className="workbench-surface relative min-h-0 flex-1" data-workbench-building={building || undefined}>
          <div ref={surface} className="relative h-full overflow-y-auto p-[var(--bc-space-s4)]" data-workbench-loading={building || undefined}>
            {/* 编辑态只改草稿，不碰已保存的 Artifact；只读态仍由单一渲染入口回放操作 */}
            {editing ? (
              <WorkbenchDocEditor doc={draft} onChange={setDraft} />
            ) : (
              <WorkspaceRenderer doc={doc ?? null} ops={ops} spec={spec ?? draftPage?.spec} />
            )}
            {!generating && !editing && !spec && (
              <p className="mt-[var(--bc-space-s3)] text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] text-[color:var(--bc-content-tertiary)]">
                {liveCount > 0
                  ? t("数值来自公开数据源，打开面板时刷新")
                  : t("接入数据源后，这里的字段会显示实时数值")}
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-[var(--bc-space-s1)] px-[var(--bc-space-s6)] text-center" data-workbench-empty>
          <span className="text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)]">{t("还没有生成工作台")}</span>
          <span className="text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] text-[color:var(--bc-content-tertiary)]">
            {t("在对话框里描述你要盯的数据，这里会显示模块结构")}
          </span>
        </div>
      )}
    </aside>
  );
}

export { WorkbenchPanel };

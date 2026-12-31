import { FileUiIcon } from "./ui/file-ui-icon";
import { PanelIcon } from "./ui/panel-icon";
import { useEffect, useRef } from "react";
import { getAttachmentIcon, formatFileSize } from "./attachment-tray";
import { useLocale } from "../i18n";

// TaskPanel（文件导入悬浮面板）交互规范 9753:63653：
// - 页面右下角悬浮固定，宽 360，最大高度 400（超出时头部固定、列表区滚动）
// - 进行中：标题「文件导入中（X/Y）」，仅保留 全部重试（有失败项）+ 收起，无关闭按钮
// - 已完成：标题「文件导入已完成（X/Y）」，包含 全部重试（有失败项）+ 收起 + 关闭
// - 收起态：256 宽胶囊条，标题同步状态，保留展开按钮
// - 行状态：上传中/解析中（蓝字 + Loading）、上传失败/解析失败（红字 + 单项重试图标）；四态 hover 移除，
//   已完成（格式 · 体积 + 右侧完成图标）

export type ImportTaskStatus = "uploading" | "processing" | "failed" | "done";

export type ImportTask = {
  id: string;
  name: string;
  size: number;
  /** 目标项目：批次可来自不同项目，写入来源时按任务自带的 projectId 定位 */
  projectId: number;
  /** 来源角标（OneDrive / SharePoint），Outlook / 产物 / 本地文件不显示 */
  badge?: string;
  /** Local uploads must use actual persistence, never simulated cloud failures. */
  localUpload?: boolean;
  status: ImportTaskStatus;
  /** 失败类型：upload = 上传失败，parse = 解析失败 */
  failKind?: "upload" | "parse";
};

const HEAD_ICONS = {
  refresh: "/assets/taskpanel-refresh.svg",
  done: "/assets/taskpanel-done.svg",
  // 注意：两个 svg 的文件名和图形是反的（collapse 画的是向外扩、expand 画的是向内收），
  // 这里按「图形语义」对应按钮：展开面板用向外扩，收起面板用向内收。
  collapse: "/assets/taskpanel-expand.svg",
  expand: "/assets/taskpanel-collapse.svg",
  close: "/assets/search-dialog-close.svg",
};

function IconButton({ icon, label, onClick }: { icon: string; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] hover:bg-[var(--bc-bg-gray-hover)]"
    >
      <PanelIcon src={icon} alt="" className="size-[16px]" />
    </button>
  );
}

// 行第二行状态文案（12/20）：
// 上传中 = 蓝字 + Loading；失败 = 红字；完成 = 灰字「格式 · 体积」
function RowStatusLine({ task }: { task: ImportTask }) {
  const { t } = useLocale();
  if (task.status === "uploading" || task.status === "processing") {
    return (
      <span className="flex items-center gap-[var(--bc-space-4)]">
        <FileUiIcon src="/assets/attachment-loading.svg" alt="" className="size-[16px] animate-spin" />
        <span className="text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] text-[color:var(--bc-content-color-default)]">{t(task.status === "processing" ? "解析中" : "上传中")}</span>
      </span>
    );
  }
  if (task.status === "failed") {
    return (
      <span className="text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] text-[color:var(--bc-functional-error-default)]">
        {t(task.failKind === "parse" ? "解析失败" : "上传失败")}
      </span>
    );
  }
  const ext = (task.name.split(".").pop() ?? "").toUpperCase();
  return (
    <span className="truncate text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] text-[color:var(--bc-content-tertiary)]">
      {`${ext} · ${formatFileSize(task.size)}`}
    </span>
  );
}

function TaskRow({ task, onRetry, onRemove }: { task: ImportTask; onRetry: (id: string) => void; onRemove: (id: string) => void }) {
  const { t } = useLocale();
  const failed = task.status === "failed";
  const removable = task.status !== "done";
  return (
    <div
      data-import-task={task.id}
      data-import-status={task.status}
      className={`group relative flex h-[56px] shrink-0 items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] transition-colors bg-[var(--bc-bg-gray-default)] ${removable ? "hover:bg-[var(--bc-bg-gray-hover)]" : ""}`}
    >
      <span className="relative flex size-[32px] shrink-0 items-center justify-center">
        <FileUiIcon src={getAttachmentIcon((task.name.split(".").pop() ?? "").toLowerCase())} alt="" className="size-[32px]" />
        {task.badge && <img src={task.badge} alt="" className="absolute bottom-[-2px] right-[-2px] size-[16px]" />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">{task.name}</span>
        <RowStatusLine task={task} />
      </span>
      {/* 失败行：单项重试图标常驻（不出现悬浮文字按钮） */}
      {failed && (
        <button
          type="button"
          aria-label={`${t("重试")} ${task.name}`}
          onClick={() => onRetry(task.id)}
          className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] hover:bg-[var(--bc-bg-gray-hover)]"
        >
          <PanelIcon src={HEAD_ICONS.refresh} alt="" className="size-[16px]" />
        </button>
      )}
      {/* Figma 9544:34251：重试按钮外框距卡片右 8px，16px 完成图标距右 12px；中心相同。 */}
      {task.status === "done" && (
        <span className="flex size-[24px] shrink-0 items-center justify-center">
          <PanelIcon src={HEAD_ICONS.done} alt={t("已完成")} className="size-[16px]" />
        </span>
      )}
      {removable && (
        <button
          type="button"
          aria-label={`${t("移除附件")} ${task.name}`}
          title={t("移除附件")}
          onClick={() => onRemove(task.id)}
          className="pointer-events-none absolute -right-[var(--bc-space-8)] -top-[var(--bc-space-8)] z-10 flex size-[16px] cursor-pointer items-center justify-center border-0 bg-transparent p-[var(--bc-space-none)] opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100"
        >
          <FileUiIcon src="/assets/attachment-remove-hover.svg" alt="" width="16" height="16" className="block" />
        </button>
      )}
    </div>
  );
}

export function ImportTaskPanel({ tasks, collapsed, onToggleCollapsed, onRetry, onRetryAll, onRemove, onClose }: {
  tasks: ImportTask[];
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onRetry: (id: string) => void;
  onRetryAll: () => void;
  onRemove: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const total = tasks.length;
  const doneCount = tasks.filter(task => task.status === "done").length;
  const hasFailed = tasks.some(task => task.status === "failed");
  const importing = tasks.some(task => task.status === "uploading" || task.status === "processing");
  const title = `${t(importing ? "文件导入中" : "文件导入已完成")} (${doneCount}/${total})`;

  // 记录累加（新批次追加在末尾）：列表超出 400 高时自动滚到底部，保证新一批任务可见
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = listRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [total]);

  if (collapsed) {
    // 收起胶囊态（9545:40028）：256 宽，仅标题 + 展开按钮
    return (
      <section
        aria-label={t("文件导入面板")}
        className="fixed bottom-[var(--bc-space-24)] right-[var(--bc-space-24)] z-50 flex w-[256px] flex-col rounded-[var(--bc-radius-8)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
      >
        <div className="flex items-center gap-[var(--bc-space-12)] px-[var(--bc-space-16)] py-[var(--bc-space-8)]">
          <span className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">{title}</span>
          <IconButton icon={HEAD_ICONS.expand} label={t("展开文件导入面板")} onClick={onToggleCollapsed} />
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label={t("文件导入面板")}
      className="fixed bottom-[var(--bc-space-24)] right-[var(--bc-space-24)] z-50 flex max-h-[400px] w-[360px] flex-col rounded-[var(--bc-radius-8)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
    >
      <div className="flex shrink-0 items-center gap-[var(--bc-space-12)] px-[var(--bc-space-16)] py-[var(--bc-space-8)]">
        <span className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">{title}</span>
        {hasFailed && <IconButton icon={HEAD_ICONS.refresh} label={t("全部重试")} onClick={onRetryAll} />}
        <IconButton icon={HEAD_ICONS.collapse} label={t("收起文件导入面板")} onClick={onToggleCollapsed} />
        {/* 关闭按钮仅当队列中无上传中/处理中任务时显示 */}
        {!importing && <IconButton icon={HEAD_ICONS.close} label={t("关闭文件导入面板")} onClick={onClose} />}
      </div>
      <div ref={listRef} className="-mt-[var(--bc-space-4)] min-h-0 flex-1 overflow-y-auto">
        {/* 真实卡片仍距头部 4px；滚动视口向上扩 4px、内垫同步加 4px，
              避免首行悬浮移除图标被 scroll 容器裁掉。 */}
        <div className="flex flex-col gap-[var(--bc-space-12)] px-[var(--bc-space-16)] pt-[var(--bc-space-8)] pb-[var(--bc-space-16)]">
          {tasks.map(task => <TaskRow key={task.id} task={task} onRetry={onRetry} onRemove={onRemove} />)}
        </div>
      </div>
    </section>
  );
}

import { useEffect, useRef, useState } from "react";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "../components/ui/dialog";
import { useLocale } from "../i18n";
import { formatListTime } from "../chat/message-time";

const SEARCH_PAGE_SIZE = 10;

// 搜索结果直接来自当前模式的真实数据（会话 / 项目），不再用硬编码示例。
// 模式切换由 App 负责：传入的 tasks / projects 已经是当前模式的集合。
export type SearchTask = { id: number; title: string; createdAt?: number; archived?: boolean };
export type SearchProject = { id: number; name: string; archived?: boolean };

function formatSearchTime(createdAt?: number): string {
  if (!createdAt) return "";
  return formatListTime(createdAt);
}

function DeleteProjectDialog({ open, onOpenChange, onConfirm }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useLocale();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="w-[480px] max-w-[calc(100%-32px)] gap-[var(--bc-space-none)] overflow-hidden rounded-[var(--bc-radius-r3)] border-0 bg-white p-[var(--bc-space-none)] shadow-[0_0_12px_rgba(0,0,0,0.08)] sm:max-w-[calc(100%-32px)] [&>button]:hidden"
      >
        <div className="flex items-center gap-[var(--bc-space-s2)] px-[var(--bc-space-s4)] pt-[var(--bc-space-s6)]">
          <img src="/assets/dialog-delete-icon.svg" alt="" className="size-[24px] shrink-0" />
          <DialogTitle className="min-w-0 flex-1 text-[length:var(--bc-font-size-default-s4)] font-medium leading-[var(--bc-line-height-default-h4)] tracking-[0.001em] text-[color:var(--bc-content-primary)]">
            {t("确定要删除此项目吗？")}
          </DialogTitle>
          <DialogClose asChild>
            <button
              type="button"
              aria-label={`${t("关闭")} ${t("删除项目")} ${t("弹窗")}`}
              className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]"
            >
              <img src="/assets/search-dialog-close.svg" alt="" className="size-[20px]" />
            </button>
          </DialogClose>
        </div>
        <p className="px-[var(--bc-space-s4)] pb-[var(--bc-space-none)] pl-[var(--bc-space-s8)] pt-[var(--bc-space-s4)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">
          {t("删除后项目将被永久删除，项目内所有任务及产物，且不可恢复。")}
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
          <button
            type="button"
            onClick={onConfirm}
            className="cursor-pointer rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-s4)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)]"
          >
            {t("确定")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ *
 * 删除任务（会话）确认弹窗 — Figma 459:38570
 * 480 宽 / 8 圆角 / 内边距 24 16 0；标题行（24 取消圆叉 + 20/28 中黑 + 右上关闭，gap 8）、
 * 说明文案左缩进 32（与标题文字对齐）、底部上下 16 留白 + 右对齐「取消 / 确定」（gap 24）。
 * 侧栏「···」、归档页、项目详情三处删任务都先走这里，确定后才真正删。
 * ------------------------------------------------------------------ */
function DeleteChatTaskDialog({ open, onOpenChange, onConfirm }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useLocale();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="w-[480px] max-w-[calc(100%-32px)] gap-[var(--bc-space-none)] overflow-hidden rounded-[var(--bc-radius-r3)] border-0 bg-white p-[var(--bc-space-none)] shadow-[0_0_12px_rgba(0,0,0,0.08)] sm:max-w-[calc(100%-32px)] [&>button]:hidden"
      >
        <div className="flex flex-col gap-[var(--bc-space-s4)] px-[var(--bc-space-s4)] pt-[var(--bc-space-s6)]">
          <div className="flex items-center gap-[var(--bc-space-s2)]">
            <img src="/assets/dialog-delete-icon.svg" alt="" className="size-[24px] shrink-0" />
            <DialogTitle className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s4)] font-medium leading-[var(--bc-line-height-default-h4)] tracking-[0.001em] text-[color:var(--bc-content-primary)]">
              {t("确定删除此任务？")}
            </DialogTitle>
            <DialogClose asChild>
              <button
                type="button"
                aria-label={`${t("关闭")} ${t("删除任务")} ${t("弹窗")}`}
                className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]"
              >
                <img src="/assets/search-dialog-close.svg" alt="" className="size-[20px]" />
              </button>
            </DialogClose>
          </div>
          <p className="pl-[var(--bc-space-s7)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">
            {t("删除后，聊天记录将不可恢复。")}
          </p>
          <div className="flex items-center justify-end gap-[var(--bc-space-s6)] pb-[var(--bc-space-s4)] pt-[var(--bc-space-s4)]">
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
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ *
 * 退出登录确认弹窗 — Figma 2740:14632
 * 480 宽 / 8 圆角 / 内边距 24 16 0；标题行（24 info-fill + 20/28 中黑 + 右上关闭，gap 8）、
 * 说明文案左缩进 32（与标题文字对齐）、底部上下 16 留白 + 右对齐「取消 / 确定」（gap 24）。
 * 与删除任务弹窗同构，只有图标和文案不同。
 * ------------------------------------------------------------------ */

function SearchDialog({ open, onClose, tasks, projects, onOpenTask, onOpenProject }: {
  open: boolean;
  onClose: () => void;
  tasks: SearchTask[];
  projects: SearchProject[];
  /** 点搜索结果进入对应任务详情 / 项目详情；由 App 决定落点。 */
  onOpenTask: (id: number) => void;
  onOpenProject: (id: number) => void;
}) {
  const { t } = useLocale();
  const [tab, setTab] = useState<"任务" | "项目">("任务");
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [loadedCount, setLoadedCount] = useState(SEARCH_PAGE_SIZE);
  const [hasLoadedMore, setHasLoadedMore] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.clearTimeout(timer);
    };
  }, [open, onClose]);

  // 切换 Tab 或输入关键词时回到第一页
  useEffect(() => {
    setLoadedCount(SEARCH_PAGE_SIZE);
    setHasLoadedMore(false);
    loadingRef.current = false;
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [tab, query]);

  // 一批数据落地后解锁，允许用户继续下滑加载
  useEffect(() => {
    loadingRef.current = false;
  }, [loadedCount]);

  if (!open) return null;

  const keyword = query.trim();
  // 归档项不在侧栏/归档页的正常列表里，搜索同样不展示。
  const pool: { key: string; id: number; title: string; time: string }[] = tab === "任务"
    ? tasks.filter(item => !item.archived).map(item => ({ key: `task-${item.id}`, id: item.id, title: item.title, time: formatSearchTime(item.createdAt) }))
    : projects.filter(item => !item.archived).map(item => ({ key: `project-${item.id}`, id: item.id, title: item.name, time: "" }));
  const filtered = keyword ? pool.filter(item => item.title.includes(keyword)) : pool;
  const visible = filtered.slice(0, loadedCount);
  const hasMore = loadedCount < filtered.length;
  const isEmpty = filtered.length === 0;
  // 「没有更多了」只在发生过一次加载、且数据已全部取完后出现
  const showNoMore = hasLoadedMore && !hasMore && !isEmpty;

  // 下拉滚动到列表底部时自动追加下一批，无需点击
  const handleScroll = () => {
    const el = listRef.current;
    if (!el || !hasMore || loadingRef.current) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= 24) {
      loadingRef.current = true;
      setLoadedCount(count => count + SEARCH_PAGE_SIZE);
      setHasLoadedMore(true);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-[var(--bc-bg-mask)]"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("搜索")}
        onMouseDown={event => {
          const target = event.target as HTMLElement;
          if (!target.closest("input, button")) inputRef.current?.blur();
        }}
        className="flex h-[560px] w-[800px] max-w-[calc(100vw-32px)] flex-col gap-[var(--bc-space-s2)] overflow-hidden rounded-[var(--bc-radius-r4)] bg-white pb-[var(--bc-space-s4)] pt-[var(--bc-space-s4)]"
      >
        {/* 标题 / 搜索框 / Tab —— 设计稿 Frame 1182，内容左右各内缩 16px → 768 宽 */}
        <div className="flex shrink-0 flex-col gap-[var(--bc-space-s3)] px-[var(--bc-space-s4)]">
          <div className="flex h-[32px] items-center justify-between">
            <span className="text-[length:var(--bc-font-size-default-s3)] leading-[var(--bc-line-height-default-h3)] tracking-[0.016px] text-[color:var(--bc-content-primary)]">{t("搜索")}</span>
            <button
              type="button"
              aria-label={`${t("关闭")} ${t("搜索")}`}
              onClick={onClose}
              className="flex size-[32px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]"
            >
              <img alt="" className="size-[20px]" src="/assets/search-dialog-close.svg" />
            </button>
          </div>
          {/* Search Input：激活仅放大镜 icon 由灰变蓝，圆角 / 背景 / 占位色保持不变 */}
          <div className="flex h-[32px] items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] bg-[var(--bc-bg-gray-default)] px-[var(--bc-space-s2)]">
            <img
              alt=""
              className="size-[16px] shrink-0"
              src={focused ? "/assets/search-dialog-search.svg" : "/assets/search-dialog-search-default.svg"}
            />
            <input
              ref={inputRef}
              value={query}
              onChange={event => setQuery(event.target.value)}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              placeholder={t("搜索")}
              className="h-[22px] min-w-0 flex-1 border-0 bg-transparent p-[var(--bc-space-none)] font-normal text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] outline-none placeholder:text-[color:var(--bc-content-tertiary)]"
            />
            {query && (
              <button
                type="button"
                aria-label={t("清空搜索")}
                onMouseDown={event => event.preventDefault()}
                onClick={() => { setQuery(""); inputRef.current?.focus(); }}
                className="flex size-[16px] shrink-0 cursor-pointer items-center justify-center opacity-30 hover:opacity-60"
              >
                <img alt="" className="size-[16px]" src="/assets/search-dialog-close.svg" />
              </button>
            )}
          </div>
          {/* Tab「Tag-2」Size=M：Hover=true+Selected=false (9436:38023) → #F2F2F2/r4 */}
          <div className="flex h-[32px] items-center gap-[var(--bc-space-s4)]">
            {(["任务", "项目"] as const).map(item => (
              <button
                key={item}
                type="button"
                onMouseDown={event => event.preventDefault()}
                onClick={() => setTab(item)}
                className={`flex h-[32px] cursor-pointer items-center rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s2)] font-normal text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] ${tab === item ? "bg-[var(--bc-bg-gray-selected)]" : "bg-transparent hover:bg-[var(--bc-bg-gray-hover)]"}`}
              >
                {t(item)}
              </button>
            ))}
          </div>
        </div>

        {isEmpty ? (
          <div className="flex min-h-0 flex-1 items-center justify-center">
            <img alt={t("未找到任何结果")} className="size-[240px]" src="/assets/search-dialog-empty.png" />
          </div>
        ) : (
          <div ref={listRef} onScroll={handleScroll} className="min-h-0 flex-1 overflow-y-auto px-[var(--bc-space-s2)]">
            <div className="flex flex-col gap-[var(--bc-space-s2)]">
              {visible.map(item => (
                <div
                  key={item.key}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    onClose();
                    if (tab === "任务") onOpenTask(item.id);
                    else onOpenProject(item.id);
                  }}
                  onKeyDown={event => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    onClose();
                    if (tab === "任务") onOpenTask(item.id);
                    else onOpenProject(item.id);
                  }}
                  className="group flex h-[40px] cursor-pointer items-center justify-between rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] hover:bg-[var(--bc-bg-gray-hover)]"
                >
                  <span className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{item.title}</span>
                  {item.time && <span className="shrink-0 text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-quaternary)] group-hover:hidden">{item.time}</span>}
                  <button
                    type="button"
                    aria-label={`${t("更多操作")}: ${item.title}`}
                    onClick={event => event.stopPropagation()}
                    className="hidden size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] group-hover:flex"
                  >
                    <img alt="" className="size-[16px]" src="/assets/search-dialog-more.svg" />
                  </button>
                </div>
              ))}
              {showNoMore && (
                <div className="flex h-[32px] items-center justify-center text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-quaternary)]">{t("没有更多了")}</div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}


export { DeleteProjectDialog, DeleteChatTaskDialog, SearchDialog };

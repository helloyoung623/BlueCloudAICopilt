import { Component, Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useLocale } from "../i18n";
import { ModuleCard, workbenchGridClass } from "../workbench/module-card";
import { OperationMenu } from "./operation-menu";
import { SmallTip } from "./task-artifacts";
import { Ripple } from "./ripple";
import type { WorkbenchDoc } from "../chat/types";

/**
 * 工作台预览面板（Figma 10328:65346 右侧「工作台」）。
 * agent 构建工作台期间与对话区分栏出现：
 *   生成中 → Ripple 点阵球（Fabric Kit 浅色）+「正在生成工作台」；
 *   结构到位 → 页面交给 CopilotKit 的 generative UI 渲染（组件目录在 ../workbench/catalog.tsx）；
 *              surface 还没建好时退回本地的同一套组件，页面不会空白。
 * 标题栏：生成中只有「关闭」；结构到位后才出现「更多」（菜单项还没设计，先留空）。
 */

/**
 * 「更多」菜单项。功能还在设计，先留空数组——加一项就会出现在菜单里，
 * 面板这边不用再改。
 */
type WorkbenchMoreItem = { id: string; label: string; icon: string; onSelect: () => void };
const WORKBENCH_MORE_ITEMS: WorkbenchMoreItem[] = [];

// 生成式 UI 那套（CopilotKit + 组件目录）单独打成一个异步 chunk：工作台页面出现时才拉，
// 不把 recharts / mermaid / shiki 这些一起塞进首屏。
const WorkbenchPageSurface = lazy(() =>
  import("../workbench/workbench-surface").then(module => ({ default: module.WorkbenchPageSurface })),
);

/**
 * 生成式 UI 这一层出事（runtime 不可用、操作被拒、chunk 加载失败）不能让整个面板白掉：
 * 捕获后直接退回本地那套组件，页面照常显示结构。
 */
class SurfaceBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** surface 建好之前的兜底：和 CopilotKit 渲染的是同一批组件、同一条列数规则，视觉完全一致。 */
function LegacyDoc({ doc }: { doc: WorkbenchDoc }) {
  const modules = doc.modules.slice(0, 8);
  return (
    <div className="@container flex min-w-0 flex-col" data-workbench-preview data-workbench-legacy>
      {doc.purpose && (
        <p className="mb-[12px] text-[13px] font-normal leading-[20px] text-[rgba(0,0,0,0.6)]">{doc.purpose}</p>
      )}
      <div className={workbenchGridClass(modules.length)}>
        {modules.map((module, index) => (
          <ModuleCard
            key={`${module.title}-${index}`}
            title={module.title}
            index={index}
            items={module.items}
            metrics={module.metrics}
            source={module.source}
          />
        ))}
      </div>
    </div>
  );
}

function WorkbenchPanel({ doc, loading = false, onClose }: { doc?: WorkbenchDoc | null; loading?: boolean; onClose: () => void }) {
  const { t } = useLocale();
  const generating = loading && !doc;
  const moreRef = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const closeMore = useCallback(() => setMoreOpen(false), []);

  // 结构被换掉（新一轮开始生成）时把菜单收掉，免得菜单挂在没有标题的面板上
  useEffect(() => {
    if (!doc) setMoreOpen(false);
  }, [doc]);

  // 点面板外 / Esc 关菜单。菜单是 portal 到 body 的，按下时还在 document 捕获阶段，
  // 所以不能靠冒泡里的 stopPropagation，只能按节点归属判断。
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

  // 有几个指标真的拿到了数值：拿到了就说数据来自哪，没拿到才说「接入后显示」
  const liveCount = doc ? doc.modules.reduce((sum, module) => sum + (module.metrics ?? []).filter(metric => metric.value).length, 0) : 0;
  return (
    <aside className="flex h-full min-h-0 w-full flex-col border-l border-[#f2f2f2] bg-white">
      <div className="flex h-[48px] shrink-0 items-center justify-between border-b border-[#f2f2f2] px-[16px]">
        <span className="min-w-0 truncate text-[14px] font-medium leading-[22px] text-[rgba(0,0,0,0.88)]">
          {doc?.name || t("工作台")}
        </span>
        <div className="flex shrink-0 items-center gap-[8px]">
          {/* 生成中不出现「更多」：这时菜单里没有任何能作用的东西，等结构画出来再给 */}
          {doc && (
            <SmallTip label={t("更多")}>
              <button
                ref={moreRef}
                type="button"
                onClick={() => setMoreOpen(open => !open)}
                aria-label={t("更多")}
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                data-workbench-more
                className="flex size-[24px] cursor-pointer items-center justify-center rounded-[4px] hover:bg-[#f7f7f7]"
              >
                <img src="/assets/automation-more.svg" alt="" className="size-[16px]" />
              </button>
            </SmallTip>
          )}
          <SmallTip label={t("关闭")}>
            <button type="button" onClick={onClose} aria-label={t("关闭")} className="flex size-[24px] cursor-pointer items-center justify-center rounded-[4px] hover:bg-[#f7f7f7]">
              <img src="/assets/automation-close.svg" alt="" className="size-[16px]" />
            </button>
          </SmallTip>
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
          className="w-[160px] overflow-visible rounded-[12px] border border-[#f2f2f2] bg-white px-[8px] py-[4px] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        >
          <div className="flex flex-col py-[4px]">
            {WORKBENCH_MORE_ITEMS.length > 0 ? (
              WORKBENCH_MORE_ITEMS.map(item => (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeMore();
                    item.onSelect();
                  }}
                  className="flex w-full cursor-pointer items-center gap-[8px] rounded-[8px] px-[8px] py-[9px] text-left text-[13px] font-normal leading-[20px] hover:bg-[#f7f7f7]"
                >
                  <img src={item.icon} alt="" className="shrink-0" />
                  <span className="whitespace-nowrap text-[rgba(0,0,0,0.88)]">{t(item.label)}</span>
                </button>
              ))
            ) : (
              <div className="px-[8px] py-[9px] text-[13px] font-normal leading-[20px] text-[rgba(0,0,0,0.38)]" data-workbench-more-empty>
                {t("暂无可用操作")}
              </div>
            )}
          </div>
        </OperationMenu>
      )}
      {generating ? (
        <div
          className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-[16px] overflow-hidden bg-white"
          data-workbench-loading
        >
          <Ripple state="thinking" size={240} aria-hidden />
          <span className="text-[13px] font-normal leading-[20px] text-[rgba(0,0,0,0.38)]">{t("正在生成工作台")}</span>
        </div>
      ) : doc ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-[16px] py-[16px]">
          {/* 页面本体由 CopilotKit 的 generative UI 渲染；surface 还没建好时用同一批组件兜底 */}
          <SurfaceBoundary fallback={<LegacyDoc doc={doc} />}>
            <Suspense fallback={<LegacyDoc doc={doc} />}>
              <WorkbenchPageSurface doc={doc} fallback={<LegacyDoc doc={doc} />} />
            </Suspense>
          </SurfaceBoundary>
          <p className="mt-[12px] text-[11px] font-normal leading-[16px] text-[rgba(0,0,0,0.38)]">
            {liveCount > 0
              ? t("数值来自公开数据源，打开面板时刷新")
              : t("接入数据源后，这里的字段会显示实时数值")}
          </p>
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

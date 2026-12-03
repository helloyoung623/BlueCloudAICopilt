import { useLocale } from "../i18n";
import { SmallTip } from "./task-artifacts";
import { BinaryOrbits } from "./binary-orbits";

/**
 * 工作台预览面板（Figma 10328:65346 右侧「工作台」）。
 * agent 构建工作台期间与对话区分栏出现，内容区显示生成中动效（Binary Orbits / Mono 浅色）；
 * 标题栏提供「更多 / 关闭」，关闭后由父级收起面板恢复单栏。
 */
function WorkbenchPanel({ onClose, loading = false }: { onClose: () => void; loading?: boolean }) {
  const { t } = useLocale();
  return (
    <aside className="flex h-full min-h-0 w-full flex-col border-l border-[#f2f2f2] bg-white">
      <div className="flex h-[48px] shrink-0 items-center justify-between border-b border-[#f2f2f2] px-[16px]">
        <span className="text-[14px] font-medium leading-[22px] text-[rgba(0,0,0,0.88)]">{t("工作台")}</span>
        <div className="flex items-center gap-[8px]">
          <SmallTip label={t("更多")}>
            <button type="button" aria-label={t("更多")} className="flex size-[24px] cursor-pointer items-center justify-center rounded-[4px] hover:bg-[#f7f7f7]">
              <img src="/assets/automation-more.svg" alt="" className="size-[16px]" />
            </button>
          </SmallTip>
          <SmallTip label={t("关闭")}>
            <button type="button" onClick={onClose} aria-label={t("关闭")} className="flex size-[24px] cursor-pointer items-center justify-center rounded-[4px] hover:bg-[#f7f7f7]">
              <img src="/assets/automation-close.svg" alt="" className="size-[16px]" />
            </button>
          </SmallTip>
        </div>
      </div>
      {loading ? (
        <div className="relative min-h-0 flex-1 overflow-hidden bg-white" data-workbench-loading>
          <BinaryOrbits />
          <div className="pointer-events-none absolute inset-x-0 bottom-[24px] flex justify-center">
            <span className="text-[13px] font-normal leading-[20px] text-[rgba(0,0,0,0.38)]">{t("正在生成工作台")}</span>
          </div>
        </div>
      ) : (
        // 预览内容区：先留空白占位，后续接真实工作台预览
        <div className="min-h-0 flex-1" />
      )}
    </aside>
  );
}

export { WorkbenchPanel };

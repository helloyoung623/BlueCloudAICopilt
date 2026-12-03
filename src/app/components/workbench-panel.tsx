import { useLocale } from "../i18n";
import { SmallTip } from "./task-artifacts";
import { BinaryOrbits } from "./binary-orbits";
import type { WorkbenchDoc } from "../chat/types";

/**
 * 工作台预览面板（Figma 10328:65346 右侧「工作台」）。
 * agent 构建工作台期间与对话区分栏出现：
 *   生成中 → Binary Orbits（Mono 浅色）+「正在生成工作台」；
 *   结构到位 → 按 create_workbench 的模块真的画出来（用途 + 模块卡片 + 每张卡要看的字段）。
 * 标题栏提供「更多 / 关闭」，关闭后由父级收起面板恢复单栏。
 */
function WorkbenchModuleCard({ module, index }: { module: WorkbenchDoc["modules"][number]; index: number }) {
  const { t } = useLocale();
  return (
    <section
      data-workbench-module
      className="flex min-w-0 flex-col gap-[10px] rounded-[10px] border border-[#f2f2f2] bg-white p-[12px]"
    >
      <div className="flex min-w-0 items-center gap-[8px]">
        <span
          aria-hidden
          className="flex size-[20px] shrink-0 items-center justify-center rounded-[6px] bg-[#f7f7f7] text-[11px] font-medium leading-[16px] text-[rgba(0,0,0,0.6)]"
        >
          {index + 1}
        </span>
        <span className="min-w-0 truncate text-[13px] font-medium leading-[20px] text-[rgba(0,0,0,0.88)]">{module.title}</span>
      </div>
      <ul className="flex flex-wrap gap-[6px]">
        {module.items.map((item, i) => (
          <li
            key={`${item}-${i}`}
            className="max-w-full truncate rounded-[6px] bg-[#f7f7f7] px-[8px] py-[3px] text-[12px] font-normal leading-[18px] text-[rgba(0,0,0,0.6)]"
          >
            {item}
          </li>
        ))}
      </ul>
      {module.source && (
        <span className="text-[11px] font-normal leading-[16px] text-[rgba(0,0,0,0.38)]">
          {t("数据来源")}：{module.source}
        </span>
      )}
    </section>
  );
}

function WorkbenchPanel({ doc, loading = false, onClose }: { doc?: WorkbenchDoc | null; loading?: boolean; onClose: () => void }) {
  const { t } = useLocale();
  const generating = loading && !doc;
  return (
    <aside className="flex h-full min-h-0 w-full flex-col border-l border-[#f2f2f2] bg-white">
      <div className="flex h-[48px] shrink-0 items-center justify-between border-b border-[#f2f2f2] px-[16px]">
        <span className="min-w-0 truncate text-[14px] font-medium leading-[22px] text-[rgba(0,0,0,0.88)]">
          {doc?.name || t("工作台")}
        </span>
        <div className="flex shrink-0 items-center gap-[8px]">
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
      {generating ? (
        <div className="relative min-h-0 flex-1 overflow-hidden bg-white" data-workbench-loading>
          <BinaryOrbits />
          <div className="pointer-events-none absolute inset-x-0 bottom-[24px] flex justify-center">
            <span className="text-[13px] font-normal leading-[20px] text-[rgba(0,0,0,0.38)]">{t("正在生成工作台")}</span>
          </div>
        </div>
      ) : doc ? (
        <div className="@container min-h-0 flex-1 overflow-y-auto px-[16px] py-[16px]" data-workbench-preview>
          {doc.purpose && (
            <p className="mb-[12px] text-[13px] font-normal leading-[20px] text-[rgba(0,0,0,0.6)]">{doc.purpose}</p>
          )}
          {/* 模块卡片：分栏够宽（≥440px）排两列，窄的一列。用容器查询看分栏自身宽度，不看视口；
              auto-rows-min 让每张卡只包住自己的内容，不被同行的高卡片拉出空白 */}
          <div className="grid auto-rows-min grid-cols-1 gap-[12px] @[440px]:grid-cols-2 @[820px]:grid-cols-3">
            {doc.modules.map((module, index) => (
              <WorkbenchModuleCard key={`${module.title}-${index}`} module={module} index={index} />
            ))}
          </div>
          <p className="mt-[12px] text-[11px] font-normal leading-[16px] text-[rgba(0,0,0,0.38)]">
            {t("接入数据源后，这里的字段会显示实时数值")}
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

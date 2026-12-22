import { useLocale } from "../i18n";
import { ConnectorsPanel } from "../components/connectors-view";
import { SmallTip } from "../components/task-artifacts";
import { EXPERTS, type ExpertCardInfo } from "./experts";
import { SKILLS, type SkillCardInfo } from "./skills";
import { EXTENSIONS_TABS, type ExtensionsTab } from "./tabs";

// 「技能·专家·连接器」模块页（Figma 11137:66455 / 11155:68074）：
// 顶部三个页签 + 下方内容。技能页与专家页都是 2 列静态卡片网格，区别是左侧 40px 图标；
// 连接器页复用原连接器管理页的卡片与弹窗。
function ExpertCard({ expert }: { expert: ExpertCardInfo }) {
  const { t } = useLocale();
  return (
    <div
      data-expert-card={expert.id}
      className="group flex min-w-0 items-center gap-[12px] rounded-[12px] border border-[#f2f2f2] p-[11px] transition-colors hover:border-transparent hover:bg-[#f2f2f2]"
    >
      <span
        aria-hidden
        className="flex size-[40px] shrink-0 items-center justify-center rounded-[8px]"
        style={{ backgroundColor: expert.iconBg }}
      >
        <img src={expert.icon} alt="" className="size-[20px]" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.88)]">
          {t(expert.name)}
        </p>
        <p className="truncate text-[12px] font-normal leading-[20px] tracking-[0.012px] text-[rgba(0,0,0,0.38)]">
          {t(expert.description)}
        </p>
      </div>
      {expert.action === "add" ? (
        <SmallTip label={t("添加")} side="top">
          <span className="flex size-[24px] shrink-0 items-center justify-center rounded-[4px] transition-colors hover:bg-[#e6e6e6]">
            <img src="/assets/connector-add.svg" alt="" className="size-[16px]" />
          </span>
        </SmallTip>
      ) : (
        <span className="flex size-[24px] shrink-0 items-center justify-center rounded-[4px] transition-colors hover:bg-[#e6e6e6]">
          <img src="/assets/connector-more.svg" alt="" className="size-[16px]" />
        </span>
      )}
    </div>
  );
}

function SkillCard({ skill }: { skill: SkillCardInfo }) {
  const { t } = useLocale();
  return (
    <div
      data-skill-card={skill.id}
      className="flex min-w-0 items-center gap-[12px] rounded-[12px] border border-[#f2f2f2] p-[11px] transition-colors hover:border-transparent hover:bg-[#f2f2f2]"
    >
      <img src={skill.icon} alt="" className="size-[40px] shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.88)]">
          {t(skill.name)}
        </p>
        <p className="truncate text-[12px] font-normal leading-[20px] tracking-[0.012px] text-[rgba(0,0,0,0.38)]">
          {t(skill.description)}
        </p>
      </div>
      <SmallTip label={t("添加")} side="top">
        <span className="flex size-[24px] shrink-0 items-center justify-center rounded-[4px] transition-colors hover:bg-[#e6e6e6]">
          <img src="/assets/connector-add.svg" alt="" className="size-[16px]" />
        </span>
      </SmallTip>
    </div>
  );
}

export function ExtensionsView({ tab, onTabChange }: {
  tab: ExtensionsTab;
  onTabChange: (tab: ExtensionsTab) => void;
}) {
  const { t } = useLocale();
  const activeTab = EXTENSIONS_TABS.find(item => item.id === tab) ?? EXTENSIONS_TABS[0];
  return (
    <main className="relative min-h-0 flex-1 overflow-y-auto bg-white px-[16px] pt-[48px] min-[800px]:px-[24px]">
      <div className="mx-auto flex min-h-full w-full max-w-[960px] flex-col pb-[40px]">
        <div
          role="tablist"
          aria-label={t("技能·专家·连接器")}
          className="flex h-[44px] shrink-0 items-end gap-[24px] pb-[16px]"
        >
          {EXTENSIONS_TABS.map(item => {
            const selected = activeTab.id === item.id;
            return (
              <button
                key={item.id}
                id={`extensions-tab-${item.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`extensions-panel-${item.id}`}
                data-extensions-tab={item.id}
                onClick={() => onTabChange(item.id)}
                className={`cursor-pointer text-[20px] font-medium leading-[28px] tracking-[0.02px] transition-colors ${
                  selected ? "text-[rgba(0,0,0,0.88)]" : "text-[rgba(0,0,0,0.38)] hover:text-[rgba(0,0,0,0.6)]"
                }`}
              >
                {t(item.label)}
              </button>
            );
          })}
        </div>
        <div
          id={`extensions-panel-${activeTab.id}`}
          role="tabpanel"
          aria-labelledby={`extensions-tab-${activeTab.id}`}
          data-extensions-panel={activeTab.id}
          className="flex min-h-0 flex-1 flex-col"
        >
          {activeTab.id === "skills" && (
            <div className="grid grid-cols-1 gap-[16px] min-[640px]:grid-cols-2">
              {SKILLS.map(skill => <SkillCard key={skill.id} skill={skill} />)}
            </div>
          )}
          {activeTab.id === "experts" && (
            <div className="grid grid-cols-1 gap-[16px] min-[640px]:grid-cols-2">
              {EXPERTS.map(expert => <ExpertCard key={expert.id} expert={expert} />)}
            </div>
          )}
          {activeTab.id === "connectors" && <ConnectorsPanel />}
        </div>
      </div>
    </main>
  );
}

import { useState } from "react";
import { useLocale } from "../i18n";
import { toast } from "../toast";
import { ConnectorsPanel } from "../components/connectors-view";
import { ListPageSearch } from "../components/list-page-header";
import { SmallTip } from "../components/task-artifacts";
import type { InputTokenStyle } from "../chat/input-tokens";
import type { CreateAssistantKind } from "./create-assistant";
import { expertTokenStyle, skillTokenStyle } from "./extension-tokens";
import { ExpertDetailDialog, SkillDetailDialog } from "./ExtensionDetailDialog";
import { EXPERTS, type ExpertCardInfo } from "./experts";
import { SKILLS, type SkillCardInfo } from "./skills";
import { EXTENSIONS_TABS, type ExtensionsTab } from "./tabs";

// 「技能·专家·连接器」模块页（Figma 11137:66455 / 11155:68074）：
// 顶部三个页签 + 右侧搜索与创建按钮（与「项目」列表页共用 ListPageSearch 与响应式规则：
// ≥800px 常驻搜索框、<800px 收起为图标按钮；≥560px 蓝色「创建技能 / 创建专家」按钮、
// <560px 收起为 32px 圆形加号图标按钮）。点击创建不弹表单，而是回到新任务首页，
// 把提示词与「创建技能助手 / 创建专家助手」内联 token 预填进输入框（Figma 11195:211056）。
// 技能页与专家页都是 2 列卡片网格，点击卡片打开详情弹窗（Figma 11170:72160 / 11162:68864）。

type DetailTarget = { kind: "skill" | "expert"; id: string };

function ExpertCard({ expert, onOpen, onAdd }: { expert: ExpertCardInfo; onOpen: () => void; onAdd: () => void }) {
  const { t } = useLocale();
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`${t(expert.name)}${t("详情")}`}
      data-expert-card={expert.id}
      onClick={onOpen}
      onKeyDown={event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      className="group flex min-w-0 cursor-pointer items-center gap-[12px] rounded-[12px] border border-[#f2f2f2] p-[11px] transition-colors hover:border-transparent hover:bg-[#f2f2f2] focus-visible:border-transparent focus-visible:bg-[#f2f2f2] focus-visible:outline-none"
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
          <span
            role="button"
            tabIndex={0}
            aria-label={`${t("添加")}${t(expert.name)}`}
            data-expert-add={expert.id}
            onClick={event => {
              event.stopPropagation();
              onAdd();
            }}
            onKeyDown={event => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                event.stopPropagation();
                onAdd();
              }
            }}
            className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] transition-colors hover:bg-[#e6e6e6]"
          >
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

function SkillCard({ skill, onOpen, onAdd }: { skill: SkillCardInfo; onOpen: () => void; onAdd: () => void }) {
  const { t } = useLocale();
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`${t(skill.name)}${t("详情")}`}
      data-skill-card={skill.id}
      onClick={onOpen}
      onKeyDown={event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      className="flex min-w-0 cursor-pointer items-center gap-[12px] rounded-[12px] border border-[#f2f2f2] p-[11px] transition-colors hover:border-transparent hover:bg-[#f2f2f2] focus-visible:border-transparent focus-visible:bg-[#f2f2f2] focus-visible:outline-none"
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
        <span
          role="button"
          tabIndex={0}
          aria-label={`${t("添加")}${t(skill.name)}`}
          data-skill-add={skill.id}
          onClick={event => {
            event.stopPropagation();
            onAdd();
          }}
          onKeyDown={event => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              event.stopPropagation();
              onAdd();
            }
          }}
          className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] transition-colors hover:bg-[#e6e6e6]"
        >
          <img src="/assets/connector-add.svg" alt="" className="size-[16px]" />
        </span>
      </SmallTip>
    </div>
  );
}

// 列表空态（搜索无结果 / 暂无内容）：与项目列表页同一套空态插图 + 居中文案
function ExtensionsEmpty({ label }: { label: string }) {
  const { t } = useLocale();
  return (
    <div className="flex flex-1 items-center justify-center pb-[260px]">
      <div className="flex w-[320px] flex-col items-center justify-end">
        <div className="mb-[-80px] size-[320px] shrink-0 overflow-hidden">
          <img src="/assets/projects-empty-design.png" alt={t(label)} className="size-[320px] max-w-none object-cover" />
        </div>
        <div className="flex w-full flex-col items-center justify-center gap-[4px] pb-[32px]">
          <p className="whitespace-nowrap text-[14px] font-medium leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.38)]">
            {t(label)}
          </p>
        </div>
      </div>
    </div>
  );
}

export function ExtensionsView({ tab, onTabChange, onCreateWithAssistant, onUseExtension }: {
  tab: ExtensionsTab;
  onTabChange: (tab: ExtensionsTab) => void;
  /** 点「创建技能 / 创建专家」：由宿主回到新任务首页并预填输入框 */
  onCreateWithAssistant: (kind: CreateAssistantKind) => void;
  /** 点详情「使用」或卡片「+」：由宿主回到新任务首页并直接添加该技能 / 专家 token */
  onUseExtension: (style: InputTokenStyle) => void;
}) {
  const { t } = useLocale();
  const activeTab = EXTENSIONS_TABS.find(item => item.id === tab) ?? EXTENSIONS_TABS[0];
  const [detail, setDetail] = useState<DetailTarget | null>(null);
  const [query, setQuery] = useState("");
  // 详情弹窗里的开关状态：技能默认开启、专家默认关闭（按设计稿初始态），
  // 切换后保留在当前页面会话里，关闭再打开仍是上次的状态。
  const [enabledById, setEnabledById] = useState<Record<string, boolean>>({});
  const isEnabled = (kind: DetailTarget["kind"], id: string) =>
    enabledById[`${kind}:${id}`] ?? kind === "skill";
  const setEnabled = (kind: DetailTarget["kind"], id: string, next: boolean) =>
    setEnabledById(prev => ({ ...prev, [`${kind}:${id}`]: next }));

  const detailSkill = detail?.kind === "skill"
    ? SKILLS.find(item => item.id === detail.id) ?? null
    : null;
  const detailExpert = detail?.kind === "expert"
    ? EXPERTS.find(item => item.id === detail.id) ?? null
    : null;

  const isListTab = activeTab.id === "skills" || activeTab.id === "experts";
  const kind: CreateAssistantKind = activeTab.id === "experts" ? "expert" : "skill";
  const keyword = query.trim().toLowerCase();
  const matches = (name: string, description: string) =>
    `${name} ${t(name)} ${description} ${t(description)}`.toLowerCase().includes(keyword);
  const visibleSkills = keyword
    ? SKILLS.filter(skill => matches(skill.name, skill.description))
    : SKILLS;
  const visibleExperts = keyword
    ? EXPERTS.filter(expert => matches(expert.name, expert.description))
    : EXPERTS;

  // 切换页签时清空搜索关键字（两个页签的搜索框占位与结果互相独立）
  const changeTab = (next: ExtensionsTab) => {
    if (next === activeTab.id) return;
    setQuery("");
    onTabChange(next);
  };

  // 点击详情弹窗里的开关：切换启用状态并 toast 提示
  const toggleEnabled = (targetKind: DetailTarget["kind"], id: string) => {
    const next = !isEnabled(targetKind, id);
    setEnabled(targetKind, id, next);
    const message = targetKind === "skill"
      ? (next ? "技能已启用" : "技能已禁用")
      : (next ? "专家已启用" : "专家已禁用");
    toast.success(t(message));
  };

  const uninstall = (targetKind: DetailTarget["kind"], id: string, name: string) => {
    setEnabled(targetKind, id, false);
    setDetail(null);
    toast.success(`${t("已卸载 ")}${t(name)}`);
  };
  // 点击「使用」或卡片「+」：把该技能 / 专家以 token 形式直接添加到输入框（与拓展面板选中一致）
  const addToInput = (targetKind: DetailTarget["kind"], id: string, name: string, toastOnUse: boolean) => {
    const list = targetKind === "skill" ? SKILLS : EXPERTS;
    const index = list.findIndex(item => item.id === id);
    const item = list[index];
    if (!item) return;
    const style = targetKind === "skill"
      ? skillTokenStyle(item as SkillCardInfo, index, t(name))
      : expertTokenStyle(item as ExpertCardInfo, index, t(name));
    setDetail(null);
    if (toastOnUse) toast.success(`${t("已使用 ")}${t(name)}`);
    onUseExtension(style);
  };

  const createLabel = kind === "skill" ? "创建技能" : "创建专家";
  const searchLabel = kind === "skill" ? "搜索技能" : "搜索专家";
  const emptyLabel = keyword
    ? (kind === "skill" ? "未找到相关技能" : "未找到相关专家")
    : (kind === "skill" ? "暂无技能" : "暂无专家");

  return (
    <main className="relative min-h-0 flex-1 overflow-y-auto bg-white px-[16px] [scrollbar-gutter:stable] min-[800px]:px-[24px] min-[800px]:pt-[48px]">
      <div className="mx-auto flex min-h-full w-full max-w-[960px] flex-col pb-[40px]">
        {/* 页头：左侧页签，右侧搜索 + 创建按钮（与项目列表页的 ListPageHeader 同一套响应式交互） */}
        {/* 固定 48px 高（32 内容 + 16 底部间距）：切换到无搜索/创建按钮的「连接器」页签时高度不变，避免整页上下抖动 */}
        <header className="flex h-[48px] shrink-0 items-center gap-[12px] pb-[16px]">
          <div
            role="tablist"
            aria-label={t("技能·专家·连接器")}
            className="flex min-w-fit shrink-0 items-center gap-[24px]"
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
                  onClick={() => changeTab(item.id)}
                  className={`cursor-pointer text-[20px] font-medium leading-[28px] tracking-[0.02px] transition-colors ${
                    selected ? "text-[rgba(0,0,0,0.88)]" : "text-[rgba(0,0,0,0.38)] hover:text-[rgba(0,0,0,0.6)]"
                  }`}
                >
                  {t(item.label)}
                </button>
              );
            })}
          </div>
          {isListTab && (
            <>
              <ListPageSearch
                value={query}
                onValueChange={setQuery}
                placeholder={t(searchLabel)}
                ariaLabel={t(searchLabel)}
              />
              <button
                type="button"
                data-extensions-create=""
                onClick={() => onCreateWithAssistant(kind)}
                className="hidden shrink-0 cursor-pointer items-center justify-center gap-[8px] overflow-hidden rounded-[4px] bg-[#1e63f5] px-[16px] py-[5px] hover:bg-[#1554d1] min-[560px]:flex"
              >
                <img src="/assets/c136c.svg" alt="" className="shrink-0" />
                <span className="whitespace-nowrap text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(255,255,255,0.98)]">
                  {t(createLabel)}
                </span>
              </button>
              {/* <560px：主按钮收起为 32x32 蓝色 add-circle-fill 图标按钮 */}
              <button
                type="button"
                aria-label={t(createLabel)}
                data-extensions-create-compact=""
                onClick={() => onCreateWithAssistant(kind)}
                className="hidden size-[32px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] hover:bg-[#ebf4ff] active:bg-[#99c3ff] max-[559px]:flex"
              >
                <img src="/assets/project-add-circle.svg" alt="" className="size-[20px]" />
              </button>
            </>
          )}
        </header>
        <div
          id={`extensions-panel-${activeTab.id}`}
          role="tabpanel"
          aria-labelledby={`extensions-tab-${activeTab.id}`}
          data-extensions-panel={activeTab.id}
          className="flex min-h-0 flex-1 flex-col"
        >
          {activeTab.id === "skills" && (
            visibleSkills.length === 0 ? (
              <ExtensionsEmpty label={emptyLabel} />
            ) : (
              <div className="grid grid-cols-1 gap-[16px] min-[640px]:grid-cols-2">
                {visibleSkills.map(skill => (
                  <SkillCard
                    key={skill.id}
                    skill={skill}
                    onOpen={() => setDetail({ kind: "skill", id: skill.id })}
                    onAdd={() => addToInput("skill", skill.id, skill.name, false)}
                  />
                ))}
              </div>
            )
          )}
          {activeTab.id === "experts" && (
            visibleExperts.length === 0 ? (
              <ExtensionsEmpty label={emptyLabel} />
            ) : (
              <div className="grid grid-cols-1 gap-[16px] min-[640px]:grid-cols-2">
                {visibleExperts.map(expert => (
                  <ExpertCard
                    key={expert.id}
                    expert={expert}
                    onOpen={() => setDetail({ kind: "expert", id: expert.id })}
                    onAdd={() => addToInput("expert", expert.id, expert.name, false)}
                  />
                ))}
              </div>
            )
          )}
          {activeTab.id === "connectors" && <ConnectorsPanel />}
        </div>
      </div>
      {detailSkill && (
        <SkillDetailDialog
          skill={detailSkill}
          enabled={isEnabled("skill", detailSkill.id)}
          onToggle={() => toggleEnabled("skill", detailSkill.id)}
          onClose={() => setDetail(null)}
          onUninstall={() => uninstall("skill", detailSkill.id, detailSkill.name)}
          onUse={() => addToInput("skill", detailSkill.id, detailSkill.name, true)}
        />
      )}
      {detailExpert && (
        <ExpertDetailDialog
          expert={detailExpert}
          enabled={isEnabled("expert", detailExpert.id)}
          onToggle={() => toggleEnabled("expert", detailExpert.id)}
          onClose={() => setDetail(null)}
          onUninstall={() => uninstall("expert", detailExpert.id, detailExpert.name)}
          onUse={() => addToInput("expert", detailExpert.id, detailExpert.name, true)}
        />
      )}
    </main>
  );
}

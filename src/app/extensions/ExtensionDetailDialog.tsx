import { useEffect, type ReactNode } from "react";
import { useLocale } from "../i18n";
import { CONNECTORS } from "../components/connectors-store";
import { skillIconBackground, SKILLS, type SkillCardInfo } from "./skills";
import type { ExpertCardInfo } from "./experts";

// 技能 / 专家详情弹窗（Figma 11170:72160 / 11162:68864）：
// 560px 居中弹窗，从上到下依次是「图标 + 开关 + 关闭」「标题与简介」「说明正文」
// 「（专家专属）关联连接器 / 技能」「卸载 / 使用」。开关决定「使用」按钮是否可用。

function DetailDialog({ kind, labelledBy, onClose, children }: {
  kind: "skill" | "expert";
  labelledBy: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center bg-[rgba(0,0,0,0.5)]"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        data-extension-detail={kind}
        className="flex max-h-[calc(100vh-32px)] w-[560px] max-w-[calc(100vw-32px)] flex-col items-center gap-[16px] overflow-y-auto rounded-[16px] bg-white p-[24px]"
      >
        {children}
      </section>
    </div>
  );
}

function DetailSwitch({ checked, label, onChange }: {
  checked: boolean;
  label: string;
  onChange: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      className={`relative flex h-[20px] w-[40px] shrink-0 cursor-pointer items-center rounded-full border-0 p-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#99c3ff] ${
        checked ? "bg-[#1e63f5]" : "bg-[rgba(0,0,0,0.38)]"
      }`}
    >
      <span
        aria-hidden
        className={`block size-[16px] rounded-full bg-white transition-transform motion-reduce:transition-none ${
          checked ? "translate-x-[22px]" : "translate-x-[2px]"
        }`}
      />
    </button>
  );
}

function DetailHeader({ icon, iconBg, title, enabled, onToggle, onClose }: {
  icon: string;
  iconBg?: string;
  title: string;
  enabled: boolean;
  onToggle: () => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  return (
    <div className="flex w-full items-center justify-between">
      {iconBg ? (
        <span
          aria-hidden
          className="flex size-[40px] shrink-0 items-center justify-center rounded-[8px]"
          style={{ backgroundColor: iconBg }}
        >
          <img src={icon} alt="" className="size-[20px]" />
        </span>
      ) : (
        <img src={icon} alt="" className="size-[40px] shrink-0 rounded-[8px]" style={{ backgroundColor: skillIconBackground(icon) }} />
      )}
      <div className="flex items-center gap-[16px]">
        <DetailSwitch
          checked={enabled}
          label={`${t(title)} ${t(enabled ? "已开启" : "已关闭")}`}
          onChange={onToggle}
        />
        <button
          type="button"
          aria-label={t("关闭")}
          onClick={onClose}
          className="flex size-[32px] cursor-pointer items-center justify-center rounded-[4px] bg-transparent hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)]"
        >
          <img src="/assets/connector-modal-close.svg" alt="" className="size-[20px]" />
        </button>
      </div>
    </div>
  );
}

function DetailTitle({ id, title, description }: { id: string; title: string; description: string }) {
  const { t } = useLocale();
  return (
    <div className="flex w-full flex-col gap-[4px]">
      <h2 id={id} className="text-[16px] font-medium leading-[24px] tracking-[0.016px] text-[color:var(--bc-content-primary)]">
        {t(title)}
      </h2>
      <p className="text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[color:var(--bc-content-tertiary)]">
        {t(description)}
      </p>
    </div>
  );
}

function DetailFooter({ enabled, onUninstall, onUse }: {
  enabled: boolean;
  onUninstall: () => void;
  onUse: () => void;
}) {
  const { t } = useLocale();
  return (
    <div className="flex w-full items-center justify-between">
      <button
        type="button"
        onClick={onUninstall}
        className="flex cursor-pointer items-center gap-[8px] rounded-[8px] border border-[var(--bc-line-gray-default)] bg-white px-[15px] py-[4px] text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)]"
      >
        {t("卸载")}
      </button>
      <button
        type="button"
        disabled={!enabled}
        onClick={onUse}
        className="flex cursor-pointer items-center gap-[8px] rounded-[8px] border-0 bg-[var(--bc-bg-color-full-default)] px-[16px] py-[5px] text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)] focus-visible:bg-[var(--bc-bg-color-full-hover)] disabled:cursor-default disabled:bg-[var(--bc-bg-color-full-disabled)] disabled:text-[color:var(--bc-content-fixed-white-secondary)] disabled:hover:bg-[var(--bc-bg-color-full-disabled)]"
      >
        {t("使用")}
      </button>
    </div>
  );
}

export function SkillDetailDialog({ skill, enabled, onToggle, onClose, onUninstall, onUse }: {
  skill: SkillCardInfo;
  enabled: boolean;
  onToggle: () => void;
  onClose: () => void;
  onUninstall: () => void;
  onUse: () => void;
}) {
  const { t } = useLocale();
  return (
    <DetailDialog kind="skill" labelledBy="skill-detail-title" onClose={onClose}>
      <DetailHeader
        icon={skill.icon}
        title={skill.name}
        enabled={enabled}
        onToggle={onToggle}
        onClose={onClose}
      />
      <DetailTitle id="skill-detail-title" title={skill.name} description={skill.description} />
      <div
        data-extension-detail-body=""
        className="w-full rounded-[8px] bg-[var(--bc-bg-gray-default)] p-[12px] text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[color:var(--bc-content-primary)]"
      >
        <p className="font-medium">{t("工作方式")}</p>
        <p className="mt-[10px] whitespace-pre-line">{t(skill.howItWorks)}</p>
      </div>
      <DetailFooter enabled={enabled} onUninstall={onUninstall} onUse={onUse} />
    </DetailDialog>
  );
}

export function ExpertDetailDialog({ expert, enabled, onToggle, onClose, onUninstall, onUse }: {
  expert: ExpertCardInfo;
  enabled: boolean;
  onToggle: () => void;
  onClose: () => void;
  onUninstall: () => void;
  onUse: () => void;
}) {
  const { t } = useLocale();
  const connectors = expert.connectorIds
    .map(id => CONNECTORS.find(item => item.id === id))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  const skills = expert.skillIds
    .map(id => SKILLS.find(item => item.id === id))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  return (
    <DetailDialog kind="expert" labelledBy="expert-detail-title" onClose={onClose}>
      <DetailHeader
        icon={expert.icon}
        iconBg={expert.iconBg}
        title={expert.name}
        enabled={enabled}
        onToggle={onToggle}
        onClose={onClose}
      />
      <DetailTitle id="expert-detail-title" title={expert.name} description={expert.description} />
      <div
        data-extension-detail-body=""
        className="w-full rounded-[8px] bg-[var(--bc-bg-gray-default)] p-[12px] text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[color:var(--bc-content-primary)]"
      >
        <p className="whitespace-pre-line">{t(expert.detail)}</p>
      </div>
      {connectors.length > 0 && (
        <section data-extension-detail-connectors="" className="flex w-full flex-col gap-[12px]">
          <h3 className="text-[14px] font-medium leading-[22px] tracking-[0.014px] text-black">{t("连接器")}</h3>
          {connectors.map(connector => (
            <div
              key={connector.id}
              data-extension-detail-connector-row={connector.id}
              className="flex w-full items-center gap-[12px] rounded-[12px]"
            >
              <img src={connector.cardIcon} alt="" className="size-[40px] shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[color:var(--bc-content-primary)]">
                  {t(connector.name)}
                </p>
                <p className="truncate text-[12px] font-normal leading-[20px] tracking-[0.012px] text-[color:var(--bc-content-tertiary)]">
                  {t(connector.description)}
                </p>
              </div>
            </div>
          ))}
        </section>
      )}
      {skills.length > 0 && (
        <section data-extension-detail-skills="" className="flex w-full flex-col gap-[12px]">
          <h3 className="text-[14px] font-medium leading-[22px] tracking-[0.014px] text-black">{t("技能")}</h3>
          {skills.map(skill => (
            <div
              key={skill.id}
              data-extension-detail-skill-row={skill.id}
              className="flex w-full items-center gap-[12px] rounded-[12px]"
            >
              <img src={skill.icon} alt="" className="size-[40px] shrink-0 rounded-[8px]" style={{ backgroundColor: skillIconBackground(skill.icon) }} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[color:var(--bc-content-primary)]">
                  {t(skill.name)}
                </p>
                <p className="truncate text-[12px] font-normal leading-[20px] tracking-[0.012px] text-[color:var(--bc-content-tertiary)]">
                  {t(skill.description)}
                </p>
              </div>
            </div>
          ))}
        </section>
      )}
      <DetailFooter enabled={enabled} onUninstall={onUninstall} onUse={onUse} />
    </DetailDialog>
  );
}

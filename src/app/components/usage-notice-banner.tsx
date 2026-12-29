import { useDemoMode } from "../demo-mode";
import { useLocale, type Locale } from "../i18n";

function formatResetDate(locale: Locale) {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  if (locale === "en") {
    return new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long", day: "numeric" }).format(date);
  }
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

/** Figma 8884:35637（套餐已过期）与 11249:28598（额度已用尽）：替代输入区的提示横幅 */
export function UsageNoticeBanner() {
  const { usageNotice } = useDemoMode();
  const { locale, t } = useLocale();
  if (!usageNotice) return null;

  const expired = usageNotice === "expired";
  const title = expired ? t("套餐已过期") : t("你的额度已用尽");
  const description = expired
    ? t("当前套餐已到期；如需继续使用，请联系企业管理员")
    : t("请联系企业管理员增加用量，或在{date}重置后再试").replace("{date}", formatResetDate(locale));

  return (
    <div
      role="status"
      aria-live="polite"
      data-usage-notice={usageNotice}
      className={`mx-auto w-full px-[var(--bc-space-s3)] py-[var(--bc-space-s2)] shadow-[0_0_12px_rgba(24,24,24,0.08)] ${expired ? "rounded-[var(--bc-radius-r4)]" : "rounded-[var(--bc-radius-r5)]"}`}
      style={{ background: "linear-gradient(90deg, rgba(254, 249, 236, 1) 0%, rgba(255, 255, 255, 1) 100%)" }}
    >
      <div className="flex items-center gap-[var(--bc-space-s2)]">
        <img src={expired ? "/assets/plan-expired.svg" : "/assets/usage-exhausted.svg"} alt="" width="16" height="16" className="size-[16px] shrink-0" />
        <span className="min-w-0 flex-1 text-[length:var(--bc-font-size-default-s2)] font-medium leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">{title}</span>
      </div>
      <p className="pl-[var(--bc-space-s6)] text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] text-[color:var(--bc-content-tertiary)]">{description}</p>
    </div>
  );
}

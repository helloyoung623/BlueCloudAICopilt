import type { ConnectorRequest } from "./types";
import type { ConnectorInfo } from "../components/connectors-store";
import { RadarArcLoader } from "../components/radar-arc-loader";
import { TaskIcon, ToolLoading } from "../components/agent-process";
import { useLocale } from "../i18n";

// Figma 11368:66254. Shared connection card; only its action callback
// supplies an authorization adapter (currently demo only).
export function ConnectorRequestCard({ connector, request, onConnect, onCancel }: {
  connector: ConnectorInfo;
  request: ConnectorRequest;
  onConnect: () => void;
  onCancel: () => void;
}) {
  const { t } = useLocale();
  const name = t(connector.name);
  const title = t("等待你连接 {name}").replace("{name}", name);
  const connecting = request.status === "connecting";
  return <section aria-label={title} data-testid="connector-request-card" data-status={request.status} className="w-full overflow-hidden rounded-[var(--bc-radius-r5)] border border-[var(--bc-line-gray-default)] bg-[var(--bc-bg-gray-container)] shadow-[0_0_12px_rgba(24,24,24,0.08)]">
    <header className="flex items-center gap-[var(--bc-space-s2)] p-[var(--bc-space-s4)]">
      <h2 className="min-w-0 flex-1 text-[length:var(--bc-font-size-default-s3)] font-medium leading-[var(--bc-line-height-default-h3)] text-[color:var(--bc-content-primary)]">{title}</h2>
      <button type="button" aria-label={t("取消连接")} onClick={onCancel} className="size-[24px] shrink-0 cursor-pointer rounded-[var(--bc-radius-r2)] p-[var(--bc-space-s1)] hover:bg-[var(--bc-bg-gray-hover)]"><img src="/assets/question-close.svg" alt="" /></button>
    </header>
    <div className="flex items-center gap-[var(--bc-space-s3)] px-[var(--bc-space-s4)] pb-[var(--bc-space-s4)]">
      <div className="flex size-[40px] shrink-0 items-center justify-center">
        {connector.id === "m365" ? <img src="/assets/connector-request-m365.png" alt="" width={32} height={32} /> : <img src={connector.cardIcon} alt="" className="size-[40px]" />}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">{name}</p>
        <p className="truncate text-[length:var(--bc-font-size-default-s1)] leading-[var(--bc-line-height-default-h1)] text-[color:var(--bc-content-tertiary)]">{t(connector.description)}</p>
      </div>
      <button type="button" disabled={connecting || !request.demo} onClick={onConnect} aria-busy={connecting}
        className="flex shrink-0 items-center gap-[var(--bc-space-s2)] whitespace-nowrap rounded-[var(--bc-radius-r3)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-s4)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)] disabled:cursor-not-allowed disabled:bg-[var(--bc-bg-color-full-disabled)] disabled:text-[color:var(--bc-content-fixed-white-secondary)] disabled:hover:bg-[var(--bc-bg-color-full-disabled)]">
        {connecting ? <><span className="size-[16px] animate-spin rounded-[var(--bc-radius-full)] border-2 border-white/25 border-t-white/70" />{t("连接中")}</> : <>{t("连接 {name}").replace("{name}", name)}<img src="/assets/connector-request-external.svg" alt="" width={16} height={16} /></>}
      </button>
    </div>
  </section>;
}

export function ConnectorRequestRecord({ connector, request }: { connector: ConnectorInfo; request: ConnectorRequest }) {
  const { t } = useLocale();
  const name = t(connector.name);
  const success = request.status === "connected";
  const cancelled = request.status === "cancelled";
  const label = t(success ? "连接 {name} 成功" : cancelled ? "用户已取消连接 {name}" : "正在等你连接 {name}…").replace("{name}", name);
  return <div role="status" data-testid="connector-request-record" data-status={request.status} className="flex items-center gap-[var(--bc-space-s2)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)]">
    {success ? <img src={connector.icon} alt="" width={connector.iconSize} height={connector.iconSize} className="shrink-0" /> : cancelled ? <TaskIcon type="react-cancel" /> : <RadarArcLoader />}
    {success || cancelled ? <span>{label}</span> : <ToolLoading text={label} />}
  </div>;
}

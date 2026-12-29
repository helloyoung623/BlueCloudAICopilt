import { Fragment, useEffect, useRef, useState } from "react";
import { toast } from "../toast";
import { OperationMenu } from "./operation-menu";
import { SmallTip } from "./task-artifacts";
import {
  connectConnector as storeConnect, disconnectConnector as storeDisconnect,
  isError, orderedConnectors,
  CONNECTORS, M365_SERVICES, useConnectorState,
} from "./connectors-store";
import type { ConnectorInfo } from "./connectors-store";
import { useLocale } from "../i18n";

// Figma 10118:87777 / 10126:98522 / 10122:98024 / 10122:98264
// 标题下 2 列卡片网格，不做分组；已连接排前、未连接排后。
// 卡片整体可点击：未连接 → 连接弹窗，已连接 → 详情弹窗。
// 右侧 + 保留原来的 loading → toast 连接；右侧 … 打开 160px 操作菜单。
function ConnectorCard({
  connector,
  connected,
  error,
  loading,
  onOpen,
  onConnect,
  onMoreClick,
}: {
  connector: ConnectorInfo;
  connected: boolean;
  error: boolean;
  loading: boolean;
  onOpen: () => void;
  onConnect: () => void;
  onMoreClick: (anchor: HTMLElement) => void;
}) {
  const { t } = useLocale();
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`${t(connector.name)}${t("详情")}`}
      onClick={onOpen}
      onKeyDown={event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      className={
`flex min-w-0 cursor-pointer items-center gap-[var(--bc-space-s3)] rounded-[var(--bc-radius-r4)] border p-[11px] transition-colors hover:bg-[var(--bc-bg-gray-hover)] hover:border-transparent focus-visible:bg-[var(--bc-bg-gray-hover)] focus-visible:border-transparent focus-visible:outline-none
${error ? "border-[#fde7b5]" : "border-[var(--bc-line-gray-light)]"}
`}
    >
      <img src={connector.cardIcon} alt="" className="size-[40px] shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{t(connector.name)}</p>
        <p className="truncate text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-tertiary)]">{t(connector.description)}</p>
      </div>
      {error && (
        <span className="flex shrink-0 items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-full)] bg-[var(--bc-functional-warning-low)] pl-[2px] pr-[var(--bc-space-s2)]">
          <img src="/assets/connector-warning.svg" alt="" className="size-[16px]" />
          <span className="text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-functional-warning-default)]">{t("连接异常")}</span>
        </span>
      )}
      {connected ? (
        <button
          type="button"
          aria-label={`${t(connector.name)}${t("更多")}`}
          title={t("更多")}
          onClick={event => { event.stopPropagation(); onMoreClick(event.currentTarget); }}
          className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] bg-transparent hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)]"
        >
          <img src="/assets/connector-more.svg" alt="" className="size-[16px]" />
        </button>
      ) : (
        <SmallTip label={t("连接")} side="top">
          <button
            type="button"
            aria-label={`${t("连接")} ${t(connector.name)}`}
            disabled={loading}
            onClick={event => { event.stopPropagation(); onConnect(); }}
            className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] bg-transparent hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)] disabled:cursor-default disabled:hover:bg-transparent"
          >
            {loading
              ? <span className="block size-[14px] animate-spin rounded-[var(--bc-radius-full)] border-2 border-[rgba(0,0,0,0.15)] border-t-[rgba(0,0,0,0.65)]" />
              : <img src="/assets/connector-add.svg" alt="" className="size-[16px]" />}
          </button>
        </SmallTip>
      )}
    </div>
  );
}

// Figma 10122:98024（未连接）/ 10122:98264（已连接）
export function ConnectorDialog({
  connector,
  connected,
  error,
  loading,
  verifying,
  onClose,
  onConnect,
  onDisconnect,
  onRevalidate,
}: {
  connector: ConnectorInfo;
  connected: boolean;
  error: boolean;
  loading: boolean;
  verifying: boolean;
  onClose: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onRevalidate: () => void;
}) {
  const { t } = useLocale();
  const isM365 = connector.id === "m365";
  const [m365Services, setM365Services] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(M365_SERVICES.map(service => [service.id, true])),
  );
  return (
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center bg-[rgba(0,0,0,0.5)]"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="connector-dialog-title"
        className="relative flex w-[560px] max-w-[calc(100vw-32px)] flex-col items-center gap-[var(--bc-space-s7)] rounded-[var(--bc-radius-r5)] bg-white p-[var(--bc-space-s6)]"
      >
        <button
          type="button"
          aria-label={t("关闭")}
          onClick={onClose}
          className="absolute right-[12px] top-[12px] flex size-[24px] cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] bg-transparent hover:bg-[var(--bc-bg-gray-hover)] hover:shadow-[inset_0_0_0_1px_#ffffff] focus-visible:bg-[var(--bc-bg-gray-hover)] focus-visible:shadow-[inset_0_0_0_1px_#ffffff]"
        >
          <img src="/assets/connector-modal-close.svg" alt="" className="size-[16px]" />
        </button>

        {error && (
          <span className="flex shrink-0 items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-full)] bg-[var(--bc-functional-warning-low)] pl-[2px] pr-[var(--bc-space-s2)]">
            <img src="/assets/connector-warning.svg" alt="" className="size-[16px]" />
            <span className="text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-functional-warning-default)]">{t("连接异常，请重新验证")}</span>
          </span>
        )}

        <div className="flex items-center gap-[var(--bc-space-s4)]">
          {/* 左框：产品 logo；右框：要连接的连接器对象（Figma 10122:98024） */}
          <div className="flex size-[80px] shrink-0 items-center justify-center rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-default)] bg-white">
            <img src="/assets/connector-product-logo.svg" alt="" className="size-[56px]" />
          </div>
          <img src="/assets/connector-link.svg" alt="" className="size-[16px] shrink-0" />
          <div className="flex size-[80px] shrink-0 items-center justify-center rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-default)] bg-white">
            <img src={connector.icon} alt="" className="size-[56px]" />
          </div>
        </div>

        <div className="flex w-full flex-col items-center gap-[var(--bc-space-s2)]">
          <h2 id="connector-dialog-title" className="text-[length:var(--bc-font-size-default-s4)] font-medium leading-[var(--bc-line-height-default-h4)] tracking-[0.02px] text-black">{t("连接")} {t(connector.name)}</h2>
          <p className="text-center text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-tertiary)]">{t(connector.detail)}</p>
        </div>

        {isM365 && (
          <div data-m365-services="" className="flex w-full flex-col gap-[var(--bc-space-s3)]">
            {M365_SERVICES.map((service, index) => {
              const enabled = m365Services[service.id] ?? true;
              return (
                <Fragment key={service.id}>
                  {index > 0 && (
                    <div className="relative h-0">
                      <div className="absolute inset-x-0 top-0 h-px bg-[var(--bc-line-gray-light)]" />
                    </div>
                  )}
                  <div data-m365-service={service.id} className="flex items-center gap-[var(--bc-space-s2)]">
                    <img src={service.icon} alt="" className="size-[32px] shrink-0" />
                    <span className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-black">
                      {t(service.name)}
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      aria-label={`${t(service.name)} ${t(enabled ? "已开启" : "已关闭")}`}
                      onClick={() => setM365Services(prev => ({ ...prev, [service.id]: !enabled }))}
                      className="flex shrink-0 cursor-pointer items-center border-0 bg-transparent p-[var(--bc-space-none)] focus-visible:outline-none"
                    >
                      <img
                        src={enabled ? "/assets/connector-switch-on.svg" : "/assets/connector-switch-off.svg"}
                        alt=""
                        className="h-[16px] w-[32px]"
                      />
                    </button>
                  </div>
                </Fragment>
              );
            })}
          </div>
        )}

        {connected ? (
          <div className="flex items-center justify-center gap-[var(--bc-space-s3)]">
            <button
              type="button"
              disabled={verifying}
              onClick={onRevalidate}
              className="flex cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] bg-white px-[calc(var(--bc-space-s4)_-_1px)] py-[var(--bc-space-s1)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)] disabled:cursor-default disabled:hover:bg-white"
            >
              {verifying
                ? <span className="block size-[16px] shrink-0 animate-spin rounded-[var(--bc-radius-full)] border-[1.5px] border-[rgba(0,0,0,0.15)] border-t-[rgba(0,0,0,0.65)]" />
                : <img src="/assets/connector-refresh.svg" alt="" className="size-[16px]" />}
              {verifying ? t("验证中") : t("重新验证")}
            </button>
            <button
              type="button"
              onClick={onDisconnect}
              className="flex cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] bg-white px-[calc(var(--bc-space-s4)_-_1px)] py-[var(--bc-space-s1)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)]"
            >
              <img src="/assets/connector-delete2.svg" alt="" className="size-[16px]" />
              {t("解除连接")}
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={loading}
            onClick={onConnect}
            className="flex cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-s4)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)] disabled:cursor-default disabled:bg-[var(--bc-bg-color-full-disabled)]"
          >
            {loading
              ? <>
                  <span className="block size-[16px] shrink-0 animate-spin rounded-[var(--bc-radius-full)] border-[1.5px] border-[rgba(255,255,255,0.38)] border-t-[rgba(255,255,255,0.98)]" />
                  {t("授权中")}
                </>
              : <>{t("连接")} {t(connector.name)}<img src="/assets/connector-external.svg" alt="" className="size-[16px]" /></>}
          </button>
        )}
      </section>
    </div>
  );
}

// 连接器卡片面板：从原「连接器」页抽出，嵌在「技能·专家·连接器」模块的「连接器」页签里
// （Figma 11137:66455）。页签与页面容器由 ExtensionsView 提供，这里只负责卡片网格、更多菜单和弹窗。
export function ConnectorsPanel() {
  const { t } = useLocale();
  const state = useConnectorState();
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [dialogId, setDialogId] = useState<string | null>(null);
  const [moreId, setMoreId] = useState<string | null>(null);
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => () => { timers.current.forEach(clearTimeout); }, []);

  const dialogConnector = dialogId ? CONNECTORS.find(c => c.id === dialogId) ?? null : null;
  const dialogConnected = dialogId ? state.connectedIds.includes(dialogId) : false;
  const moreConnector = moreId ? CONNECTORS.find(c => c.id === moreId) ?? null : null;

  useEffect(() => {
    if (!dialogId) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setDialogId(null); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [dialogId]);

  // 模拟连接：loading 1.5s → toast → 更新共享状态（弹窗此时会切换成已连接态）
  const connect = (item: ConnectorInfo) => {
    if (loadingId) return;
    setLoadingId(item.id);
    const timer = setTimeout(() => {
      toast.success(`${t("已连接 ")}${t(item.name)}`);
      storeConnect(item.id);
      setDialogId(current => current === item.id ? null : current);
      setLoadingId(null);
      timers.current = timers.current.filter(t => t !== timer);
    }, 1500);
    timers.current.push(timer);
  };

  const disconnect = (item: ConnectorInfo) => {
    storeDisconnect(item.id);
    setDialogId(null);
    setMoreId(null);
    setMoreAnchor(null);
    toast.success(`${t("已解除连接 ")}${t(item.name)}`);
  };

  // 重新验证：mock 重新验证失败，保留连接异常态（演示用的异常样式不能被点没）
  const revalidate = (id: string) => {
    if (verifyingId) return;
    setMoreId(null);
    setMoreAnchor(null);
    setVerifyingId(id);
    const timer = setTimeout(() => {
      setVerifyingId(null);
      toast.error(t("重新验证失败，连接异常仍存在"));
      timers.current = timers.current.filter(t => t !== timer);
    }, 900);
    timers.current.push(timer);
  };

  useEffect(() => {
    if (!moreId) return;
    const close = (event: MouseEvent) => {
      if (!moreAnchor?.contains(event.target as Node) &&
          !(event.target as HTMLElement).closest("[data-connector-more-menu]")) {
        setMoreId(null);
        setMoreAnchor(null);
      }
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [moreId, moreAnchor]);

  const renderCard = (connector: ConnectorInfo, isConnected: boolean) => (
    <ConnectorCard
      key={connector.id}
      connector={connector}
      connected={isConnected}
      error={isError(state, connector.id)}
      loading={loadingId === connector.id}
      onOpen={() => setDialogId(connector.id)}
      onConnect={() => connect(connector)}
      onMoreClick={anchor => { setDialogId(null); setMoreId(connector.id); setMoreAnchor(anchor); }}
    />
  );

  return (
    <>
      {/* 2 列网格；异常最前 → 已连接 → 未连接，组内按默认顺序 */}
      <div className="grid grid-cols-1 gap-[var(--bc-space-s4)] min-[640px]:grid-cols-2">
        {orderedConnectors(state).map(connector =>
          renderCard(connector, state.connectedIds.includes(connector.id))
        )}
      </div>
      {moreConnector && moreAnchor && (
        <OperationMenu
          anchor={moreAnchor}
          align="auto"
          gap={4}
          data-connector-more-menu=""
          role="menu"
          aria-label={t("连接器操作")}
          className="w-[160px] overflow-hidden rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] px-[var(--bc-space-s2)] py-[var(--bc-space-s1)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        >
          <div className="flex w-full flex-col py-[var(--bc-space-s1)]">
            <button
              type="button"
              role="menuitem"
              onClick={() => disconnect(moreConnector)}
              className="flex h-[44px] w-full cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)]"
            >
              <img src="/assets/connector-menu-delete.svg" alt="" className="size-[16px] shrink-0" />
              <span className="min-w-0 flex-1 truncate">{t("解除连接")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => revalidate(moreConnector.id)}
              className="flex h-[44px] w-full cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)]"
            >
              <img src="/assets/connector-menu-refresh.svg" alt="" className="size-[16px] shrink-0" />
              <span className="min-w-0 flex-1 truncate">{t("重新验证")}</span>
            </button>
          </div>
        </OperationMenu>
      )}
      {dialogConnector && (
        <ConnectorDialog
          connector={dialogConnector}
          connected={dialogConnected}
          error={isError(state, dialogConnector.id)}
          loading={loadingId === dialogConnector.id}
          verifying={verifyingId === dialogConnector.id}
          onClose={() => setDialogId(null)}
          onConnect={() => connect(dialogConnector)}
          onDisconnect={() => disconnect(dialogConnector)}
          onRevalidate={() => revalidate(dialogConnector.id)}
        />
      )}
    </>
  );
}

import { useEffect, useRef, useState } from "react";
import { toast } from "../toast";
import { OperationMenu } from "./operation-menu";
import {
  connectConnector as storeConnect, disconnectConnector as storeDisconnect,
  isError, orderedConnectors,
  CONNECTORS, useConnectorState,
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
`flex min-h-[72px] min-w-0 cursor-pointer items-center gap-[12px] rounded-[12px] border px-[12px] py-[12px] transition-colors hover:bg-[#f2f2f2] hover:border-transparent focus-visible:bg-[#f2f2f2] focus-visible:border-transparent focus-visible:outline-none 
${error ? "border-[#fde7b5]" : "border-[#e6e6e6]"}
`}
    >
      <img src={connector.cardIcon} alt="" className="shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.88)]">{t(connector.name)}</p>
        <p className="truncate text-[12px] font-normal leading-[20px] tracking-[0.012px] text-[rgba(0,0,0,0.38)]">{t(connector.description)}</p>
      </div>
      {error && (
        <span className="flex shrink-0 items-center gap-[8px] rounded-[18px] bg-[#fef9ec] pl-[2px] pr-[8px]">
          <img src="/assets/connector-warning.svg" alt="" className="size-[16px]" />
          <span className="text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[#f3c63d]">{t("连接异常")}</span>
        </span>
      )}
      {connected ? (
        <button
          type="button"
          aria-label={`${t(connector.name)}${t("更多")}`}
          title={t("更多")}
          onClick={event => { event.stopPropagation(); onMoreClick(event.currentTarget); }}
          className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] bg-transparent hover:bg-[#e6e6e6] focus-visible:bg-[#e6e6e6]"
        >
          <img src="/assets/connector-more.svg" alt="" className="size-[16px]" />
        </button>
      ) : (
        <button
          type="button"
          aria-label={`${t("添加")}${t(connector.name)}`}
          title={t("添加")}
          disabled={loading}
          onClick={event => { event.stopPropagation(); onConnect(); }}
          className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] bg-transparent hover:bg-[#e6e6e6] focus-visible:bg-[#e6e6e6] disabled:cursor-default disabled:hover:bg-transparent"
        >
          {loading
            ? <span className="block size-[14px] animate-spin rounded-full border-2 border-[rgba(0,0,0,0.15)] border-t-[rgba(0,0,0,0.65)]" />
            : <img src="/assets/connector-add.svg" alt="" className="size-[16px]" />}
        </button>
      )}
    </div>
  );
}

// Figma 10122:98024（未连接）/ 10122:98264（已连接）
function ConnectorDialog({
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
  return (
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center bg-[rgba(0,0,0,0.5)]"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="connector-dialog-title"
        className="relative flex w-[560px] max-w-[calc(100vw-32px)] flex-col items-center gap-[32px] rounded-[16px] bg-white p-[24px]"
      >
        <button
          type="button"
          aria-label={t("关闭")}
          onClick={onClose}
          className="absolute right-[12px] top-[12px] flex size-[24px] cursor-pointer items-center justify-center rounded-[4px] bg-transparent hover:bg-[#f2f2f2] hover:shadow-[inset_0_0_0_1px_#ffffff] focus-visible:bg-[#f2f2f2] focus-visible:shadow-[inset_0_0_0_1px_#ffffff]"
        >
          <img src="/assets/connector-modal-close.svg" alt="" className="size-[16px]" />
        </button>

        {error && (
          <span className="flex shrink-0 items-center gap-[8px] rounded-[18px] bg-[#fef9ec] pl-[2px] pr-[8px]">
            <img src="/assets/connector-warning.svg" alt="" className="size-[16px]" />
            <span className="text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[#f3c63d]">{t("连接异常，请重新验证")}</span>
          </span>
        )}

        <div className="flex items-center gap-[16px]">
          {/* 左框：产品 logo；右框：要连接的连接器对象（Figma 10122:98024） */}
          <div className="flex size-[80px] shrink-0 items-center justify-center rounded-[12px] border border-[#e6e6e6] bg-white">
            <img src="/assets/connector-product-logo.svg" alt="" className="size-[56px]" />
          </div>
          <img src="/assets/connector-link.svg" alt="" className="size-[16px] shrink-0" />
          <div className="flex size-[80px] shrink-0 items-center justify-center rounded-[12px] border border-[#e6e6e6] bg-white">
            <img src={connector.icon} alt="" className="size-[56px]" />
          </div>
        </div>

        <div className="flex w-full flex-col items-center gap-[8px]">
          <h2 id="connector-dialog-title" className="text-[20px] font-medium leading-[28px] tracking-[0.02px] text-black">{t("连接")}{t(connector.name)}</h2>
          <p className="text-center text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.38)]">{t(connector.detail)}</p>
        </div>

        {connected ? (
          <div className="flex items-center justify-center gap-[12px]">
            <button
              type="button"
              disabled={verifying}
              onClick={onRevalidate}
              className="flex cursor-pointer items-center gap-[8px] rounded-[8px] border border-[#e6e6e6] bg-white px-[16px] py-[5px] text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.88)] hover:bg-[#f2f2f2] focus-visible:bg-[#f2f2f2] disabled:cursor-default disabled:hover:bg-white"
            >
              {verifying
                ? <span className="block size-[16px] shrink-0 animate-spin rounded-full border-[1.5px] border-[rgba(0,0,0,0.15)] border-t-[rgba(0,0,0,0.65)]" />
                : <img src="/assets/connector-refresh.svg" alt="" className="size-[16px]" />}
              {verifying ? t("验证中") : t("重新验证")}
            </button>
            <button
              type="button"
              onClick={onDisconnect}
              className="flex cursor-pointer items-center gap-[8px] rounded-[8px] border border-[#e6e6e6] bg-white px-[16px] py-[5px] text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.88)] hover:bg-[#f2f2f2] focus-visible:bg-[#f2f2f2]"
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
            className="flex cursor-pointer items-center gap-[8px] rounded-[8px] bg-[#1e63f5] px-[16px] py-[5px] text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(255,255,255,0.98)] hover:bg-[#1554d1] disabled:cursor-default disabled:bg-[#99c3ff]"
          >
            {loading
              ? <>
                  <span className="block size-[16px] shrink-0 animate-spin rounded-full border-[1.5px] border-[rgba(255,255,255,0.38)] border-t-[rgba(255,255,255,0.98)]" />
                  {t("授权中")}
                </>
              : <>{t("连接")}{t(connector.name)}<img src="/assets/connector-external.svg" alt="" className="size-[16px]" /></>}
          </button>
        )}
      </section>
    </div>
  );
}

export function ConnectorsView() {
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
    // Figma 10126:98522：标题框位于 y=48，网格紧接其下
    <main className="relative min-h-0 flex-1 overflow-y-auto bg-white px-[16px] pt-[48px] min-[800px]:px-[24px]">
      <div className="mx-auto flex min-h-full w-full max-w-[960px] flex-col pb-[40px]">
        <h1 className="flex h-[44px] items-end pb-[16px] text-[20px] font-medium leading-[28px] tracking-[0.02px] text-[rgba(0,0,0,0.88)]">{t("连接器")}</h1>
        {/* 2 列网格；异常最前 → 已连接 → 未连接，组内按默认顺序 */}
        <div className="grid grid-cols-1 gap-[16px] min-[640px]:grid-cols-2">
          {orderedConnectors(state).map(connector =>
            renderCard(connector, state.connectedIds.includes(connector.id))
          )}
        </div>
      </div>
      {moreConnector && moreAnchor && (
        <OperationMenu
          anchor={moreAnchor}
          align="auto"
          gap={4}
          data-connector-more-menu=""
          role="menu"
          aria-label={t("连接器操作")}
          className="w-[160px] overflow-hidden rounded-[12px] border border-[#f2f2f2] bg-white px-[8px] py-[4px] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        >
          <div className="flex w-full flex-col py-[4px]">
            <button
              type="button"
              role="menuitem"
              onClick={() => disconnect(moreConnector)}
              className="flex h-[44px] w-full cursor-pointer items-center gap-[8px] rounded-[8px] px-[8px] text-left text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.88)] hover:bg-[#f2f2f2] focus-visible:bg-[#f2f2f2]"
            >
              <img src="/assets/connector-menu-delete.svg" alt="" className="size-[16px] shrink-0" />
              <span className="min-w-0 flex-1 truncate">{t("解除连接")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => revalidate(moreConnector.id)}
              className="flex h-[44px] w-full cursor-pointer items-center gap-[8px] rounded-[8px] px-[8px] text-left text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.88)] hover:bg-[#f2f2f2] focus-visible:bg-[#f2f2f2]"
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
    </main>
  );
}

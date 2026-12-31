import { MenuIcon } from "./ui/menu-icon";
import { useEffect, useRef, useState } from "react";
import { toast } from "../toast";
import { SmallTip } from "./task-artifacts";
import {
  connectConnector as storeConnect,
  isConnected, isEnabled, isError, orderedConnectors,
  toggleConnectorEnabled, useConnectorState,
} from "./connectors-store";
import { useLocale } from "../i18n";

// 连接器下拉面板内容（Figma 10407:61931 / 10306:61558）：
// 已连接排在前面带开关、未连接显示「连接」、连接异常显示警示图标（悬停出「重新验证」提示），
// 底部分隔线 + 管理连接器。
// 「添加内容」子面板与首页灰条「连接器」入口共用这一份，避免两处各写一遍走偏。
export function ConnectorMenuPanel({ onManage }: { onManage?: () => void }) {
  const { t, locale } = useLocale();
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => { timers.current.forEach(clearTimeout); }, []);

  const state = useConnectorState();
  // 异常最前 → 已连接 → 未连接，组内按默认顺序
  const rows = orderedConnectors(state);

  // 连接是模拟交互：loading 1.5s → toast → 该行变开关（默认打开）并排到前面
  const connect = (id: string, name: string) => {
    if (loadingId) return;
    setLoadingId(id);
    const timer = setTimeout(() => {
      toast.success(`${t("已连接 ")}${t(name)}`);
      storeConnect(id);
      setLoadingId(null);
      timers.current = timers.current.filter(t => t !== timer);
    }, 1500);
    timers.current.push(timer);
  };

  // 重新验证：mock 验证失败，连接异常样式保留（演示可反复查看异常态）
  const verify = (id: string) => {
    if (verifyingId) return;
    setVerifyingId(id);
    const timer = setTimeout(() => {
      setVerifyingId(null);
      toast.error(t("重新验证失败，连接异常仍存在"));
      timers.current = timers.current.filter(t => t !== timer);
    }, 900);
    timers.current.push(timer);
  };

  return (
    <div className="flex w-full flex-col py-[var(--bc-space-4)]">
      {rows.map(item => {
        const connected = isConnected(state, item.id);
        const enabled = isEnabled(state, item.id);
        const error = isError(state, item.id);
        const loading = loadingId === item.id;
        return (
          <div key={item.id} role="menuitem" className={`relative flex h-[44px] w-full items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] hover:bg-[var(--bc-bg-gray-hover)] ${error ? "z-20" : ""}`}>
            <img src={item.icon} alt="" style={{ width: item.iconSize, height: item.iconSize }} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{t(item.name)}</span>
                        {error ? (
              <SmallTip
                side="top"
                align="end"
                hoverable
                ariaLabel={t("连接异常，请重新验证")}
                className="flex items-center gap-[var(--bc-space-8)]"
                label={
                  <>
                    <span>{t("连接异常，请重新验证")}</span>
                    <button
                      type="button"
                      disabled={verifyingId === item.id}
                      onClick={() => verify(item.id)}
                      className="cursor-pointer rounded-[var(--bc-radius-4)] px-[var(--bc-space-4)] py-[2px] text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] text-[color:var(--bc-content-color-default)] transition-colors hover:bg-[var(--bc-bg-color-low-hover)] disabled:cursor-default disabled:opacity-60"
                    >
                      {verifyingId === item.id ? t("验证中") : t("验证")}
                    </button>
                  </>
                }
              >
                {/* 按设计稿 10117:83732 就是一颗 16px 警示图标（不是带底色的按钮）：默认透明、无 hover 底色 */}
                <button
                  type="button"
                  aria-label={t("连接异常") + " " + t(item.name)}
                  className="flex size-[16px] shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-[var(--bc-space-none)] focus-visible:outline-none"
                >
                  {verifyingId === item.id
                    ? <span className="block size-[14px] animate-spin rounded-[var(--bc-radius-full)] border-2 border-[rgba(0,0,0,0.15)] border-t-[rgba(0,0,0,0.65)]" />
                    : <MenuIcon src="/assets/connector-warning.svg" alt="" className="size-[16px]" />}
                </button>
              </SmallTip>
            ) : connected ? (
              <button
                type="button"
                role="switch"
                aria-checked={enabled}
                aria-label={`${t(enabled ? "关闭" : "启用")} ${t(item.name)}`}
                onClick={() => toggleConnectorEnabled(item.id)}
                className="flex shrink-0 cursor-pointer items-center border-0 bg-transparent p-[var(--bc-space-none)]"
              >
                <MenuIcon src={enabled ? "/assets/connector-switch-on.svg" : "/assets/connector-switch-off.svg"} alt="" className="h-[12px] w-[24px]" />
              </button>
            ) : (
              <button
                type="button"
                disabled={loading}
                onClick={() => connect(item.id, item.name)}
                className={`flex h-[24px] translate-x-[4px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-4)] bg-transparent px-[var(--bc-space-4)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-tertiary)] hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)] disabled:cursor-default disabled:hover:bg-transparent ${locale === "en" ? "w-[64px]" : "w-[40px]"}`}
              >
                {loading
                  ? <span className="block size-[14px] animate-spin rounded-[var(--bc-radius-full)] border-2 border-[rgba(0,0,0,0.15)] border-t-[rgba(0,0,0,0.65)]" />
                  : t("连接")}
              </button>
            )}
          </div>
        );
      })}
      <div role="separator" className="mx-[var(--bc-space-8)] h-px bg-[var(--bc-line-gray-light)]" />
      <button
        type="button"
        role="menuitem"
        onClick={onManage}
        className="flex h-[44px] w-full cursor-pointer items-center gap-[var(--bc-space-8)] rounded-[var(--bc-radius-8)] px-[var(--bc-space-8)] text-left font-normal hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)]"
      >
        <MenuIcon src="/assets/connector-manage-icon.svg" alt="" className="size-[16px] shrink-0" />
        <span className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)]">{t("管理连接器")}</span>
      </button>
    </div>
  );
}

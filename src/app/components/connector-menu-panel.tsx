import { useEffect, useRef, useState } from "react";
import { toast } from "../toast";
import {
  connectConnector as storeConnect,
  isConnected, isEnabled, isError, orderedConnected, orderedAvailable,
  revalidateConnector, toggleConnectorEnabled, useConnectorState,
} from "./connectors-store";
import { useLocale } from "../i18n";

// 连接器下拉面板内容（Figma 10407:61931 / 10306:61558）：
// 已连接排在前面带开关、未连接显示「连接」、连接异常显示警示图标（悬停出「重新验证」提示），
// 底部分隔线 + 管理连接器。
// 「添加内容」子面板与首页灰条「连接器」入口共用这一份，避免两处各写一遍走偏。
export function ConnectorMenuPanel({ onManage }: { onManage?: () => void }) {
  const { t, locale } = useLocale();
  const [loadingId, setLoadingId] = useState<string | null>(null);
  // 当前悬停的异常连接器：用于展开「连接异常，请重新验证 / 验证」提示
  const [tipId, setTipId] = useState<string | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => { timers.current.forEach(clearTimeout); }, []);

  const state = useConnectorState();
  const rows = [...orderedConnected(state), ...orderedAvailable(state)];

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

  return (
    <div className="flex w-full flex-col py-[4px]">
      {rows.map(item => {
        const connected = isConnected(state, item.id);
        const enabled = isEnabled(state, item.id);
        const error = isError(state, item.id);
        const loading = loadingId === item.id;
        return (
          <div key={item.id} role="menuitem" className={`relative flex h-[44px] w-full items-center gap-[8px] rounded-[8px] px-[8px] hover:bg-[#f7f7f7] ${error ? "z-20" : ""}`}>
            <img src={item.icon} alt="" style={{ width: item.iconSize, height: item.iconSize }} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.88)]">{t(item.name)}</span>
            {error ? (
              <>
                <button
                  type="button"
                  aria-label={`${t("连接异常")} ${t(item.name)}`}
                  onMouseEnter={() => setTipId(item.id)}
                  onMouseLeave={() => setTipId(current => current === item.id ? null : current)}
                  onFocus={() => setTipId(item.id)}
                  onBlur={() => setTipId(current => current === item.id ? null : current)}
                  className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-white bg-[#fef9ec] p-0"
                >
                  <img src="/assets/connector-warning.svg" alt="" className="size-[16px]" />
                </button>
                {/* 小_tips 组件（Figma 10886:62425，Location=Bottom Right）：
                    27×4 箭头指向上方的警示图标 + 深色条文案与「验证」按钮 */}
                {tipId === item.id && (
                  <div className="absolute right-[8px] top-[38px] z-30 flex w-max flex-col items-end shadow-[0_0_12px_rgba(24,24,24,0.08)]">
                    <span className="h-0 w-0 border-l-[13.5px] border-r-[13.5px] border-b-[4px] border-l-transparent border-r-transparent border-b-[#181818]" />
                    <div className="flex items-center gap-[8px] rounded-[4px] bg-[#181818] px-[8px] py-[4px]">
                      <span className="text-[12px] font-normal leading-[20px] text-[rgba(255,255,255,0.98)]">{t("连接异常，请重新验证")}</span>
                      <button
                        type="button"
                        onClick={() => {
                          revalidateConnector(item.id);
                          setTipId(null);
                          toast.success(t("重新验证成功"));
                        }}
                        className="cursor-pointer rounded-[4px] px-[4px] py-[2px] text-[12px] font-normal leading-[20px] text-[#1e63f5]"
                      >
                        {t("验证")}
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : connected ? (
              <button
                type="button"
                role="switch"
                aria-checked={enabled}
                aria-label={`${t(enabled ? "关闭" : "启用")} ${t(item.name)}`}
                onClick={() => toggleConnectorEnabled(item.id)}
                className="flex shrink-0 cursor-pointer items-center border-0 bg-transparent p-0"
              >
                <img src={enabled ? "/assets/connector-switch-on.svg" : "/assets/connector-switch-off.svg"} alt="" className="h-[12px] w-[24px]" />
              </button>
            ) : (
              <button
                type="button"
                disabled={loading}
                onClick={() => connect(item.id, item.name)}
                className={`flex h-[24px] translate-x-[4px] shrink-0 cursor-pointer items-center justify-center rounded-[4px] bg-transparent px-[4px] text-[14px] font-normal leading-[22px] text-[rgba(0,0,0,0.38)] hover:bg-[#e6e6e6] focus-visible:bg-[#e6e6e6] disabled:cursor-default disabled:hover:bg-transparent ${locale === "en" ? "w-[64px]" : "w-[40px]"}`}
              >
                {loading
                  ? <span className="block size-[14px] animate-spin rounded-full border-2 border-[rgba(0,0,0,0.15)] border-t-[rgba(0,0,0,0.65)]" />
                  : t("连接")}
              </button>
            )}
          </div>
        );
      })}
      <div role="separator" className="mx-[8px] h-px bg-[#f2f2f2]" />
      <button
        type="button"
        role="menuitem"
        onClick={onManage}
        className="flex h-[44px] w-full cursor-pointer items-center gap-[8px] rounded-[8px] px-[8px] text-left font-normal hover:bg-[#f7f7f7] focus-visible:bg-[#f7f7f7]"
      >
        <img src="/assets/connector-manage-icon.svg" alt="" className="size-[16px] shrink-0" />
        <span className="min-w-0 flex-1 truncate text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[rgba(0,0,0,0.88)]">{t("管理连接器")}</span>
      </button>
    </div>
  );
}

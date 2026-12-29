import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getDemoMode, subscribeDemoMode } from "../mode-data";
import { cloudConversationAccount } from "../chat/cloud-conversations";
import { openDemoConnectorAuthorization } from "../chat/demo-connector-authorization";
import { toast } from "../toast";
import { SmallTip } from "./task-artifacts";
import { useLocale } from "../i18n";
import {
  orderedConnectors, useConnectorState, isConnected, isError, connectConnector, disconnectConnector,
  type ConnectorInfo,
} from "./connectors-store";
import { EXPERTS, type ExpertCardInfo } from "../extensions/experts";
import { SKILLS, type SkillCardInfo } from "../extensions/skills";
import type { ExtensionsTab } from "../extensions/tabs";
import {
  CONNECTOR_TOKEN_COLOR, type InputTokenKind, type InputTokenStyle,
} from "../chat/input-tokens";
import { expertTokenStyle, skillTokenStyle } from "../extensions/extension-tokens";

// 输入框上方的「拓展 plan」大面板（Figma 11170:72705）：
// 技能 / 专家 / 连接器三组纵向排列，灰标题 + 16px 图标行 + 浅灰描述。
// 三个入口（添加内容菜单的专家/技能/连接器）与输入框里的 / 共用这一份实现。
// 三个分组始终展开；管理入口与行操作相互独立。
const ConnectorDialog = lazy(() => import("./connectors-view").then(module => ({default:module.ConnectorDialog})));

type PaletteRow = {
  id: string;
  kind: InputTokenKind;
  name: string;
  description: string;
  icon: string;
  /** 添加后在输入框里显示的 token 颜色：技能/专家同图标色，连接器用品牌蓝 */
  color: string;
  /** 连接器行的连接态；非连接器为 undefined */
  connector?: ConnectorInfo;
};

type PaletteGroup = {
  tab: ExtensionsTab;
  label: string;
  rows: PaletteRow[];
};

const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, "");

export function ExtensionsPalette({
  activeTab,
  query,
  source,
  onClose,
  onSelect,
  onManage,
  onVisibilityChange,
}: {
  activeTab: ExtensionsTab;
  query: string;
  source: "slash" | "menu";
  onClose: () => void;
  /** 点击技能 / 专家 / 连接器条目：添加到输入框为内联 token */
  onSelect: (selection: InputTokenStyle) => void;
  onManage?: (tab: ExtensionsTab) => void;
  onVisibilityChange?: (visible: boolean) => void;
}) {
  const { t } = useLocale();
  const connectorState = useConnectorState();
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [menuQuery, setMenuQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  useLayoutEffect(() => {
    if (source === "menu") {
      setMenuQuery("");
      searchRef.current?.focus({preventScroll:true});
    }
  }, [source, activeTab]);
  const groupRefs = useRef<Partial<Record<ExtensionsTab, HTMLDivElement | null>>>({});
  const [dialog, setDialog] = useState<ConnectorInfo | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const attempt = useRef<{id:string;close?:()=>void}|null>(null);
  useEffect(() => {
    const reset = () => { attempt.current?.close?.(); attempt.current = null; setLoadingId(null); setDialog(null); };
    const unsubscribe = subscribeDemoMode(reset);
    return () => { unsubscribe(); attempt.current?.close?.(); attempt.current = null; };
  }, []);
  const connect = (connector: ConnectorInfo) => {
    if (attempt.current) return;
    // 本产品尚无真实授权服务；演示只能在演示命名空间模拟。
    if (!getDemoMode()) { toast.info(t("真实授权暂未接入，请在演示模式体验")); return; }
    const owner = cloudConversationAccount();
    const run: {id:string;close?:()=>void} = {id:connector.id};
    attempt.current = run;
    setLoadingId(connector.id);
    const current = () => attempt.current === run && getDemoMode() && cloudConversationAccount() === owner;
    const finish = (status: "connected"|"failed") => {
      if (!current()) return;
      attempt.current = null;
      setLoadingId(null);
      if (status === "connected") {
        connectConnector(connector.id);
        setDialog(null);
        toast.success(t("已连接 ") + t(connector.name));
      } else toast.error(t("连接失败，请重新连接"));
    };
    const close = openDemoConnectorAuthorization({
      title: t("连接演示") + " " + t(connector.name),
      description: t("此窗口仅用于演示，无需登录，也不会连接真实应用。"),
      successLabel: t("模拟连接成功"), failureLabel: t("模拟连接失败"),
      current, finish,
    });
    if (close) run.close = close; else finish("failed");
  };
  const dismissDialog = () => { setDialog(null); };

  // 分组标题吸顶（滚到滚动容器顶部）时才加 8px 上下 margin
  const [stuck, setStuck] = useState<Partial<Record<ExtensionsTab, boolean>>>({});

  // 技能行用「里面那个文档图标」（无底 16×16），按设计稿 7 色循环上色：
  // 蓝/青/绿/红/黄/紫/橙，与技能卡片页的 7 色一一对应；样式与详情页「使用」插入 token 共用。
  const skillRows: PaletteRow[] = SKILLS.map((skill: SkillCardInfo, index: number) => {
    const style = skillTokenStyle(skill, index, skill.name);
    return {
      id: skill.id, kind: "skill", name: skill.name, description: skill.description,
      icon: style.icon, color: style.color,
    };
  });
  const expertRows: PaletteRow[] = EXPERTS.map((expert: ExpertCardInfo, index: number) => {
    const style = expertTokenStyle(expert, index, expert.name);
    return {
      id: expert.id, kind: "expert", name: expert.name, description: expert.description,
      icon: style.icon, color: style.color,
    };
  });
  const connectorRows: PaletteRow[] = orderedConnectors(connectorState).map((connector: ConnectorInfo) => ({
    id: connector.id, kind: "connector", name: connector.name, description: connector.description,
    icon: connector.icon, color: CONNECTOR_TOKEN_COLOR, connector,
  }));

  const q = normalize(source === "menu" ? menuQuery : query);
  const matches = (row: PaletteRow) =>
    !q || normalize(t(row.name)).includes(q) || normalize(t(row.description)).includes(q);

  const groups: PaletteGroup[] = [
    { tab: "skills", label: "技能", rows: skillRows.filter(matches) },
    { tab: "experts", label: "专家", rows: expertRows.filter(matches) },
    { tab: "connectors", label: "连接器", rows: connectorRows.filter(matches) },
  ];
  const hasResult = groups.some(group => group.rows.length > 0);
  const visible = hasResult || source === "menu";
  useLayoutEffect(() => { onVisibilityChange?.(visible); }, [visible, onVisibilityChange]);

  // 判断各分组标题是否已滚到滚动容器顶部（吸顶）；分组滚出视口后不再算吸顶
  const syncStuck = () => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const threshold = scroller.getBoundingClientRect().top + scroller.clientTop + 0.5;
    setStuck(prev => {
      let changed = false;
      const next = { ...prev };
      (["skills", "experts", "connectors"] as ExtensionsTab[]).forEach(tab => {
        const rect = groupRefs.current[tab]?.getBoundingClientRect();
        const isStuck = !!rect && rect.top <= threshold && rect.bottom > threshold + 32;
        if (!!next[tab] !== isStuck) {
          next[tab] = isStuck;
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  };

  // 菜单入口打开时锚定到对应分组；/ 唤起时回到顶部。三组都渲染，滚动容器是外层 dialog
  const pendingAnchorRef = useRef<ExtensionsTab | null>(null);
  const reanchor = (tab: ExtensionsTab) => {
    const scroller = scrollRef.current;
    const target = groupRefs.current[tab];
    if (!scroller || !target) {
      pendingAnchorRef.current = null;
      return;
    }
    const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - scroller.clientTop;
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const desired = Math.min(maxScroll, Math.max(0, top));
    if (Math.abs(scroller.scrollTop - desired) > 0.5) {
      scroller.scrollTop = desired;
      // 吸顶 margin 改变布局后可能产生偏移，下一帧再校准一次
      requestAnimationFrame(() => {
        if (pendingAnchorRef.current === tab) reanchor(tab);
      });
      return;
    }
    pendingAnchorRef.current = null;
  };

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    if (source === "slash" || q) {
      pendingAnchorRef.current = null;
      scroller.scrollTop = 0;
      return;
    }
    pendingAnchorRef.current = activeTab;
    reanchor(activeTab);
  }, [activeTab, source, q]);

  // 每次布局更新后，若还在锚定流程中则重新对齐目标分组
  useLayoutEffect(() => {
    if (pendingAnchorRef.current) reanchor(pendingAnchorRef.current);
  });

  // 布局/筛选变化后重新计算吸顶状态
  useLayoutEffect(() => {
    syncStuck();
  }, [activeTab, source, q]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (dialog) dismissDialog(); else onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose, dialog]);

  const activate = (row: PaletteRow) => {
    onSelect({ kind: row.kind, name: t(row.name), icon: row.icon, color: row.color });
    onClose();
  };

  // 斜杠搜索无结果沿用旧行为；加号入口保留搜索框，方便继续修改/清空。
  if (!visible) return null;

  return (
    <>
    <div
      role="dialog"
      data-extension-palette-shell=""
      aria-label={t("技能·专家·连接器")}
      className="flex max-h-[420px] w-full flex-col gap-[var(--bc-space-none)] overflow-hidden rounded-[var(--bc-radius-r6)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] shadow-[0_0_12px_rgba(24,24,24,0.08)]"
    >
      {source === "menu" && <div data-extension-palette-search className="shrink-0 px-[var(--bc-space-s4)] pt-[var(--bc-space-s4)]">
        <label className="flex h-[32px] min-w-0 items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] bg-[var(--bc-bg-gray-default)] pl-[var(--bc-space-s2)] pr-[var(--bc-space-s4)]">
          <img src={searchFocused ? "/assets/search-dialog-search.svg" : "/assets/extension-palette-search.svg"} alt="" className="size-[16px] shrink-0" />
          <input ref={searchRef} value={menuQuery} onChange={event=>setMenuQuery(event.target.value)}
            onFocus={()=>setSearchFocused(true)} onBlur={()=>setSearchFocused(false)}
            onKeyDown={event=>{if(event.key==="Enter" && !event.nativeEvent.isComposing) event.preventDefault()}}
            aria-label={t("搜索技能、专家或连接器")} placeholder={t("搜索技能、专家或连接器")}
            className="min-w-0 flex-1 bg-transparent text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] outline-none placeholder:text-[color:var(--bc-content-tertiary)]" />
          {menuQuery && <button type="button" aria-label={t("清空搜索")} onMouseDown={event=>event.preventDefault()} onClick={()=>{setMenuQuery("");searchRef.current?.focus({preventScroll:true})}} className="flex size-[16px] shrink-0 cursor-pointer items-center justify-center">
            <img src="/assets/f802d.svg" alt="" className="size-[12px]" />
          </button>}
        </label>
      </div>}
      <div ref={scrollRef} data-extension-palette-scroll className="min-h-0 overflow-y-auto [overflow-anchor:none]" onScroll={syncStuck}>
      {/* 搜索区与组列表无额外间距；列表可以独立滚动，吸顶标题不会覆盖搜索。 */}
      <div className={`relative flex flex-col gap-[var(--bc-space-s3)] px-[var(--bc-space-s2)] pb-[var(--bc-space-s2)] ${source === "slash" ? "pt-[var(--bc-space-s2)]" : ""}`}>
        {!hasResult && <div className="py-[var(--bc-space-s6)] text-center text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)]" role="status">{t("未找到任何结果")}</div>}
        {groups.map(group => group.rows.length > 0 && (
          <div
            key={group.tab}
            ref={el => { groupRefs.current[group.tab] = el; }}
            className="flex flex-col gap-[var(--bc-space-none)]" data-extension-palette-group={group.tab}
          >
            {/* 分组标题滚动吸顶后才加 8px 上下 margin（用伪元素白底覆盖 margin 区，避免滚动内容透出） */}
            <div className={`sticky z-10 bg-white ${stuck[group.tab]
              ? "top-[8px] my-[var(--bc-space-s2)] before:pointer-events-none before:absolute before:inset-x-0 before:-top-[8px] before:h-[8px] before:bg-white after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-[8px] after:h-[8px] after:bg-white"
              : "top-0"}`}>
              <div data-extension-palette-header={group.tab} className="flex h-[32px] w-full items-center gap-[var(--bc-space-s1)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)]">
                <span className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)]">{t(group.label)}</span>
                {onManage && <SmallTip label={t("管理" + group.label)} side="top">
                  <button type="button" aria-label={t("管理" + group.label)} onClick={() => { onClose(); onManage(group.tab); }}
                    className="flex size-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)]">
                    <img src="/assets/extension-palette-manage.svg" alt="" className="size-[16px]" />
                  </button>
                </SmallTip>}
              </div>
            </div>
            {group.rows.map(row => {
              const connector = row.connector;
              const connected = connector ? isConnected(connectorState, connector.id) : false;
              const error = connector ? isError(connectorState, connector.id) : false;
              const needsDetails = !!connector && (!connected || error);
              const rowAction = () => needsDetails && connector ? setDialog(connector) : activate(row);
              return <div key={row.id} data-extension-palette-row={row.id} onClick={event => { if (!(event.target as Element).closest("button")) rowAction(); }} className="group flex h-[44px] w-full shrink-0 cursor-pointer items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] hover:bg-[var(--bc-bg-gray-hover)] focus-within:bg-[var(--bc-bg-gray-hover)]">
                <button type="button" onClick={rowAction} aria-label={needsDetails && connector ? t(connector.name) + t("详情") : undefined}
                  className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-[var(--bc-space-s2)] text-left focus-visible:outline-none">
                  <img src={row.icon} alt="" className="size-[16px] shrink-0" />
                  <span className="shrink-0 text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)]">{t(row.name)}</span>
                  {!connector && <span className="min-w-0 flex-1 truncate text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-tertiary)]">{t(row.description)}</span>}
                </button>
                {error && <span data-extension-connector-error className="flex shrink-0 items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-full)] bg-[var(--bc-functional-warning-low)] pl-[2px] pr-[var(--bc-space-s2)]">
                  <img src="/assets/connector-warning.svg" alt="" className="size-[16px]" />
                  <span className="text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-functional-warning-default)]">{t("连接异常")}</span>
                </span>}
                {connector && !connected && !error && <button type="button" aria-label={t("连接") + " " + t(connector.name)}
                  disabled={loadingId !== null} onClick={() => connect(connector)}
                  className="flex h-[28px] shrink-0 cursor-pointer items-center justify-center rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s1)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-tertiary)] hover:bg-[var(--bc-bg-gray-hover)] focus-visible:bg-[var(--bc-bg-gray-hover)] disabled:cursor-default disabled:hover:bg-transparent">
                  {loadingId === connector.id ? <span aria-label={t("授权中")} className="block size-[14px] animate-spin rounded-[var(--bc-radius-full)] border-2 border-black/15 border-t-black/60" /> : t("连接")}
                </button>}
              </div>;
            })}
          </div>
        ))}
      </div>
      </div>
    </div>
    {dialog && createPortal(
      <div data-palette-connector-dialog="">
        <Suspense fallback={null}><ConnectorDialog connector={dialog} connected={isConnected(connectorState,dialog.id)}
          error={isError(connectorState,dialog.id)} loading={loadingId === dialog.id} verifying={false}
          onClose={dismissDialog} onConnect={() => connect(dialog)}
          onDisconnect={() => { if (getDemoMode()) disconnectConnector(dialog.id); dismissDialog(); }}
          onRevalidate={() => toast.error(t("重新验证失败，连接异常仍存在"))} /></Suspense>
      </div>, document.body)}
    </>
  );
}

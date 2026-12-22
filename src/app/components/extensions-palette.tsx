import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocale } from "../i18n";
import {
  orderedConnectors, useConnectorState,
  type ConnectorInfo,
} from "./connectors-store";
import { EXPERTS, type ExpertCardInfo } from "../extensions/experts";
import { SKILLS, type SkillCardInfo } from "../extensions/skills";
import type { ExtensionsTab } from "../extensions/tabs";
import {
  CONNECTOR_TOKEN_COLOR, EXTENSION_PALETTE_COLORS, type InputTokenKind, type InputTokenStyle,
} from "../chat/input-tokens";

// 输入框上方的「拓展 plan」大面板（Figma 11170:72705）：
// 技能 / 专家 / 连接器三组纵向排列，灰标题 + 16px 图标行 + 浅灰描述。
// 三个入口（添加内容菜单的专家/技能/连接器）与输入框里的 / 共用这一份实现。
// 分组标题可点击折叠/展开：展开态箭头在 hover 时才显示，折叠态箭头常显。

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
}: {
  activeTab: ExtensionsTab;
  query: string;
  source: "slash" | "menu";
  onClose: () => void;
  /** 点击技能 / 专家 / 连接器条目：添加到输入框为内联 token */
  onSelect: (selection: InputTokenStyle) => void;
}) {
  const { t } = useLocale();
  const connectorState = useConnectorState();
  const scrollRef = useRef<HTMLDivElement>(null);
  const groupRefs = useRef<Partial<Record<ExtensionsTab, HTMLDivElement | null>>>({});
  // 默认全部展开；点击分组标题切换折叠态
  const [collapsed, setCollapsed] = useState<Partial<Record<ExtensionsTab, boolean>>>({});
  // 分组标题吸顶（滚到滚动容器顶部）时才加 8px 上下 margin
  const [stuck, setStuck] = useState<Partial<Record<ExtensionsTab, boolean>>>({});

  // 技能行用「里面那个文档图标」（无底 16×16），按设计稿 8 色循环上色：
  // 蓝/青/绿/红/黄/紫/橙/灰，与技能卡片页的 8 色一一对应。
  const DOC_ICONS = [
    "/assets/palette-doc-01.svg", "/assets/palette-doc-02.svg",
    "/assets/palette-doc-03.svg", "/assets/palette-doc-04.svg",
    "/assets/palette-doc-05.svg", "/assets/palette-doc-06.svg",
    "/assets/palette-doc-07.svg", "/assets/palette-doc-08.svg",
  ];
  const skillRows: PaletteRow[] = SKILLS.map((skill: SkillCardInfo, index: number) => ({
    id: skill.id, kind: "skill", name: skill.name, description: skill.description,
    icon: DOC_ICONS[index % DOC_ICONS.length],
    color: EXTENSION_PALETTE_COLORS[index % EXTENSION_PALETTE_COLORS.length],
  }));
  const expertRows: PaletteRow[] = EXPERTS.map((expert: ExpertCardInfo, index: number) => ({
    id: expert.id, kind: "expert", name: expert.name, description: expert.description, icon: expert.icon,
    color: EXTENSION_PALETTE_COLORS[index % EXTENSION_PALETTE_COLORS.length],
  }));
  const connectorRows: PaletteRow[] = orderedConnectors(connectorState).map((connector: ConnectorInfo) => ({
    id: connector.id, kind: "connector", name: connector.name, description: connector.description,
    icon: connector.icon, color: CONNECTOR_TOKEN_COLOR, connector,
  }));

  const q = normalize(query);
  const matches = (row: PaletteRow) =>
    !q || normalize(t(row.name)).includes(q) || normalize(t(row.description)).includes(q);

  const groups: PaletteGroup[] = [
    { tab: "skills", label: "技能", rows: skillRows.filter(matches) },
    { tab: "experts", label: "专家", rows: expertRows.filter(matches) },
    { tab: "connectors", label: "连接器", rows: connectorRows.filter(matches) },
  ];
  const hasResult = groups.some(group => group.rows.length > 0);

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
        const isStuck = !!rect && rect.top <= threshold && rect.bottom > threshold + 30;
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
    if (source === "slash") {
      pendingAnchorRef.current = null;
      scroller.scrollTop = 0;
      return;
    }
    pendingAnchorRef.current = activeTab;
    reanchor(activeTab);
  }, [activeTab, source]);

  // 每次布局更新后，若还在锚定流程中则重新对齐目标分组
  useLayoutEffect(() => {
    if (pendingAnchorRef.current) reanchor(pendingAnchorRef.current);
  });

  // 布局/筛选/折叠变化后重新计算吸顶状态
  useLayoutEffect(() => {
    syncStuck();
  }, [activeTab, source, query, collapsed]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const activate = (row: PaletteRow) => {
    onSelect({ kind: row.kind, name: t(row.name), icon: row.icon, color: row.color });
    onClose();
  };

  return (
    <div
      ref={scrollRef}
      role="dialog"
      aria-label={t("技能·专家·连接器")}
      className="flex max-h-[480px] w-full flex-col gap-[16px] overflow-y-auto [overflow-anchor:none] rounded-[20px] border border-[#f2f2f2] bg-white px-[8px] shadow-[0_0_12px_rgba(24,24,24,0.08)]"
      onScroll={syncStuck}
    >
      {/* 垂直 padding 放在滚动内容上，sticky 标题才能真正贴到滚动容器顶部，不会从上方透出 */}
      <div className="relative flex flex-col gap-[16px] pt-[4px] pb-[12px]">
        {groups.map(group => group.rows.length > 0 && (
          <div
            key={group.tab}
            ref={el => { groupRefs.current[group.tab] = el; }}
            className="flex flex-col gap-[4px]"
          >
            {/* 分组标题滚动吸顶后才加 8px 上下 margin（用伪元素白底覆盖 margin 区，避免滚动内容透出） */}
            <div className={`sticky z-10 bg-white ${stuck[group.tab]
              ? "top-[8px] my-[8px] before:pointer-events-none before:absolute before:inset-x-0 before:-top-[8px] before:h-[8px] before:bg-white after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-[8px] after:h-[8px] after:bg-white"
              : "top-0"}`}>
              <button
                type="button"
                onClick={() => setCollapsed(prev => ({ ...prev, [group.tab]: !prev[group.tab] }))}
                aria-expanded={!collapsed[group.tab]}
                className="group flex h-[30px] w-full cursor-pointer items-center gap-[4px] rounded-[8px] px-[8px] text-left hover:bg-[#f2f2f2] focus-visible:bg-[#f2f2f2] focus-visible:outline-none"
              >
                <span className="text-[14px] font-normal leading-[22px] text-[rgba(24,24,24,0.6)]">{t(group.label)}</span>
                {/* 展开态 hover 才显示、箭头朝下（可折叠）；折叠态常显、箭头朝右（可展开） */}
                <img
                  src="/assets/fb6a4.svg"
                  alt=""
                  className={`size-[16px] transition-opacity ${collapsed[group.tab] ? "opacity-100" : "rotate-90 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"}`}
                />
              </button>
            </div>
            {!collapsed[group.tab] && group.rows.map(row => (
              <button
                key={row.id}
                type="button"
                onClick={() => activate(row)}
                className="flex w-full cursor-pointer items-center gap-[8px] rounded-[8px] p-[8px] text-left hover:bg-[#f2f2f2] focus-visible:bg-[#f2f2f2] focus-visible:outline-none"
              >
                {/* 所有图标统一 16×16（技能 / 专家 / 连接器），文字起点自然对齐 */}
                <img src={row.icon} alt="" className="size-[16px] shrink-0" />
                <span className="shrink-0 text-[14px] font-normal leading-[22px] text-[rgba(24,24,24,0.88)]">{t(row.name)}</span>
                {/* 设计稿里连接器行只有图标 + 名称，无描述、无连接状态 */}
                {!row.connector && (
                  <span className="min-w-0 flex-1 truncate text-[14px] font-normal leading-[22px] text-[rgba(24,24,24,0.38)]">{t(row.description)}</span>
                )}
              </button>
            ))}
          </div>
        ))}
        {!hasResult && (
          <div className="px-[8px] py-[12px] text-[14px] leading-[22px] text-[rgba(24,24,24,0.38)]">{t("无匹配结果")}</div>
        )}
      </div>
    </div>
  );
}

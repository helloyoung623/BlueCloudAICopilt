/**
 * 侧栏「技能·专家·连接器」模块页的顶部页签。
 * 点击侧栏入口默认停在「技能」页（Figma 11155:68074）；输入框 / 菜单的「管理连接器」入口落到「连接器」页。
 */
export const EXTENSIONS_TABS = [
  { id: "skills", label: "技能" },
  { id: "experts", label: "专家" },
  { id: "connectors", label: "连接器" },
] as const;

export type ExtensionsTab = (typeof EXTENSIONS_TABS)[number]["id"];

export const DEFAULT_EXTENSIONS_TAB: ExtensionsTab = "skills";

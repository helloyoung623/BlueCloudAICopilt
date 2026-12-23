import { EXTENSION_PALETTE_COLORS, type InputTokenStyle } from "../chat/input-tokens";
import type { ExpertCardInfo } from "./experts";
import type { SkillCardInfo } from "./skills";

// 输入框里技能 / 专家 token 的样式（与拓展面板选中时一致）：
// 按所在列表的序号走 7 色循环；技能用「里面那个文档图标」（16×16 无底），专家用各自的图标。
export const SKILL_TOKEN_ICONS = [
  "/assets/palette-doc-01.svg",
  "/assets/palette-doc-02.svg",
  "/assets/palette-doc-03.svg",
  "/assets/palette-doc-04.svg",
  "/assets/palette-doc-05.svg",
  "/assets/palette-doc-06.svg",
  "/assets/palette-doc-07.svg",
] as const;

export function skillTokenStyle(skill: SkillCardInfo, index: number, name: string): InputTokenStyle {
  return {
    kind: "skill",
    name,
    icon: SKILL_TOKEN_ICONS[index % SKILL_TOKEN_ICONS.length],
    color: EXTENSION_PALETTE_COLORS[index % EXTENSION_PALETTE_COLORS.length],
  };
}

export function expertTokenStyle(expert: ExpertCardInfo, index: number, name: string): InputTokenStyle {
  return {
    kind: "expert",
    name,
    icon: expert.icon,
    color: EXTENSION_PALETTE_COLORS[index % EXTENSION_PALETTE_COLORS.length],
  };
}

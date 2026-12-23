import type { InputPrefill } from "../chat/input-prefill";

// 技能 / 专家页点「创建技能 / 创建专家」（Figma 11195:211056）：
// 不弹表单，而是回到新任务首页，把提示词与内联技能 token 预填进输入框：
//   「使用 ✨创建技能助手 这个技能帮我创建技能，要求是：」
//   「使用 ✨创建专家助手 这个技能帮我创建专家，要求是：」
// token 是同款的蓝色 edit-ai 图标 + 品牌蓝名称，由 AI 对话承接创建。

export type CreateAssistantKind = "skill" | "expert";

export const CREATE_ASSISTANT_TOKEN_ICON = "/assets/edit-ai.svg";
export const CREATE_ASSISTANT_TOKEN_COLOR = "#1C61F1";

export function buildCreateAssistantPrefill(
  kind: CreateAssistantKind,
  t: (text: string) => string,
): InputPrefill {
  const name = t(kind === "skill" ? "创建技能助手" : "创建专家助手");
  const value = t(kind === "skill"
    ? "使用 {assistant} 这个技能帮我创建技能，要求是："
    : "使用 {assistant} 这个技能帮我创建专家，要求是：").replace("{assistant}", name);
  const start = value.indexOf(name);
  return {
    value,
    token: {
      kind: "skill",
      name,
      icon: CREATE_ASSISTANT_TOKEN_ICON,
      color: CREATE_ASSISTANT_TOKEN_COLOR,
      start,
      end: start + name.length,
    },
  };
}

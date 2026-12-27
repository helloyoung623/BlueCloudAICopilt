import type { IntentConfirmation, IntentQuestion, Message } from "../chat/types";
import type { PptPageCount, PptRequirementSelection } from "./types";

export function newPptRequirement(runId: number, initialPages: PptPageCount): IntentConfirmation {
  return {
    id: `ppt-requirement:${runId}`, status: "pending", questions: [], answers: {}, current: 0,
    pptRequirement: { style: "科技现代", scenes: ["商业路演"], audience: ["投资人"],
      pages: initialPages === "智能匹配" ? "8～12页" : initialPages, notes: "" },
  };
}

export const pendingPptRequirement = (messages: readonly Message[]) =>
  [...messages].reverse().find(message => message.intentConfirmation?.status === "pending"
    && message.intentConfirmation.pptRequirement && typeof message.runId === "number");

// 表单实际选项已由用户确认：使用现有 Q/A 记录格式，不触发通用问答卡。
// 文本答案按原选择顺序保存，保留字面“其他”等真实选项而非通用问答的占位过滤。
export function completePptRequirement(group: IntentConfirmation): IntentConfirmation {
  const selection = group.pptRequirement!;
  const fields = [
    ["style", "视觉风格", selection.style],
    ["scenes", "演示场景（可多选）", selection.scenes.join("；")],
    ["audience", "受众对象（可多选）", selection.audience.join("；")],
    ["pages", "页数", selection.pages],
    ["notes", "其他需求", selection.notes],
  ] as const;
  const questions: IntentQuestion[] = fields.map(([id, title]) => ({ id, title, type: "text", options: [], allowOther: false }));
  const answers = Object.fromEntries(fields.map(([id, , text]) => [id, { values: [], other: "", otherSelected: false, text, skipped: !text.trim() }]));
  return { ...group, status: "completed", questions, answers };
}

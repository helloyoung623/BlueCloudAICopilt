import type { RefObject } from "react";
import type { ChatAttachment } from "../components/attachment-tray";
import type { PptStage, PptPageCount } from "../ppt/types";
import { findLastIndex, freezePreviousMessages as freezePrevious } from "./conversation-state";
import {
  RICH_TEXT_SAMPLE_LEAD, RICH_TEXT_SAMPLE_HTML, RICH_TEXT_SAMPLE_PLAIN,
  RICH_TEXT_FOLLOW_UPS, PPT_FOLLOW_UPS, OUTLOOK_SAMPLE,
  OUTLOOK_FOLLOW_UPS, ONE_DRIVE_SAMPLE, ONEDRIVE_FOLLOW_UPS,
} from "./demo-responses";
import type { GenerationRunController } from "./generation-runs";
import type { CardSample } from "./shortcut-routing";
import type { Message } from "./types";
import { newPptRequirement } from "../ppt/requirement-intent";

type ApplyToConversation = (id: number, update: (messages: Message[]) => Message[]) => void;

type DemoImmediateInput = {
  convId: number;
  text: string;
  inputTokens: Message["inputTokens"];
  sentAttachments: ChatAttachment[];
  demoState: Message["sendState"];
  isRichSample: boolean;
  applyToConversation: ApplyToConversation;
};

// 返回 true 表示本地示例已同步完成，调用方不再进入 Agent 生成流程。
export function tryHandleDemoImmediate({
  convId, text, inputTokens, sentAttachments, demoState, isRichSample, applyToConversation,
}: DemoImmediateInput): boolean {
  if (demoState) {
    const appendUser: (list: Message[]) => Message[] = prev => [...freezePrevious(prev), { role: "user", text, inputTokens, at: Date.now(), attachments: sentAttachments, sendState: demoState }];
    applyToConversation(convId, appendUser);
    return true;
  }
  // 富文本示例：跳过 15s 执行过程，直接给出一条覆盖全部标签的 AI 回答
  if (isRichSample) {
    const appendRich: (list: Message[]) => Message[] = prev => [
      ...freezePrevious(prev),
      { role: "user", text, inputTokens, at: Date.now(), attachments: sentAttachments },
      { role: "ai", needsTypewriter: true, at: Date.now(), text: RICH_TEXT_SAMPLE_LEAD, html: RICH_TEXT_SAMPLE_HTML, plainText: RICH_TEXT_SAMPLE_PLAIN, animateRich: true, followUps: RICH_TEXT_FOLLOW_UPS },
    ];
    applyToConversation(convId, appendRich);
    return true;
  }
  return false;
}

type DemoResponseInput = {
  convId: number;
  runId: number;
  shouldGeneratePpt: boolean;
  pptPages: PptPageCount;
  cardDemo: CardSample;
  processStarted: number;
  generationRuns: Pick<GenerationRunController, "schedule" | "clearState" | "phaseWaiting">;
  applyToConversation: ApplyToConversation;
  activeHistoryIdRef: RefObject<number | null>;
  setStage: (stage: PptStage) => void;
};

export function scheduleDemoResponse({
  convId, runId, shouldGeneratePpt, pptPages, cardDemo, processStarted,
  generationRuns, applyToConversation, activeHistoryIdRef, setStage,
}: DemoResponseInput): void {
  // 以下为演示态：PPT 生成 / OneDrive / Outlook 卡片仍使用本地脚本
  generationRuns.schedule(convId, runId, () => {
    if (shouldGeneratePpt) {
      const intentConfirmation = newPptRequirement(runId, pptPages);
      applyToConversation(convId, prev => {
        const next = [...prev];
        const idx = findLastIndex(next, m => m.role === "process" && m.thinking && m.runId === runId);
        if (idx !== -1) next[idx] = { ...next[idx], thinking: false, processDurationMs: Date.now() - processStarted, waitingIntentId: intentConfirmation.id };
        next.push({ role: "ai", needsTypewriter: true, at: Date.now(), text: "好的，我来帮您生成PPT。需要先确认演示场景、受众、页数和风格，以便提供针对性的内容结构。", followUps: PPT_FOLLOW_UPS, runId, intentConfirmation });
        return next;
      });
      generationRuns.phaseWaiting(convId, runId);
      generationRuns.schedule(convId, runId, () => { if (activeHistoryIdRef.current === convId) setStage("requirement"); }, 400);
      return; // PPT 本轮还未结束，等待用户手动确认后用原 runId 继续。
    } else if (cardDemo) {
      applyToConversation(convId, prev => {
        const next = [...prev];
        const idx = findLastIndex(next, m => m.role === "process" && m.thinking);
        if (idx !== -1) next[idx] = { ...next[idx], thinking: false, processDurationMs: Date.now() - processStarted };
        // 搜索卡片本身就是「来源」：用真实返回的条目数作为来源徽标数量，不再写死 9。
        next.push(cardDemo === "outlook"
          ? { role: "ai", needsTypewriter: true, at: Date.now(), text: "查到了以下邮件，共 3 封。", outlookMails: OUTLOOK_SAMPLE, sources: OUTLOOK_SAMPLE.map(m => ({ title: m.title, kind: "outlook" })), followUps: OUTLOOK_FOLLOW_UPS }
          : { role: "ai", needsTypewriter: true, at: Date.now(), text: "在 OneDrive 里找到 3 个相关文件。", oneDriveFiles: ONE_DRIVE_SAMPLE, sources: ONE_DRIVE_SAMPLE.map(f => ({ title: f.name, kind: "onedrive" })), followUps: ONEDRIVE_FOLLOW_UPS });
        return next;
      });
    }
    // 演示链路跑完：这一轮不再生成中，发送按钮恢复。
    generationRuns.clearState(convId, runId);
  }, 15000);
}

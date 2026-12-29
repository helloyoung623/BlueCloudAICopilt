import type { IntentConfirmation, Message } from "./types";

export function cancelIntentConfirmation(messages: Message[], group: IntentConfirmation, now = Date.now()): Message[] {
  const ownerIndex = messages.findIndex(message => message.intentConfirmation?.id === group.id && message.intentConfirmation.status === "pending");
  if (ownerIndex < 0 || group.status !== "cancelled") return messages;
  const owner = messages[ownerIndex];
  const processIndex = messages.findIndex(message => message.role === "process" && message.waitingIntentId === group.id);
  const result = [...messages];
  result[ownerIndex] = { ...owner, intentConfirmation: { ...group, continuation: undefined } };
  if (processIndex >= 0) {
    const process = messages[processIndex];
    result[processIndex] = { ...process, thinking: false, waitingIntentId: undefined, cancelledIntentId: group.id,
      processDurationMs: process.processDurationMs != null || process.intentElapsedMs != null ? (process.intentElapsedMs ?? 0) + (process.processDurationMs ?? 0) : group.demo ? 0 : undefined };
  } else {
    result.splice(ownerIndex, 0, { role: "process", text: "", instant: owner.instant, runId: owner.runId,
      thinking: false, cancelledIntentId: group.id, processDurationMs: owner.processDurationMs ?? (group.demo ? 0 : undefined) });
  }
  result.push({ role: "ai", contextScope: owner.contextScope, replyToOperationId: owner.replyToOperationId, text: "由于未收到回答，无法继续处理", at: now, needsTypewriter: true, bodyDone: true });
  return result;
}

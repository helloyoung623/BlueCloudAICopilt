// Read-only presentation model. Never copy, mutate or filter underlying messages:
// indices are shared with reveal, retry, scroll anchors and artifact locators.
type TimelineMessage = { role: string; sendState?: string };
export type MessageSpacing = "none" | "process-answer" | "separate";

export function buildMessageTimeline<T extends TimelineMessage>(
  messages: readonly T[],
  isCollapsed: (message: T) => boolean,
  livePptResults: ReadonlyMap<number, unknown>,
) {
  const spacing: MessageSpacing[] = [];
  let previousVisible: T | undefined;
  let lastUserIndex = -1;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    spacing.push(i === 0 ? "none" : livePptResults.has(i) ? "process-answer"
      : !previousVisible ? "none"
      : previousVisible.role === "process" && message.role === "ai" ? "process-answer" : "separate");
    if (!isCollapsed(message)) previousVisible = message;
    if (message.role === "user") lastUserIndex = i;
  }
  return {
    spacing,
    retryableIndex: messages[lastUserIndex]?.sendState === "failed" ? lastUserIndex : -1,
  };
}

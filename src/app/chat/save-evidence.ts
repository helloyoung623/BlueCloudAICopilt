import type { Message } from "./types";

// Per-run evidence only. Local insertion/preview is not a durable acknowledgement.
export type SaveEvidence = (kind: "工作台" | "自动化任务", id: string, state: "pending" | "confirmed" | "unknown") => void;

export function createSaveEvidence({ runId, operationId, sameScope, update, persist }: {
  runId: number;
  operationId: string;
  sameScope: () => boolean;
  update: (fn: (messages: Message[]) => Message[]) => void;
  persist: () => void;
}) {
  const states = new Map<string, { kind: string; state: Parameters<SaveEvidence>[2] }>();
  let finalized = false;
  let previous = "";
  const refresh = () => {
    if (!finalized || !sameScope()) return;
    const unresolved = [...new Set([...states.values()].filter(x => x.state !== "confirmed").map(x => x.kind))];
    const suffix = unresolved.length ? "\n\n" + unresolved.join("、") + "已生成，但尚未确认保存；请先核对结果，避免重复创建。" : "";
    let changed = false;
    const replace = (text: string) => {
      const base = previous && text.endsWith(previous) ? text.slice(0, -previous.length) : text;
      return suffix && base.endsWith(suffix) ? base : base + suffix;
    };
    update(messages => {
      const mapped = messages.map(message => {
      if (message.role !== "ai" || message.runId !== runId || message.replyToOperationId !== operationId || message.approval || message.intentConfirmation) return message;
      const text = replace(message.text);
      const plainText = message.plainText === undefined ? undefined : replace(message.plainText);
      if (text === message.text && plainText === message.plainText) return message;
      changed = true;
      return { ...message, text, ...(plainText === undefined ? {} : { plainText }) };
      });
      return changed ? mapped : messages;
    });
    previous = suffix;
    if (changed) persist();
  };
  const mark: SaveEvidence = (kind, id, state) => {
    if (!sameScope()) return;
    states.set(kind + ":" + id, { kind, state });
    refresh();
  };
  return { mark, finalize: () => { finalized = true; refresh(); } };
}

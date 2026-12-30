import type { StreamChatOptions } from "../agent-client";
import type { AutomationTask } from "../components/automation/types";
import type { HistoryItem, Message } from "./types";

const uuid = (key?: string) => key && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(key) ? key : undefined;

function randomId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // 非 HTTPS 自建站点可能只有 getRandomValues。
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (b, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + b.toString(16).padStart(2, "0")).join("");
}

// 仅重试原消息才能继承操作 ID。兼容已有后台导出的用户消息。
export function sendOperation(prior?: Pick<Message, "operationId" | "reportExportKey" | "at">) {
  return { operationId: uuid(prior?.reportExportKey) ?? uuid(prior?.operationId) ?? randomId(), at: prior?.at ?? Date.now() };
}

// 单次发送可以创建多项任务。标题、图标和模型 callId 不是业务身份。
// 同一提交中的等价动作共用一个位置，弹窗及其兜底始终使用第一个位置。
export function automationSlots(operation: ReturnType<typeof sendOperation>, conversationId: number, demo: boolean, actions: string[] = []) {
  const replay = actions.length > 0;
  return (goal: string, schedule: AutomationTask["schedule"], fromForm: boolean) => {
    const { cycle, time, weekdays, monthDays } = schedule;
    const key = fromForm ? "form" : JSON.stringify([
      goal.trim().replace(/\s+/g, " "), cycle, time.replace(/^(\d):/, "0$1:"),
      cycle === "每周" ? [...new Set(weekdays)].sort() : [],
      cycle === "每月" ? [...new Set(monthDays.map(day => String(day).replace(/[号日]$/, "")))].sort() : [],
    ]);
    // 首轮按首次出现顺序分配；一旦有已应用记录就冻结全部位置。
    // 重试时无法确认的新增、改述目标不能占用旧位置，也不应当作新的写入。
    let slot = actions.indexOf(key);
    if (slot < 0) {
      if (replay) return undefined;
      slot = actions.push(key) - 1;
    }
    return `automation-${operation.at}-${demo ? "d" : "r"}-${conversationId}-${operation.operationId}-${slot}`;
  };
}

// 保存异常时仍能读和回答。既不提交导出标识，也不允许迟到或旧服务端的写入事件在本地落地。
export function readOnlyChat(request: StreamChatOptions): StreamChatOptions {
  const reject = () => { throw new Error("聊天记录未保存到云端，请重试。"); };
  if (request.automationSeed || request.workbench || request.automationRun || request.continuation) reject();
  return { ...request, operationUnconfirmed: true, reportExport: undefined, dataTaskExport: undefined, dataTaskOperation: undefined, dataTaskScopeCurrent: undefined, conversationKey: undefined,
    onEvent(event) {
      if (["report.file", "workbench.build", "workbench.preview", "approval.required"].includes(event.type)
        || (event.type === "intent.mode" && ["automation", "workbench"].includes(String(event.data.mode)))
        || (event.type === "tool.result" && ["create_automation", "create_workbench", "report"].includes(String(event.data.name)))) reject();
      request.onEvent(event);
    },
  };
}

// 只有两处明确确认删除的事件使用这个更新函数。同步、缓存替换及普通列表更新不带删除标记。
export function automationDeletion(id: string) {
  return Object.assign((current: AutomationTask[]) => current.filter(item => item.id !== id), { deletedTaskId: id });
}

type Receipts = NonNullable<Message["automationReceipts"]>;

// 只在用户明确删除时写墓碑。卡片可能尚未生成，也可能只展示多项任务中的最后一项。
export function recordAutomationDeletion(history: HistoryItem[], id: string) {
  return history.map(item => {
    if (!item.messages.some(m => m.automationReceipts?.[id] === "applied")) return item;
    return { ...item, messages: item.messages.map(message => message.automationReceipts?.[id] === "applied"
      ? { ...message, automationReceipts: { ...message.automationReceipts, [id]: "deleted" as const } }
      : message) };
  });
}

export function insertAutomation(current: AutomationTask[], candidate: AutomationTask, receipts: Receipts = {}, replay = false) {
  const existing = current.find(item => item.id === candidate.id);
  // 已应用仅证明本地处理过，不等于云端提交成功。缺失时可能仍在等待保存确认，
  // 由保存会话读回核验，不能再建一份。旧消息只有动作位置时也按未确认处理。
  const receipt = receipts[candidate.id];
  if (receipt === "deleted" || (!existing && (receipt === "applied" || replay))) {
    return { tasks: current, card: undefined, outcome: receipt === "deleted" ? "deleted" : "unknown" };
  }
  const task = existing ?? candidate;
  const { id: taskId, title, cycle, description, icon, iconUrl, status, schedule, prompt } = task;
  return {
    outcome: "applied",
    tasks: existing ? current : [candidate, ...current],
    card: { taskId, title, cycle, description, icon, ...(iconUrl ? { iconUrl } : {}), status, schedule, prompt },
  };
}

// 演示历史的两条已完成任务；复用原搜索结果卡片和原示例数据，不请求任何连接器。
import { ONE_DRIVE_SAMPLE, OUTLOOK_SAMPLE, OUTLOOK_FOLLOW_UPS, ONEDRIVE_FOLLOW_UPS, buildQueryProcess } from "./demo-responses.ts";
import { demoMessageAt } from "./demo-message-times.ts";
import type { HistoryItem, Message } from "./types";

export function insertDemoResultTasks(current: HistoryItem[]): HistoryItem[] {
  const firstId = current.reduce((max, item) => Math.max(max, item.id), 0) + 1;
  const build = (id: number, title: string, kind: "outlook" | "onedrive", answer: Message): HistoryItem => ({
    id, title,
    messages: [
      { role: "user", text: title, instant: true, at: demoMessageAt(0) },
      { role: "process", text: "", thinking: false, instant: true, preset: buildQueryProcess(title, kind) },
      { ...answer, instant: true, at: demoMessageAt(1), followUpsReady: true },
    ],
  });
  // 只有这条固定演示历史同时呈现语义摘要和纯元数据；不改原快捷入口示例。
  const files = ONE_DRIVE_SAMPLE.map((file, index) => {
    if (index !== ONE_DRIVE_SAMPLE.length - 1) return file;
    const { highlight: _highlight, ...metadata } = file;
    return metadata;
  });
  const tasks = [
    build(firstId, "找出最近一周的邮件", "outlook", {
      role: "ai", text: "以下为演示邮件，共 3 封（非真实邮箱数据）。",
      outlookMails: OUTLOOK_SAMPLE, sources: OUTLOOK_SAMPLE.map(mail => ({ title: mail.title, kind: "outlook" })), followUps: OUTLOOK_FOLLOW_UPS,
    }),
    build(firstId + 1, "找文件", "onedrive", {
      role: "ai", text: "以下为 OneDrive 演示文件，共 3 个（非真实文件数据）。",
      oneDriveFiles: files, sources: files.map(file => ({ title: file.name, kind: "onedrive" })), followUps: ONEDRIVE_FOLLOW_UPS,
    }),
  ];
  // 保留原先两个意图确认及删除审批示例的位置；不调整普通任务排序、项目或置顶。
  let insertAt = 0;
  for (let i = 0; i < current.length; i++) {
    const isIntro = current[i].messages.some(message =>
      message.approval?.demo || message.intentConfirmation?.demo);
    if (isIntro) insertAt = i + 1;
  }
  return [...current.slice(0, insertAt), ...tasks, ...current.slice(insertAt)];
}

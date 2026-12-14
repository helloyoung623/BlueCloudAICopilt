// 用户消息的发送时间（Figma 9369:50206）：操作栏左侧显示「2026.12.18 09:19」。
// 只用本地时区的日期分量拼字符串，不走 Intl：不同运行时的 locale 输出不一致，测试会飘。
export function formatMessageTime(at: number | undefined): string {
  if (at === undefined || !Number.isFinite(at)) return "";
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

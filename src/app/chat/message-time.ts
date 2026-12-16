// 全应用时间显示的统一格式规范：
//   样式：YYYY-MM-DD HH:mm（日期短横线，时间冒号；点 / 斜杠都不符合规范）
//   强制补零：月、日、时、分不足两位一律补零
//   空/无效值：统一占位符「--」，不拿「现在」冒充
// 只用本地时区的日期分量拼字符串，不走 Intl：不同运行时的 locale 输出不一致，测试会飘。
export const EMPTY_TIME = "--";

export function formatDateTime(date: Date): string {
  if (Number.isNaN(date.getTime())) return EMPTY_TIME;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// 消息发送/完成时间：同样按列表记录类分级显示（当日 HH:mm / 跨日 MM-DD HH:mm / 跨年 YYYY-MM-DD HH:mm）。
// 没有时间戳（历史老消息）显示占位符「--」，绝不拿「现在」冒充。
export function formatMessageTime(at: number | undefined, now: Date = new Date()): string {
  return formatListTime(at, now);
}

// 列表记录类（数据列表、历史记录）的分级显示：
//   当日数据 → HH:mm
//   跨日数据 → MM-DD HH:mm
//   跨年数据 → YYYY-MM-DD HH:mm
// 全部强制补零、短横线 + 冒号；空/无效值 → "--"。now 可注入以便测试。
export function formatListTime(at: number | undefined, now: Date = new Date()): string {
  if (at === undefined || !Number.isFinite(at)) return EMPTY_TIME;
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return EMPTY_TIME;
  const pad = (value: number) => String(value).padStart(2, "0");
  const hhmm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  if (sameDay) return hhmm;
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${hhmm}`;
  }
  return formatDateTime(date);
}

// formatListTime 的反解析（供列表时间筛选使用）：兼容三级格式 + 旧的完整格式。
// "HH:mm" → 今天；"MM-DD HH:mm" → 今年（若晚于 now 则视为去年）；"YYYY-MM-DD HH:mm" → 直接解析。
// 解析失败返回 undefined，调用方自行兜底。
export function parseListTime(text: string, now: Date = new Date()): number | undefined {
  const full = /(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})/.exec(text);
  if (full) return new Date(+full[1], +full[2] - 1, +full[3], +full[4], +full[5]).getTime();
  const monthDay = /(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})/.exec(text);
  if (monthDay) {
    let year = now.getFullYear();
    const d = new Date(year, +monthDay[1] - 1, +monthDay[2], +monthDay[3], +monthDay[4]);
    if (d.getTime() > now.getTime()) d.setFullYear(year - 1);
    return d.getTime();
  }
  const hm = /(\d{1,2}):(\d{2})/.exec(text);
  if (hm) return new Date(now.getFullYear(), now.getMonth(), now.getDate(), +hm[1], +hm[2]).getTime();
  return undefined;
}

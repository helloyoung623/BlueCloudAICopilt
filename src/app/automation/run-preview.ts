// 运行记录正文的取值口径：存的是这次执行「AI 产出的结果」，不是任务指令本身。
//
// 结果正文是 markdown，运行记录面板里只有 5 行宽度，所以这里压成单行纯文本预览：
// 去掉标题井号与加粗星号、列表符号统一成「·」、断行压成空格。
// 正文本身仍完整留在会话消息里（点图钉跳过去看的就是原文）。
//
// 纯函数模块，不依赖 React / 别的自动化模块，Node 单测可直接导入。

export function runResultPreview(text: string | undefined): string {
  if (!text) return "";
  return text
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/^\s*[-*]\s+/gm, "· ")
    .replace(/`{1,3}/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

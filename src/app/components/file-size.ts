// 文件体积的展示格式。
//
// 单独成模块（不依赖 React）：资料库列表、演示文件目录与 Node 单测共用同一份实现，
// 避免各处各写一套体积口径。

export function formatFileSize(size: number) {
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))}K`;
  const megabytes = size / (1024 * 1024);
  return `${Number.isInteger(megabytes) ? megabytes : megabytes.toFixed(1)}M`;
}
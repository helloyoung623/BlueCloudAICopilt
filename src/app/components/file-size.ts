// 文件大小的展示文案。
//
// 单独成模块（而不是留在 attachment-tray.tsx 里）：纯逻辑不依赖 React，
// 浏览器外的单测也能直接引用，演示样例等非组件模块也能用同一套口径。

export function formatFileSize(size: number) {
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))}K`;
  const megabytes = size / (1024 * 1024);
  return `${Number.isInteger(megabytes) ? megabytes : megabytes.toFixed(1)}M`;
}

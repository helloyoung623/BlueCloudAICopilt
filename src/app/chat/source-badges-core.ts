import type { AgentSource } from "../agent-client";

// Figma MessageActions / 来源：最多显示 3 个徽标，文案仍按实际来源总数显示。
export const MAX_SOURCE_BADGES = 3;

export const SOURCE_PLACEHOLDER_ICON = "/assets/source-placeholder.svg";
export const SOURCE_FILE_ICON = "/assets/source-file.svg";

// 约定 kind === "file" 表示引用了文件，显示设计稿里的文件 icon；
// 其余来源按网站处理，用 url 的 origin 取站点 favicon。
export function sourceIconSrc(source: AgentSource): string {
  if (source.kind === "file") return SOURCE_FILE_ICON;
  if (typeof source.url === "string") {
    try {
      const parsed = new URL(source.url);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return `${parsed.origin}/favicon.ico`;
      }
    } catch {
      // 历史数据里可能有非绝对 url，按没有 logo 处理。
    }
  }
  return SOURCE_PLACEHOLDER_ICON;
}

export function visibleSources(sources: AgentSource[]): AgentSource[] {
  return sources.slice(0, MAX_SOURCE_BADGES);
}

import { useEffect, useState } from "react";
import type { AgentSource } from "../agent-client";
import { useLocale } from "../i18n";
import { SOURCE_PLACEHOLDER_ICON, sourceIconSrc, visibleSources } from "./source-badges-core";

// favicon 取不到时（404 / 网络不通 / 一直挂着）退回设计稿的占位图标；
// 迟到的 favicon 一旦加载成功仍然会替换回来。
const FAVICON_FALLBACK_MS = 1500;

function SourceBadge({ source, index }: { source: AgentSource; index: number }) {
  const iconSrc = sourceIconSrc(source);
  const isFavicon = iconSrc.endsWith("/favicon.ico");
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!isFavicon || loaded || failed) return;
    const timer = window.setTimeout(() => setFailed(true), FAVICON_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [isFavicon, loaded, failed]);

  const displaySrc = !isFavicon || (loaded && !failed) ? iconSrc : SOURCE_PLACEHOLDER_ICON;
  return (
    // Figma 的 -8px gap 用负 margin 实现（CSS gap 不支持负值），后一个徽标叠在前一个上面。
    <span
      className={`relative flex size-[20px] shrink-0 items-center justify-center rounded-[var(--bc-radius-full)] bg-white ${index > 0 ? "-ml-[var(--bc-space-s2)]" : ""}`}
      style={{ zIndex: index + 1 }}
    >
      {isFavicon && (
        <img
          src={iconSrc}
          alt=""
          className="hidden"
          onLoad={() => { setLoaded(true); setFailed(false); }}
          onError={() => setFailed(true)}
        />
      )}
      <img src={displaySrc} alt="" className="size-[16px]" />
    </span>
  );
}

// 回答下方的来源徽标：Figma MessageActions，20px 白色圆形容器 + 16px 图标，
// 最多 3 个重叠摆放（gap -8px），后面跟「N个来源」。纯展示，不做点击展开。
export function SourceBadges({ sources }: { sources: AgentSource[] }) {
  const { t } = useLocale();
  if (!sources.length) return null;
  const badges = visibleSources(sources);
  return (
    <div className="flex items-center gap-[var(--bc-space-s1)] px-[var(--bc-space-s1)]" aria-label={`${sources.length}${t("个来源")}`}>
      <div className="flex items-center">
        {badges.map((source, index) => (
          <SourceBadge
            key={`${source.url ?? ""}-${source.title ?? ""}-${index}`}
            source={source}
            index={index}
          />
        ))}
      </div>
      <span className="whitespace-nowrap text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)]">{sources.length}{t("个来源")}</span>
    </div>
  );
}

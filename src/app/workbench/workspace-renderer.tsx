import { Component, Suspense, lazy } from "react";
import type { ReactNode } from "react";
import { ModuleCard, workbenchGridClass } from "./module-card";
import { WorkbenchBlockView, moduleBlocks } from "./blocks";
import type { ArtifactOperation } from "./artifact";
import type { PageSpec } from "./spec";
import type { WorkbenchDoc } from "../chat/types";

/**
 * 工作台页面的单一渲染入口。
 *
 * 两种数据来源在这里收敛成同一条渲染路径：
 *   - Artifact：ops 直接回放给 CopilotKit surface（新消息只存 artifactId）；
 *   - 旧消息：doc 现场翻译成 ops（保留 msg.workbench.doc 的历史数据）。
 * surface 建不起来时才用 LegacyDoc 兜底 —— 它是 fallback，不会和 surface 同时画两份。
 */

const WorkbenchPageSurface = lazy(() =>
  import("./workbench-surface").then(module => ({ default: module.WorkbenchPageSurface })),
);

class SurfaceBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** 兼容渲染：和 CopilotKit 目录里的组件是同一批，失败时视觉不跳。 */
function LegacyDoc({ doc }: { doc: WorkbenchDoc }) {
  const modules = doc.modules.slice(0, 8);
  return (
    <div className="@container flex min-w-0 flex-col" data-workbench-preview data-workbench-legacy>
      {doc.purpose && (
        <p className="mb-[12px] text-[13px] font-normal leading-[20px] text-[color:var(--bc-content-secondary)]">{doc.purpose}</p>
      )}
      <div className={workbenchGridClass(modules.length)}>
        {modules.map((module, index) => (
          <ModuleCard
            key={`${module.title}-${index}`}
            title={module.title}
            index={index}
            items={module.items}
            metrics={module.metrics}
            source={module.source}
          >
            {moduleBlocks(module).map((block, blockIndex) => (
              <WorkbenchBlockView key={blockIndex} block={block} />
            ))}
          </ModuleCard>
        ))}
      </div>
    </div>
  );
}

export function WorkspaceRenderer({
  doc,
  ops,
  spec,
  fallback,
}: {
  doc: WorkbenchDoc | null;
  ops?: ArtifactOperation[] | null;
  /** 模型直接给的组件树（G1 的新路径）。给了就走它，不看 doc/ops。 */
  spec?: PageSpec | null;
  /** surface 建不起来时画什么。默认用旧的 doc 兜底（视觉与旧版一致）。 */
  fallback?: ReactNode;
}) {
  if (!doc && !ops?.length && !spec) return null;
  const source = spec ? "spec" : ops?.length ? "artifact" : "legacy";
  const fallbackView = fallback ?? <LegacyDoc doc={doc ?? { name: "工作台", modules: [] }} />;
  return (
    <div data-workbench-renderer data-workbench-source={source}>
      <SurfaceBoundary fallback={fallbackView}>
        <Suspense fallback={fallbackView}>
          <WorkbenchPageSurface doc={doc} ops={ops} spec={spec} fallback={fallbackView} />
        </Suspense>
      </SurfaceBoundary>
    </div>
  );
}

export { LegacyDoc };

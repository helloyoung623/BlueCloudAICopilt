import { useEffect } from "react";
import type { ReactNode } from "react";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GenerativeUISurface, useGenerativeUIRuntime } from "@copilotkit/react-core/v2/generative-ui";
import { workbenchUI, workbenchComponentNames, specCatalog } from "./catalog";
import { workbenchOperations, renderOperations, WORKBENCH_CATALOG_ID } from "./operations";
import { specToOperations } from "./spec-operations";
import { specMetrics } from "./spec";
import type { PageSpec } from "./spec";
import type { ArtifactOperation } from "./artifact";
import type { WorkbenchDoc } from "../chat/types";

/**
 * 工作台页面 = CopilotKit 的 generative UI surface。
 *
 * 组件目录在 ./catalog.tsx；这里只做两件事：
 *   1. 把当前结构翻译成 A2UI 操作，喂给 CopilotKit 的 surface manager；
 *   2. 用 <GenerativeUISurface> 把 surface 画出来，结构还没到时显示 fallback。
 *
 * 主聊天驱动：结构变了（workbench.build 到达）就重新 ingest，页面随之更新。
 */

const TARGET = "workbench";
// surface 需要一个线程 id 才能被 getSurfaceForTarget 找到。工作台页面不挂在对话线程上，
// 固定用这个本地线程即可；将来接 CopilotKit agent 时换成真实 threadId。
const THREAD = "workbench:page";

/**
 * <GenerativeUISurface components> 是 surface 的组件白名单：目录里声明的组件
 * 没写进这里，对应节点会被 validateOperation 拒掉，surface 直接建不起来。
 * 白名单由 catalog.tsx 从目录自身派生，以后加组件不会再漏（P0 事故就是手写列表漏了 5 个展示块）。
 */

function SurfaceFeed({ doc, ops, spec }: { doc: WorkbenchDoc | null | undefined; ops?: ArtifactOperation[] | null; spec?: PageSpec | null }) {
  const runtime = useGenerativeUIRuntime();

  useEffect(() => {
    if (!runtime || (!doc && !ops?.length && !spec)) return;
    const manager = runtime.manager;
    manager.setActiveThread(THREAD);

    // 三种来源收敛成同一份操作：
    //   ① spec（模型直接给的组件树）→ 现翻译，props 走目录白名单；
    //   ② Artifact 的 ops → 只回放当前这一版；
    //   ③ 旧消息的 doc → 老的固定骨架。
    let operations: ArtifactOperation[];
    if (spec) {
      const converted = specToOperations(spec, specCatalog, WORKBENCH_CATALOG_ID);
      if (!converted.operations.length) return;
      operations = converted.operations;
      recordRun(spec, converted.problems);
    } else if (ops?.length) {
      operations = renderOperations(ops);
    } else if (doc) {
      operations = workbenchOperations(doc);
    } else {
      return;
    }

    manager.ingest(THREAD, undefined, {
      surfaceId: TARGET,
      target: TARGET,
      catalogId: WORKBENCH_CATALOG_ID,
      operations: operations as never,
      status: "ready",
      rejected: [],
    });
  }, [runtime, doc, ops, spec]);

  return null;
}

/**
 * 跑批脚本从这里读 spec / 指标 / 转换问题：`raw` 由 App 在收到 SSE 时写入。
 * 只在内存里，不落库、不参与渲染。
 */
function recordRun(spec: PageSpec, problems: string[]) {
  if (typeof window === "undefined") return;
  const bag = ((window as unknown as Record<string, unknown>).__wbRun ?? {}) as Record<string, unknown>;
  (window as unknown as Record<string, unknown>).__wbRun = {
    ...bag,
    spec,
    specProblems: problems,
    metrics: specMetrics(spec),
  };
}

export function WorkbenchPageSurface({
  doc,
  ops,
  spec,
  fallback,
}: {
  doc?: WorkbenchDoc | null;
  ops?: ArtifactOperation[] | null;
  spec?: PageSpec | null;
  fallback: ReactNode;
}) {
  return (
    <CopilotKitProvider runtimeUrl="/api/copilotkit" generativeUI={{ ui: workbenchUI }}>
      <SurfaceFeed doc={doc} ops={ops} spec={spec} />
      <GenerativeUISurface
        id={TARGET}
        ui={workbenchUI}
        components={workbenchComponentNames}
        fallback={fallback}
        autoScroll={false}
      />
    </CopilotKitProvider>
  );
}

import { useEffect } from "react";
import type { ReactNode } from "react";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GenerativeUISurface, useGenerativeUIRuntime } from "@copilotkit/react-core/v2/generative-ui";
import { workbenchUI, workbenchOperations } from "./catalog";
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

function SurfaceFeed({ doc }: { doc: WorkbenchDoc | null | undefined }) {
  const runtime = useGenerativeUIRuntime();

  useEffect(() => {
    if (!runtime || !doc) return;
    const manager = runtime.manager;
    manager.setActiveThread(THREAD);
    manager.ingest(THREAD, undefined, {
      surfaceId: TARGET,
      target: TARGET,
      catalogId: workbenchUI.id,
      operations: workbenchOperations(doc) as never,
      status: "ready",
      rejected: [],
    });
  }, [runtime, doc]);

  return null;
}

export function WorkbenchPageSurface({ doc, fallback }: { doc?: WorkbenchDoc | null; fallback: ReactNode }) {
  return (
    <CopilotKitProvider runtimeUrl="/api/copilotkit" generativeUI={{ ui: workbenchUI }}>
      <SurfaceFeed doc={doc} />
      <GenerativeUISurface
        id={TARGET}
        ui={workbenchUI}
        components={["WorkbenchPage", "ModuleCard"]}
        fallback={fallback}
        autoScroll={false}
      />
    </CopilotKitProvider>
  );
}

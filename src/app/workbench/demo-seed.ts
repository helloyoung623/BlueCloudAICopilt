/**
 * 演示模式的 mock 工作台种子：
 * 两个 mock 工作台（一个默认在导航里、一个留在普通任务里）的 Artifact 与
 * 「工作台 ↔ 生成任务」关联只在演示模式首次注入一次，之后以用户操作结果为准
 * （用户删掉的工作台 / 改动的内容不会每次刷新又被种子补回来）。
 */
import type { ArtifactStore } from "./artifact";
import { createArtifactFromDoc, createArtifactFromSpec } from "./artifact-bridge.ts";
import { DEMO_DOC, DEMO_WORKBENCHES, DEMO_WORKBENCH_SEED_VERSION } from "./demo-workbench-data.ts";
import { getWorkbenchSource, setWorkbenchSource } from "./workbench-source.ts";
import { modeStorage } from "../mode-data.ts";

export { DEMO_DOC, DEMO_WORKBENCHES };

const SEED_MARKER_KEY = "bluecloud.demo.workbench.seedVersion";

function readSeedMarker(): number | null {
  try {
    // 演示模式标记走内存（键带 bluecloud.demo. 前缀）：刷新即清空 → 每次进入演示
    // 都重新补齐 mock 工作台，与「演示模式不落盘、刷新回到初始 mock」一致。
    const raw = modeStorage.getItem(SEED_MARKER_KEY);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function writeSeedMarker(version: number): void {
  try {
    modeStorage.setItem(SEED_MARKER_KEY, String(version));
  } catch {
    // 存不下也不影响本次展示；下次刷新会再按种子补齐。
  }
}

export function wantsDemoPreview(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("demo") === "workbench";
}

/**
 * 补齐演示用的 mock 工作台。
 * 返回工作台 A 的 id（?demo=workbench 本地预览直接打开它）。
 */
export async function seedDemoWorkbenches(store: ArtifactStore): Promise<string | null> {
  try {
    const needsSeed = readSeedMarker() !== DEMO_WORKBENCH_SEED_VERSION;
    for (const item of DEMO_WORKBENCHES) {
      const existing = await store.get(item.id);
      if (!existing) {
        // 种子版本已经是最新说明用户自己删过它：不复活。
        if (!needsSeed) continue;
        await (item.spec
          ? createArtifactFromSpec(store, item.spec, { id: item.id })
          : createArtifactFromDoc(store, item.doc!, { id: item.id }));
      } else if (needsSeed) {
        // 种子改版（改了 mock 工作台内容 / 名称）：把旧的 mock 产物换成最新种子，
        // 避免老演示数据一直停在旧名字上。
        await store.remove(item.id);
        await (item.spec
          ? createArtifactFromSpec(store, item.spec, { id: item.id })
          : createArtifactFromDoc(store, item.doc!, { id: item.id }));
      }
      if (needsSeed) {
        const link = getWorkbenchSource(item.id);
        if (!link || link.conversationId !== item.taskId) {
          setWorkbenchSource(item.id, { conversationId: item.taskId, taskTitle: item.taskTitle });
        }
      }
    }
    if (needsSeed) writeSeedMarker(DEMO_WORKBENCH_SEED_VERSION);
    return DEMO_WORKBENCHES[0].id;
  } catch {
    return null;
  }
}

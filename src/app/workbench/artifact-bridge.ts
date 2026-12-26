/**
 * Artifact ↔ 聊天消息的桥接（无框架依赖）。
 *
 * 新消息只存 artifactId，工作台内容独立存在 ArtifactStore 里；
 * 旧消息把完整 doc 存在 msg.workbench.doc，继续可读。这个函数集是两种结构的
 * 唯一转换点，聊天 SSE / 工具循环 / 执行过程都不需要知道 Artifact 的存在。
 */
import type { WorkbenchDoc } from "../chat/types";
import type { PageSpec } from "./spec";
import type { Artifact, ArtifactOperation, ArtifactStore } from "./artifact";
import { opsOf } from "./artifact.ts";
import { docFromOps, workbenchOperations } from "./operations.ts";

/** 回答下方工作台卡片的持久化形状：新消息是 id 引用，旧消息保留 doc。 */
export type WorkbenchCardRef = {
  name: string;
  date: string;
  artifactId?: string;
  doc?: WorkbenchDoc;
  /** 模型直接编排的页面结构（只放内存，不落 Artifact）。 */
  spec?: PageSpec;
};

export function createArtifactFromDoc(
  store: ArtifactStore,
  doc: WorkbenchDoc,
  options: { id?: string; ownerId?: string; source?: Artifact["source"]; cloudOwner?: string } = {},
): Promise<Artifact> {
  return store.create({
    title: doc.name,
    ...(doc.purpose ? { purpose: doc.purpose } : {}),
    ops: workbenchOperations(doc) as ArtifactOperation[],
    ...(options.id ? { id: options.id } : {}),
    ...(options.ownerId ? { ownerId: options.ownerId } : {}),
    ...(options.source ? { source: options.source } : {}),
    ...(options.cloudOwner ? { cloudOwner: options.cloudOwner } : {}),
  });
}

export function createArtifactFromSpec(
  store: ArtifactStore,
  spec: PageSpec,
  options: { id?: string; ownerId?: string; source?: Artifact["source"]; cloudOwner?: string } = {},
): Promise<Artifact> {
  return store.create({
    title: spec.title,
    ...(spec.purpose ? { purpose: spec.purpose } : {}),
    ops: [],
    spec,
    ...(options.id ? { id: options.id } : {}),
    ...(options.ownerId ? { ownerId: options.ownerId } : {}),
    ...(options.source ? { source: options.source } : {}),
    ...(options.cloudOwner ? { cloudOwner: options.cloudOwner } : {}),
  });
}

/** 保存当前结构：ops 整份重建后追加一个版本，历史版本不动。 */
export function saveDocToArtifact(
  store: ArtifactStore,
  id: string,
  doc: WorkbenchDoc,
  options: { label?: string; idempotencyKey?: string } = {},
): Promise<Artifact> {
  return store.appendOps(id, workbenchOperations(doc) as ArtifactOperation[], options);
}

/**
 * 从 Artifact 读回工作台结构（title 在元数据里，ops 里没有）。
 * 页面结构（PageSpec）工作台没有 doc ops，spec 随 Artifact 一起返回。
 */
export async function readArtifactDoc(
  store: ArtifactStore,
  id: string,
): Promise<{ artifact: Artifact; doc: WorkbenchDoc | null; spec: PageSpec | null } | null> {
  const artifact = await store.get(id);
  if (!artifact) return null;
  const spec = artifact.spec ?? null;
  const doc = spec ? null : docFromOps(opsOf(artifact), artifact.title);
  return { artifact, doc, spec };
}

/**
 * 旧消息（doc-only）的惰性迁移：点击旧卡片时才建 Artifact，并把 id 回填到消息。
 * 失败时返回 null，调用方保留原 doc 走旧路径 —— 迁移永远不能让旧消息打不开。
 */
export async function migrateLegacyCard(store: ArtifactStore, card: WorkbenchCardRef): Promise<Artifact | null> {
  if (!card.doc || card.artifactId) return null;
  try {
    return await createArtifactFromDoc(store, card.doc);
  } catch {
    return null;
  }
}

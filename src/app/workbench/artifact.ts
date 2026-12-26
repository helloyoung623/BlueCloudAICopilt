/**
 * Artifact = 独立于聊天消息的工作台实体。
 *
 * 现在工作台挂在 msg.workbench 上（消息删了就没了）；这一层把它抽成有自己的
 * id / 标题 / 版本 / 权限的实体，聊天消息将来只持有 artifactId 引用。
 *
 * 设计约束（来自架构审查 §4、P0 报告 §4）：
 *   1. ops 用 A2UI 操作序列：天然增量、可回放即版本历史，换渲染器不用改生成侧；
 *   2. 每个版本存「到这一版为止的完整 ops」而不是 diff，打开时一次回放即可；
 *   3. 接口全异步：现在接 localStorage，将来换 HTTP / 服务端持久化不改上层调用点；
 *   4. 预留 ownerId / visibility / catalogId / schemaVersion，避免服务端化时重设计；
 *   5. 这个文件不 import React / CopilotKit，Node 单测可直接跑，也不会把框架拖进主包。
 */

import type { PageSpec } from "./spec";

/** Artifact 的渲染模式：现在只有 dashboard，app 为 P3 预留。 */
export type ArtifactMode = "dashboard" | "app";

/** 可见性：本地阶段只写 private，字段先留好，服务端权限层直接消费。 */
export type ArtifactVisibility = "private" | "workspace" | "public";

/**
 * 一条 A2UI 操作。不写死信封字段：A2UI 1.0 的 callRendererFunction 等新操作
 * 将来能直接存进来，不用改存储层（改了就要迁移所有历史版本）。
 */
export type ArtifactOperation = Record<string, unknown>;

/** createSurface 用到的物化快照，打开时跳过 ops 回放直接渲染。 */
export type ArtifactSnapshot = {
  surfaceId: string;
  catalogId: string;
  components: unknown[];
  dataModel?: Record<string, unknown>;
};

/** 不可变的一版：ops 是完整日志，snapshot 是可选加速快照。 */
export type ArtifactVersion = {
  id: string;
  /** 从 1 开始；currentVersion 指向当前版本。 */
  version: number;
  createdAt: string;
  /** 到这一版为止的完整 A2UI 操作日志（可回放）。 */
  ops: ArtifactOperation[];
  snapshot?: ArtifactSnapshot;
  /** 人工起的版本名，如「初版」「接入实时数据」。 */
  label?: string;
};

/** Artifact 元数据。数据本身在 versions[] 里，避免两处 ops 不一致。 */
export type Artifact = {
  /** 数据模型版本，不是业务版本号；结构变更时用它做迁移。 */
  schemaVersion: number;
  id: string;
  title: string;
  mode: ArtifactMode;
  purpose?: string;
  /** 组件目录 id：换 catalog 时渲染器据此拒绝旧版本，而不是画出错的组件。 */
  catalogId?: string;
  visibility: ArtifactVisibility;
  /** 服务端化后的所有者；本地阶段为空。 */
  ownerId?: string;
  source?: { conversationId: number; taskTitle?: string };
  createdAt: string;
  updatedAt: string;
  currentVersion: number;
  versions: ArtifactVersion[];
  /**
   * 模型直给页面结构（PageSpec）的工作台：结构随 Artifact 一起保存，
   * 刷新 / 从资料库或首页重新打开时仍能按页面结构渲染。普通工作台没有这个字段。
   */
  spec?: PageSpec;
};

export const ARTIFACT_SCHEMA_VERSION = 1;
export const DEFAULT_CATALOG_ID = "bluecloud/workbench@1";
const STORAGE_KEY = "bluecloud.artifacts.v1";

/** 新版本的 ops 输入。 */
export type CreateArtifactInput = {
  title: string;
  mode?: ArtifactMode;
  purpose?: string;
  ops: ArtifactOperation[];
  snapshot?: ArtifactSnapshot;
  visibility?: ArtifactVisibility;
  ownerId?: string;
  source?: Artifact["source"];
  cloudOwner?: string;
  catalogId?: string;
  /** 可指定 id（服务端同步用）；不指定就本地生成。 */
  id?: string;
  /** 页面结构（PageSpec）工作台：与 ops 一起落盘。 */
  spec?: PageSpec;
};

/** 追加操作时的可选项。 */
export type AppendOpsOptions = {
  label?: string;
  snapshot?: ArtifactSnapshot;
  /** 幂等键：同一 key 重复追加不产生新版本（重试/离线同步用）。 */
  idempotencyKey?: string;
};

/**
 * Artifact 存储接口。全部异步，便于把 localStorage 实现换成 REST 实现。
 * 实现必须保证：appendOps 只追加、不改写历史版本（版本管理的前提）。
 */
export interface ArtifactStore {
  create(input: CreateArtifactInput): Promise<Artifact>;
  get(id: string): Promise<Artifact | null>;
  list(): Promise<Artifact[]>;
  /** 追加操作并生成一个新版本；返回更新后的 Artifact。 */
  appendOps(id: string, ops: ArtifactOperation[], options?: AppendOpsOptions): Promise<Artifact>;
  /** 回到某个历史版本：不删历史，而是把那一版的 ops 复制成新版本。 */
  revert(id: string, version: number): Promise<Artifact>;
  /** 改元数据（标题 / 用途）：不改 ops、不产生版本，供轻量的「重命名工作台」使用。 */
  updateMeta(id: string, patch: { title?: string; purpose?: string }): Promise<Artifact>;
  remove(id: string): Promise<boolean>;
}

/** 浏览器 localStorage 的最小接口，便于测试注入内存实现。 */
export type StorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

type Persisted = { schemaVersion: number; artifacts: Artifact[] };

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function newId(prefix: string): string {
  // 不用 crypto.randomUUID：老浏览器和 Node 18 都可能没有；本地 id 够用即可。
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function readAll(storage: StorageLike | null): Persisted {
  if (!storage) return { schemaVersion: ARTIFACT_SCHEMA_VERSION, artifacts: [] };
  const raw = storage.getItem(STORAGE_KEY);
  if (!raw) return { schemaVersion: ARTIFACT_SCHEMA_VERSION, artifacts: [] };
  try {
    const parsed = JSON.parse(raw) as Partial<Persisted>;
    // 未来 schema 升级时在这里迁移；现在遇到不认识的版本宁可当空，不拿脏数据渲染。
    if (parsed.schemaVersion !== ARTIFACT_SCHEMA_VERSION || !Array.isArray(parsed.artifacts)) {
      return { schemaVersion: ARTIFACT_SCHEMA_VERSION, artifacts: [] };
    }
    return { schemaVersion: ARTIFACT_SCHEMA_VERSION, artifacts: parsed.artifacts as Artifact[] };
  } catch {
    return { schemaVersion: ARTIFACT_SCHEMA_VERSION, artifacts: [] };
  }
}

function writeAll(storage: StorageLike | null, data: Persisted): void {
  if (!storage) return;
  storage.setItem(STORAGE_KEY, JSON.stringify(data));
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function currentOps(artifact: Artifact): ArtifactOperation[] {
  const version = artifact.versions.find(item => item.version === artifact.currentVersion);
  return version ? version.ops : [];
}

/**
 * localStorage 实现：适合早期原型验证，接口与未来的服务端实现一致。
 * 多标签页同时写会互相覆盖——这是本地原型的已知限制，服务端化后消失。
 */
export class LocalArtifactStore implements ArtifactStore {
  // 不用 constructor parameter property：Node 的 strip-only TS 模式不支持（单测直接跑 .ts）
  private readonly storage: StorageLike | null;

  constructor(storage: StorageLike | null = defaultStorage()) {
    this.storage = storage;
  }

  async create(input: CreateArtifactInput): Promise<Artifact> {
    const now = new Date().toISOString();
    const id = input.id ?? newId("artifact");
    const artifact: Artifact = {
      schemaVersion: ARTIFACT_SCHEMA_VERSION,
      id,
      title: input.title,
      mode: input.mode ?? "dashboard",
      ...(input.purpose ? { purpose: input.purpose } : {}),
      catalogId: input.catalogId ?? DEFAULT_CATALOG_ID,
      visibility: input.visibility ?? "private",
      ...(input.ownerId ? { ownerId: input.ownerId } : {}),
      ...(input.source ? { source: clone(input.source) } : {}),
      createdAt: now,
      updatedAt: now,
      currentVersion: 1,
      versions: [{
        id: newId("ver"),
        version: 1,
        createdAt: now,
        ops: clone(input.ops),
        ...(input.snapshot ? { snapshot: clone(input.snapshot) } : {}),
      }],
      ...(input.spec ? { spec: clone(input.spec) } : {}),
    };
    const data = readAll(this.storage);
    // 同 id 再建一次是调用方错误，直接报出来，别悄悄覆盖已有版本。
    if (data.artifacts.some(item => item.id === id)) throw new Error(`artifact already exists: ${id}`);
    data.artifacts.push(artifact);
    writeAll(this.storage, data);
    return clone(artifact);
  }

  async get(id: string): Promise<Artifact | null> {
    const found = readAll(this.storage).artifacts.find(item => item.id === id);
    return found ? clone(found) : null;
  }

  async list(): Promise<Artifact[]> {
    return clone(readAll(this.storage).artifacts).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async appendOps(id: string, ops: ArtifactOperation[], options: AppendOpsOptions = {}): Promise<Artifact> {
    const data = readAll(this.storage);
    const artifact = data.artifacts.find(item => item.id === id);
    if (!artifact) throw new Error(`artifact not found: ${id}`);
    if (options.idempotencyKey && artifact.versions.some(item => item.label?.includes(`idem:${options.idempotencyKey}`))) {
      return clone(artifact);
    }
    const now = new Date().toISOString();
    const version = artifact.currentVersion + 1;
    // 幂等键记进 label，重放时靠它识别；有业务 label 时两者都留，用 | 分隔。
    const idemTag = options.idempotencyKey ? `idem:${options.idempotencyKey}` : undefined;
    const label = [options.label, idemTag].filter(Boolean).join(" | ") || undefined;
    // 新版本 = 旧版本的完整 ops + 本次追加。历史版本保持不动。
    const merged = [...currentOps(artifact), ...clone(ops)];
    artifact.versions.push({
      id: newId("ver"),
      version,
      createdAt: now,
      ops: merged,
      ...(options.snapshot ? { snapshot: clone(options.snapshot) } : {}),
      ...(label ? { label } : {}),
    });
    artifact.currentVersion = version;
    artifact.updatedAt = now;
    writeAll(this.storage, data);
    return clone(artifact);
  }

  async revert(id: string, version: number): Promise<Artifact> {
    const data = readAll(this.storage);
    const artifact = data.artifacts.find(item => item.id === id);
    if (!artifact) throw new Error(`artifact not found: ${id}`);
    const target = artifact.versions.find(item => item.version === version);
    if (!target) throw new Error(`version not found: ${version}`);
    const now = new Date().toISOString();
    const nextVersion = artifact.currentVersion + 1;
    // 回滚也是一次追加：历史不删，回到旧版作为新版。
    artifact.versions.push({
      id: newId("ver"),
      version: nextVersion,
      createdAt: now,
      ops: clone(target.ops),
      ...(target.snapshot ? { snapshot: clone(target.snapshot) } : {}),
      label: `回到 v${version}`,
    });
    artifact.currentVersion = nextVersion;
    artifact.updatedAt = now;
    writeAll(this.storage, data);
    return clone(artifact);
  }

  async updateMeta(id: string, patch: { title?: string; purpose?: string }): Promise<Artifact> {
    const data = readAll(this.storage);
    const artifact = data.artifacts.find(item => item.id === id);
    if (!artifact) throw new Error(`artifact not found: ${id}`);
    const title = patch.title === undefined ? artifact.title : patch.title.trim();
    if (!title) throw new Error("artifact title cannot be empty");
    artifact.title = title;
    if (patch.purpose !== undefined) {
      const purpose = patch.purpose.trim();
      if (purpose) artifact.purpose = purpose;
      else delete artifact.purpose;
    }
    artifact.updatedAt = new Date().toISOString();
    writeAll(this.storage, data);
    return clone(artifact);
  }

  async remove(id: string): Promise<boolean> {
    const data = readAll(this.storage);
    const before = data.artifacts.length;
    data.artifacts = data.artifacts.filter(item => item.id !== id);
    writeAll(this.storage, data);
    return data.artifacts.length < before;
  }
}

/** 当前版本的操作日志；渲染器/持久化层统一从这里取，别自己去翻 versions。 */
export function opsOf(artifact: Artifact): ArtifactOperation[] {
  return currentOps(artifact);
}

/** 当前版本的物化快照；没有快照时返回 null，调用方回退到 ops 回放。 */
export function snapshotOf(artifact: Artifact): ArtifactSnapshot | null {
  return artifact.versions.find(item => item.version === artifact.currentVersion)?.snapshot ?? null;
}

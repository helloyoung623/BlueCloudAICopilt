// 演示模式里的「真实文件预览样例」任务。
//
// 任务里的文件不是假的卡片：文档与邮件走应用既有的本机真实文件读取路径（浏览器文件库），
// 图片走用户上传附件的既有链路（同一消息多图组成相册）。两者都用同一批
// public/assets/demo-samples 下的真实字节。
//
// 幂等：任务 id 固定；初始化只在任务不存在时补一次，绝不覆盖用户已有的同名任务。
// 隔离：只���演示模式注入，样例字节只落在浏览器本地，不进账号、不进 Supabase。

import { bindAttachment } from "./materials";
import { getAttachmentExtension } from "../components/attachment-tray";
import type { ChatAttachment } from "../components/attachment-tray";
import { demoMessageAt } from "./demo-message-times";
import {
  DEMO_SAMPLES,
  demoSampleArtifact,
  demoSampleAsset,
  demoSampleByKey,
  demoSampleId,
  demoSampleKeyFromId,
  loadDemoSampleArtifact,
  loadDemoSampleArtifacts,
  loadDemoSampleBlob,
} from "../preview/demo-samples";
import type { DemoSample } from "../preview/demo-samples";
import type { HistoryItem, Message } from "./types";

export const DEMO_SAMPLE_TASK_TITLE = "文件预览样例";

/** 资料库里出现的样例：每种格式各一份，加单图、损坏文件与暂不支持的文件。 */
export const DEMO_SAMPLE_LIBRARY_KEYS = [
  "image-single",
  "pdf-report",
  "docx-plan",
  "pptx-deck",
  "xlsx-budget",
  "md-notes",
  "eml-mail",
  "eml-plain",
  "eml-two",
  "msg-outlook",
  "damaged-pdf",
  "macro-xlsx",
] as const;

/** 同一消息里的多图组：横图 / 竖图 / 宽幅，三种宽高比。 */
export const DEMO_SAMPLE_GROUP_KEYS = ["image-landscape", "image-portrait", "image-wide"] as const;

/** 任务 id：与资料库来源任务错开的高位段，避免和用户自建任务撞号。 */
export const DEMO_SAMPLE_TASK_ID = 0x1a2b3c01;

/** 附件 id → 样例 key。样例附件的 id 固定，刷新后还能对上。 */
export function demoSampleKeyOf(attachmentId: string): string | undefined {
  return demoSampleKeyFromId(attachmentId);
}

function sampleOf(key: string): DemoSample {
  const sample = demoSampleByKey(key);
  if (!sample) throw new Error(`未登记的演示样例：${key}`);
  return sample;
}

/** 种子里的附件：先落元信息，真实字节在打开任务时补上（见 hydrateDemoSampleAttachments）。 */
function seedAttachment(sample: DemoSample): ChatAttachment {
  return {
    id: demoSampleId(sample.key),
    file: new File([], sample.name, { type: sample.mime }),
    name: sample.name,
    size: sample.bytes,
    extension: getAttachmentExtension(sample.name),
    image: Boolean(sample.image),
    previewUrl: sample.image ? demoSampleAsset(sample) : undefined,
    status: "ready",
  };
}

/** 演示样例任务：单图一组、多图组一组、文档与邮件一组。 */
export function buildDemoSampleTask(): HistoryItem {
  const single = seedAttachment(sampleOf("image-single"));
  const group = DEMO_SAMPLE_GROUP_KEYS.map(key => seedAttachment(sampleOf(key)));
  const artifacts = DEMO_SAMPLE_LIBRARY_KEYS.map(key => demoSampleArtifact(sampleOf(key)));
  const messages: Message[] = [
    { role: "user", text: "先看看这张现场照片。", instant: true, at: demoMessageAt(0), attachments: [single] },
    { role: "ai", text: "收到，现场照片已就位。", instant: true, at: demoMessageAt(1) },
    { role: "user", text: "这几份文档和邮件也一起过一遍。", instant: true, at: demoMessageAt(2) },
    {
      role: "ai",
      text: "样例文件都在下面，点开就是这些文件的真实字节。",
      instant: true,
      at: demoMessageAt(3),
      artifacts,
    },
    { role: "user", text: "最后再看这三张图：一张横图、一张竖图、一张宽幅。", instant: true, at: demoMessageAt(4), attachments: group },
    { role: "ai", text: "三张图已就位，预览区可以左右切换，也可以点缩略图直接跳。", instant: true, at: demoMessageAt(5) },
  ];
  return { id: DEMO_SAMPLE_TASK_ID, title: DEMO_SAMPLE_TASK_TITLE, messages, createdAt: demoMessageAt(0) };
}

/**
 * 这条会话里的演示样例是不是还没就绪。
 * 附件要等真实字节（落盘时 File 被剥掉），产物要等字节登记进浏览器文件库。
 */
export function demoSampleMessagesNeedHydration(messages: Message[]): boolean {
  return messages.some(message =>
    message.artifacts?.some(artifact => Boolean(demoSampleKeyFromId(artifact.id))) ||
    message.attachments?.some(attachment => {
      const key = demoSampleKeyOf(attachment.id);
      const sample = key ? demoSampleByKey(key) : undefined;
      return Boolean(sample) && attachment.file?.size !== sample!.bytes;
    }));
}

/**
 * 给演示样例补上真实字节。
 * 产物：把字节登记进浏览器文件库（预览与下载都读它）；
 * 附件：换成带真实字节的 File 并重新绑定归属（落盘时 File 会被剥掉，刷新后要重新取回）。
 * 用户自己的附件与产物一律不碰。没有变化时返回 null，调用方不必重写会话。
 */
export async function hydrateDemoSampleMessages(messages: Message[]): Promise<Message[] | null> {
  const sampleArtifacts = messages.flatMap(message => message.artifacts ?? [])
    .filter(artifact => Boolean(demoSampleKeyFromId(artifact.id)));
  if (sampleArtifacts.length) await loadDemoSampleArtifacts(sampleArtifacts);
  let changed = false;
  const next: Message[] = [];
  for (const message of messages) {
    if (!message.attachments?.length) {
      next.push(message);
      continue;
    }
    const attachments: ChatAttachment[] = [];
    for (const attachment of message.attachments) {
      const key = demoSampleKeyOf(attachment.id);
      const sample = key ? demoSampleByKey(key) : undefined;
      if (!sample) {
        attachments.push(attachment);
        continue;
      }
      if (attachment.file?.size === sample.bytes) {
        attachments.push(attachment);
        continue;
      }
      const blob = await loadDemoSampleBlob(sample);
      if (!blob) {
        attachments.push(attachment);
        continue;
      }
      const file = new File([blob], sample.name, { type: sample.mime });
      // 归属演示模式：预览时按「当前模式 + 当前账号」核对，真实账号拿不到这份字节。
      bindAttachment(file, true, null);
      changed = true;
      attachments.push({
        ...attachment,
        file,
        size: blob.size,
        extension: getAttachmentExtension(sample.name),
        image: Boolean(sample.image),
        previewUrl: sample.image ? demoSampleAsset(sample) : undefined,
        status: "ready",
      });
    }
    next.push(changed ? { ...message, attachments } : message);
  }
  return changed ? next : null;
}

/** 演示样例任务里的样例产物：供资料库行与来源关联使用。 */
export function demoSampleArtifacts(): ReturnType<typeof demoSampleArtifact>[] {
  return DEMO_SAMPLE_LIBRARY_KEYS.map(key => demoSampleArtifact(sampleOf(key)));
}

/** 全部演示样例（按登记顺序）。 */
export function allDemoSamples(): DemoSample[] {
  return DEMO_SAMPLES;
}

/** 演示样例任务里挂产物那条消息的下标：定位来源时用。 */
export const DEMO_SAMPLE_ARTIFACT_MESSAGE_INDEX = 3;

/**
 * 补上演示样例任务。
 * 幂等：任务 id 固定，已经存在就原样保留，绝不覆盖用户改过的同名任务。
 * 这条任务不进落盘基线 —— 演示模式的落盘基线只放「最初的 mock」，
 * 每次进演示模式都重新注入一份干净的样例任务。
 */
export function insertDemoSampleTask(conversations: HistoryItem[]): HistoryItem[] {
  if (conversations.some(item => item.id === DEMO_SAMPLE_TASK_ID)) return conversations;
  return [...conversations, buildDemoSampleTask()];
}

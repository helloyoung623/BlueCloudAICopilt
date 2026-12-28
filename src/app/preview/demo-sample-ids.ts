// 演示样例的 id 前缀。
//
// 附件、产物、项目资料行都用同一个前缀：判断「是不是演示样例」只有这一处，
// 落盘剥离、字节取回、来源关联都靠它，规则不会散落到各处。
export const DEMO_SAMPLE_ID_PREFIX = "demo-sample:";

/** 这个 id 是不是演示样例（附件 / 产物 / 项目资料行）。 */
export function isDemoSampleId(id: string): boolean {
  return typeof id === "string" && id.startsWith(DEMO_SAMPLE_ID_PREFIX);
}

/** 从 id 反推样例 key：不是演示样例就返回 undefined。 */
export function demoSampleKeyFromId(id: string): string | undefined {
  return isDemoSampleId(id) ? id.slice(DEMO_SAMPLE_ID_PREFIX.length) : undefined;
}
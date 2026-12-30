// Shared file admission and parser resource budgets. Local and browser entrypoints
// consume the same policy; the cloud storage transport and model-context budget are distinct.
const MiB = 1024 * 1024;
export const materialFileBytes = Object.freeze({
  txt: MiB, md: MiB, csv: MiB, pdf: 12 * MiB, docx: 8 * MiB, xlsx: 6 * MiB
});
export const materialPdfLimits = Object.freeze({pages:120, items:48000, streamBytes:16*MiB, allocations:64*MiB});
export const materialOfficeLimits = Object.freeze({
  entries:256, expanded:32*MiB, ratio:200, xml:6*MiB, selected:12*MiB,
  nodes:120000, blocks:10000, strings:10000, sheets:10, rows:10000, columns:256, cells:20000
});
export const PROJECT_STORAGE_MAX_BYTES = 2_500_000; // existing authenticated base64 transport bound
export function materialFileByteLimit(name) {
  const ext=String(name).split('.').at(-1).toLowerCase();
  return Object.hasOwn(materialFileBytes,ext) ? materialFileBytes[ext] : 0;
}
// The existing cloud model turn admits 12k chars per document, 24k total,
// and bounded source metadata. Larger bytes may still have bounded text.
export const materialTurnLimits = Object.freeze({chars:12000,totalChars:24000,documents:10,bytes:16*MiB,deadlineMs:10000,parseMs:3000,blocks:500,sheets:5,rows:200,columns:40,cells:500});
export function browserOfficeLimits(format) {
  const {chars,blocks,sheets,rows,columns,cells}=materialTurnLimits;
  return {...materialOfficeLimits, bytes:materialFileBytes[format],chars,blocks,sheets,rows,columns,cells};
}

// Shared build-time guard for the pinned PDF.js text extraction worker.
export function instrumentMaterialPdf(source,budgetImport) {
  const allocation='const buffer2 = new Uint8Array(size);';
  const start=source.indexOf('class DecodeStream extends BaseStream');
  const allocator=source.slice(start,source.indexOf('  getByte() {',start));
  if(start<0||source.split(allocation).length!==2||!allocator.includes('ensureBuffer(requested)')||!allocator.includes(allocation))
    throw Error('Review PDF.js DecodeStream allocator before upgrading');
  return 'import { reservePdfBuffer } from '+JSON.stringify(budgetImport)+';\n'+source.replace(allocation,'reservePdfBuffer(size); '+allocation);
}

import { materialPdfLimits } from './material-capacity.mjs';
let remaining=materialPdfLimits.allocations;
export function beginPdf() { remaining=materialPdfLimits.allocations; }
export function checkPdfBudget() {
  if (!(remaining >= 0)) throw Error('PDF expansion limit');
}
export function reservePdfBuffer(size) {
  if (!Number.isSafeInteger(size)||size<0||size>materialPdfLimits.streamBytes) remaining=-1;
  remaining-=size;
  checkPdfBudget();
}

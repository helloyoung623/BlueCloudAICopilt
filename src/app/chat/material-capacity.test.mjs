import test from 'node:test';
import assert from 'node:assert/strict';
import { materialFileBytes,materialPdfLimits,materialFileByteLimit,materialTurnLimits,browserOfficeLimits,PROJECT_STORAGE_MAX_BYTES } from './material-capacity.mjs';
import { beginPdf,reservePdfBuffer,checkPdfBudget } from './pdf-material-budget.mjs';
test('same source file admission, distinct transport and model output budgets',()=>{
 assert.equal(materialFileByteLimit('report.PDF'),12*1024*1024);
 assert.equal(materialFileByteLimit('report.docx'),8*1024*1024);
 assert.equal(materialFileByteLimit('report.xlsx'),6*1024*1024);
 assert.equal(materialFileByteLimit('text.txt'),1024*1024);
 assert.equal(materialFileByteLimit('fake.constructor'),0);
 assert.equal(materialFileByteLimit('fake.doc'),0);
 assert.equal(PROJECT_STORAGE_MAX_BYTES,2_500_000);
 assert.equal(browserOfficeLimits('docx').bytes,materialFileBytes.docx);
 assert.equal(browserOfficeLimits('xlsx').chars,materialTurnLimits.chars);
});
test('shared PDF resource budget fails closed and resets in a new isolated parse',()=>{
 beginPdf();
 for(let i=0;i<4;i++)reservePdfBuffer(materialPdfLimits.streamBytes);
 assert.throws(()=>reservePdfBuffer(1),/limit/);
 assert.throws(checkPdfBudget,/limit/);
 beginPdf();assert.throws(()=>reservePdfBuffer(materialPdfLimits.streamBytes+1),/limit/);
 beginPdf();reservePdfBuffer(1024);checkPdfBudget();
});

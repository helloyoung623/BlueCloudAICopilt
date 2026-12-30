import test from 'node:test'
import assert from 'node:assert/strict'
import {validatePdfMaterial,verifiedPdfAnswer,pdfCoverageNotes,pdfModelInput} from './pdf-material-response.mjs'
import {validateMaterials,runMaterialTurn} from './chat-materials.mjs'
const owner='synthetic-A',scope={owner,demoMode:false},document=(name='合成.pdf',text='交付日期周五')=>({name,source:'attachment',pdf:{pageCount:2,pages:[{page:1,status:'text',text:'预算 120'},{page:2,status:'text',text}],coverage:'complete',reason:'text_only'}})
const partial={name:'部分.pdf',source:'project',pdf:{pageCount:3,pages:[{page:1,status:'text',text:'可读原文'},{page:2,status:'no_text'}],coverage:'partial',reason:'chars',unreadFrom:3}}
const bundle=(...entries)=>({owner,demo:false,entries})

test('PDF metadata is strict on physical ordered pages, text layers, completeness and unchanged caller scope',()=>{
 const a=document(),parsed=validateMaterials(bundle(a,partial),scope)
 assert.deepEqual(parsed.documents,[a,partial])
 for(const patch of [{owner:'synthetic-B'},{demoMode:true},{scheduledOwner:owner}])assert.equal(validateMaterials(bundle(a),{...scope,...patch}),null)
 assert.equal(validateMaterials(bundle({...a,name:'路径/假.pdf'}),scope),null)
 assert.equal(validateMaterials(bundle({...a,text:'pretend'}),scope),null)
 for(const patch of [{pageCount:21},{pageCount:1},{pages:[{page:2,status:'text',text:'wrong'}]},
  {pages:[{page:1,status:'text',text:'ok'},{page:2,status:'no_text'}]}, {coverage:'partial',reason:'text_only'},
  {pages:[{page:1,status:'text',text:'x\u0000'},{page:2,status:'text',text:'y'}]},
  {pages:[{page:1,status:'text',text:'x'.repeat(12001)},{page:2,status:'text',text:'y'}]},
  {unreadFrom:2},{coverage:'partial',reason:'chars',unreadFrom:2}, {url:'https://example.invalid'}]){
   assert.equal(validateMaterials(bundle({...a,pdf:{...a.pdf,...patch}}),scope),null,JSON.stringify(patch).slice(0,250))
 }
 assert.equal(validateMaterials(bundle({...partial,pdf:{...partial.pdf,unreadFrom:2}}),scope),null)
 assert.equal(validateMaterials(bundle({...partial,pdf:{...partial.pdf,pages:[{page:1,status:'no_text'},{page:2,status:'no_text'}]}}),scope),null)
 assert.equal(validateMaterials(bundle(document('a.pdf','x'.repeat(11000)),document('b.pdf','x'.repeat(11000)),document('c.pdf', 'x'.repeat(2100))),scope),null)
 assert.equal(validatePdfMaterial(a,100).chars,'预算 120'.length+'交付日期周五'.length)
})

test('only a real current-turn document index, read physical page and exact literal quote can be attributed',()=>{
 const docs=[document(),partial,{name:'旧格式.txt',source:'attachment',text:'另一个证据'}]
 const answer=evidence=>JSON.stringify({answer:'综合分析。',evidence})
 const good=[{documentIndex:1,page:2,quote:'交付日期周五'},{documentIndex:2,page:1,quote:'可读原文'},{documentIndex:3,page:null,quote:'另一个证据'}]
 const verified=verifiedPdfAnswer(answer(good),docs);assert.equal(verified.valid,true);assert.equal(verified.quotes.length,3);assert.match(verified.quotes[0],/合成\.pdf.*物理第 2 页/)
 for(const bad of [{...good[0],page:1},{...good[0],documentIndex:2},{...good[0],documentIndex:99},{...good[0],quote:'周一'},
  {documentIndex:2,page:2,quote:'可读原文'},{documentIndex:2,page:3,quote:'可读原文'},{...good[2],page:1}, {documentIndex:1,page:'2',quote:'交付日期周五'}, {documentIndex:1,page:2,quote:'交付日期周五',url:'x'}])assert.equal(verifiedPdfAnswer(answer([bad]),docs).valid,false)
 assert.equal(verifiedPdfAnswer(answer([]),docs).valid,false)
 assert.equal(verifiedPdfAnswer(JSON.stringify({answer:'依据第99页',evidence:[good[0]]}),docs).valid,false)
 const mixed=verifiedPdfAnswer(answer([good[0],{...good[1],page:9}]),docs);assert.equal(mixed.valid,false);assert.equal(mixed.quotes.length,1)
 assert.match(pdfCoverageNotes(docs)[1],/第 3 页至最后一页未完成读取/)
 assert.deepEqual(pdfModelInput(docs).map(doc=>doc.documentIndex),[1,2,3])
})

async function materialTurn(docs,reply,{skipped=[],unsupported=false}={}){
 const emitted=[],signals=[],requests=[]
 await runMaterialTurn({isClosed:()=>false,signal:new AbortController().signal,usage:{},emit:(type,data)=>emitted.push({type,data}),taskSignal:s=>signals.push(s),callModel:async request=>{requests.push(request);return reply}},'请总结附件',{documents:docs,skipped},unsupported)
 return {emitted,signals,requests,end:emitted.at(-1).data}
}
test('one existing model call on PDF only; model interpretation is not proof, real page quotes rendered safely',async()=>{
 const docs=[document(),partial]
 const reply={text:JSON.stringify({answer:'总结内容<unsafe>',evidence:[{documentIndex:1,page:2,quote:'交付日期周五'},{documentIndex:2,page:1,quote:'可读原文'}]})}
 const r=await materialTurn(docs,reply)
 assert.equal(r.requests.length,1);assert.equal(r.requests[0].tools,undefined);assert.deepEqual(JSON.parse(r.requests[0].messages[1].content).documents,pdfModelInput(docs))
 assert.deepEqual(r.signals,['unverified']);assert.match(r.end.plainText,/不代表逐条结论已证实/);assert.match(r.end.plainText,/物理第 2 页：交付日期周五/)
 assert.match(r.end.plainText,/第 3 页至最后一页未完成读取/);assert.match(r.end.text,/&lt;unsafe&gt;/);assert.doesNotMatch(r.end.text,/<unsafe>/)
 const bad=await materialTurn(docs,{text:JSON.stringify({answer:'声称已经核实错误结论',evidence:[{documentIndex:1,page:2,quote:'没有这个原文'}]})})
 assert.equal(bad.requests.length,1);assert.match(bad.end.plainText,/暂无法确认其分析结果/);assert.doesNotMatch(bad.end.plainText,/声称已经核实错误结论/)
 const tool=await materialTurn(docs,{text:'anything',toolCalls:[{}]});assert.equal(tool.requests.length,1);assert.match(tool.end.plainText,/未能取得可核对/)
 const unsupported=await materialTurn(docs,reply,{unsupported:true});assert.equal(unsupported.requests.length,0);assert.match(unsupported.end.plainText,/未生成报告文件/)
})

test('shared page limit reports exact unread suffix without claiming completeness',()=>{
 const pages=Array.from({length:120},(_,i)=>({page:i+1,status:'text',text:'page '+(i+1)}))
 const item={name:'larger.pdf',source:'attachment',pdf:{pageCount:121,pages,coverage:'partial',reason:'pages',unreadFrom:121}}
 assert.ok(validatePdfMaterial(item,12000))
 assert.equal(validatePdfMaterial({...item,pdf:{...item.pdf,pages:pages.slice(0,119),unreadFrom:120}},12000),null)
 assert.equal(validatePdfMaterial({...item,pdf:{...item.pdf,pages:[...pages,{page:121,status:'text',text:'must not exceed budget'}],coverage:'complete',reason:'text_only',unreadFrom:undefined}},12000),null)
})

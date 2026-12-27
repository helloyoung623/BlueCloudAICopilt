import test from 'node:test'
import assert from 'node:assert/strict'
import {readXlsx} from '../src/app/chat/xlsx-material-extract.mjs'
import {valid,expected,negatives,unknownOnly} from '../tests/browser/support/xlsx-material-fixtures.mjs'
import {validateXlsxMaterial,verifiedXlsxMixedAnswer,hasReadableValues,xlsxCoverageNotes} from './xlsx-material-response.mjs'
import {validateMaterials,runMaterialTurn} from './chat-materials.mjs'
const item={name:'合成.xlsx',source:'attachment',xlsx:expected}
test('真实合成XLSX同工作表A1/稀疏/数据类型/缓存原值，明确排除隐藏数据且不重算',async()=>{
 const result=await readXlsx(valid);assert.deepEqual(result,expected)
 assert.equal(result.sheets[0].cells.find(c=>c.address==='C1').value,'999')
 assert.deepEqual(result.sheets[0].cells.find(c=>c.address==='D1'),{address:'D1',kind:'unknown',formulaCache:'missing'})
 assert.doesNotMatch(JSON.stringify(result),/SECRET|10\+20/)
 await assert.rejects(()=>readXlsx(valid,1),/text limit/)
})
test('XLSX真实合成ZIP/XML、隐藏关系、格式、边界拒绝',async()=>{
 for(const [name,bytes] of negatives)await assert.rejects(()=>readXlsx(bytes),undefined,name)
})
test('Excel服务端校验实际行列顺序、原值类型、缓存未知与owner隔离',()=>{
 const parsed=validateXlsxMaterial(item,12000);assert.ok(parsed)
 for(const mutate of [
  x=>x.name='合成.xls',x=>x.text='fake',x=>x.pdf={},x=>x.docx={},
  x=>x.xlsx.sheets[0].cells[1].address='A1',x=>x.xlsx.sheets[0].cells[0].address='AO1',
  x=>x.xlsx.sheets[0].cells[0].address='A201',x=>x.xlsx.sheets[0].cells[2].value='not-number',
  x=>x.xlsx.sheets[0].cells[3].value='30',x=>x.xlsx.sheets[0].cells[2].formulaCache='missing',
  x=>x.xlsx.sheets[0].cells[4].value='yes',x=>x.xlsx.sheets[0].cells[0].formula='10+20',
  x=>x.xlsx.sheets[1].name=x.xlsx.sheets[0].name,x=>x.xlsx.excludedHiddenSheets=-1,
 ]){const copy=structuredClone(item);mutate(copy);assert.equal(validateXlsxMaterial(copy,12000),null)}
 assert.equal(validateXlsxMaterial(item,1),null)
 assert.equal(validateMaterials({demo:false,owner:'a',entries:[item]},{owner:'b',demoMode:false}),null)
 assert.equal(validateMaterials({demo:true,owner:null,entries:[item]},{owner:'b',demoMode:false}),null)
 assert.ok(validateMaterials({demo:false,owner:'a',entries:[item]},{owner:'a',demoMode:false}))
 assert.ok(validateMaterials({demo:true,owner:null,entries:[item]},{owner:null,demoMode:true}))
 assert.equal(validateMaterials({demo:true,owner:null,entries:[item]},{owner:null,demoMode:true,scheduledOwner:'a'}),null)
})
test('Excel+Word+PDF+TXT混合证据：同sheet/address与数值完整原值，缺缓存不可引用',()=>{
 const docs=[item,{name:'合成.docx',source:'attachment',docx:{blocks:[{anchor:'P1',text:'Word文字'}]}},{name:'合成.pdf',source:'project',pdf:{pages:[{page:1,status:'text',text:'PDF文字'}]}},{name:'合成.txt',source:'attachment',text:'TXT文字'}]
 const evidence=(documentIndex,quote,extra={})=>({documentIndex,sheet:null,cell:null,anchor:null,page:null,quote,...extra})
 const v={answer:'资料整理结果',evidence:[evidence(1,'999',{sheet:'销售',cell:'C1'}),evidence(2,'Word文字',{anchor:'P1'}),evidence(3,'PDF文字',{page:1}),evidence(4,'TXT文字')]}
 const ok=verifiedXlsxMixedAnswer(JSON.stringify(v),docs);assert.ok(ok.valid);assert.match(ok.quotes[0],/C1.*缓存.*999/)
 for(const mutate of [x=>x.evidence[0].quote='99',x=>x.evidence[0].quote='30',x=>x.evidence[0].sheet='汇总',x=>x.evidence[0].cell='D1',x=>x.evidence[0].cell='G1',x=>x.evidence[0].anchor='P1',x=>x.evidence[1].sheet='销售',x=>x.evidence[2].page=99,x=>x.answer='C999的数据正确']){
  const copy=structuredClone(v);mutate(copy);assert.equal(verifiedXlsxMixedAnswer(JSON.stringify(copy),docs).valid,false)
 }
})
test('只有缺缓存公式时原有真实问答路径不调用模型、不编造结果',async()=>{
 const xlsx=await readXlsx(unknownOnly);const docs=[{name:'空缓存.xlsx',source:'attachment',xlsx}]
 assert.equal(hasReadableValues(docs),false);assert.match(xlsxCoverageNotes(docs).join('\n'),/结果未知/)
 const events=[],signals=[]
 const ctx={isClosed:()=>false,signal:new AbortController().signal,emit:(name,data)=>events.push([name,data]),taskSignal:s=>signals.push(s),callModel:()=>assert.fail('no model on missing cache')}
 await runMaterialTurn(ctx,'读取Excel',{documents:docs,skipped:[]})
 assert.ok(signals.includes('unverified'));assert.match(events.find(e=>e[0]==='run.end')[1].plainText,/没有可核对的实际单元格值，未推断公式结果/)
})

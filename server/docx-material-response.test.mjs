import test from 'node:test'
import assert from 'node:assert/strict'
import { Document,Packer,Paragraph,Table,TableRow,TableCell,TextRun } from 'docx'
import { readDocx } from '../src/app/chat/docx-material-extract.mjs'
import { validateDocxMaterial,verifiedDocxMixedAnswer } from './docx-material-response.mjs'
import { validateMaterials } from './chat-materials.mjs'
const p=t=>new Paragraph(t)
const pack=async children=>new Uint8Array(await Packer.toBuffer(new Document({sections:[{children}]})))
test('合成Word真实正文和同单元格多段落：稳定唯一锚点',async()=>{
 const bytes=await pack([p('合成正文'),p('Hello & world.'),new Table({rows:[new TableRow({children:[new TableCell({children:[p('项目'),p('二段')]}),new TableCell({children:[p('2027')]})]})]}),p('结束')])
 const result=await readDocx(bytes);
 assert.deepEqual(result,{coverage:'body_text_only',blocks:[{anchor:'P1',text:'合成正文'},{anchor:'P2',text:'Hello & world.'},{anchor:'T1R1C1P1',text:'项目'},{anchor:'T1R1C1P2',text:'二段'},{anchor:'T1R1C2P1',text:'2027'},{anchor:'P3',text:'结束'}]})
 await assert.rejects(()=>readDocx(bytes.subarray(0,-4)))
 await assert.rejects(()=>readDocx(new Uint8Array(65537)))
 await assert.rejects(()=>readDocx(bytes,1),/text limit/)
})
test('Word显式隐藏文字、没有正文和超过文字预算保守拒绝',async()=>{
 const hidden=await pack([new Paragraph({children:[new TextRun({text:'隐藏',vanish:true})]})])
 await assert.rejects(()=>readDocx(hidden),/unsupported/)
 await assert.rejects(()=>readDocx(Uint8Array.from([])))
 const empty=await pack([p('')]);await assert.rejects(()=>readDocx(empty),/no readable body text/)
 const large=await pack([p('a'.repeat(12001))]);await assert.rejects(()=>readDocx(large),/text limit/)
})
const item={name:'合成.docx',source:'attachment',docx:{coverage:'body_text_only',blocks:[{anchor:'P1',text:'正文事实'},{anchor:'T1R1C1P1',text:'表格事实'}]}}
test('Word服务器验证格式、字符、唯一锚点和账号范围',()=>{
 const valid=validateDocxMaterial(item,12000);assert.equal(valid.chars,8);
 for(const mutate of [x=>x.name='file.doc',x=>x.docx.blocks.push(x.docx.blocks[0]),x=>x.docx.blocks[0].anchor='page 1',x=>x.docx.blocks[0].unknown=true,x=>x.text='other',x=>x.pdf={}]){const copy=structuredClone(item);mutate(copy);assert.equal(validateDocxMaterial(copy,12000),null)}
 assert.equal(validateDocxMaterial(item,5),null)
 assert.equal(validateMaterials({demo:false,owner:'a',entries:[item]},{owner:'b',demoMode:false}),null)
 assert.equal(validateMaterials({demo:true,owner:null,entries:[item]},{owner:'b',demoMode:false}),null)
 assert.ok(validateMaterials({demo:false,owner:'a',entries:[item]},{owner:'a',demoMode:false}))
 assert.ok(validateMaterials({demo:true,owner:null,entries:[item]},{owner:null,demoMode:true}))
 assert.equal(validateMaterials({demo:true,owner:null,entries:[item]},{owner:null,demoMode:true,scheduledOwner:'a'}),null)
})
test('Word/PDF/TXT混合只核实际锚点、页码、原文和来源，不确认错误分析',()=>{
 const docs=[item,{name:'合成.pdf',source:'project',pdf:{pages:[{page:1,status:'text',text:'PDF证据'}]}},{name:'合成.txt',source:'attachment',text:'TXT证据'}]
 const valid={answer:'根据材料整理',evidence:[{documentIndex:1,anchor:'T1R1C1P1',page:null,quote:'表格事实'},{documentIndex:2,anchor:null,page:1,quote:'PDF证据'},{documentIndex:3,anchor:null,page:null,quote:'TXT证据'}]}
 assert.equal(verifiedDocxMixedAnswer(JSON.stringify(valid),docs).valid,true)
 for(const mutate of [x=>x.evidence[0].anchor='P1',x=>x.evidence[0].page=1,x=>x.evidence[1].page=2,x=>x.evidence[2].documentIndex=1,x=>x.answer='第 99 页',x=>x.evidence[0].quote='虚构']){const copy=structuredClone(valid);mutate(copy);assert.equal(verifiedDocxMixedAnswer(JSON.stringify(copy),docs).valid,false)}
})

test('独立合成Office包的声明、关系、ZIP完整性与XML边界保守拒绝',async()=>{
 const {createRequire}=await import('node:module')
 const require=createRequire(import.meta.url)
 // Existing docx generator's locked dependency is used for trusted test
 // fixtures only. The product reader never inflates through it.
 const {zipSync,strToU8}=createRequire(require.resolve('docx'))('fflate')
 const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main'
 const R='http://schemas.openxmlformats.org/package/2006/relationships'
 const CT='http://schemas.openxmlformats.org/package/2006/content-types'
 const types='<Types xmlns="'+CT+'"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
 const rel='<Relationships xmlns="'+R+'"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
 const body='<w:p><w:r><w:t>测试正文</w:t></w:r></w:p>'
 const xml=s=>'<w:document xmlns:w="'+W+'"><w:body>'+s+'</w:body></w:document>'
 const mk=(document=xml(body),options={})=>zipSync(Object.fromEntries(Object.entries({'[Content_Types].xml':types,'_rels/.rels':rel,'word/document.xml':document,...options}).map(([name,text])=>[name,strToU8(text)])),{level:0})
 const valid=mk();assert.deepEqual((await readDocx(valid)).blocks,[{anchor:'P1',text:'测试正文'}])
 await assert.rejects(()=>readDocx(mk('<!DOCTYPE document>'+xml(body))),/unsupported XML/)
 await assert.rejects(()=>readDocx(mk(xml(body.replace('测试正文','&nbsp;')))),/invalid XML/)
 await assert.rejects(()=>readDocx(mk(xml(body).replace(W,'urn:unknown'))),/Word root/)
 await assert.rejects(()=>readDocx(mk(xml(body),{'_rels/.rels':rel.replace('Target="word/document.xml"','Target="https://example.invalid/doc.xml" TargetMode="External"')})),/unsupported main/)
 await assert.rejects(()=>readDocx(mk(xml(body),{'word/_rels/document.xml.rels':'<Relationships xmlns="'+R+'"><Relationship Id="synthetic" Type="urn:test" Target="https://example.invalid/resource" TargetMode="External"/></Relationships>'})),/external relationship/)
 await assert.rejects(()=>readDocx(mk(xml(body),{'[Content_Types].xml':types.replace('wordprocessingml.document.main+xml','wordprocessingml.document.macroEnabled.main+xml')})),/active content/)
 await assert.rejects(()=>readDocx(mk(xml(body),{'word/styles.xml':'<w:styles xmlns:w="'+W+'"><w:style><w:rPr><w:vanish/></w:rPr></w:style></w:styles>'})),/hidden styles/)
 const corrupted=Uint8Array.from(valid);const needle=strToU8('测试正文');const at=corrupted.findIndex((b,i)=>b===needle[0]&&needle.every((x,j)=>corrupted[i+j]===x));assert.ok(at>0);corrupted[at]^=1
 await assert.rejects(()=>readDocx(corrupted),/CRC or length/)
})

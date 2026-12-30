// Validate literal anchors and text provided by the current authorized turn.
// This is not a signature of the original file bytes or proof of interpretation.
const plain=value=>typeof value==='string'&&Boolean(value.trim())&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value)
const exact=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k))
const anchorPattern=/^(?:P[1-9]\d{0,4}|T[1-9]\d{0,4}R[1-9]\d{0,4}C[1-9]\d{0,4}P[1-9]\d{0,4})$/
export function validateDocxMaterial(item,remaining){
  const d=item?.docx,partial=d?.truncated===true
  if(!/\.docx$/i.test(item?.name??'')||/[\\/]/u.test(item.name)||item.text!==undefined||item.pdf!==undefined||item.error!==undefined
    ||!exact(d,['coverage','blocks',...(partial?['truncated','reason','unreadFrom']:[])])||d.coverage!=='body_text_only'||!Array.isArray(d.blocks)||!d.blocks.length||d.blocks.length>500)return null
  let chars=0
  const seen=new Set(),blocks=[]
  for(const b of d.blocks){
    if(!exact(b,['anchor','text'])||typeof b.anchor!=='string'||!anchorPattern.test(b.anchor)||seen.has(b.anchor)||!plain(b.text))return null
    seen.add(b.anchor);chars+=b.text.length;if(chars>Math.min(12000,remaining))return null
    blocks.push({anchor:b.anchor,text:b.text})
  }
  if(partial&&(!['chars','blocks'].includes(d.reason)||typeof d.unreadFrom!=='string'||!anchorPattern.test(d.unreadFrom)||seen.has(d.unreadFrom)||(d.reason==='blocks'&&blocks.length!==500)))return null
  return {chars,docx:{coverage:'body_text_only',blocks,...(partial?{truncated:true,reason:d.reason,unreadFrom:d.unreadFrom}:{})}}
}
const label=doc=>`「${doc.name}」(${doc.source==='project'?'项目资料':'附件'})`
const anchorLabel=a=>{const p=/^P(\d+)$/.exec(a);if(p)return `正文段落 ${p[1]}`;const t=/^T(\d+)R(\d+)C(\d+)P(\d+)$/.exec(a);return t?`表格 ${t[1]} 行 ${t[2]} 列 ${t[3]} 段落 ${t[4]}`:''}
export function docxCoverageNotes(documents){
  return documents.filter(d=>d.docx).map(doc=>`${label(doc)}：取得支持范围内的正文段落、简单表格单元格文字；未还原物理页、版式、页眉页脚、批注、图像或其他部分，不代表完整文件。${doc.docx.truncated?`受读取上限限制，从${anchorLabel(doc.docx.unreadFrom)}起未完成读取。`:''}`)
}
export function docxMixedInput(documents){
  return documents.map((d,i)=>({documentIndex:i+1,name:d.name,source:d.source,...(d.docx?{docx:d.docx}:d.pdf?{pdf:d.pdf}:{text:d.text})}))
}
export function verifiedDocxMixedAnswer(raw,documents){
  if(typeof raw!=='string'||raw.length>30000)return {valid:false,quotes:[]}
  let v;try{v=JSON.parse(raw.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i,'$1'))}catch{return {valid:false,quotes:[]}}
  if(!exact(v,['answer','evidence'])||!plain(v.answer)||v.answer.length>6000||!Array.isArray(v.evidence)||v.evidence.length<1||v.evidence.length>12)return {valid:false,quotes:[]}
  const quotes=[],seen=new Set()
  // Render references only from the verified object, not arbitrary free-form labels.
  let valid=!/(?:第\s*[0-9一二三四五六七八九十百]+\s*页|\b(?:page|p\.)\s*\d+|\bT\d+R\d+C\d+P\d+\b|\bP\d+\b)/iu.test(v.answer)
  for(const e of v.evidence){
    if(!exact(e,['documentIndex','anchor','page','quote'])||!Number.isSafeInteger(e.documentIndex)||e.documentIndex<1||e.documentIndex>documents.length||!plain(e.quote)||e.quote.length>400){valid=false;continue}
    const d=documents[e.documentIndex-1];let text,where=''
    if(d.docx&&e.page===null){const b=d.docx.blocks.find(b=>b.anchor===e.anchor);text=b?.text;where=b?', '+anchorLabel(b.anchor):''}
    else if(d.pdf&&e.anchor===null){const p=d.pdf.pages.find(p=>p.page===e.page&&p.status==='text');text=p?.text;where=p?`，物理第 ${p.page} 页`:''}
    else if(!d.docx&&!d.pdf&&e.anchor===null&&e.page===null)text=d.text
    if(typeof text!=='string'||!text.includes(e.quote)){valid=false;continue}
    const id=JSON.stringify([e.documentIndex,e.anchor,e.page,e.quote])
    if(!seen.has(id)){seen.add(id);quotes.push(`${label(d)}${where}：${e.quote}`)}
  }
  return {valid:valid&&quotes.length>0,answer:v.answer,quotes}
}

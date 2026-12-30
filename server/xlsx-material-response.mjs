// Literal evidence in this turn's client-extracted workbook. This does not
// independently attest original file bytes, rendered formatting or model conclusions.
const plain=value=>typeof value==='string'&&Boolean(value.length)&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value)
const exact=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k))
const bounded=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max
const formulaPolicy='stored_cache_may_be_stale_no_recalculation'
const addressOrder=a=>{
  const m=typeof a==='string'&&/^([A-Z]{1,2})([1-9]\d{0,2})$/.exec(a)
  if(!m)return null
  let col=0;for(const letter of m[1])col=col*26+letter.charCodeAt(0)-64
  const row=Number(m[2]);return row<=200&&col<=40?row*40+col:null
}
function normalizeCell(c){
  const hasCache=c?.formulaCache!==undefined
  if(c?.kind==='unknown'){
    return exact(c,['address','kind','formulaCache'])&&c.formulaCache==='missing'?{address:c.address,kind:'unknown',formulaCache:'missing'}:null
  }
  if(!exact(c,['address','kind','value',...(hasCache?['formulaCache']:[])])||hasCache&&c.formulaCache!=='stored'||!plain(c.value)||c.value.length>12000)return null
  const {kind,value}=c
  if(kind==='number'&&(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)||!Number.isFinite(Number(value))))return null
  if(kind==='boolean'&&!['0','1'].includes(value))return null
  if(kind==='error'&&(!value.startsWith('#')||value.length>32))return null
  if(!['text','number','boolean','error'].includes(kind))return null
  return {address:c.address,kind,value,...(hasCache?{formulaCache:'stored'}:{})}
}
export function validateXlsxMaterial(item,remaining){
  const x=item?.xlsx,partial=x?.truncated===true
  if(!/\.xlsx$/i.test(item?.name??'')||/[\\/]/u.test(item.name)||item.text!==undefined||item.pdf!==undefined||item.docx!==undefined||item.error!==undefined
    ||!exact(x,['coverage','formulaPolicy','excludedHiddenSheets','sheets',...(partial?['truncated','reason','unreadFrom']:[])])||x.coverage!=='visible_cells_only'||x.formulaPolicy!==formulaPolicy||!bounded(x.excludedHiddenSheets,0,127)
    ||!Array.isArray(x.sheets)||x.sheets.length<1||x.sheets.length>5||x.sheets.length+x.excludedHiddenSheets>128)return null
  let chars=0,totalCells=0
  const names=new Set(),sheets=[]
  for(const s of x.sheets){
    if(!exact(s,['name','cells','excludedHidden'])||!plain(s.name)||s.name.length>31||/[\[\]:/\\?*\x00-\x1f]/u.test(s.name)||names.has(s.name.toLowerCase())||!Array.isArray(s.cells)
      ||!exact(s.excludedHidden,['rows','columnRanges','cells'])||!bounded(s.excludedHidden.rows,0,1048576)||!bounded(s.excludedHidden.columnRanges,0,16384)||!bounded(s.excludedHidden.cells,0,20000))return null
    names.add(s.name.toLowerCase());const cells=[];let last=0
    for(const c of s.cells){
      const order=addressOrder(c?.address)
      if(!order||order<=last||++totalCells>500)return null
      last=order;const cell=normalizeCell(c)
      if(!cell)return null
      chars+=cell.value?.length??0;if(chars>Math.min(remaining,12000))return null
      cells.push(cell)
    }
    sheets.push({name:s.name,cells,excludedHidden:{...s.excludedHidden}})
  }
  if(!totalCells)return null
  if(partial){
    const u=x.unreadFrom
    if(!['chars','cells'].includes(x.reason)||!exact(u,['sheet','cell'])||typeof u.sheet!=='string'||typeof u.cell!=='string'||!/^([A-Z]{1,3})([1-9]\d{0,6})$/.test(u.cell))return null
    const idx=sheets.findIndex(s=>s.name===u.sheet);
    if(idx<0||sheets[idx].cells.some(c=>c.address===u.cell)||sheets.slice(idx+1).some(s=>s.cells.length))return null
    const order=addressOrder(u.cell);if(order&&sheets[idx].cells.some(c=>addressOrder(c.address)>=order))return null
  }
  return {chars,xlsx:{coverage:'visible_cells_only',formulaPolicy,excludedHiddenSheets:x.excludedHiddenSheets,sheets,...(partial?{truncated:true,reason:x.reason,unreadFrom:{...x.unreadFrom}}:{})}}
}
const label=doc=>`「${doc.name}」(${doc.source==='project'?'项目资料':'附件'})`
const wordAnchor=a=>{const p=/^P(\d+)$/.exec(a);if(p)return `正文段落 ${p[1]}`;const t=/^T(\d+)R(\d+)C(\d+)P(\d+)$/.exec(a);return t?`表格 ${t[1]} 行 ${t[2]} 列 ${t[3]} 段落 ${t[4]}`:''}
const cellLabel=(sheet,cell)=>`工作表「${sheet.name}」 ${cell.address}`
export function xlsxCoverageNotes(documents){
  return documents.filter(doc=>doc.xlsx).flatMap(doc=>{
    const {sheets,excludedHiddenSheets}=doc.xlsx
    const notes=[`${label(doc)}：取得 ${sheets.length} 个可见工作表中按行列显隐标记取得的受支持单元格原值，不还原版式、样式遮盖、图表、日期/货币显示或完整工作簿。公式只读已保存缓存（可能过时），不执行、不重算。${excludedHiddenSheets?`已排除 ${excludedHiddenSheets} 个隐藏工作表。`:''}`]
    if(doc.xlsx.truncated)notes.push(`受读取上限限制，从工作表「${doc.xlsx.unreadFrom.sheet}」 ${doc.xlsx.unreadFrom.cell} 起未完成读取。`)
    for(const s of sheets){
      const h=s.excludedHidden
      if(h.rows||h.columnRanges||h.cells)notes.push(`工作表「${s.name}」排除隐藏行 ${h.rows}、隐藏列范围 ${h.columnRanges}、对应实际单元格 ${h.cells}。`)
      const unknown=s.cells.filter(c=>c.formulaCache==='missing')
      if(unknown.length)notes.push(`工作表「${s.name}」有 ${unknown.length} 个公式未保存缓存：${unknown.slice(0,10).map(c=>c.address).join('、')}${unknown.length>10?'等':''}，结果未知。`)
    }
    return notes
  })
}
export function xlsxMixedInput(documents){
  return documents.map((d,i)=>({documentIndex:i+1,name:d.name,source:d.source,...(d.xlsx?{xlsx:d.xlsx}:d.docx?{docx:d.docx}:d.pdf?{pdf:d.pdf}:{text:d.text})}))
}
export function hasReadableValues(documents){
  return documents.some(d=>d.xlsx?d.xlsx.sheets.some(s=>s.cells.some(c=>c.kind!=='unknown'&&typeof c.value==='string')):true)
}
export function verifiedXlsxMixedAnswer(raw,documents){
  if(typeof raw!=='string'||raw.length>30000)return {valid:false,quotes:[]}
  let v;try{v=JSON.parse(raw.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i,'$1'))}catch{return {valid:false,quotes:[]}}
  if(!exact(v,['answer','evidence'])||!plain(v.answer)||!v.answer.trim()||v.answer.length>6000||!Array.isArray(v.evidence)||v.evidence.length<1||v.evidence.length>12)return {valid:false,quotes:[]}
  let valid=!/(?:第\s*[0-9一二三四五六七八九十百]+\s*页|\b(?:page|p\.)\s*\d+|\bT\d+R\d+C\d+P\d+\b|\b[A-Z]{1,3}[1-9]\d{0,6}\b)/iu.test(v.answer)
  const quotes=[],seen=new Set()
  for(const e of v.evidence){
    if(!exact(e,['documentIndex','sheet','cell','anchor','page','quote'])||!bounded(e.documentIndex,1,documents.length)||!plain(e.quote)||!e.quote.trim()||e.quote.length>400){valid=false;continue}
    const d=documents[e.documentIndex-1];let text,where='',exactValue=false
    if(d.xlsx&&e.anchor===null&&e.page===null){
      const s=d.xlsx.sheets.find(s=>s.name===e.sheet)
      const c=s?.cells.find(c=>c.address===e.cell)
      if(c&&c.kind!=='unknown'){
        text=c.value;exactValue=c.kind!=='text'
        where=`，${cellLabel(s,c)}${c.formulaCache==='stored'?'（已存公式缓存，可能过时）':''}${c.kind==='boolean'?'（布尔原值）':c.kind==='error'?'（错误值）':''}`
      }
    }else if(e.sheet===null&&e.cell===null){
      if(d.docx&&e.page===null){const b=d.docx.blocks.find(b=>b.anchor===e.anchor);text=b?.text;where=b?'，'+wordAnchor(b.anchor):''}
      else if(d.pdf&&e.anchor===null){const p=d.pdf.pages.find(p=>p.page===e.page&&p.status==='text');text=p?.text;where=p?`，物理第 ${p.page} 页`:''}
      else if(!d.xlsx&&!d.docx&&!d.pdf&&e.anchor===null&&e.page===null)text=d.text
    }
    if(typeof text!=='string'||(exactValue?text!==e.quote:!text.includes(e.quote))){valid=false;continue}
    const id=JSON.stringify([e.documentIndex,e.sheet,e.cell,e.anchor,e.page,e.quote])
    if(!seen.has(id)){seen.add(id);quotes.push(`${label(d)}${where}：${e.quote}`)}
  }
  return {valid:valid&&quotes.length>0,answer:v.answer,quotes}
}

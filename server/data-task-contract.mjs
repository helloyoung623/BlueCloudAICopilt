// Host-only material snapshot and artifact boundary. Never pass snapshots,
// rendered documents, raw cell values, file bytes or user names to the model.
// The caller supplies ONLY the current validated, user-selected material bundle
// from validateMaterials (not paths, file IDs from another account or URLs).
import {createHash} from 'node:crypto'
import {parseCsv} from './csv-analysis.mjs'
import {validateXlsxMaterial} from './xlsx-material-response.mjs'

export const DATA_TASK_INPUT_LIMITS=Object.freeze({files:10,chars:24000,perFileChars:12000,serializedBytes:128*1024,metadataBytes:16*1024,csvRows:2000,columns:40,csvCells:6000})
export const DATA_TASK_RESULT_LIMITS=Object.freeze({serializedBytes:64*1024,tables:8,rows:500,columns:40,cells:6000,text:12000,cellChars:2000,fileBytes:1_500_000})
const failure=status=>({ok:false,status})
const object=v=>!!v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v))
const exact=(v,required,optional=[])=>object(v)&&required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k))
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const controls=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u
const clean=(v,n,{nonempty=false}={})=>typeof v==='string'&&v.length<=n&&!controls.test(v)&&(!nonempty||Boolean(v.trim()))
const byteLength=value=>Buffer.byteLength(JSON.stringify(value),'utf8')
const sha=value=>createHash('sha256').update(value).digest('hex')
const csvShape=({headers,rows})=>headers.length<=DATA_TASK_INPUT_LIMITS.columns&&rows.length<=DATA_TASK_INPUT_LIMITS.csvRows&&
  headers.length*(rows.length+1)<=DATA_TASK_INPUT_LIMITS.csvCells
// CSV's parser explicitly treats its first record as column headers. Permit
// only short field-like labels, never arbitrary row values or path-like/secret
// labels. Labels remain untrusted data; the model receives a separate prompt
// to treat them as such. Omitted labels still map to stable c1,c2... IDs.
// XLSX has no verified header contract, so expose coordinates/types only.
const SECRET_HEADER=/(?:password|passwd|credential|api.?key|secret|token|private.?key|authorization|密钥|密码|令牌|私钥|验证码|凭证|秘密|口令|授权码)/iu
export function safeDataColumnLabel(value) {
  if(!clean(value,40,{nonempty:true})||SECRET_HEADER.test(value)||/\d{7,}|[A-Za-z0-9_-]{24,}/u.test(value)||
    !/^[\p{L}\p{N} _%％()（）·.-]+$/u.test(value))return undefined
  return value
}
function inferColumnType(values) {
  const types=new Set()
  for(const v of values){
    if(v==='')continue
    if(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(v))types.add('decimal-like')
    else if(/^(?:true|false)$/i.test(v))types.add('boolean-like')
    else types.add('text')
  }
  return !types.size?'empty':types.size===1?[...types][0]:'mixed'
}
function boundedSchema(metadata){
  if(byteLength(metadata)<=DATA_TASK_INPUT_LIMITS.metadataBytes)return metadata
  // Preserve ordinal/cell-count semantics first. Drop optional labels before
  // optional coordinate lists if a large bundle would exceed the preview cap.
  for(const doc of metadata)if(doc.columns)for(const c of doc.columns)if(c.label!==undefined){delete c.label;c.labelOmitted=true}
  if(byteLength(metadata)<=DATA_TASK_INPUT_LIMITS.metadataBytes)return metadata
  const lists=metadata.flatMap(doc=>[doc,...(doc.sheets??[])]).filter(item=>item.columns)
    .sort((a,b)=>b.columns.length-a.columns.length)
  for(const item of lists){
    delete item.columns;item.columnsOmitted=true
    if(byteLength(metadata)<=DATA_TASK_INPUT_LIMITS.metadataBytes)break
  }
  return metadata
}
const xlsxAddress=address=>{
  const m=/^([A-Z]{1,2})([1-9]\d{0,2})$/.exec(address)
  let column=0
  for(const letter of m[1])column=column*26+letter.charCodeAt(0)-64
  return {row:Number(m[2]),column}
}
function workbookSnapshot(doc,id,remaining){
  const parsed=validateXlsxMaterial(doc,remaining)
  if(!parsed)return null
  const xlsx=parsed.xlsx
  const limitations=['xlsx_visible_values_only','xlsx_formula_caches_not_recalculated']
  if(xlsx.truncated)limitations.push('xlsx_truncated')
  if(xlsx.excludedHiddenSheets||xlsx.sheets.some(s=>s.excludedHidden.rows||s.excludedHidden.columnRanges||s.excludedHidden.cells))limitations.push('xlsx_hidden_excluded')
  if(xlsx.sheets.some(s=>s.cells.some(c=>c.kind==='unknown'||c.kind==='error')))limitations.push('xlsx_unknown_or_error_cells')
  const sheets=xlsx.sheets.map((s,i)=>({id:'s'+(i+1),name:s.name,excludedHidden:{...s.excludedHidden},
    cells:s.cells.map(c=>({...c,...xlsxAddress(c.address)}))}))
  const snapshot={id,kind:'xlsx',sheets,coverage:xlsx.coverage,formulaPolicy:xlsx.formulaPolicy,excludedHiddenSheets:xlsx.excludedHiddenSheets,
    ...(xlsx.truncated?{truncated:true,reason:xlsx.reason,unreadFrom:{...xlsx.unreadFrom}}:{})}
  // IDs and counts only. Worksheet names and cell values stay in sandbox input.
  const metadata={id,kind:'xlsx',sheets:sheets.map(s=>({id:s.id,cellCount:s.cells.length,
    rowCount:s.cells.reduce((n,c)=>Math.max(n,c.row),0),columnCount:s.cells.reduce((n,c)=>Math.max(n,c.column),0),
    numericCells:s.cells.filter(c=>c.kind==='number').length,unknownCells:s.cells.filter(c=>c.kind==='unknown'||c.kind==='error').length,
    columns:[...new Set(s.cells.map(c=>c.column))].sort((a,b)=>a-b).map(column=>({id:'c'+column,column,kinds:[...new Set(s.cells.filter(c=>c.column===column).map(c=>c.kind))]}))})),
    limitations}
  return {snapshot,metadata,chars:parsed.chars,limitations}
}
function textSnapshot(doc,id,remaining){
  const match=typeof doc.name==='string'&&/\.(csv|txt|md)$/i.exec(doc.name)
  if(!match||!clean(doc.text,Math.min(remaining,DATA_TASK_INPUT_LIMITS.perFileChars),{nonempty:true}))return null
  const format=match[1].toLowerCase()
  if(format==='csv'){
    // Preserve literal CSV cells as strings; no formula evaluation or
    // silent coercion/rounding, and reject irregular rows rather than trim.
    let parsed
    try{parsed=parseCsv(doc.text)}catch{return null}
    if(!csvShape(parsed)||!parsed.headers.every(h=>clean(h,DATA_TASK_INPUT_LIMITS.perFileChars,{nonempty:true}))||
      !parsed.rows.every(r=>r.every(v=>clean(v,DATA_TASK_INPUT_LIMITS.perFileChars))))return null
    const snapshot={id,kind:'csv',headers:parsed.headers,rows:parsed.rows}
    const columns=parsed.headers.map((header,i)=>{const label=safeDataColumnLabel(header);return {id:'c'+(i+1),index:i+1,...(label===undefined?{labelOmitted:true}:{label}),type:inferColumnType(parsed.rows.map(row=>row[i]))}})
    return {snapshot,metadata:{id,kind:'csv',rowCount:parsed.rows.length,columnCount:parsed.headers.length,columns},chars:doc.text.length,limitations:[]}
  }
  return {snapshot:{id,kind:'text',format,text:doc.text},
    metadata:{id,kind:'text',format,lineCount:doc.text.split(/\r\n|\r|\n/).length,chars:doc.text.length,bytes:Buffer.byteLength(doc.text)},
    chars:doc.text.length,limitations:[]}
}

/** The caller MUST have already owner-checked this request's material bundle. */
export function prepareDataTaskInputs(bundle){
  if(bundle==null)return {ok:true,snapshots:[],metadata:[],limitations:[],unavailableCount:0}
  if(!exact(bundle,['documents','skipped'])||!Array.isArray(bundle.documents)||!Array.isArray(bundle.skipped)||
    bundle.documents.length+bundle.skipped.length>DATA_TASK_INPUT_LIMITS.files)return failure('invalid_input')
  let remaining=DATA_TASK_INPUT_LIMITS.chars,unavailableCount=bundle.skipped.length
  const snapshots=[],metadata=[],limitations=[]
  for(const [i,doc] of bundle.documents.entries()){
    if(!object(doc)||!['attachment','project'].includes(doc.source)||typeof doc.name!=='string'||doc.name.length>160)return failure('invalid_input')
    const id='d'+(i+1)
    const entry=doc.xlsx?workbookSnapshot(doc,id,remaining):textSnapshot(doc,id,remaining)
    if(!entry){unavailableCount++;continue}
    remaining-=entry.chars
    snapshots.push(entry.snapshot);metadata.push(entry.metadata);limitations.push(...entry.limitations)
  }
  if(unavailableCount)limitations.push('unavailable_or_unsupported_inputs')
  return {ok:true,snapshots,metadata:boundedSchema(metadata),limitations:[...new Set(limitations)],unavailableCount}
}

/** IDs are capabilities for this invocation only; no lookup by path/name.
 * Empty selection is permitted only for pure computation; the caller must
 * enforce that a requested material task cannot silently ignore its inputs.
 */
export function selectDataTaskInputs(prepared,refs){
  if(!prepared?.ok||!Array.isArray(refs)||refs.length>DATA_TASK_INPUT_LIMITS.files||
    refs.some(id=>typeof id!=='string'||!/^d(?:[1-9]|10)$/.test(id))||new Set(refs).size!==refs.length)return failure('invalid_input')
  const map=new Map(prepared.snapshots.map(d=>[d.id,d]))
  if(refs.some(id=>!map.has(id)))return failure('invalid_input')
  // Model-generated order is allowed, but selection cannot create a snapshot.
  const inputs=structuredClone(refs.map(id=>map.get(id)))
  if(byteLength(inputs)>DATA_TASK_INPUT_LIMITS.serializedBytes)return failure('resource_limit')
  return {ok:true,inputs}
}

const htmlEscape=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
// Existing rich-text normalization honors this literal marker. Without it,
// an escaped text node such as [label](https://...) could be reinterpreted as
// Markdown during display and create an unintended link.
const htmlLiteral=v=>'<span data-acrt-literal="">'+htmlEscape(v).replace(/\r\n|\r|\n/g,'<br>')+'</span>'
// Output is data, not Markdown markup. Escape links, image tags, raw HTML,
// pipes, backticks and newlines. No CSV/XLSX serialization is offered: there
// is no existing authorized storage/schema for those types, so formulas never
// become active spreadsheet cells. MD renders user strings as inert text.
function mdEscape(v){
  return String(v).replace(/\\/g,'\\\\').replace(/\r\n|\r|\n/g,'\\n').replace(/\t/g,'\\t')
    .replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]))
    .replace(/([\x60*_{}\[\]()!#|~+])/g,'\\$1')
}
const scalar=v=>v===null||typeof v==='boolean'||typeof v==='number'&&Number.isFinite(v)&&(!Number.isInteger(v)||Number.isSafeInteger(v))||clean(v,DATA_TASK_RESULT_LIMITS.cellChars)
const display=v=>v===null?'（空值）':typeof v==='boolean'?String(v):String(v)
const rowLine=row=>'| '+row.map(v=>mdEscape(display(v))).join(' | ')+' |'
function validateResult(result){
  if(!exact(result,[],['tables','text']))return false
  if(Object.hasOwn(result,'text')&&!clean(result.text,DATA_TASK_RESULT_LIMITS.text,{nonempty:true}))return false
  const tables=Object.hasOwn(result,'tables')?result.tables:[]
  if(!Array.isArray(tables)||tables.length>DATA_TASK_RESULT_LIMITS.tables||(!tables.length&&!result.text))return false
  let cells=0
  for(const t of tables){
    if(!exact(t,['headers','rows'],['title'])||Object.hasOwn(t,'title')&&!clean(t.title,160,{nonempty:true})||
      !Array.isArray(t.headers)||!t.headers.length||t.headers.length>DATA_TASK_RESULT_LIMITS.columns||
      !t.headers.every(h=>clean(h,160,{nonempty:true}))||new Set(t.headers).size!==t.headers.length||
      !Array.isArray(t.rows)||!t.rows.length||t.rows.length>DATA_TASK_RESULT_LIMITS.rows||
      t.rows.some(row=>!Array.isArray(row)||row.length!==t.headers.length||!row.every(scalar)))return false
    cells+=(t.rows.length+1)*t.headers.length
    if(cells>DATA_TASK_RESULT_LIMITS.cells)return false
  }
  try{return byteLength(result)<=DATA_TASK_RESULT_LIMITS.serializedBytes}catch{return false}
}
/** Host-only rendering. Never send html, markdown, base64 or original result
 * back to a model. Only the safe metadata (counts) may enter its context.
 */
export function renderDataTaskResult(result,{signal}={}){
  if(signal?.aborted)return failure('cancelled')
  if(!validateResult(result))return failure('invalid_result')
  const md=[],html=[]
  if(result.text){
    // Inline paragraph with escaped content, never allows a raw block-level
    // or HTML directive. Direct chat HTML retains line breaks.
    md.push(mdEscape(result.text))
    html.push('<p>'+htmlLiteral(result.text)+'</p>')
  }
  const tables=result.tables??[]
  tables.forEach((t,i)=>{
    const title=t.title??('数据表 '+(i+1))
    md.push('## '+mdEscape(title),'',rowLine(t.headers),rowLine(t.headers.map(()=>'---')),...t.rows.map(rowLine),'')
    html.push('<h3>'+htmlLiteral(title)+'</h3><table><thead><tr>'+t.headers.map(h=>'<th>'+htmlLiteral(h)+'</th>').join('')+
      '</tr></thead><tbody>'+t.rows.map(row=>'<tr>'+row.map(v=>'<td>'+htmlLiteral(display(v))+'</td>').join('')+'</tr>').join('')+'</tbody></table>')
  })
  const markdown=md.join('\n')+'\n'
  const bytes=Buffer.byteLength(markdown,'utf8')
  if(bytes>DATA_TASK_RESULT_LIMITS.fileBytes)return failure('resource_limit')
  return {ok:true,markdown,html:html.join(''),metadata:{tableCount:tables.length,rowCounts:tables.map(t=>t.rows.length),columnCounts:tables.map(t=>t.headers.length),hasText:Boolean(result.text),bytes}}
}

// Stable UUID for one authenticated owner/session/logical operation/artifact
// slot, even if a transport retry allocates a new run ID. The existing store
// refuses changed bytes or changed immutable run metadata for the same ID;
// the caller must not claim save success after that conflict.
export function dataTaskArtifactId({owner,conversationId,operationId}){
  const scope=JSON.stringify(['data-task-md-v1',owner.toLowerCase(),conversationId,operationId.toLowerCase()])
  const h=sha(scope)
  return h.slice(0,8)+'-'+h.slice(8,12)+'-8'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32)
}
export function renderDataTaskArtifact({result,owner=null,demo=false,conversationId=null,runId,operationId=null,signal}={}){
  if(signal?.aborted)return failure('cancelled')
  // Initial cloud-only delivery requires a positively scoped saved operation.
  // Demo, anonymous and unsaved tasks may show direct results but no file.
  if(demo!==false||typeof owner!=='string'||!UUID.test(owner)||typeof operationId!=='string'||!UUID.test(operationId)||
    !Number.isSafeInteger(runId)||runId<0||!Number.isSafeInteger(conversationId)||conversationId<=0)return failure('invalid_input')
  const rendered=renderDataTaskResult(result,{signal})
  if(!rendered.ok)return rendered
  const bytes=Buffer.from(rendered.markdown,'utf8')
  if(signal?.aborted)return failure('cancelled')
  return {ok:true,file:{id:dataTaskArtifactId({owner,demo,conversationId,runId,operationId}),name:'数据分析结果.md',format:'md',mime:'text/markdown',
    size:bytes.length,base64:bytes.toString('base64'),sha256:sha(bytes)},metadata:rendered.metadata}
}

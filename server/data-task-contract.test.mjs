import {issueDataTaskFileReceipt} from './data-task-file-receipt.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {Readable} from 'node:stream'
import {validateMaterials} from './chat-materials.mjs'
import {prepareDataTaskInputs,selectDataTaskInputs,renderDataTaskResult,renderDataTaskArtifact,DATA_TASK_INPUT_LIMITS} from './data-task-contract.mjs'
import {markdownToHtml} from '../src/app/components/markdown-to-html.mjs'
import {createCloudGeneratedReportsHandler,validatedReport} from './cloud-generated-reports.mjs'
import {issueModelToken} from './model-access.mjs'

const A='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', B='bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb'
const OP='cccccccc-cccc-4ccc-cccc-cccccccccccc'
const scope={owner:A,demoMode:false}
const file=(name,text,source='attachment')=>({source,name,text})
const book={name:'客户私有表.xlsx',source:'project',xlsx:{
  coverage:'visible_cells_only',formulaPolicy:'stored_cache_may_be_stale_no_recalculation',excludedHiddenSheets:1,
  sheets:[{name:'客户名单',excludedHidden:{rows:1,columnRanges:0,cells:2},cells:[
    {address:'A1',kind:'text',value:'秘密数据列名'},
    {address:'B2',kind:'number',value:'0.123456789123456789',formulaCache:'stored'},
    {address:'C2',kind:'unknown',formulaCache:'missing'},
    {address:'D200',kind:'boolean',value:'1'},
  ]}],
}}
const parse=(entries,owner=A)=>validateMaterials({owner,demo:false,entries},scope)
const dataScope={owner:A,conversationId:12,runId:34,operationId:OP,demo:false}
const table={tables:[{title:'数据统计',headers:['地区','合计','补充'],rows:[['华东','0.30',true],['华北',-2,null]]}]}

test('current owner validation and request-selected material IDs; no raw values/name in public metadata',()=>{
  assert.equal(parse([book],B),null)
  assert.equal(validateMaterials({owner:A,demo:false,entries:[book]},{...scope,scheduledOwner:A}),null)
  const validated=parse([file('私人销售.csv','客户,金额\n客户甲,0.30\n客户乙,1.00'),book,file('密钥备注.md','仅演示虚构秘密文本'),{name:'坏.pdf',source:'attachment',error:'unsupported'}])
  assert.ok(validated)
  const prepared=prepareDataTaskInputs(validated)
  assert.equal(prepared.ok,true)
  assert.deepEqual(prepared.metadata.map(m=>m.id),['d1','d2','d3'])
  assert.doesNotMatch(JSON.stringify(prepared.metadata),/私人|秘密|客户甲|0\.30|客户名单|客户,金额|密钥/)
  assert.deepEqual(prepared.metadata[0].columns,[{id:'c1',index:1,label:'客户',type:'text'},{id:'c2',index:2,label:'金额',type:'decimal-like'}])
  assert.deepEqual(prepared.metadata[1].sheets[0].columns.map(c=>c.id),['c1','c2','c3','c4'])
  assert.ok(prepared.limitations.includes('unavailable_or_unsupported_inputs'))
  assert.equal(prepared.unavailableCount,1)
  const selected=selectDataTaskInputs(prepared,['d2','d1'])
  assert.equal(selected.ok,true)
  assert.deepEqual(selected.inputs[1],{id:'d1',kind:'csv',headers:['客户','金额'],rows:[['客户甲','0.30'],['客户乙','1.00']]})
  const x=selected.inputs[0]
  assert.deepEqual(x.sheets[0].cells[1],{address:'B2',row:2,column:2,kind:'number',value:'0.123456789123456789',formulaCache:'stored'})
  assert.deepEqual(x.sheets[0].cells[2],{address:'C2',row:2,column:3,kind:'unknown',formulaCache:'missing'})
  assert.equal(x.sheets[0].cells[3].row,200)
  assert.ok(prepared.metadata[1].limitations.includes('xlsx_hidden_excluded'))
  assert.ok(prepared.metadata[1].limitations.includes('xlsx_unknown_or_error_cells'))
  for(const ids of [['d4'],['d2','d2'],['./secret'],['/etc/passwd'],['https://example.test'],['d01']])assert.equal(selectDataTaskInputs(prepared,ids).ok,false)
  selected.inputs[1].rows[0][0]='mutation';assert.equal(selectDataTaskInputs(prepared,['d1']).inputs[0].rows[0][0],'客户甲')
  assert.deepEqual(selectDataTaskInputs(prepareDataTaskInputs(null),[]),{ok:true,inputs:[]})
})

test('strict input caps, malformed CSV and exact sparse coordinates; never truncate a selected table silently',()=>{
  const same=parse([file('broken.csv','A,B\n1'),file('dupe.csv','A,A\n1,2'),file('quoted.csv','A,B\n"a,b","line1\nline2"')])
  const p=prepareDataTaskInputs(same)
  assert.deepEqual(p.metadata.map(v=>v.id),['d3'])
  assert.equal(p.unavailableCount,2)
  assert.deepEqual(selectDataTaskInputs(p,['d3']).inputs[0].rows,[['a,b','line1\nline2']])
  const manyRows='A\n'+'1\n'.repeat(DATA_TASK_INPUT_LIMITS.csvRows+1)
  assert.equal(prepareDataTaskInputs(parse([file('many.csv',manyRows)])).unavailableCount,1)
  assert.equal(prepareDataTaskInputs({documents:Array(11).fill(file('a.txt','a')),skipped:[]}).ok,false)
  // Each workbook is within existing file/unit limits but combined JSON can
  // exceed the sandbox’s byte limit; subset remains available exactly.
  const entries=Array.from({length:10},(_,i)=>({name:'表'+i+'.xlsx',source:'attachment',xlsx:{
    ...book.xlsx,excludedHiddenSheets:0,sheets:[{name:'Sheet',excludedHidden:{rows:0,columnRanges:0,cells:0},
    cells:Array.from({length:500},(_,j)=>({address:String.fromCharCode(65+j%10)+(Math.floor(j/10)+1),kind:'number',value:'1'}))}]} }))
  const large=prepareDataTaskInputs(parse(entries))
  assert.equal(large.ok,true)
  assert.equal(selectDataTaskInputs(large,large.metadata.map(m=>m.id)).status,'resource_limit')
  assert.equal(selectDataTaskInputs(large,['d1']).inputs[0].sheets[0].cells.length,500)
})

test('bounded structured results only; no forged file/path/source, cancelled or invalid outputs yield no file',()=>{
  for(const value of [null,[],{}, {tables:null,text:'x'},{text:''},{text:'x',files:[{}]},{text:'x',source:'fake'}, {text:'x',filename:'../evil.md'},
    {tables:[{headers:['a','a'],rows:[[1,2]]}]},{tables:[{headers:['a'],rows:[[1,2]]}]},
    {tables:[{headers:['a'],rows:[[Infinity]]}]},{tables:[{headers:['a'],rows:[[2**54]]}]},{tables:[{headers:['a'],rows:[[{a:1}]]}]},
    {tables:[{headers:['a'],rows:[]}]},{text:'\x00'}, {text:'a'.repeat(12001)}]){
    assert.equal(renderDataTaskResult(value).ok,false)
    const r=renderDataTaskArtifact({...dataScope,result:value})
    assert.equal(r.ok,false);assert.equal(r.file,undefined)
  }
  for(const invalid of [{owner:null},{demo:true},{operationId:'bad'},{operationId:null},{conversationId:0},{runId:-1}]){
    assert.equal(renderDataTaskArtifact({...dataScope,...invalid,result:table}).ok,false)
  }
  const stop=AbortSignal.abort()
  assert.deepEqual(renderDataTaskArtifact({...dataScope,result:table,signal:stop}),{ok:false,status:'cancelled'})
})

test('real Markdown round-trip through actual project Markdown renderer, byte count and digest verified by existing artifact validator',()=>{
  const r=renderDataTaskResult(table)
  assert.equal(r.ok,true)
  assert.deepEqual(r.metadata.rowCounts,[2])
  assert.deepEqual(r.metadata.columnCounts,[3])
  const artifact=renderDataTaskArtifact({...dataScope,result:table})
  assert.equal(artifact.ok,true)
  const {file:f}=artifact
  assert.equal(f.name,'数据分析结果.md');assert.equal(f.format,'md')
  const bytes=Buffer.from(f.base64,'base64')
  assert.equal(bytes.length,f.size)
  assert.equal(createHash('sha256').update(bytes).digest('hex'),f.sha256)
  const html=markdownToHtml(bytes.toString('utf8'))
  assert.equal((html.match(/<tr>/g)||[]).length,3)
  assert.equal((html.match(/<th>/g)||[]).length,3)
  assert.equal((html.match(/<td>/g)||[]).length,6)
  assert.match(html,/华东<\/td><td>0\.30<\/td><td>true/)
  assert.match(html,/华北<\/td><td>-2<\/td><td>（空值）/)
  const verified=validatedReport({...f,conversationId:dataScope.conversationId,runId:dataScope.runId})
  assert.equal(verified.digest,f.sha256);assert.deepEqual(verified.bytes,bytes)
  assert.equal(renderDataTaskArtifact({...dataScope,result:table}).file.id,f.id)
  assert.equal(renderDataTaskArtifact({...dataScope,runId:35,result:table}).file.id,f.id)
  assert.notEqual(renderDataTaskArtifact({...dataScope,owner:B,result:table}).file.id,f.id)
})

test('output text and cell values cannot create HTML elements, Markdown link/images or active spreadsheet formula files',()=>{
  const hostile={text:'<script>fake</script>\n[external](https://example.test)',tables:[{headers:['值','动作'],rows:[
    ['x|y','![加载](https://example.test/a.png)'],['=HYPERLINK("https://example.test")','<img src=x onerror=alert(1)>'],['+1','@SUM(1,2)'],
  ]}]}
  const r=renderDataTaskResult(hostile)
  assert.ok(r.ok);assert.doesNotMatch(r.html,/<(?:a|img|script)[\s>]/i)
  assert.match(r.html,/<span data-acrt-literal="">.*\[external\]/s)
  const rendered=markdownToHtml(r.markdown)
  assert.doesNotMatch(rendered,/<(?:a|img|script)[\s>]/i)
  assert.equal((rendered.match(/<td>/g)||[]).length,6)
  const a=renderDataTaskArtifact({...dataScope,result:hostile})
  assert.equal(a.file.format,'md')
  assert.doesNotMatch(a.file.name,/[\\/]/)
  assert.equal(validatedReport({...a.file,format:'csv',name:'分析.csv',conversationId:12,runId:34}),null)
})

test('existing authenticated generated-report route: true PUT/GET bytes, owner isolation, failed/changed retry not fake saved',async()=>{
  const secret='data-contract-test-isolation-secret-00000',now=1700000000000
  const token=(owner,mode)=>issueModelToken({secret,now,userId:owner,scope:mode})
  const entries=new Map()
  let fail=false
  const store={
    put(owner,record){
      if(fail)throw Error('storage unavailable')
      const key=owner+'/'+record.id,old=entries.get(key)
      if(old)return old.digest===record.digest&&old.runId===record.runId&&old.conversationId===record.conversationId
      entries.set(key,record);return true
    },
    get(owner,id){return entries.get(owner+'/'+id)??null},
  }
  const handler=createCloudGeneratedReportsHandler({secret,now:()=>now,store,verifyDataFile:async()=>true})
  const artifact=renderDataTaskArtifact({...dataScope,result:table}).file
  const body={...artifact,conversationId:dataScope.conversationId,runId:dataScope.runId,dataTaskReceipt:issueDataTaskFileReceipt({file:artifact,scope:dataScope,question:'合成计算',secret,now})}
  async function call(method,credential,body){
    const req=Readable.from(body?[JSON.stringify(body)]:[]);req.method=method;req.url='/api/generated-reports?id='+artifact.id
    req.headers=credential?{authorization:'Bearer '+credential}:{}
    let status,bytes
    await handler(req,{writeHead(code){status=code},end(value){bytes=value}})
    return {status,bytes}
  }
  assert.equal((await call('PUT',token(A,'demo'),body)).status,401)
  fail=true;assert.equal((await call('PUT',token(A),body)).status,503);assert.equal(entries.size,0)
  fail=false;assert.equal((await call('PUT',token(A),body)).status,200)
  assert.equal((await call('PUT',token(A),body)).status,200);assert.equal(entries.size,1)
  assert.equal((await call('PUT',token(A),{...body,runId:35})).status,409)
  const changed=renderDataTaskArtifact({...dataScope,result:{text:'Changed'}}).file
  assert.equal(changed.id,artifact.id)
  assert.equal((await call('PUT',token(A),{...body,...changed})).status,409)
  assert.equal((await call('GET',token(B))).status,404)
  const download=await call('GET',token(A))
  assert.equal(download.status,200);assert.deepEqual(download.bytes,Buffer.from(artifact.base64,'base64'))
  assert.equal(entries.size,1)
})

test('CSV stable field labels are narrowly allowed; secrets, paths, opaque tokens and unverified xlsx first-row text stay only in snapshots',()=>{
  const p=prepareDataTaskInputs(parse([file('data.csv','地区,收入（元）,api_key,https://host.example/secret,123456789,很长的字段名'.replace('很长的字段名','字段'.repeat(30))+'\n华东,12.5,secret-value,x,y,z'),book]))
  assert.ok(p.ok)
  const columns=p.metadata[0].columns
  assert.deepEqual(columns.slice(0,2).map(c=>c.label),['地区','收入（元）'])
  assert.ok(columns.slice(2).every(c=>c.labelOmitted&&!Object.hasOwn(c,'label')))
  assert.doesNotMatch(JSON.stringify(p.metadata),/secret|123456789|客户名单|秘密数据列名|华东|12.5/)
  assert.equal(selectDataTaskInputs(p,['d1']).inputs[0].headers[2],'api_key')
  assert.ok(Buffer.byteLength(JSON.stringify(p.metadata))<=DATA_TASK_INPUT_LIMITS.metadataBytes)
})

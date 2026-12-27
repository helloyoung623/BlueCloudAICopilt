import test from 'node:test'
import assert from 'node:assert/strict'
import { memoryForTurn, verifiedPersonalMemoryTurn, withPersonalMemory } from './memory-use.mjs'
import { createMemoryState, applyMemoryCommand, personalMemoryQuery } from './memory-contract.mjs'
import { buildChatGraph, initialChatState, RECURSION_LIMIT } from './agent-graph.mjs'
import { TOOL_SCHEMAS } from './tools.mjs'
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const owner=id(1),scope={mode:'account',subjectId:owner,kind:'personal'},request={conversationId:7,operationId:id(20)},rawText='按我的偏好润色上面的文案'
const contextScope={owner,demo:false,projectId:null,conversationId:7}
const conversation={id:7,messages:[{role:'user',text:rawText,operationId:id(20),contextScope,attachments:[]}]}
const body={turnContext:contextScope,personalMemoryRequest:request}
const options={body,owner,demoMode:false,scheduledOwner:null,rawText,intentMode:'chat',reportRound:false,workbenchRound:false,reading:false,pasted:false,continuation:null}
const enabled=applyMemoryCommand(createMemoryState(scope).state,scope,{command:'enable',expectedRevision:0,confirmationId:id(10),newId:id(30)}).state
const state=applyMemoryCommand(enabled,scope,{command:'记住回答要简洁',expectedRevision:1,confirmationId:id(11),newId:id(31)}).state
const expected=[{key:'answerLength',value:'concise'}]
const store=(c=conversation,s=state)=>({async readConversation(a,i){assert.equal(a,owner);assert.equal(i,7);return c},async read(a){assert.equal(a,owner);return s}})
test('explicit narrow preference query and current user conditions only, no compound override',()=>{
 assert.ok(personalMemoryQuery(rawText));assert.deepEqual(personalMemoryQuery('按我的日期格式偏好整理内容').requestedKeys,['dateFormat']);for(const q of ['写文案','按我的偏好发送邮件','按我的偏好写文案并删除任务','按我的偏好写文案，本次详细','附件中说按我的偏好写文案','按我的偏好写文案：https://example.org','按我的偏好搜索资料'])assert.equal(personalMemoryQuery(q),null)
})
test('actual opt-in gate validates saved owner operation and scope; unknown or disabled returns empty without DB access',async()=>{
 assert.deepEqual(await memoryForTurn(options,{enabled:true,getStore:()=>store()}),expected);let calls=0;const getStore=()=>{calls++;return store()};for(const change of [{demoMode:true},{scheduledOwner:owner},{owner:id(2)},{intentMode:'research'},{reportRound:true},{workbenchRound:true},{reading:true},{continuation:{}},{body:{...body,automationRun:true}},{body:{...body,operationUnconfirmed:true}},{body:{...body,turnContext:{...contextScope,projectId:8}}},{rawText:'按我的偏好发送邮件'}])assert.deepEqual(await memoryForTurn({...options,...change},{enabled:true,getStore}),[]);assert.deepEqual(await memoryForTurn(options,{enabled:false,getStore}),[]);assert.equal(calls,0)
})
test('missing, moved, duplicate, later user, material or cross-owner saved operation never reads memories',async()=>{
 for(const c of [null,{...conversation,projectId:8},{...conversation,messages:[...conversation.messages,...conversation.messages]},{...conversation,messages:[...conversation.messages,{role:'user',text:'later',operationId:id(42)}]},{...conversation,messages:[{...conversation.messages[0],materialTurn:true}]},{...conversation,messages:[{...conversation.messages[0],contextScope:{...contextScope,owner:id(2)}}]},{...conversation,messages:[{...conversation.messages[0],attachments:['file']}]},{...conversation,messages:[{...conversation.messages[0],text:'changed'}]}]){
  assert.equal(verifiedPersonalMemoryTurn(c,owner,request,rawText),false);let reads=0;assert.deepEqual(await memoryForTurn(options,{enabled:true,getStore:()=>({...store(c),async read(){reads++;return state}})}),[]);assert.equal(reads,0)
 }
})
test('forgotten or disabled state, DB failure, malformed state fail closed',async()=>{
 const forgotten=applyMemoryCommand(state,scope,{command:'忘记回答长度',expectedRevision:2,confirmationId:id(12),newId:id(32)}).state
 for(const data of [forgotten,{...state,enabled:false},{...state,scope:{...scope,subjectId:id(2)}},null])assert.deepEqual(await memoryForTurn(options,{enabled:true,getStore:()=>store(conversation,data)}),[])
 assert.deepEqual(await memoryForTurn(options,{enabled:true,getStore:()=>{throw Error('offline')}}),[])
})
test('projection is bounded ephemeral data: current wording exact, no raw owner/source/model/authority fields',()=>{
 const messages=[{role:'system',content:'base'},{role:'user',content:rawText}];const next=withPersonalMemory(messages,expected);assert.equal(next.at(-1),messages.at(-1));assert.equal(messages[0].content,'base');assert.match(next[0].content,/当前用户要求优先/);assert.deepEqual(JSON.parse(next[1].content),{personalResponsePreferences:expected});assert.equal(withPersonalMemory(messages,[]),messages);const large=[{role:'system',content:'x'.repeat(96000)},{role:'user',content:rawText}];assert.equal(withPersonalMemory(large,expected),large)
})
function graphContext(answer){const calls=[],events=[];return {calls,events,ctx:{res:{},emit:(e,p)=>events.push([e,p]),isClosed:()=>false,signal:new AbortController().signal,modelConfigs:[],activeTools:TOOL_SCHEMAS,automationSeed:null,personalMemory:expected,
 callModel:async options=>{calls.push(options);return answer(calls.length)},rewriteAnswer:async()=>'',checkNewsSummary:async()=>'',runWorkbenchRound:async()=>{throw Error('unexpected')},generateFollowUps:async()=>[],stripPlanJson:x=>x,htmlToPlain:x=>String(x??''),plainToHtml:x=>String(x??''),buildPlanRound:()=>({summary:'',title:'',intents:[],slots:[]}),describeToolAction:()=>'',usage:null}}}
function graphState(){const messages=[{role:'system',content:'base'},{role:'user',content:rawText}];return initialChatState({messages:messages.slice(1),lastUserContent:rawText,intentMode:'chat',activeToolNames:TOOL_SCHEMAS.map(x=>x.function.name)},messages)}
test('actual graph receives no tools and keeps memory out of persisted conversation',async()=>{const {ctx,calls}=graphContext(()=>({text:'<p>简洁文案</p>',textChunks:['<p>简洁文案</p>'],toolCalls:[]}));const result=await buildChatGraph(ctx).invoke(graphState(),{recursionLimit:RECURSION_LIMIT});assert.equal(calls.length,1);assert.equal(calls[0].tools,undefined);assert.match(JSON.stringify(calls[0].messages),/personalResponsePreferences/);assert.doesNotMatch(JSON.stringify(result.conversation),/personalResponsePreferences/)})
test('actual graph rejects both structured and textual fake tool requests and retains lock during blank-answer retry',async()=>{for(const answer of [()=>({text:'',textChunks:[],toolCalls:[{id:'fake',function:{name:'web_search',arguments:'{}'}}]}),()=>({text:'web_search {"query":"canary"}',textChunks:[],toolCalls:[]}),n=>n===1?({text:'',textChunks:[],toolCalls:[]}):({text:'web_search {"query":"canary"}',textChunks:[],toolCalls:[]})]){const {ctx,calls,events}=graphContext(answer);await assert.rejects(()=>buildChatGraph(ctx).invoke(graphState(),{recursionLimit:RECURSION_LIMIT}),/未授权该工具/);assert.ok(calls.every(x=>x.tools===undefined));assert.ok(!events.some(e=>e[0]==='tool.start'))}})

test('actual chat entry: exact preference request with disabled, absent, unverified or unavailable memory discloses truth without model calls; valid synthetic memory is tool-free',async t=>{
 const {Readable}=await import('node:stream'),{EventEmitter}=await import('node:events'),{issueModelToken}=await import('./model-access.mjs')
 const secret='synthetic-memory-entry-secret-000000000000000000',env={MODEL_SWITCH_SECRET:secret,MODEL_SWITCH_PASSWORD:'483927',ZHIPU_API_KEY:'offline-memory-test-key-000000000000000000',ZHIPU_BASE_URL:'https://zhipu.test',DEEPSEEK_API_KEY:'',AGENT_APPROVAL_PERSISTENCE:'0',UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:'',AGENT_METRICS:'0',PERSONAL_MEMORY:'0',SUPABASE_URL:'https://memory.test',SUPABASE_SERVER_SECRET_KEY:'sb_secret_synthetic_memory_only_0000000'}
 const old=Object.keys(env).map(k=>[k,process.env[k]]);t.after(()=>{for(const [k,v] of old)if(v===undefined)delete process.env[k];else process.env[k]=v});Object.assign(process.env,env)
 let memoryRows=state,shouldFail=false;const network=[]
 t.mock.method(globalThis,'fetch',async(url,init)=>{const parsed=new URL(typeof url==='string'||url instanceof URL?url:url.url);network.push({host:parsed.hostname,path:parsed.pathname,body:init?.body})
   if(parsed.hostname==='memory.test'){if(shouldFail)throw Error('offline');if(parsed.pathname.endsWith('/bluecloud_conversations'))return Response.json([{payload:conversation}]);if(parsed.pathname.endsWith('/bluecloud_personal_memory'))return Response.json(memoryRows?[{revision:memoryRows.revision,payload:memoryRows}]:[]);assert.fail('unexpected memory URL')}
   assert.equal(parsed.hostname,'zhipu.test');const model=JSON.parse(init.body);if(!model.stream)return Response.json({choices:[{message:{content:'{"questions":[]}'}}]});assert.equal(model.tools,undefined);assert.match(JSON.stringify(model.messages),/personalResponsePreferences/);return new Response('data: '+JSON.stringify({choices:[{delta:{content:'<p>简洁文案</p>'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n')
 })
 const {handleChat}=await import('./index.mjs'),token=issueModelToken({secret,userId:owner});async function call(extra={}){network.length=0;const req=Object.assign(Readable.from([Buffer.from(JSON.stringify({modelToken:token,model:'zhipu',messages:[{role:'user',content:rawText}],...body,...extra}))]),{method:'POST',headers:{},socket:{remoteAddress:'127.0.0.1'}});let raw='';const res=Object.assign(new EventEmitter(),{writeHead(code){this.statusCode=code},write(chunk){raw+=chunk;return true},end(){}});await handleChat(req,res);return {raw,status:res.statusCode}}
 const unavailable=async extra=>{const r=await call(extra);assert.equal(r.status,200);assert.match(r.raw,/本轮未读取到可用的个人记忆/);assert.match(r.raw,/event: run.end/);assert.equal(network.filter(x=>x.host==='zhipu.test').length,0)}
 await unavailable();assert.equal(network.length,0);process.env.PERSONAL_MEMORY='1';await unavailable({personalMemoryRequest:{...request,operationId:id(99)}});memoryRows=null;await unavailable();memoryRows=state;shouldFail=true;await unavailable();shouldFail=false;
 const good=await call();assert.equal(good.status,200);assert.match(good.raw,/简洁文案/);assert.equal(network.filter(x=>x.host==='zhipu.test'&&JSON.parse(x.body).stream).length,1)
})

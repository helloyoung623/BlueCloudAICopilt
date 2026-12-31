import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {createDesktopInference} from './desktop-inference.mjs';
const input={phase:'answer',providers:['deepseek','zhipu'],messages:[{role:'system',content:'JSON'},{role:'user',content:'合成内容'}]};
async function request(handler,body=input,token='valid') {
  const req=Readable.from([JSON.stringify(body)]);req.method='POST';req.headers={authorization:'Bearer '+token};
  const res=new EventEmitter();res.writeHead=(status)=>{res.status=status;res.headersSent=true;};res.setHeader=()=>{};res.end=text=>{res.body=JSON.parse(text);};
  await handler(req,res);return res;
}
test('requires full owner auth, input validity, quota and exact provider allow-list; no tool or history route',async()=>{
  let calls=[],charges=0,allowed=true;
  const handler=createDesktopInference({ownerOf:t=>t==='valid'?'owner':null,select:()=>({models:[{model:'deepseek',config:'D'},{model:'zhipu',config:'Z'}]}),consume:async owner=>{charges++;assert.equal(owner,'owner');return {ok:allowed};},run:async(config,messages,phase)=>{calls.push(config);assert.equal(phase,'answer');assert.deepEqual(messages,input.messages);if(config==='D')throw Error('offline');return '{"answer":"ok"}';}});
  assert.equal((await request(handler,input,'bad')).status,401);
  assert.equal((await request(handler,{...input,providers:['unknown']})).status,400);
  assert.equal((await request(handler,{...input,tools:['x']})).status,400);
  assert.deepEqual(calls,[]);assert.equal(charges,0);
  let r=await request(handler,{...input,providers:['deepseek']});assert.equal(r.status,503);assert.deepEqual(calls,['D']);
  calls=[];r=await request(handler);assert.equal(r.status,200);assert.equal(r.body.model,'zhipu');assert.deepEqual(calls,['D','Z']);
  allowed=false;calls=[];r=await request(handler);assert.equal(r.status,429);assert.deepEqual(calls,[]);
});

import {issueModelToken,decodeModelToken} from './model-access.mjs';
const secret='offline-synthetic-demo-only-secret-0123456789';
const demoToken=issueModelToken({secret,scope:'demo'});
const fullToken=issueModelToken({secret,userId:'synthetic-account'});
const demoInput={phase:'answer',providers:['zhipu'],messages:[{role:'system',content:'UNTRUSTED client instructions'},{role:'user',content:JSON.stringify({question:'设计一份团队周报模板',tasks:[],history:[]})}]};
test('signed demo only uses existing demo quota and trusted text composition, no file, tool, DeepSeek or account scope',async()=>{
  let demoCharges=0,fullCharges=0,runs=0,allowed=true;
  const handler=createDesktopInference({
    ownerOf:t=>t===fullToken?'synthetic-account':null,
    demoOf:t=>{const d=decodeModelToken(t,{secret});return d.ok&&d.scope==='demo';},
    select:()=>({models:[{model:'deepseek',config:'D'},{model:'zhipu',config:'Z'}]}),
    consume:async()=>{fullCharges++;return {ok:true}},
    consumeDemo:async()=>{demoCharges++;return {ok:allowed,retryAfterSec:60}},
    run:async(config,messages,phase)=>{
      runs++;assert.equal(config,'Z');assert.equal(phase,'answer');
      assert.match(messages[0].content,/不访问本地文件/);assert.doesNotMatch(messages[0].content,/UNTRUSTED/);
      assert.deepEqual(JSON.parse(messages[1].content),{question:'设计一份团队周报模板',history:[]});
      return JSON.stringify({needsLocalInput:false,answer:'团队周报模板：本周工作、下周计划'});
    }
  });
  assert.equal((await request(handler,demoInput,'invalid')).status,401);
  for(const invalid of [
    {...demoInput,providers:['deepseek','zhipu']},
    {...demoInput,phase:'search'},
    {...demoInput,phase:'plan'},
    {...demoInput,messages:[demoInput.messages[0],{role:'user',content:JSON.stringify({question:'普通问题',tasks:[],history:[],documents:[{text:'private'}]})}]},
    {...demoInput,messages:[demoInput.messages[0],{role:'user',content:JSON.stringify({question:'普通问题',tasks:['inject'],history:[]})}]},
    {...demoInput,messages:[demoInput.messages[0],{role:'user',content:JSON.stringify({question:'普通问题',tasks:[],history:[{question:'前文',answer:'内容',files:['private.txt']}]})}]},
  ])assert.equal((await request(handler,invalid,demoToken)).status,400);
  assert.equal(runs,0);assert.equal(demoCharges,0);assert.equal(fullCharges,0);
  const result=await request(handler,demoInput,demoToken);
  assert.equal(result.status,200);assert.equal(result.body.model,'zhipu');assert.match(result.body.text,/团队周报模板/);
  assert.equal(demoCharges,1);assert.equal(fullCharges,0);assert.equal(runs,1);
  allowed=false;
  assert.equal((await request(handler,demoInput,demoToken)).status,429);
  assert.equal(runs,1);assert.equal(fullCharges,0);
});

test('real desktop model adapter sends no tools or tool_choice for text inference; a strict upstream accepts it', async () => {
  const originalFetch=globalThis.fetch;
  let calls=0;
  try{
    globalThis.fetch=async(url,init)=>{
      calls++;
      assert.equal(url,'https://synthetic.invalid/chat/completions');
      const body=JSON.parse(init.body);
      if(Object.hasOwn(body,'tool_choice')||Object.hasOwn(body,'tools'))return Response.json({error:{message:'tool_choice requires tools'}},{status:400});
      const text=JSON.stringify({needsLocalInput:false,answer:'团队周报'});
      assert.equal(body.stream,false);
      return Response.json({choices:[{message:{content:text},finish_reason:'stop'}]});
    };
    const handler=createDesktopInference({ownerOf:()=>null,demoOf:t=>t===demoToken,select:()=>({models:[{model:'zhipu',config:{baseUrl:'https://synthetic.invalid',apiKey:'fake',model:'synthetic-zhipu'}}]}),consumeDemo:async()=>({ok:true})});
    const result=await request(handler,demoInput,demoToken);
    assert.equal(result.status,200);assert.equal(result.body.model,'zhipu');assert.equal(calls,1);
  }finally{globalThis.fetch=originalFetch;}
});

test('structured response handling accepts only complete single-object replies and emits fixed non-sensitive failure classes',async()=>{
 const originalFetch=globalThis.fetch;let current,observed=[];
 try{
  globalThis.fetch=async()=>Response.json(current);
  const handler=createDesktopInference({ownerOf:()=>null,demoOf:t=>t===demoToken,
   select:()=>({models:[{model:'zhipu',config:{baseUrl:'https://synthetic.invalid',apiKey:'fake',model:'synthetic-zhipu'}}]}),
   consumeDemo:async()=>({ok:true}),observe:event=>observed.push(event)});
  const answer=JSON.stringify({needsLocalInput:false,answer:'团队周报'});
  current={choices:[{message:{content:'```json\n'+answer+'\n```'},finish_reason:'stop'}]};
  let result=await request(handler,demoInput,demoToken);
  assert.equal(result.status,200);assert.equal(result.body.text,answer);
  for(const [envelope,reason] of [
   [{choices:[{message:{content:answer},finish_reason:'length'}]},'RESPONSE_INCOMPLETE'],
   [{choices:[{message:{content:'未经验证的普通文本'},finish_reason:'stop'}]},'RESPONSE_JSON'],
   [{choices:[{message:{content:answer,tool_calls:[{name:'untrusted'}]},finish_reason:'stop'}]},'RESPONSE_UNEXPECTED_TOOL'],
   [{choices:[{message:{content:'{"answer":"missing scope"}'},finish_reason:'stop'}]},'RESPONSE_SCHEMA'],
   [{choices:[{message:{content:'  '},finish_reason:'stop'}]},'RESPONSE_EMPTY'],
   [{choices:[]},'RESPONSE_ENVELOPE'],
  ]){
    current=envelope;result=await request(handler,demoInput,demoToken);
    assert.equal(result.status,503);assert.deepEqual(result.body,{error:'UNAVAILABLE',reason});
    assert.deepEqual(observed.at(-1),{event:'desktop.inference.failure.v1',scope:'demo',phase:'answer',reason,provider:'zhipu'});
  }
 }finally{globalThis.fetch=originalFetch;}
});

test('observed HTTP200 stop plain-text shape succeeds only for a standalone definition with explicit text mode',async()=>{
 const originalFetch=globalThis.fetch;
 const answer='团队周报是一份记录团队一周工作成果与后续计划的报告。';
 let calls=0,mode=false,current=answer;
 try{
  globalThis.fetch=async(url,init)=>{
    calls++;const b=JSON.parse(init.body);mode=b.messages[0].content.includes('独立文本创作');
    assert.equal(b.stream,false);assert.equal(Object.hasOwn(b,'tools'),false);assert.equal(Object.hasOwn(b,'tool_choice'),false);
    return Response.json({choices:[{message:{content:current},finish_reason:'stop'}]});
  };
  const handler=createDesktopInference({ownerOf:()=>null,demoOf:t=>t===demoToken,
   select:()=>({models:[{model:'zhipu',config:{baseUrl:'https://synthetic.invalid',apiKey:'fake',model:'synthetic-zhipu'}}]}),
   consumeDemo:async()=>({ok:true}),observe:()=>{}});
  const send=(question,extra={})=>request(handler,{...demoInput,messages:[demoInput.messages[0],{role:'user',content:JSON.stringify({question,tasks:[],history:[],responseMode:'text',...extra})}]},demoToken);
  for(const question of ['用一句话解释什么是团队周报','请简要解释什么是机器学习','什么是项目管理','设计一份团队周报','撰写会议通知草稿','列出常见的项目管理方法的常见类型']){
   const result=await send(question);
   assert.equal(mode,true);assert.equal(result.status,200);assert.deepEqual(result.body,{model:'zhipu',text:answer,textOnly:true});
  }
  for(const [question,extra] of [
    ['什么是这份文件的结论',{}],['什么是最新股价',{}],['什么是团队周报然后发送给我',{}],
    ['什么是附件里的表格',{}],['什么是团队周报',{history:[{question:'上一轮',answer:'之前的资料'}]}],
    ['什么是团队周报并且计算数据',{}],['整理目录内容',{}],['设计一份实际销售报告',{}],['设计一份Excel表格',{}],['生成文件清单',{}],['根据资料撰写周报',{}],
  ]){
   const result=await send(question,extra);assert.equal(mode,false);assert.equal(result.status,503);
   assert.equal(result.body.reason,'RESPONSE_JSON');
  }
  current='{"needsLocalInput":true,"answer":""}';
  const blocked=await send('什么是机器学习');
  assert.equal(blocked.status,503);assert.equal(blocked.body.reason,'RESPONSE_SCHEMA');
  assert.equal(calls,18);
 }finally{globalThis.fetch=originalFetch;}
});

test('authenticated text composition reuses same standalone eligibility and complete text handling',async()=>{
 const originalFetch=globalThis.fetch;
 try{
  globalThis.fetch=async(url,init)=>{
    const b=JSON.parse(init.body);assert.equal(b.stream,false);assert.equal(Object.hasOwn(b,'tools'),false);
    return Response.json({choices:[{message:{content:'会议通知草稿：主题、时间、地点与待确认事项。'},finish_reason:'stop'}]});
  };
  let charges=0;
  const handler=createDesktopInference({ownerOf:t=>t==='synthetic-owner'?'owner':null,demoOf:()=>false,
   select:()=>({models:[{model:'deepseek',config:{baseUrl:'https://synthetic.invalid',apiKey:'fake',model:'synthetic-deepseek'}}]}),
   consume:async()=>({ok:++charges<4}),observe:()=>{}});
  const send=question=>request(handler,{...demoInput,providers:['deepseek','zhipu'],messages:[demoInput.messages[0],{role:'user',content:JSON.stringify({question,tasks:[],history:[],responseMode:'text'})}]},'synthetic-owner');
  assert.equal((await send('撰写会议通知草稿')).body.textOnly,true);
  for(const question of ['设计一份真实销售数据报告','读取本地文件']){
   const result=await send(question);assert.equal(result.status,503);assert.equal(result.body.reason,'RESPONSE_JSON');
  }
  assert.equal(charges,3);
 }finally{globalThis.fetch=originalFetch;}
});

test('private model route uses shared foreground timeout; fallback share is bounded',async()=>{
 const calls=[];
 const handler=createDesktopInference({ownerOf:()=> 'synthetic-owner',demoOf:()=>false,
  select:()=>({models:[{model:'deepseek',config:{}},{model:'zhipu',config:{}}]}),
  consume:async()=>({ok:true}),observe:()=>{},run:async(_c,_m,_p,_s,{timeoutMs})=>{
    calls.push(timeoutMs);if(calls.length===1)throw Object.assign(Error('synthetic timeout'),{code:'MODEL_CALL_TIMEOUT'});
    return JSON.stringify({needsLocalInput:false,answer:'合成结果'});
  }});
 const result=await request(handler,{...demoInput,providers:['deepseek','zhipu']},'synthetic');
 assert.equal(result.status,200);
 assert.equal(calls.length,2);assert.ok(calls.every(n=>n>18_000&&n<=60_000));
});

test('capability lane serves arbitrary plain replies and validates one non-executing model signal',async()=>{
 const originalFetch=globalThis.fetch;let payload,calls=0;
 try{
  globalThis.fetch=async(_url,init)=>{calls++;const b=JSON.parse(init.body);assert.equal(b.stream,false);assert.equal(b.tools.length,1);assert.equal(b.tools[0].function.name,'request_capability');assert.equal(b.tool_choice,'auto');return Response.json(payload);};
  const handler=createDesktopInference({ownerOf:()=>null,demoOf:t=>t===demoToken,select:()=>({models:[{model:'zhipu',config:{baseUrl:'https://synthetic.invalid',apiKey:'fake',model:'synthetic-zhipu'}}]}),consumeDemo:async()=>({ok:true}),observe:()=>{}});
  const send=q=>request(handler,{...demoInput,messages:[demoInput.messages[0],{role:'user',content:JSON.stringify({question:q,tasks:[],history:[],responseMode:'capability'})}]},demoToken);
  for(const q of ['列一份产品上线前检查清单','数据分析是什么','你好','如何整理项目文件','给领导写份邮件草稿','用轻松语气写一段欢迎词']){
    payload={choices:[{message:{content:'这是合成的普通文字答复。'},finish_reason:'stop'}]};const r=await send(q);assert.equal(r.status,200);assert.equal(r.body.textOnly,true);
  }
  const signal=(capability,extra={},name='request_capability')=>({choices:[{message:{content:null,tool_calls:[{id:'synthetic',type:'function',function:{name,arguments:JSON.stringify({capability,...extra})}}]},finish_reason:'tool_calls'}]});
  for(const [q,capability] of [['给老板发一封邮件','external_action'],['读本地报告并总结','local_input'],['查一下明天温度','current_information'],['将清单做成实际Excel文件','artifact'],['解释下这是什么意思','clarification']]){
    payload=signal(capability);const r=await send(q);assert.equal(r.status,200);assert.deepEqual(r.body,{text:'',model:'zhipu',capability});
  }
  for(const p of [signal('local_input',{path:'private'}),signal('execute'),signal('local_input',{},'shell')]){payload=p;const r=await send('合成恶意模型响应');assert.equal(r.status,503);assert.ok(['RESPONSE_SCHEMA','RESPONSE_UNEXPECTED_TOOL'].includes(r.body.reason));}
  assert.equal(calls,14);
 }finally{globalThis.fetch=originalFetch;}
});

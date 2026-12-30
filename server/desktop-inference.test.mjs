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

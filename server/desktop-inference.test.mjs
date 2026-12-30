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

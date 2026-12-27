import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { LocalArtifactStore } from "./artifact.ts";
const hooks=registerHooks({
  resolve(specifier,context,next) {
    if(context.parentURL?.endsWith("/cloud-artifact-store.ts")){
      if(specifier==="./artifact")return {shortCircuit:true,url:new URL("./artifact.ts",import.meta.url).href};
      const stubs={
        "../chat/cloud-conversations":"export const cloudConversationAccount=()=>globalThis.__saveOwner",
        "../mode-data":"export const getDemoMode=()=>globalThis.__saveDemo",
        "../model-store":"export const getModelToken=()=>globalThis.__saveOwner+'-token'",
      };
      if(Object.hasOwn(stubs,specifier))return {shortCircuit:true,url:"data:text/javascript,"+encodeURIComponent(stubs[specifier])};
    }
    return next(specifier,context);
  }
});
const {AccountArtifactStore}=await import("./cloud-artifact-store.ts");
hooks.deregister();
const input={title:"测试",id:"artifact-test",ops:[],source:{conversationId:1},cloudOwner:"A"};
async function use(fetcher,fn){
  const saved={fetch:globalThis.fetch,owner:globalThis.__saveOwner,demo:globalThis.__saveDemo};
  globalThis.fetch=fetcher;globalThis.__saveOwner="A";globalThis.__saveDemo=false;
  try {await fn(new AccountArtifactStore(new LocalArtifactStore(null)));}
  finally{globalThis.fetch=saved.fetch;globalThis.__saveOwner=saved.owner;globalThis.__saveDemo=saved.demo;}
}
test("明确0修订回执才成功，HTTP200缺字段只读且malformed GET不能重放",async()=>{
  const calls=[];
  await use(async(url,init)=>{
    calls.push(init.method);
    return Response.json({ok:true});
  },async store=>await assert.rejects(store.create(input),/未确认/));
  assert.deepEqual(calls,["PUT","GET"]);
});
test("同账号同ID同revision完整读回可确认丢失回执且不重复PUT",async()=>{
  const calls=[];let row;
  await use(async(url,init)=>{
    calls.push([init.method,init.headers.Authorization]);
    if(init.method==="PUT"){
      const {artifact}=JSON.parse(init.body);
      row={artifact_id:artifact.id,revision:0,deleted:false,payload:artifact};
      throw Error("lost receipt");
    }
    return Response.json({ok:true,row});
  },async store=>assert.equal((await store.create(input)).id,input.id));
  assert.deepEqual(calls,[["PUT","Bearer A-token"],["GET","Bearer A-token"]]);
});
test("明确GET404才可以按原相同ID和内容重试，读不到则停止",async()=>{
  const calls=[];let first;
  await use(async(url,init)=>{
    calls.push(init.method);
    if(init.method==="GET")return new Response(null,{status:404});
    if(!first){first=init.body;throw Error("request failed");}
    assert.equal(init.body,first);
    return Response.json({ok:true,revision:0});
  },async store=>assert.equal((await store.create(input)).id,input.id));
  assert.deepEqual(calls,["PUT","GET","PUT"]);
  await use(async(url,init)=>{
    if(init.method==="PUT"){globalThis.__saveOwner="B";throw Error("changed owner");}
    assert.fail("跨账号读回");
  },async store=>await assert.rejects(store.create(input),/账号已变更/));
});
test("本地存储不可用不能假装物理保存成功",async()=>{
  await use(async()=>assert.fail("演示不发云端请求"),async store=>{
    globalThis.__saveOwner=null;globalThis.__saveDemo=true;
    await assert.rejects(store.create({...input,cloudOwner:undefined}),/本地保存未确认/);
  });
});

test("无本地待迁移的已确认引用无需触发资料库刷新；存在本地正确引用才会核验",async()=>{
  const rows=new Map();
  const local=new LocalArtifactStore({getItem:key=>rows.get(key)??null,setItem:(key,value)=>rows.set(key,value),removeItem:key=>rows.delete(key)});
  await local.create({id:"legacy",title:"旧工作台",ops:[]});
  await use(async(url,init)=>{
    assert.equal(init.method,"GET");
    assert.equal(new URL(url,"http://localhost").searchParams.get("id"),"legacy");
    return new Response(null,{status:410});
  },async ()=>{
    const store=new AccountArtifactStore(local);
    assert.equal(await store.adoptLegacy("A",new Map()),false);
    assert.equal(await store.adoptLegacy("A",new Map([["unrelated",{conversationId:1,taskTitle:"task",messageIndex:0}]])),false);
    assert.equal(await store.adoptLegacy("A",new Map([["legacy",{conversationId:1,taskTitle:"task",messageIndex:0}]])),true);
    assert.equal(await store.adoptLegacy("A",new Map([["legacy",{conversationId:1,taskTitle:"task",messageIndex:0}]])),false);
  });
});

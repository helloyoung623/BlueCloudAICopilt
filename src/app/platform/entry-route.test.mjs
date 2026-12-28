import assert from "node:assert/strict";
import { test } from "node:test";
import { createEntryRoute } from "./entry-route.ts";
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function fixture() {
  let login=true;
  const reads=[], views=[], errors=[];
  const render=createEntryRoute({
    isLogin:()=>login,
    loadApp:()=>new Promise((resolve,reject)=>reads.push({resolve,reject})),
    renderLogin:()=>views.push("login"),
    renderApp:app=>views.push(app),
    onLoadError:error=>errors.push(error.message),
  });
  return {reads,views,errors,render,enter:()=>{login=false;render()},leave:()=>{login=true;render()}};
}

test("public route never requests application; authenticated entry loads only once",async()=>{
  const f=fixture();
  f.render(); f.render();
  assert.deepEqual(f.views,["login","login"]);
  assert.equal(f.reads.length,0);
  f.enter(); f.render(); f.render();
  assert.equal(f.reads.length,1);
  f.reads[0].resolve("app");await tick();
  assert.deepEqual(f.views,["login","login","app"]);
  f.leave();f.enter();
  assert.deepEqual(f.views,["login","login","app","login","app"]);
  assert.equal(f.reads.length,1);
});

test("login route or invalidated session during a slow import cannot mount app",async()=>{
  const f=fixture();
  f.enter(); f.leave();
  f.reads[0].resolve("app");await tick();
  assert.deepEqual(f.views,["login","login"]);
  f.enter();
  assert.deepEqual(f.views,["login","login","app"]);
});

test("failed route import is not cached as success or endlessly retried",async()=>{
  const f=fixture();
  f.enter();f.reads[0].reject(Error("network"));await tick();
  assert.deepEqual(f.views,[]);
  assert.deepEqual(f.errors,["network"]);
  assert.equal(f.reads.length,1);
  f.leave();f.enter();f.reads[1].resolve("app");await tick();
  assert.deepEqual(f.views,["login","app"]);
});

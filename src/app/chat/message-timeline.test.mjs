import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMessageTimeline } from "./message-timeline.ts";

test("linear message timeline preserves original adjacent spacing and retry index", () => {
  const messages = [
    {role:"ai",collapsed:true}, {role:"process"}, {role:"user",collapsed:true},
    {role:"ai"}, {role:"user",sendState:"failed"}, {role:"ai"},
    {role:"user",sendState:"failed",collapsed:true}, {role:"process"},
    {role:"result"}, {role:"ai"}, {role:"ai",collapsed:true},
  ];
  const ppt = new Map([[8,100]]);
  const collapsed = message => Boolean(message.collapsed);
  const expected = messages.map((message,i)=>{
    if(i===0)return "none";
    if(ppt.has(i))return "process-answer";
    const previous = [...messages.slice(0,i)].reverse().find(m=>!collapsed(m));
    return !previous ? "none" : previous.role==="process" && message.role==="ai" ? "process-answer" : "separate";
  });
  let visits=0;
  const actual=buildMessageTimeline(messages,m=>{visits++;return collapsed(m);},ppt);
  assert.deepEqual(actual.spacing,expected);
  assert.equal(actual.retryableIndex,6,"retry uses last user even if hidden");
  assert.equal(visits,messages.length,"each message visited exactly once");
  assert.equal(buildMessageTimeline([...messages,{role:"user"}],collapsed,ppt).retryableIndex,-1);
});

test("empty, all collapsed, and PPT at row zero retain exact behavior", () => {
  const collapsed = m=>Boolean(m.collapsed);
  assert.deepEqual(buildMessageTimeline([],collapsed,new Map()),{spacing:[],retryableIndex:-1});
  const ms=[{role:"result",collapsed:true},{role:"user",collapsed:true},{role:"ai",collapsed:true}];
  assert.deepEqual(buildMessageTimeline(ms,collapsed,new Map([[0,1]])).spacing,["none","none","none"]);
});

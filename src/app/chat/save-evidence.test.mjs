import test from "node:test";
import assert from "node:assert/strict";
import { createSaveEvidence } from "./save-evidence.ts";

test("只在原轮最终正文标记未确认结果，迟到真实回执仅撤掉自己的说明", () => {
  let current = true, persists = 0;
  let messages = [{ role:"ai", runId:1, replyToOperationId:"op", text:"结果", plainText:"结果" },
    { role:"ai", runId:2, replyToOperationId:"op2", text:"下一轮" }];
  const e = createSaveEvidence({runId:1,operationId:"op",sameScope:()=>current,
    update:fn=>messages=fn(messages),persist:()=>persists++});
  e.mark("工作台","w","pending");
  assert.equal(messages[0].text,"结果");
  e.finalize();
  assert.match(messages[0].text,/尚未确认保存/);
  assert.equal(messages[0].text,messages[0].plainText);
  e.mark("自动化任务","a","unknown");
  assert.match(messages[0].text,/工作台、自动化任务/);
  e.mark("工作台","w","confirmed");
  assert.match(messages[0].text,/自动化任务已生成/);
  assert.doesNotMatch(messages[0].text,/工作台/);
  e.mark("自动化任务","a","confirmed");
  assert.equal(messages[0].text,"结果");
  assert.equal(messages[1].text,"下一轮");
  current=false;
  e.mark("工作台","w","unknown");
  assert.equal(messages[0].text,"结果");
  assert.equal(persists,4);
});
test("answer.end 与 run.end 先后可覆盖正文但不能丢未确认事实；不触及审批和其他operation", () => {
  let messages = [{role:"ai",runId:1,replyToOperationId:"op",text:"正文"},
    {role:"ai",runId:1,replyToOperationId:"other",text:"不改"},
    {role:"ai",runId:1,replyToOperationId:"op",text:"审批",approval:{}}];
  const e=createSaveEvidence({runId:1,operationId:"op",sameScope:()=>true,update:fn=>messages=fn(messages),persist:()=>{}});
  e.mark("工作台","w","unknown");
  e.finalize();e.finalize();
  assert.equal(messages[0].text.match(/尚未确认保存/g).length,1);
  messages[0]={...messages[0],text:"真实最终正文"};
  e.finalize();
  assert.match(messages[0].text,/真实最终正文.*尚未确认保存/s);
  assert.equal(messages[1].text,"不改");
  assert.equal(messages[2].text,"审批");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { pickRunResultIndex, locateRunResultMessage, resolveRunRecordTarget } from "./run-locate-target.ts";

const rows = [
  { index: 0, isUser: true, isResult: false, text: "每周五下午汇总本周经营数据并输出复盘报告。" },
  { index: 1, isUser: false, isResult: false, text: "正在执行自动化任务" },
  { index: 2, isUser: false, isResult: true, text: "本周经营复盘 周活跃用户 1.24 万" },
  { index: 3, isUser: true, isResult: false, text: "再补一份竞品清单" },
  { index: 4, isUser: false, isResult: false, text: "正在执行自动化任务" },
  { index: 5, isUser: false, isResult: true, text: "竞品监控清单 竞品 A 更新" },
];

test("记录落点指到用户提问时，定位顺延到该轮的 AI 结果", () => {
  assert.equal(pickRunResultIndex(rows, { messageIndex: 0 }), 2);
});

test("记录落点指到执行过程时，也顺延到后面的结果", () => {
  assert.equal(pickRunResultIndex(rows, { messageIndex: 4, resultText: "竞品监控清单" }), 5);
});

test("记录落点本身是 AI 结果时原样使用", () => {
  assert.equal(pickRunResultIndex(rows, { messageIndex: 5 }), 5);
});

test("索引漂移后按结果正文找到 AI 消息，不会停在同正文的提问上", () => {
  assert.equal(pickRunResultIndex(rows, { messageIndex: 99, resultText: "本周经营复盘 周活跃用户 1.24 万" }), 2);
});

test("老记录正文是任务指令时，按提问找到它后面的 AI 回复", () => {
  assert.equal(pickRunResultIndex(rows, { messageIndex: 3, resultText: "每周五下午汇总本周经营数据" }), 5);
});

test("只有提问没有结果时不定位到提问", () => {
  const onlyUser = [{ index: 0, isUser: true, isResult: false, text: "每周五下午汇总本周经营数据" }];
  assert.equal(pickRunResultIndex(onlyUser, { messageIndex: 0, resultText: "每周五下午汇总本周经营数据" }), null);
});

// 同一任务多次执行会有正文几乎一样的轮次（截图里的 17:00 与 15:45）。
// 这时只能靠记录自己的落点分辨：正文一直，多个候选时取离落点最近的那条，
// 绝不能统一退到「最后一条结果」——那正是所有图钉跳到同一条消息的原因。
const repeated = [
  { index: 0, isUser: true, isResult: false, text: "每周五下午汇总本周经营数据并输出复盘报告。" },
  { index: 1, isUser: false, isResult: false, text: "正在执行自动化任务" },
  { index: 2, isUser: false, isResult: true, text: "本周经营复盘 关键数据 · 周活跃用户 1.24 万" },
  { index: 3, isUser: true, isResult: false, text: "每周五下午汇总本周经营数据并输出复盘报告。" },
  { index: 4, isUser: false, isResult: false, text: "正在执行自动化任务" },
  { index: 5, isUser: false, isResult: true, text: "本周经营复盘 数据截至 23:00 · 周活跃用户 1.27 万" },
  { index: 6, isUser: true, isResult: false, text: "每周五下午汇总本周经营数据并输出复盘报告。" },
  { index: 7, isUser: false, isResult: false, text: "正在执行自动化任务" },
  { index: 8, isUser: false, isResult: true, text: "本周经营复盘 关键数据 · 周活跃用户 1.24 万" },
];

test("同文多轮：落点各回各的那条结果，不会都跳到同一条消息", () => {
  const snippet = "本周经营复盘 关键数据 · 周活跃用户 1.24 万";
  assert.equal(pickRunResultIndex(repeated, { messageIndex: 2, resultText: snippet }), 2);
  assert.equal(pickRunResultIndex(repeated, { messageIndex: 8, resultText: snippet }), 8);
  assert.equal(
    pickRunResultIndex(repeated, { messageIndex: 5, resultText: "本周经营复盘 数据截至 23:00 · 周活跃用户 1.27 万" }),
    5,
  );
});

test("落点漂移到别的轮次时，正文对得上的那条才是答案", () => {
  // 老数据把 15:45 那轮的落点写成了第二轮的位置（索引 3，实际是它的提问行）。
  const picked = pickRunResultIndex(repeated, {
    messageIndex: 3,
    resultText: "本周经营复盘 关键数据 · 周活跃用户 1.24 万",
  });
  assert.equal(picked, 2, "应落到离落点最近、正文对得上的结果上，不是最后一条同文结果");
});

test("记录正文与渲染后的列表符号 / 冒号不同也能对上", () => {
  // 记录预览是「· 」列表符号，会话原文渲染后没有符号；冒号也可能被压掉。
  assert.equal(
    pickRunResultIndex(repeated, { messageIndex: 8, resultText: "本周经营复盘：关键数据 · 周活跃用户 1.24 万" }),
    8,
  );
});

test("正文一条都对不上时信任落点，绝不改投最后一条结果", () => {
  assert.equal(pickRunResultIndex(repeated, { messageIndex: 2, resultText: "本轮执行失败：上游超时" }), 2);
});


test("真实定时旧记录的 user 索引3：创建回复复述相同结果时也只定位本次 index4", () => {
  const result="42。这是后台定时任务测试。";
  const messages=[
    {role:"user",text:"创建真实定时验收测试，计算6×7"},
    {role:"process",text:"创建自动化任务"},
    {role:"ai",text:"创建成功；执行结果应为："+result},
    {role:"user",text:"计算6×7"},
    {role:"ai",text:"<p>"+result+"</p>",plainText:result},
  ];
  assert.equal(locateRunResultMessage(messages,{messageIndex:3,resultText:result,sentText:"计算6×7"}),4);
  assert.equal(locateRunResultMessage(messages,{messageIndex:4,resultText:result,sentText:"计算6×7"}),4);
  assert.equal(locateRunResultMessage(messages.slice(0,3),{messageIndex:3,resultText:result,sentText:"计算6×7"}),null);
  assert.equal(locateRunResultMessage(messages.slice(0,4),{messageIndex:3,resultText:result,sentText:"计算6×7"}),null);
});

test("新会话旧 user anchor 0 顺延到 AI1；无该轮结果不得跨入后续轮次", () => {
  assert.equal(locateRunResultMessage([{role:"user",text:"计算"},{role:"ai",text:"<p>42</p>",plainText:"42"}],{messageIndex:0,resultText:"42"}),1);
  assert.equal(locateRunResultMessage([{role:"user",text:"创建"},{role:"ai",text:"创建成功"},{role:"user",text:"计算"},{role:"user",text:"其他问题"},{role:"ai",text:"其他回答"}],{messageIndex:2,resultText:"42",sentText:"计算"}),null);
});

test("运行记录图钉只认可独立明确落点与本轮有内容的真实结果", () => {
  const prompt = "计算6×7";
  const body = "本轮真实结果42";
  const messages = [
    {role:"user",text:"创建任务"},
    {role:"ai",text:"创建任务成功，预计"+body},
    {role:"user",text:prompt},
    {role:"ai",text:body,plainText:body},
    {role:"user",text:prompt,sendState:"failed"},
    {role:"ai",text:"",thinking:true},
    {role:"user",text:prompt},
    {role:"ai",text:"本轮失败：读取失败"},
  ];
  const history = [{id:13,title:"任务",messages}];
  const record = {id:"record",time:"12:00",duration:"2秒",status:"成功",text:body,conversationId:13,messageIndex:3};
  const resolve = changes => resolveRunRecordTarget(history,{...record,...changes},prompt)?.resultIndex ?? null;
  assert.equal(resolve({}),3);
  assert.equal(resolve({messageIndex:2}),3,"旧 user 索引仍可定位自己那轮");
  assert.equal(resolve({messageIndex:2,text:prompt}),3,"旧记录存指令且同轮已有真实结果");
  assert.equal(resolve({messageIndex:7,status:"失败",text:"本轮失败：读取失败"}),7,"有真实失败结果仍定位");
  assert.equal(resolve({conversationId:undefined}),null);
  assert.equal(resolve({conversationId:12}),null);
  assert.equal(resolve({messageIndex:undefined}),null);
  assert.equal(resolve({messageIndex:4,status:"失败",text:"服务异常"}),null,"失败轮没有结果，不能顺到下一轮");
  assert.equal(resolve({messageIndex:1}),null,"创建回复虽包含相同正文仍不可冒充此次运行");
  assert.equal(resolve({messageIndex:99}),null,"明示落点失效，不通过模糊全文找另一轮");
  assert.equal(resolve({messageIndex:7,text:body}),null,"错轮不定位");
  assert.equal(resolve({status:"未执行"}),null);
  assert.equal(resolveRunRecordTarget([{...history[0],messages:[{role:"user",text:prompt,sendState:"failed"},{role:"ai",text:"实际收到的部分结果"}]}],
    {...record,status:"失败",text:"本轮执行失败：连接中断",messageIndex:0},prompt)?.resultIndex,1,"真实同轮部分结果有失败记录时保留");
  assert.equal(resolveRunRecordTarget([{...history[0],messages:[{role:"user",text:"其他问题",sendState:"failed"},{role:"ai",text:"不相关回答"}]}],
    {...record,status:"失败",text:"本轮执行失败：连接中断",messageIndex:0},prompt),null);
});

// 「执行记录」图钉必须一条对一条：收藏里同一条创建会话既有两个种子轮次，
// 又有用户当场点「立即执行」追加的轮次（追加在末尾、时间却最早）时，
// 旧实现按「记录序号」套轮次，于是每条图钉都挪到别人的结果上，全部跳到同一条消息。
import assert from "node:assert/strict";
import { test } from "node:test";
import { clickText, sleep, waitForText, withPage, cloudTestToken } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const CONVERSATIONS_KEY = "bluecloud.demo.bluecloud.app.conversations";
const AUTOMATION_KEY = "bluecloud.demo.bluecloud.app.automation";

function openSeedAutomationDetail(page, title) {
  return page.evaluate((needle) => {
    const card = [...document.querySelectorAll('[role="button"][aria-pressed]')]
      .find(item => (item.textContent || "").includes(needle));
    if (!(card instanceof HTMLElement)) return false;
    card.click();
    return true;
  }, title);
}

test("立即执行追加的轮次不会挤走种子记录的落点，每条图钉落回自己的结果", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page, errors }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    // 模拟用户在创建会话里点了两次「立即执行」：新轮次追加在会话末尾，结果正文和种子那轮相同。
    const seeded = await page.evaluate(({ conversationsKey, automationKey }) => {
      const conversations = JSON.parse(localStorage.getItem(conversationsKey) ?? "[]");
      const tasks = JSON.parse(localStorage.getItem(automationKey) ?? "[]");
      const task = tasks.find(item => item.id === "demo-automation-2");
      if (!task) return null;
      const conversation = conversations.find(item => item.id === task.sourceConversationId);
      if (!conversation) return null;
      const answerText = conversation.messages.find(message => message.role === "ai" && !message.automation)?.text;
      if (!answerText) return null;
      const round = () => ([
        { role: "user", text: task.prompt, instant: true },
        { role: "process", preset: { summary: "执行中", actions: [{ icon: "ok", text: "读取经营数据" }] }, instant: true },
        { role: "ai", text: answerText, instant: true },
      ]);
      const start = conversation.messages.length;
      conversation.messages.push(...round(), ...round());
      // run.end 之后记录里存的就是这次结果的消息位置；其中一条停在提问上（老数据形态）
      const live = [
        { id: "run-live-1", time: "09:10", status: "成功", text: "本周经营复盘 关键数据", duration: "4m59s", conversationId: conversation.id, messageIndex: start + 2 },
        { id: "run-live-2", time: "09:12", status: "成功", text: "本周经营复盘 关键数据", duration: "4m59s", conversationId: conversation.id, messageIndex: start + 3 },
      ];
      task.records = [...live, ...(task.records ?? [])];
      localStorage.setItem(conversationsKey, JSON.stringify(conversations));
      localStorage.setItem(automationKey, JSON.stringify(tasks));
      return { conversationId: conversation.id, start };
    }, { conversationsKey: CONVERSATIONS_KEY, automationKey: AUTOMATION_KEY });
    assert.ok(seeded, "演示种子应已就绪");

    // 刷新触发种子对齐：落点必须各归各位，不能被序号挪走
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    const state = await page.evaluate(({ conversationsKey, automationKey }) => {
      const conversations = JSON.parse(localStorage.getItem(conversationsKey) ?? "[]");
      const tasks = JSON.parse(localStorage.getItem(automationKey) ?? "[]");
      const task = tasks.find(item => item.id === "demo-automation-2");
      const conversation = conversations.find(item => item.id === task.sourceConversationId);
      return {
        records: (task.records ?? []).map(record => ({
          id: record.id,
          status: record.status,
          messageIndex: record.messageIndex,
          text: record.text,
          role: conversation.messages[record.messageIndex]?.role,
        })),
      };
    }, { conversationsKey: CONVERSATIONS_KEY, automationKey: AUTOMATION_KEY });

    const pinned = state.records.filter(record => record.status !== "未执行");
    assert.equal(pinned.length, 4, "两条种子 + 两条立即执行都应有图钉");
    assert.equal(new Set(pinned.map(record => record.messageIndex)).size, 4, "四条记录的落点必须互不相同");
    for (const record of pinned) {
      assert.equal(record.role, "ai", `${record.id} 的落点应是结果消息`);
    }
    assert.equal(pinned.find(record => record.id === "run-live-1").messageIndex, seeded.start + 2, "立即执行的记录留在自己的结果上");
    assert.equal(pinned.find(record => record.id === "run-live-2").messageIndex, seeded.start + 5, "停在提问上的老落点顺延到自己那轮结果");

    // 逐条点图钉：高亮必须落在该记录自己的结果消息上
    assert.ok(await clickText(page, "自动化任务"), "应能进入自动化任务页");
    await waitForText(page, "每周经营复盘", 8000);
    assert.equal(await openSeedAutomationDetail(page, "每周经营复盘"), true, "应能打开任务详情");
    await waitForText(page, "执行记录", 8000);

    for (let pinIndex = 0; pinIndex < pinned.length; pinIndex += 1) {
      if (pinIndex > 0) {
        assert.ok(await clickText(page, "自动化任务"), "应能回到自动化任务页");
        await waitForText(page, "每周经营复盘", 8000);
        assert.equal(await openSeedAutomationDetail(page, "每周经营复盘"), true, "应能重新打开任务详情");
        await waitForText(page, "执行记录", 8000);
      }
      assert.ok(await clickText(page, "执行记录"), "应能切到执行记录");
      await waitForText(page, "4m59s", 8000);

      const clicked = await page.evaluate((index) => {
        const button = [...document.querySelectorAll('button[aria-label="定位到消息位置"]')][index];
        if (!(button instanceof HTMLElement)) return false;
        button.click();
        return true;
      }, pinIndex);
      assert.equal(clicked, true, `第 ${pinIndex + 1} 条记录应有定位图钉`);

      const expected = pinned[pinIndex].messageIndex;
      await page.waitForFunction((index) => {
        const body = document.querySelector(`[data-message-index="${index}"] .ai-locate-body`);
        return Boolean(body) && (body?.getAnimations?.().length ?? 0) > 0;
      }, { timeout: 8000 }, expected);

      const lit = await page.evaluate(() => {
        const index = [...document.querySelectorAll("[data-message-index]")]
          .filter(row => (row.querySelector(".ai-locate-body")?.getAnimations?.().length ?? 0) > 0)
          .map(row => Number(row.getAttribute("data-message-index")));
        return { index };
      });
      assert.deepEqual(lit.index, [expected], `第 ${pinIndex + 1} 条图钉只应高亮自己的结果（实际 ${JSON.stringify(lit.index)}）`);
      await sleep(3400);
    }

    assert.deepEqual(errors, [], "页面不应有 JS 错误");
  });
});

test("Google 后台定时图钉定位真正的 AI 结果，兼容旧 user 索引及新建会话", async () => {
  await withPage(browser,app,async({page,mock})=>{
    const owner="aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    const text="42。这是后台定时任务测试。";
    const schedule={cycle:"仅一次",weekdays:[],monthDays:[],yearMonth:12,yearDay:"26号",time:"23:37",customInterval:1,customUnit:"天",customMonthDays:[]};
    const task=(id,title,source,record,newSessionEachRun=false)=>({id,title,cycle:"仅一次",description:"验收",status:"已结束",schedule,prompt:"计算6×7",icon:"clock",sourceConversationId:source,newSessionEachRun,records:[record]});
    const record=(id,conversationId,messageIndex)=>({id,time:"23:37",status:"成功",text,duration:"3 秒",conversationId,messageIndex});
    // Production shape: creation user/process/AI, then scheduled user/AI.
    // The creation confirmation quotes the result too: a global text match
    // or equal-distance tie must never select that earlier creation response.
    const createMessages=[{role:"user",text:"帮我创建真实定时验收测试：计算6×7",instant:true},{role:"process",instant:true,preset:{summary:"创建任务",actions:[{icon:"ok",text:"设置时间"}]}},{role:"ai",text:"创建成功，执行时输出："+text,instant:true}];
    mock.cloudRows.set(owner,{revision:1,conversations:[
      {id:5,title:"真实定时验收测试",messages:[...createMessages,{role:"user",text:"计算6×7",instant:true},{role:"ai",text:"<p>"+text+"</p>",plainText:text,instant:true,bodyDone:true}]},
      {id:6,title:"新会话定时设置",messages:createMessages},
      {id:7,title:"定时结果新会话",messages:[{role:"user",text:"计算6×7",instant:true},{role:"ai",text:"<p>"+text+"</p>",plainText:text,instant:true,bodyDone:true}]},
    ]});
    mock.automationRows.set(owner,{revision:1,tasks:[task("scheduled-existing","真实定时验收测试",5,record("old-existing",5,3)),task("scheduled-new","新会话定时验收",6,record("old-new",7,0),true)]});
    await page.emulateMediaFeatures([{name:"prefers-reduced-motion",value:"reduce"}]);
    await page.evaluate(({owner,token})=>{
      localStorage.clear();localStorage.setItem("wb:login-session","google:"+owner);localStorage.setItem("wb:demo-mode","off");
      localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));
    },{owner,token:cloudTestToken(owner)});
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:15000});
    for(const [title,conversationId,index] of [["真实定时验收测试",5,4],["新会话定时验收",7,1]]){
      assert.ok(await clickText(page,"自动化任务"));
      assert.ok(await clickText(page,"已结束"));
      await waitForText(page,title);
      assert.equal(await openSeedAutomationDetail(page,title),true);
      assert.ok(await clickText(page,"执行记录"));
      await page.waitForSelector('button[aria-label="定位到消息位置"]');
      await page.click('button[aria-label="定位到消息位置"]');
      await page.waitForFunction(({conversationId,index})=>{
        const root=document.querySelector('[data-chat-scroll][data-conversation-id="'+conversationId+'"]');
        const body=root?.querySelector('[data-message-index="'+index+'"] .ai-locate-body');
        return Boolean(body)&&((body.getAnimations?.().length??0)>0||body.style.backgroundColor==="rgb(235, 244, 255)");
      },{timeout:8000},{conversationId,index});
      const lit=await page.evaluate(()=>[...document.querySelectorAll('[data-chat-scroll] [data-message-index]')].filter(row=>{const body=row.querySelector(".ai-locate-body");return body&&((body.getAnimations?.().length??0)>0||body.style.backgroundColor==="rgb(235, 244, 255)");}).map(row=>Number(row.getAttribute("data-message-index"))));
      assert.deepEqual(lit,[index],"只高亮真实后台执行结果，不高亮创建回复");
    }
  },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});

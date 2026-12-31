import assert from "node:assert/strict";
import { test } from "node:test";
import { sleep, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import { DEMO_ARTIFACT_BUNDLES } from "../../src/app/components/library-example-seeds.ts";
// 真实历史数据快照：老数据用例直接注入这些落盘数据，不用待测构造器生成输入。
import {
  intermediateQuarterMessages,
  legacyQuarterMessages,
  withTypewriterFlags,
} from "../../src/app/components/library-locate.legacy-snapshots.mjs";

let app;
let browser;
setupBrowserFixture(fixture => {
  ({ app, browser } = fixture);
});

const CONVERSATIONS_KEY = "bluecloud.demo.bluecloud.app.conversations";
const LINKS_KEY = "bluecloud.demo.bluecloud.library.source-links.v1";

async function libraryStillVisible(page) {
  return page.evaluate(() => {
    const view = document.querySelector(".library-view");
    return Boolean(view && view.getClientRects().length > 0);
  });
}
const opts = { modelAutostart: false, skipSplash: true };

async function openLibrary(page) {
  const clicked = await page.evaluate(() => {
    const target = document.querySelector('[data-sidebar-nav-item="library"]');
    if (!(target instanceof HTMLElement)) return false;
    target.click();
    return true;
  });
  assert.equal(clicked, true, "侧栏应存在资料库入口");
  await page.waitForSelector(".library-view", { timeout: 8000 });
}

/** 打开某文件的行菜单并点「定位到消息位置」。 */
async function clickLocate(page, fileName) {
  const opened = await page.evaluate((name) => {
    const rows = [...document.querySelectorAll(".library-table tbody tr")];
    const row = rows.find(node => (node.textContent || "").includes(name));
    const button = row?.querySelector(".library-row-action");
    if (!button) return false;
    button.click();
    return true;
  }, fileName);
  assert.equal(opened, true, `资料库里找不到文件：${fileName}`);
  await page.waitForSelector('[role="menuitem"]', { timeout: 5000 });
  const picked = await page.evaluate(() => {
    const item = [...document.querySelectorAll('[role="menuitem"]')]
      .find(node => (node.textContent || "").trim() === "定位到消息位置");
    if (!item) return false;
    item.click();
    return true;
  });
  assert.equal(picked, true, "行菜单里找不到「定位到消息位置」");
}

/** 按来源文本找到演示任务，返回它的 id（找不到返回 null）。 */
async function taskIdBySource(page, source) {
  return page.evaluate(({ key, source }) => {
    const links = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1") ?? "{}");
    const id = Object.values(links).find(link => link.conversationKey === source)?.conversationId;
    if (!id) return null;
    const conversations = JSON.parse(localStorage.getItem(key) ?? "[]");
    return conversations.some(item => item.id === id) ? id : null;
  }, { key: CONVERSATIONS_KEY, source });
}

/** 把某个来源任务的消息换成给定的真实历史快照，其余任务保持不动。 */
async function setTaskMessages(page, source, messages) {
  const id = await page.evaluate(({ key, source, messages }) => {
    const links = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1") ?? "{}");
    const id = Object.values(links).find(link => link.conversationKey === source)?.conversationId;
    const conversations = JSON.parse(localStorage.getItem(key) ?? "[]");
    const task = conversations.find(item => item.id === id);
    if (!task) return null;
    task.messages = messages;
    localStorage.setItem(key, JSON.stringify(conversations));
    return id;
  }, { key: CONVERSATIONS_KEY, source, messages });
  assert.ok(id, `找不到来源任务：${source}`);
  return id;
}

/** 读取某个来源任务当前落盘的消息。 */
async function readTaskMessages(page, source) {
  return page.evaluate(({ key, source }) => {
    const links = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1") ?? "{}");
    const id = Object.values(links).find(link => link.conversationKey === source)?.conversationId;
    const conversations = JSON.parse(localStorage.getItem(key) ?? "[]");
    return conversations.find(item => item.id === id)?.messages ?? null;
  }, { key: CONVERSATIONS_KEY, source });
}

/** 当前聊天区里真正带产物卡片的那条 AI 消息行（不是提到文件名的用户需求行）。 */
async function messageRowFor(page, fileName) {
  return page.evaluate((name) => {
    const rows = [...document.querySelectorAll("[data-message-index]")];
    const row = rows.find(node => (node.innerText || "").includes(name) && node.querySelector("[data-artifact-id]"));
    if (!row) return null;
    const card = row.querySelector("[data-artifact-id]");
    const rect = card.getBoundingClientRect();
    const animation = card.getAnimations()[0];
    const keyframes = animation?.effect?.getKeyframes?.() ?? [];
    const colors = keyframes.map(frame => frame.backgroundColor);
    return {
      index: Number(row.dataset.messageIndex),
      artifactId: card.dataset.artifactId ?? null,
      inViewport: rect.top >= 0 && rect.bottom <= window.innerHeight,
      animating: Boolean(animation),
      // 浅蓝 → 灰 → 浅蓝 → 灰：两次闪烁，只作用在卡片上
      blink: colors.filter(color => /235, 244, 255|#EBF4FF/i.test(color ?? "")).length >= 2
        && colors.some(color => /247, 247, 247|#f7f7f7/i.test(color ?? "")),
      rowAnimating: row.getAnimations().length > 0,
    };
  }, fileName);
}

test("演示种子：资料库文件全部来自 AI 产物，对话是需求→执行过程→回复", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    await openLibrary(page);

    const snapshot = await page.evaluate((key) => {
      const conversations = JSON.parse(localStorage.getItem(key) || "[]");
      const links = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1") || "{}");
      return { conversations, links };
    }, CONVERSATIONS_KEY);
    const attachments = snapshot.conversations.flatMap(item => item.messages.flatMap(message => message.attachments ?? []));
    assert.deepEqual(attachments, [], "演示资料库不应出现用户上传附件");

    for (const [fileId, link] of Object.entries(snapshot.links)) {
      const task = snapshot.conversations.find(item => item.id === link.conversationId);
      assert.ok(task, `${fileId}: 来源任务应存在`);
      assert.deepEqual(task.messages.slice(0, 2).map(item => item.role), ["user", "process"], "先需求后执行过程");
      const target = task.messages[link.messageIndex];
      assert.equal(target.role, "ai", `${fileId}: 必须定位到 AI 回复`);
      assert.ok(target.artifacts?.some(artifact => artifact.id === link.fileRef), `${fileId}: 锚点应在产物上`);
      assert.equal(task.messages[link.messageIndex - 2]?.role, "user", `${fileId}: AI 回复前应有用户需求`);
      assert.equal(task.messages[link.messageIndex - 1]?.role, "process", `${fileId}: AI 回复前应有执行过程`);
    }
  }, opts);
});

test("老演示数据升级：真实第 1 代种子升级为每份产物一轮对话，已删任务不复活", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    await openLibrary(page);

    // 注入历史真实落盘数据：季度经营复盘是第 1 代种子；数据看板搭建整条任务被用户删掉。
    await setTaskMessages(page, "季度经营复盘", legacyQuarterMessages);
    const removedId = await page.evaluate((key) => {
      const links = JSON.parse(localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1"));
      const id = Object.values(links).find(link => link.conversationKey === "数据看板搭建")?.conversationId;
      const conversations = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify(conversations.filter(item => item.id !== id)));
      return id;
    }, CONVERSATIONS_KEY);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    const after = await readTaskMessages(page, "季度经营复盘");
    assert.ok(after, "任务应仍然存在");
    // 三份文件各一轮：用户需求 → 执行过程 → AI 产物
    assert.equal(after.length, 9, "未改动的真实旧种子应升级成每份产物一轮对话");
    assert.deepEqual(after.map(message => message.role), [
      "user", "process", "ai", "user", "process", "ai", "user", "process", "ai",
    ]);
    assert.match(after[0].text, /项目方案\.pdf/, "升级后保留每份产物的用户需求");
    assert.equal(after[2].artifacts[0].id, "demo-lib-file-example-file:项目方案.pdf", "产物锚点保持稳定");
    assert.equal(after[2].artifacts[0].extension, "pdf");
    // 升级后资料库文件一律来自 AI 产物，不再残留用户上传消息。
    assert.equal(after.some(message => message.attachments?.length), false, "升级后不应保留用户附件");
    assert.equal(after.filter(message => message.role === "ai").length, 3, "每份产物一条 AI 回复");

    // 已删除任务不应复活。
    const ids = await page.evaluate(key => JSON.parse(localStorage.getItem(key)).map(item => item.id), CONVERSATIONS_KEY);
    assert.equal(ids.includes(removedId), false, "已删除任务不应复活");

    // 升级后仍能定位到 AI 产物卡片。
    await openLibrary(page);
    await clickLocate(page, "项目方案.pdf");
    await page.waitForSelector("[data-chat-scroll]", { timeout: 8000 });
    await sleep(500);
    assert.ok(await messageRowFor(page, "项目方案.pdf"), "老数据升级后应定位到 AI 产物消息");
    assert.match(await page.$eval("[data-chat-scroll]", node => node.innerText), /用时 \d+ 秒/,
      "老任务应补上 AI 执行过程");
  }, opts);
});

test("上一版演示数据（一条需求+连续多条AI回复）会升级为一条消息一条回复", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    await openLibrary(page);

    // 注入上一版的真实落盘数据：一条需求 + 一条执行过程 + N 条连续 AI 回复。
    await setTaskMessages(page, "季度经营复盘", intermediateQuarterMessages);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });

    const after = await readTaskMessages(page, "季度经营复盘");
    assert.ok(after);
    assert.equal(after.length, 9, "连续 AI 回复应升级成每份产物一轮对话");
    assert.deepEqual(after.map(message => message.role), [
      "user", "process", "ai", "user", "process", "ai", "user", "process", "ai",
    ], "每份产物都要有自己的需求与执行过程");
    assert.match(after[0].text, /项目方案\.pdf/);
    assert.match(after[3].text, /年度经营分析报告\.pdf/);
    assert.match(after[6].text, /第三季度工作汇报\.pptx/);
    assert.equal(after[2].artifacts[0].name, "项目方案.pdf");
    assert.equal(after[5].artifacts[0].name, "年度经营分析报告.pdf");
    assert.equal(after[8].artifacts[0].name, "第三季度工作汇报.pptx");

    await openLibrary(page);
    await clickLocate(page, "年度经营分析报告.pdf");
    await page.waitForSelector("[data-chat-scroll]", { timeout: 8000 });
    await sleep(500);
    assert.ok(await messageRowFor(page, "年度经营分析报告.pdf"), "升级后仍能正常定位到产物卡片");
  }, opts);
});

test("老数据执行过程/产物其它字段被改过时保留原样，不升级覆盖、不伪造不复活", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    await openLibrary(page);

    // 每轮都在真实历史快照上只改一处，验证「改过就不升级」。

    // ① 执行过程字段被改：文案与进度都不是历史种子里的值。
    const processEdited = intermediateQuarterMessages.map((message, index) => (index === 1
      ? { ...message, preset: { ...message.preset, running: "用户改过的执行文案" }, progress: { shown: 99, batchStart: 99 } }
      : message));
    await setTaskMessages(page, "季度经营复盘", processEdited);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    assert.deepEqual(await readTaskMessages(page, "季度经营复盘"), processEdited,
      "执行过程被改过的任务应原样保留，不升级覆盖");

    // ② 产物字段被改：扩展名与额外字段。
    const artifactEdited = intermediateQuarterMessages.map(message => (message.artifacts
      ? { ...message, artifacts: [{ ...message.artifacts[0], extension: "docx", note: "用户备注" }] }
      : message));
    await setTaskMessages(page, "季度经营复盘", artifactEdited);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    assert.deepEqual(await readTaskMessages(page, "季度经营复盘"), artifactEdited,
      "产物字段被改过的任务应原样保留");

    // ③ 第 1 代种子：改过文案并删掉一条消息。
    const legacyTruncated = legacyQuarterMessages.slice(1).map(message => ({ ...message, text: "用户改过的文案" }));
    await setTaskMessages(page, "季度经营复盘", legacyTruncated);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    const keptMessages = await readTaskMessages(page, "季度经营复盘");
    assert.deepEqual(keptMessages, legacyTruncated, "被删消息的任务不应复活内容");
    assert.equal(keptMessages.length, legacyTruncated.length, "不应追加伪造的 AI 回复或执行过程");

    // ④ 只是点开过任务（应用补了 needsTypewriter）不算修改：仍应正常升级。
    await setTaskMessages(page, "季度经营复盘", withTypewriterFlags(legacyQuarterMessages));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    assert.equal((await readTaskMessages(page, "季度经营复盘")).length, 9,
      "展示标记不该阻止未修改的旧任务升级");

    // ⑤ 产物上新增 previewUrl（渲染层才有的视图字段）：不在历史产物的位置上，
    // 不能被归一化掉，任务必须原样保留。
    const artifactWithPreview = legacyQuarterMessages.map(message => (message.artifacts
      ? { ...message, artifacts: [{ ...message.artifacts[0], previewUrl: "blob:http://localhost/preview" }] }
      : message));
    await setTaskMessages(page, "季度经营复盘", artifactWithPreview);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    assert.deepEqual(await readTaskMessages(page, "季度经营复盘"), artifactWithPreview,
      "产物上新增 previewUrl 的任务应原样保留，不升级覆盖");

    // ⑥ 消息 / 产物上出现 needsTypewriter: true：历史流程只写回 false，这属于用户改过。
    const withTypewriterTrue = legacyQuarterMessages.map(message => ({
      ...message,
      ...(message.artifacts
        ? { artifacts: [{ ...message.artifacts[0], needsTypewriter: true }] }
        : { needsTypewriter: true }),
    }));
    await setTaskMessages(page, "季度经营复盘", withTypewriterTrue);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    assert.deepEqual(await readTaskMessages(page, "季度经营复盘"), withTypewriterTrue,
      "needsTypewriter: true 不属于历史流程写的值，应原样保留");
  }, opts);
});

test("旧版无新增组：未改任务保留原ID与旧轮次，再添加2/3/8真实组；已改或已删不补", {timeout:120000}, async()=>{
  await withPage(browser,app,async({page})=>{
    await page.evaluate(()=>localStorage.clear());
    await page.reload({waitUntil:"domcontentloaded"});
    await page.waitForSelector('textarea[placeholder="描述任务"]');
    const previous=await page.evaluate(({bundles,oldQuarter,key,linksKey})=>{
      const tasks=JSON.parse(localStorage.getItem(key));
      const links=JSON.parse(localStorage.getItem(linksKey));
      const previous=[];
      for(const bundle of bundles){
        const ids=bundle.files.map(name=>"example-file:"+name);
        const task=tasks.find(t=>t.id===links[ids[0]].conversationId);
        const originalLinks=Object.fromEntries(Object.entries(links).filter(([id,l])=>l.conversationId===task.id&&!ids.includes(id)));
        const messages=task.messages.slice(0,-3);
        previous.push({id:task.id,source:bundle.title,messages,originalLinks});
        task.messages=bundle.title==="季度经营复盘"?oldQuarter:messages;
        for(const id of ids)delete links[id];
      }
      localStorage.setItem(key,JSON.stringify(tasks));localStorage.setItem(linksKey,JSON.stringify(links));
      localStorage.removeItem("bluecloud.demo.bluecloud.demoArtifactBundleSeededV1");
      return previous;
    },{bundles:DEMO_ARTIFACT_BUNDLES,oldQuarter:legacyQuarterMessages,key:CONVERSATIONS_KEY,linksKey:LINKS_KEY});
    await page.reload({waitUntil:"domcontentloaded"});await page.waitForSelector('textarea[placeholder="描述任务"]');
    const after=await page.evaluate(({key,linksKey})=>({tasks:JSON.parse(localStorage.getItem(key)),links:JSON.parse(localStorage.getItem(linksKey))}),{key:CONVERSATIONS_KEY,linksKey:LINKS_KEY});
    for(const bundle of DEMO_ARTIFACT_BUNDLES){
      const old=previous.find(item=>item.source===bundle.title);
      const task=after.tasks.find(item=>item.id===old.id);
      assert.ok(task);
      assert.deepEqual(task.messages.slice(0,-3),old.messages,"旧轮次须保留或按现有严格历史规则恢复，不受新增组影响");
      assert.equal(task.messages.length,old.messages.length+3);
      const cardMessage=task.messages.at(-1);assert.equal(cardMessage.role,"ai");
      assert.deepEqual(cardMessage.artifacts.map(a=>a.name),bundle.files);
      for(const name of bundle.files){
        const id="example-file:"+name,l=after.links[id];assert.equal(l.conversationId,old.id);
        assert.equal(l.messageIndex,task.messages.length-1);assert.ok(cardMessage.artifacts.some(a=>a.id===l.fileRef));
      }
      for(const [id,oldLink] of Object.entries(old.originalLinks)){
        assert.equal(after.links[id].fileRef,oldLink.fileRef);assert.equal(after.links[id].conversationId,oldLink.conversationId);
      }
    }
    await page.reload({waitUntil:"domcontentloaded"});await page.waitForSelector('textarea[placeholder="描述任务"]');
    const again=await page.evaluate(({key,linksKey})=>({tasks:JSON.parse(localStorage.getItem(key)),links:JSON.parse(localStorage.getItem(linksKey))}),{key:CONVERSATIONS_KEY,linksKey:LINKS_KEY});
    for(const old of previous)assert.deepEqual(again.tasks.find(t=>t.id===old.id).messages,after.tasks.find(t=>t.id===old.id).messages);
    // A pre-bundle version with edited original content must remain intact.
    const edited=await page.evaluate(({key,linksKey,bundles})=>{
      const tasks=JSON.parse(localStorage.getItem(key)),links=JSON.parse(localStorage.getItem(linksKey));
      const bundle=bundles[0],ids=bundle.files.map(n=>"example-file:"+n);
      const task=tasks.find(t=>t.id===links[ids[0]].conversationId);
      task.messages=task.messages.slice(0,-3);
      task.messages[0]={...task.messages[0],text:"用户编辑的原需求"};
      for(const id of ids)delete links[id];
      localStorage.setItem(key,JSON.stringify(tasks));localStorage.setItem(linksKey,JSON.stringify(links));
      localStorage.removeItem("bluecloud.demo.bluecloud.demoArtifactBundleSeededV1");
      return {id:task.id,messages:task.messages,ids};
    },{key:CONVERSATIONS_KEY,linksKey:LINKS_KEY,bundles:DEMO_ARTIFACT_BUNDLES});
    await page.reload({waitUntil:"domcontentloaded"});await page.waitForSelector('textarea[placeholder="描述任务"]');
    const kept=await page.evaluate(({key,linksKey,id})=>({task:JSON.parse(localStorage.getItem(key)).find(t=>t.id===id),links:JSON.parse(localStorage.getItem(linksKey))}),{key:CONVERSATIONS_KEY,linksKey:LINKS_KEY,id:edited.id});
    assert.deepEqual(kept.task.messages,edited.messages);
    for(const id of edited.ids)assert.equal(kept.links[id],undefined,"不为已改原任务补假关联");
  },{...opts,isolated:true});
});

test("初始化失败：关联写失败时明确提示并回滚任务，不留孤儿关联", { timeout: 120000 }, async () => {
  await withPage(browser, app, async ({ page }) => {
    await page.evaluateOnNewDocument(() => {
      const nativeSet = Storage.prototype.setItem;
      Storage.prototype.setItem = function patchedSet(key, value) {
        if (this === window.localStorage
          && key === "bluecloud.demo.bluecloud.library.source-links.v1"
          && window.sessionStorage.getItem("wb:fail-links") === "1") throw new Error("quota");
        return nativeSet.call(this, key, value);
      };
    });
    await page.evaluate(() => localStorage.clear());
    await page.evaluate(() => sessionStorage.removeItem("wb:fail-links"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    await openLibrary(page);
    assert.ok(await page.evaluate(() => localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1")));

    const before = await page.evaluate((key) => localStorage.getItem(key), CONVERSATIONS_KEY);
    await page.evaluate(() => sessionStorage.setItem("wb:fail-links", "1"));
    await page.evaluate(() => localStorage.removeItem("bluecloud.demo.bluecloud.library.source-links.v1"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    await waitForText(page, "资料库来源未初始化", 8000);
    assert.equal(await page.evaluate(() => localStorage.getItem("bluecloud.demo.bluecloud.library.source-links.v1")), null,
      "失败的关联不应落盘");
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), CONVERSATIONS_KEY), before,
      "任务列表应回滚到写入前内容，不覆盖用户已有任务");

    // 故障解除后再次进入，初始化应恢复正常。
    await page.evaluate(() => sessionStorage.removeItem("wb:fail-links"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('textarea[placeholder="描述任务"]', { timeout: 10000 });
    await openLibrary(page);
    await clickLocate(page, "项目方案.pdf");
    await waitForText(page, "项目方案.pdf", 8000);
    assert.ok(await messageRowFor(page, "项目方案.pdf"), "恢复后应能正常定位");
  }, opts);
});


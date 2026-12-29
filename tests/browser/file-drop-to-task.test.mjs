import assert from "node:assert/strict";
import { test } from "node:test";
import { rm, truncate } from "node:fs/promises";
import { makeFixtureFiles, sleep, waitForHome, waitForText, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
import { attachmentNames, inputValue, typeIntoInput, clickSelector } from "./support/task-draft-helpers.mjs";

let app,browser;
setupBrowserFixture(fixture=>({app,browser}=fixture));

test("外部文件拖入仅主内容毛玻璃，导航任务灰底，释放正确草稿且复用校验",async()=>{
  const {dir,paths}=makeFixtureFiles(["首页原稿.txt","指定任务.txt","项目子任务.txt","不支持.exe","超限.txt"]);
  await truncate(paths[4],21*1024*1024);
  try{await withPage(browser,app,async({page,mock,errors})=>{
    await waitForHome(page);await typeIntoInput(page,"首页草稿不迁移");
    const client=await page.createCDPSession();
    const center=async selector=>page.$eval(selector,n=>{const r=n.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};});
    const drag=async(type,point,files)=>client.send("Input.dispatchDragEvent",{type,...point,data:{items:[],files,dragOperationsMask:1}});
    const begin=async(point,files)=>{await drag('dragEnter',point,files);await drag('dragOver',point,files);};
    const main=await center('.chat-layout');
    await begin(main,[paths[0]]);
    await page.waitForSelector('[data-file-drop-overlay]');
    const geometry=await page.$eval('[data-file-drop-overlay]',el=>{const r=el.getBoundingClientRect(),main=el.parentElement.getBoundingClientRect(),side=document.querySelector('.sidebar-shell').getBoundingClientRect(),img=el.querySelector('img'),i=img.getBoundingClientRect();return {same:r.x===main.x&&r.y===main.y&&r.width===main.width&&r.height===main.height,notSidebar:r.x>=side.right-1,blur:getComputedStyle(el).backdropFilter,icon:[i.width,i.height,img.complete,img.naturalWidth],text:el.innerText};});
    assert.equal(geometry.same,true);assert.equal(geometry.notSidebar,true);assert.match(geometry.blur,/blur\(35px\)/);assert.deepEqual(geometry.icon,[80,80,true,80]);assert.match(geometry.text,/松手即可上传文件/);assert.match(geometry.text,/pdf、ppt、pptx≤100M/);
    await drag('drop',main,[paths[0]]);await page.waitForSelector('[data-file-drop-overlay]',{hidden:true});await page.waitForFunction(()=>document.querySelector('button[aria-label="移除附件 首页原稿.txt"]')||[...document.querySelectorAll('button[aria-label^="移除附件"]')].some(x=>x.getAttribute('aria-label').includes('首页原稿.txt')));
    const pinned='[data-sidebar-pinned-task="9101"]';const taskPoint=await center(pinned);
    await begin(main,[paths[1]]);await page.waitForSelector('[data-file-drop-overlay]');await drag('dragOver',taskPoint,[paths[1]]);
    await page.waitForSelector(`${pinned}[data-sidebar-file-drop-target]`);await page.waitForSelector('[data-file-drop-overlay]',{hidden:true});await page.waitForFunction(s=>getComputedStyle(document.querySelector(s)).backgroundColor==='rgba(24, 24, 24, 0.04)',{timeout:1500},pinned);assert.equal(await page.$eval(pinned,n=>getComputedStyle(n).backgroundColor),'rgba(24, 24, 24, 0.04)');
    await drag('drop',taskPoint,[paths[1]]);await page.waitForSelector('[data-chat-scroll][data-conversation-id="9101"]');await sleep(100);assert.deepEqual(await attachmentNames(page),['指定任务.txt']);assert.equal(await inputValue(page),'');
    assert.equal(await page.$('[data-sidebar-file-drop-target]'),null);
    const project='[data-sidebar-drop-zone="project:9002"] [data-sidebar-drag-row^="project:"]';const projectPoint=await center(project);
    await begin(projectPoint,[paths[2]]);assert.equal(await page.$('[data-sidebar-file-drop-target]'),null);assert.equal(await page.$('[data-file-drop-overlay]'),null);await drag('drop',projectPoint,[paths[2]]);await sleep(100);assert.ok(await page.$('[data-chat-scroll][data-conversation-id="9101"]'));assert.deepEqual(await attachmentNames(page),['指定任务.txt']);
    await clickSelector(page,project);const child='[data-sidebar-project-task="9104"]';await page.waitForSelector(child,{visible:true});const childPoint=await center(child);
    await begin(childPoint,[paths[2],paths[3],paths[4]]);await page.waitForSelector(`${child}[data-sidebar-file-drop-target]`);await drag('drop',childPoint,[paths[2],paths[3],paths[4]]);await page.waitForSelector('[data-chat-scroll][data-conversation-id="9104"]');await waitForText(page,'1 个文件的格式不支持');await waitForText(page,'1 个文件超过大小限制');assert.deepEqual(await attachmentNames(page),['项目子任务.txt']);assert.equal(mock.calls.length,0);
    await clickSelector(page,pinned);assert.deepEqual(await attachmentNames(page),['指定任务.txt']);
    await clickSelector(page,'[data-sidebar-new-task]'); // 新任务入口的 aria 文案用真实页面兜底
    if(!(await page.$('[data-home-view]'))) await page.evaluate(()=>[...document.querySelectorAll('button,[role="button"]')].find(n=>n.getAttribute('aria-label')==='新任务'||n.textContent.trim()==='新任务')?.click());
    await waitForHome(page);assert.equal(await inputValue(page),'首页草稿不迁移');assert.deepEqual(await attachmentNames(page),['首页原稿.txt']);assert.deepEqual(errors,[]);
  },{isolated:true,skipSplash:true});}finally{await rm(dir,{recursive:true,force:true});}
});

test("外部文件靠导航边缘持续双向滚动，仅真实任务落点反馈，取消后恢复hover",async()=>{
  const {dir,paths}=makeFixtureFiles(["边缘文件.txt"]);
  try{await withPage(browser,app,async({page,mock,errors})=>{
    await waitForHome(page);
    const client=await page.createCDPSession();
    const center=async selector=>page.$eval(selector,n=>{const r=n.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};});
    const drag=async(type,point)=>client.send("Input.dispatchDragEvent",{type,...point,data:{items:[],files:paths,dragOperationsMask:1}});
    const state=()=>page.$eval('.sidebar-scroll',s=>{const r=s.getBoundingClientRect();return {x:r.left+48,top:r.top,bottom:r.bottom,mid:(r.top+r.bottom)/2,scroll:s.scrollTop,max:s.scrollHeight-s.clientHeight,right:r.right};});
    const waitMoved=async(start,direction,amount=100)=>page.waitForFunction(({start,direction,amount})=>direction*(document.querySelector('.sidebar-scroll').scrollTop-start)>amount,{timeout:10000},{start,direction,amount});
    const stable=async()=>{await sleep(80);const n=(await state()).scroll;await sleep(150);assert.equal((await state()).scroll,n,"非边缘与取消均停止滚动");};
    await page.$eval('.sidebar-scroll',s=>s.scrollTop=s.scrollHeight);await sleep(100);
    let s=await state();assert.ok(s.max>100,"演示侧栏可滚动");const first=s.scroll;
    await drag('dragEnter',{x:s.x,y:s.top+5});await drag('dragOver',{x:s.x,y:s.top+5});await page.waitForSelector('[data-sidebar-item-dragging]');await waitMoved(first,-1,180);
    s=await state();await drag('dragOver',{x:s.x,y:s.mid});await stable();
    s=await state();await drag('dragOver',{x:s.x,y:s.bottom-5});await waitMoved(s.scroll,1,100);
    s=await state();await drag('dragOver',{x:s.right+80,y:s.mid});await stable();assert.ok(await page.$('[data-file-drop-overlay]'));
    s=await state();await drag('dragOver',{x:s.x,y:s.top+5});await page.waitForFunction(()=>document.querySelector('.sidebar-scroll').scrollTop<=1,{timeout:10000});
    const nav='[data-sidebar-nav-item="automation"]',np=await center(nav);await drag('dragOver',np);await page.waitForSelector('[data-file-drop-overlay]',{hidden:true});assert.equal(await page.$('[data-sidebar-file-drop-target]'),null);assert.equal(await page.$eval(nav,n=>getComputedStyle(n).pointerEvents),'none',"非投放栏目禁用hover命中");
    const pinned='[data-sidebar-pinned-task="9101"]',pt=await center(pinned);await drag('dragOver',pt);await page.waitForSelector(pinned+'[data-sidebar-file-drop-target]');await page.waitForFunction(s=>getComputedStyle(document.querySelector(s)).backgroundColor==='rgba(24, 24, 24, 0.04)',{timeout:1500},pinned);
    await drag('drop',pt);await page.waitForSelector('[data-chat-scroll][data-conversation-id="9101"]');assert.deepEqual(await attachmentNames(page),['边缘文件.txt']);await page.waitForSelector('[data-sidebar-item-dragging]',{hidden:true});assert.notEqual(await page.$eval(nav,n=>getComputedStyle(n).pointerEvents),'none');
    await page.$eval('.sidebar-scroll',s=>s.scrollTop=s.scrollHeight);s=await state();await drag('dragEnter',{x:s.x,y:s.top+5});await drag('dragOver',{x:s.x,y:s.top+5});await waitMoved(s.scroll,-1);await page.keyboard.press('Escape');await drag('dragCancel',{x:s.x,y:s.top+5});await page.waitForSelector('[data-sidebar-item-dragging]',{hidden:true});await stable();assert.equal(await page.$('[data-sidebar-file-drop-target]'),null);assert.equal(mock.calls.length,0);assert.deepEqual(errors,[]);
  },{isolated:true,skipSplash:true});}finally{await rm(dir,{recursive:true,force:true});}
});

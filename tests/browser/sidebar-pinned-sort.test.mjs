import assert from "node:assert/strict";
import { test } from "node:test";
import { withPage, cloudTestToken, sleep } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
let app,browser;
setupBrowserFixture(fixture=>({app,browser}=fixture));
const A="aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",B="bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const menu="[data-sidebar-pinned-sort-menu]",trigger="[data-sidebar-pinned-sort-trigger]";
const keys=page=>page.$$eval("[data-sidebar-pinned-entry]",nodes=>nodes.map(n=>n.dataset.sidebarPinnedEntry));
async function select(page,mode) {
  const el=await page.$(trigger);
  await page.hover("[data-sidebar-pinned] [data-sidebar-drop-ignore]");
  await el.click();
  await page.waitForSelector(menu);
  const selected=await page.$eval(menu,node=>({
    checked:[...node.querySelectorAll('[role="menuitemradio"]')].filter(row=>row.getAttribute("aria-checked")==="true").length,
    width:node.getBoundingClientRect().width,
    gap:node.getBoundingClientRect().top-document.querySelector("[data-sidebar-pinned-sort-trigger]").getBoundingClientRect().bottom,
    dx:node.getBoundingClientRect().left-document.querySelector("[data-sidebar-pinned-sort-trigger]").getBoundingClientRect().left,
  }));
  assert.deepEqual(selected,{checked:1,width:192,gap:4,dx:0});
  await page.click(`${menu} [role="menuitemradio"]:nth-of-type(${mode==="manual"?2:1})`);
  await page.waitForFunction(selector=>!document.querySelector(selector),{},menu);
}
async function drag(page,source,target,edge="before",manual=true) {
  const src=await page.$(source),dst=await page.$(target);
  assert.ok(src&&dst, source+" "+target);
  await src.evaluate(n=>n.scrollIntoView({block:"nearest"}));
  const a=await src.boundingBox(),b=await dst.boundingBox();
  await page.mouse.move(a.x+45,a.y+a.height/2);
  await page.mouse.down();
  await page.mouse.move(b.x+45,b.y+(edge==="before"?5:b.height-5),{steps:12});
  await page.waitForSelector("[data-sidebar-drag-clone]");
  if(manual) {
    await page.waitForSelector("[data-sidebar-pinned-drop-indicator]");
    assert.equal(await page.$eval("[data-sidebar-pinned]",n=>getComputedStyle(n).backgroundColor),"rgba(0, 0, 0, 0)");
    const layers=await page.evaluate(()=>{
      const line=document.querySelector("[data-sidebar-pinned-drop-indicator]"),heading=document.querySelector("[data-sidebar-pinned] [data-sidebar-drop-ignore]");
      return {line:Number(getComputedStyle(line).zIndex),heading:Number(getComputedStyle(heading).zIndex),triangles:[...line.querySelectorAll("img")].map(img=>({width:img.getBoundingClientRect().width,height:img.getBoundingClientRect().height,loaded:img.complete&&img.naturalWidth>0}))};
    });
    assert.ok(layers.line>layers.heading,"首项插入线必须在吸顶标题上方，不能遮去半个箭头");
    assert.equal(layers.triangles.length,2);
    assert.ok(layers.triangles.every(img=>img.loaded&&img.width>0&&img.height>0));
  }else{
    assert.ok(await page.$eval("[data-sidebar-pinned]",n=>n.classList.contains("bg-[var(--bc-bg-gray-default)]")));
    assert.equal(await page.$("[data-sidebar-pinned-drop-indicator]"),null);
  }
  await page.mouse.up();
  await page.waitForFunction(()=>!document.querySelector("[data-sidebar-drag-clone]"));
}
const opts={isolated:true,skipSplash:true};
test("普通、待确认和置顶任务行的更多按钮不重复叠加行底色", async()=>{
  await withPage(browser, app, async ({page}) => {
    await page.waitForSelector('[data-sidebar-task-row]');
    const rows=await page.$$eval('[data-sidebar-task-row]', nodes=>nodes.slice(0,7).map(node=>`[data-sidebar-task-row="${node.dataset.sidebarTaskRow}"]`));
    assert.ok(rows.length>=4);
    const pinned=await page.$('[data-sidebar-pinned-task]');
    if(pinned) rows.push(await pinned.evaluate(node=>`[data-sidebar-pinned-task="${node.dataset.sidebarPinnedTask}"]`));
    for(const sel of rows){
      const row=await page.$(sel);
      await row.evaluate(node=>node.scrollIntoView({block:"center"}));
      const r=await row.boundingBox();
      await page.mouse.move(r.x+20,r.y+r.height/2);
      const more=`${sel} button[aria-label="任务更多操作"]`;
      await page.waitForSelector(more,{visible:true});
      const state=await page.$eval(more, b=>({bg:getComputedStyle(b).backgroundColor,slot:getComputedStyle(b.parentElement).backgroundColor,radius:getComputedStyle(b).borderRadius}));
      assert.deepEqual(state,{bg:"rgba(0, 0, 0, 0)",slot:"rgba(0, 0, 0, 0)",radius:"4px"},sel);
      await page.hover(more);
      await page.waitForFunction(s=>getComputedStyle(document.querySelector(s)).backgroundColor==="rgba(24, 24, 24, 0.06)",{},more);
      await page.mouse.move(4,4);
    }
  }, {isolated:true,skipSplash:true});
});

test("演示: 标题无hover底、排序菜单与手动跨组插入/项目重排、切回记忆、刷新还原",async()=>{
 await withPage(browser,app,async({page})=>{
   await page.waitForSelector("[data-sidebar-pinned-task='9101']");
   const original=await keys(page);
   const add="[data-sidebar-drop-ignore] [aria-label='新建项目']", fold="[aria-label='折叠所有项目']", projectHeader="[data-sidebar-drop-ignore]:has([aria-label='新建项目'])";
   const geometry=selector=>page.$eval(selector,node=>({x:node.getBoundingClientRect().x,opacity:getComputedStyle(node).opacity}));
   await page.mouse.move(450,500);
   await page.waitForFunction(s=>getComputedStyle(document.querySelector(s)).opacity==="0",{},add);
   const rightmost=(await geometry(add)).x;
   await page.click("[data-sidebar-pinned-project='9001']");
   await page.waitForSelector("[data-sidebar-pinned-project-task]");
   assert.equal(await page.$(fold), null, "置顶项目单独展开时，普通项目分组没有折叠入口");
   await page.click("[data-sidebar-drag-row='project:9002']");
   await page.waitForSelector(fold);
   await page.mouse.move(450,500);
   await page.waitForFunction(s=>getComputedStyle(document.querySelector(s)).opacity==="0",{},add);
   assert.equal((await geometry(fold)).x,rightmost,"折叠入口常驻最右");
   await page.hover(projectHeader);
   await page.waitForFunction(s=>getComputedStyle(document.querySelector(s)).opacity==="1",{},add);
   assert.equal((await geometry(fold)).x,rightmost,"悬停显示加号时折叠位置不移动");
   assert.equal((await geometry(add)).x,rightmost-32,"两个图标间保持原8px间距");
   await page.mouse.move(450,500);
   await page.waitForFunction(s=>getComputedStyle(document.querySelector(s)).opacity==="0",{},add);
   await page.focus(add);
   await page.waitForFunction(s=>getComputedStyle(document.querySelector(s)).opacity==="1",{},add);
   await page.click(add);
   await page.waitForSelector('input[placeholder="请输入项目名称"]');
   await page.keyboard.press("Escape");
   await page.waitForFunction(()=>!document.querySelector('input[placeholder="请输入项目名称"]'));
   const separator='[role="separator"][aria-label="调整侧边栏宽度"]';
   await page.focus(separator);await page.keyboard.down("Shift");await page.keyboard.press("ArrowLeft");await page.keyboard.up("Shift");
   await page.waitForFunction(s=>document.querySelector(s).getAttribute("aria-valuenow")==="200",{},separator);
   await page.hover(projectHeader);
   await page.waitForFunction(s=>getComputedStyle(document.querySelector(s)).opacity==="1",{},add);
   assert.equal((await geometry(fold)).x-(await geometry(add)).x,32);
   await page.focus(separator);await page.keyboard.press("Home");
   await page.waitForFunction(s=>document.querySelector(s).getAttribute("aria-valuenow")==="240",{},separator);
   // Heading actions and nested actions use one translucent Hover state.
   for(const dark of [false,true]){
     await page.evaluate(value=>document.documentElement.classList.toggle("dark",value),dark);
     const color=async selector=>{
       await page.hover(selector);const expected=dark?"rgba(250, 250, 250, 0.12)":"rgba(24, 24, 24, 0.06)";await page.waitForFunction((s,color)=>getComputedStyle(document.querySelector(s)).backgroundColor===color,{},selector,expected);
       return page.$eval(selector,n=>getComputedStyle(n).backgroundColor);
     };
     const rowColor=await color("[data-sidebar-drag-row='project:9002']");
     for(const selector of ["[data-sidebar-drop-ignore] [aria-label='新建项目']","[aria-label='折叠所有项目']",trigger]) assert.equal(await color(selector),rowColor);
     await page.hover("[data-sidebar-drag-row='project:9002']");
     await page.hover("[data-sidebar-drag-row='project:9002'] [aria-label='项目更多操作']");
     assert.equal(await page.$eval("[data-sidebar-drag-row='project:9002'] [aria-label='项目更多操作']",n=>getComputedStyle(n).backgroundColor),dark?"rgba(250, 250, 250, 0.12)":"rgba(24, 24, 24, 0.06)");
   }
   await page.evaluate(()=>document.documentElement.classList.remove("dark"));
   await page.click(fold);
   await page.waitForFunction(s=>!document.querySelector(s),{},fold);
   assert.ok(await page.$("[data-sidebar-pinned-project-task]"), "普通项目折叠入口不应收起置顶项目");
   await page.click("[data-sidebar-pinned-project='9001']");
   await page.waitForFunction(()=>!document.querySelector("[data-sidebar-pinned-project-task]"));
   await page.hover(projectHeader);
   await page.waitForFunction(s=>getComputedStyle(document.querySelector(s)).opacity==="1",{},add);
   assert.equal((await geometry(add)).x,rightmost,"无折叠入口时加号占最右位置");
   const header=await page.$("[data-sidebar-pinned] [data-sidebar-drop-ignore] > button");
   await header.hover();
   assert.equal(await header.evaluate(n=>getComputedStyle(n).backgroundColor),"rgba(0, 0, 0, 0)");
   await select(page,"manual");
   await drag(page,"[data-sidebar-drag-row='task:9106']","[data-sidebar-pinned-target='task:9101']");
   assert.deepEqual(await keys(page),["task:9106",...original]);
   await drag(page,"[data-sidebar-drag-row='project:9001']","[data-sidebar-pinned-target='task:9106']");
   const manual=["project:9001","task:9106","task:9101"];
   assert.deepEqual(await keys(page),manual);
   await select(page,"recent");
   assert.notDeepEqual(await keys(page),manual);
   await select(page,"manual");
   assert.deepEqual(await keys(page),manual);
   await drag(page,"[data-sidebar-drag-row='project:9001']","[data-sidebar-pinned-target='task:9101']","after");
   assert.deepEqual(await keys(page),["task:9106","task:9101","project:9001"]);
   await page.reload({waitUntil:"domcontentloaded"});
   await page.waitForSelector("[data-sidebar-pinned-task='9101']");
   assert.deepEqual(await keys(page),original);
 },{...opts,path:"?demo=sidebar"});
});
const project=id=>({id,name:"项目"+id,instruction:"",pinned:true,files:{sources:[],artifacts:[]}});
const task=(id,at,pinned=true,projectId)=>({id,title:"任务"+id,pinned,projectId,createdAt:10,messages:[{role:"user",text:"测试",at},{role:"ai",text:"结果",at:at+1,instant:true}]});
async function login(page,owner) {
 await page.evaluate(({owner,token})=>{
   localStorage.setItem("wb:login-session","google:"+owner);
   localStorage.setItem("wb:demo-mode","off");
   localStorage.setItem("wb:model-access",JSON.stringify({token,expiresAt:Date.now()+3600000}));
 },{owner,token:cloudTestToken(owner)});
 await page.reload({waitUntil:"domcontentloaded"});
 await page.waitForSelector("[data-sidebar-pinned-task='11']");
}
test("Google: 真实消息时间混排、项目上移、手动和账号隔离及刷新、取消置顶",async()=>{
 await withPage(browser,app,async({page,mock})=>{
   const rows=[task(11,300),task(12,100),task(13,500,false,21),task(14,400,false)];
   mock.cloudRows.set(A,{revision:1,conversations:rows});
   mock.cloudProjects.set(A,{revision:1,projects:[project(21),project(22)]});
   mock.cloudRows.set(B,{revision:1,conversations:rows});
   mock.cloudProjects.set(B,{revision:1,projects:[project(21),project(22)]});
   await login(page,A);
   const recent=["project:21","task:11","task:12","project:22"];
   assert.deepEqual(await keys(page),recent);
   await select(page,"manual");
   await drag(page,"[data-sidebar-drag-row='task:14']","[data-sidebar-pinned-target='project:21']");
   const manual=["task:14",...recent];
   assert.deepEqual(await keys(page),manual);
   await page.waitForFunction(()=>JSON.parse(localStorage.getItem("bluecloud.sidebar.pinned-sort."+encodeURIComponent("aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa"))||"{}").order?.[0]==="task:14");
   for(let i=0;i<40&&!mock.cloudRows.get(A).conversations.find(c=>c.id===14).pinned;i++)await sleep(100);
   assert.ok(mock.cloudRows.get(A).conversations.find(c=>c.id===14).pinned);
   await login(page,A); assert.deepEqual(await keys(page),manual);
   await login(page,B); assert.deepEqual(await keys(page),recent);
   await login(page,A); assert.deepEqual(await keys(page),manual);
   await select(page,"recent");
   assert.deepEqual(await keys(page),["project:21","task:14","task:11","task:12","project:22"]);
   await select(page,"manual"); assert.deepEqual(await keys(page),manual);
   await page.hover("[data-sidebar-pinned-task='14']");
   await page.click("[data-sidebar-pinned-task='14'] [aria-label='任务更多操作']");
   await page.evaluate(()=>[...document.querySelectorAll("[data-operation-menu] button")].find(n=>n.textContent.includes("取消置顶"))?.click());
   await page.waitForFunction(()=>!document.querySelector("[data-sidebar-pinned-task='14']"));
   assert.deepEqual(await keys(page),recent);
   await page.waitForFunction(()=>!JSON.parse(localStorage.getItem("bluecloud.sidebar.pinned-sort."+encodeURIComponent("aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa"))).order.includes("task:14"));
   for(let i=0;i<40&&mock.cloudRows.get(A).conversations.find(c=>c.id===14).pinned;i++)await sleep(100);
   assert.ok(!mock.cloudRows.get(A).conversations.find(c=>c.id===14).pinned);
   await select(page,"recent");
   // Actual next cloud snapshot reflects a newer user message in a different project.
   const remote=mock.cloudRows.get(A);
   remote.conversations.push(task(15,900,false,22));
   remote.revision+=1;
   await login(page,A);
   assert.deepEqual(await keys(page),["project:22","project:21","task:11","task:12"]);
   await select(page,"manual");
   assert.deepEqual(await keys(page),recent);

 },{...opts,login:false,modelAutostart:false,ready:async()=>{}});
});

test("条目拖动时顶部及底部非落点、额度、左侧调宽线均不响应，结束和取消后恢复",async()=>{
 await withPage(browser,app,async({page})=>{
   const separator='[role="separator"][aria-label="调整侧边栏宽度"]', gauge='[data-usage-trigger]', profile='[data-sidebar-profile-trigger]', more='[data-sidebar-more-trigger]';
   const dragFlag='[data-sidebar-item-dragging]', clone='[data-sidebar-drag-clone]';
   await page.waitForSelector("[data-sidebar-pinned-task='9101']");
   const point=async selector=>{
     const node=await page.$(selector);assert.ok(node,selector);const r=await node.boundingBox();return {x:r.x+r.width/2,y:r.y+r.height/2};
   };
   const move=async selector=>{const p=await point(selector);await page.mouse.move(p.x,p.y,{steps:8});};
   const begin=async selector=>{
     await move(selector);await page.mouse.down();const p=await point(selector);await page.mouse.move(p.x+12,p.y+3,{steps:4});
     await page.waitForSelector(dragFlag);
   };
   const noHiddenActions=async()=>{
     await sleep(260);
     assert.equal(await page.$("[data-sidebar-more-nav]"),null);
     assert.equal(await page.$('[role="dialog"][aria-label="剩余用量"]'),null);
     assert.equal(await page.$(profile+' img:is([src="/assets/05ead.svg"],[data-icon-source="/assets/05ead.svg"])'),null);
   };
   for(const mode of ["recent","manual"]){
     if(mode==="manual") await select(page,"manual");
     await begin("[data-sidebar-drag-row='task:9101']");
     for(const selector of ["[data-sidebar-nav-item='projects']","[data-sidebar-nav-item='automation']","[data-sidebar-nav-item='library']",more,profile,gauge]){
       await move(selector);
       assert.equal(await page.$eval(selector,n=>getComputedStyle(n).pointerEvents),"none");
       await noHiddenActions();
     }
     await move(separator);await sleep(180);
     assert.equal(await page.$eval(separator,n=>getComputedStyle(n.querySelector(".resize-indicator")).opacity),"0");
     assert.equal(await page.$eval(separator,n=>n.getAttribute("aria-disabled")),"true");
     const width=await page.$eval(separator,n=>n.getAttribute("aria-valuenow"));
     if(mode==="recent") await page.mouse.up();
     else{await page.keyboard.press("Escape");await page.waitForFunction(s=>!document.querySelector(s),{},clone);await page.mouse.up();}
     await page.waitForFunction(s=>!document.querySelector(s),{},dragFlag);
     assert.equal(await page.$eval(separator,n=>n.getAttribute("aria-valuenow")),width);
     assert.equal(await page.$eval(separator,n=>n.getAttribute("aria-disabled")),null);
     await page.mouse.move(400,500);
     await move(gauge);await page.waitForSelector('[role="dialog"][aria-label="剩余用量"]');
     await page.mouse.move(400,500);
     await page.waitForFunction(()=>!document.querySelector('[role="dialog"][aria-label="剩余用量"]'));
     await move(more);await page.waitForSelector("[data-sidebar-more-nav]");
     await page.mouse.move(400,500);
     await page.waitForFunction(()=>!document.querySelector("[data-sidebar-more-nav]"));
   }
   await begin("[data-sidebar-drag-row='project:9002']");
   await move(separator);
   await page.evaluate(()=>window.dispatchEvent(new Event("blur")));
   await page.waitForFunction(s=>!document.querySelector(s),{},dragFlag);
   await page.mouse.up();
   await page.mouse.move(400,500);
   await move(separator);
   await page.waitForFunction(s=>getComputedStyle(document.querySelector(s).querySelector(".resize-indicator")).opacity==="1",{},separator);
   const before=Number(await page.$eval(separator,n=>n.getAttribute("aria-valuenow")));
   const at=await point(separator);await page.mouse.down();await page.mouse.move(at.x+58,at.y,{steps:10});await page.mouse.up();
   await page.waitForFunction((s,b)=>Number(document.querySelector(s).getAttribute("aria-valuenow"))>b,{},separator,before);
   await page.focus(separator);await page.keyboard.press("Home");
   await page.waitForFunction((s,b)=>Number(document.querySelector(s).getAttribute("aria-valuenow"))===b,{},separator,before);
 },{...opts,path:"?demo=sidebar"});
});


test("侧栏三组标题仅吸顶时出现8px白色遮罩，回到原位消失且不占布局", async()=>{
  await withPage(browser, app, async({page,mock,errors})=>{
    const rows=Array.from({length:38},(_,i)=>task(i+11,1000-i,i<8));
    mock.cloudRows.set(A,{revision:1,conversations:rows});
    mock.cloudProjects.set(A,{revision:1,projects:Array.from({length:8},(_,i)=>({...project(i+200),pinned:false}))});
    await login(page,A);
    const selector='[data-sidebar-sticky-heading]';
    await page.waitForFunction(s=>document.querySelectorAll(s).length===3,{},selector);
    const maskState=()=>page.$$eval(selector,heads=>heads.map(h=>{
      const before=getComputedStyle(h,"::before"), after=getComputedStyle(h,"::after");
      const bounds=h.getBoundingClientRect(), scroller=h.closest(".sidebar-scroll").getBoundingClientRect();
      const details=style=>({height:style.height,color:style.backgroundColor,pointer:style.pointerEvents});
      return {group:h.dataset.sidebarStickyHeading,mask:after.content!=="none",beforeMask:before.content!=="none",before:details(before),after:details(after),beforeTop:bounds.top+parseFloat(before.top)-scroller.top,bottomOffset:parseFloat(after.bottom),headingHeight:bounds.height};
    }));
    const initial=await maskState();
    assert.ok(initial.every(x=>!x.mask&&!x.beforeMask));
    for (const group of ["pinned","projects","tasks"]) {
      await page.evaluate(group=>{const scroller=document.querySelector(".sidebar-scroll"),h=document.querySelector(`[data-sidebar-sticky-heading="${group}"]`);scroller.scrollTop=0;scroller.scrollTop=h.parentElement.getBoundingClientRect().top-scroller.getBoundingClientRect().top+20;},group);
      await page.waitForFunction(group=>getComputedStyle(document.querySelector(`[data-sidebar-sticky-heading="${group}"]`),"::after").height==="8px",{},group);
      const states=await maskState();
      const active=states.filter(x=>x.mask);
      assert.equal(active.length,1);
      const expectedMask={height:"8px",color:"rgb(255, 255, 255)",pointer:"none"};
      assert.deepEqual(active.map(({group,before,after,beforeMask})=>({group,before,after,beforeMask})),[{group,before:expectedMask,after:expectedMask,beforeMask:true}]);
      assert.ok(Math.abs(active[0].beforeTop)<1,"顶部8px全部位于滚动视口内，不被裁切");
      assert.equal(active[0].bottomOffset,-8,"底部8px覆盖标题下方");
      assert.deepEqual(states.map(x=>x.headingHeight),initial.map(x=>x.headingHeight),"标题高度不变");
      if (group === "pinned") {
        await select(page,"manual");
        const source=await page.$("[data-sidebar-pinned-task='14']"), target=await page.$("[data-sidebar-pinned-task='12']");
        const a=await source.boundingBox(), b=await target.boundingBox();
        await page.mouse.move(a.x+45,a.y+a.height/2);await page.mouse.down();
        await page.mouse.move(b.x+45,b.y+5,{steps:12});
        await page.waitForSelector("[data-sidebar-pinned-drop-indicator]");
        assert.ok((await maskState()).every(x=>!x.mask&&!x.beforeMask),"吸顶拖拽时遮罩不能盖住插入线");
        assert.equal(await page.$eval('[data-sidebar-sticky-heading="pinned"]',h=>getComputedStyle(h).top),"0px","拖放时恢复原吸顶边界");
        await page.keyboard.press("Escape");await page.mouse.up();
        await page.waitForFunction(()=>!document.querySelector("[data-sidebar-drag-clone]"));
        await page.waitForFunction(()=>getComputedStyle(document.querySelector('[data-sidebar-sticky-heading="pinned"]'),"::after").height==="8px");
      }
    }
    await page.evaluate(()=>{document.querySelector(".sidebar-scroll").scrollTop=0;});
    await page.waitForFunction(s=>[...document.querySelectorAll(s)].every(h=>getComputedStyle(h,"::after").content==="none"&&getComputedStyle(h,"::before").content==="none"),{},selector);
    assert.deepEqual(errors,[]);
  },{...opts,login:false,modelAutostart:false,ready:async()=>{}});
});

test("侧栏拖动靠上下边缘时自动双向滚动，停住指针仍更新落点，离开及取消立即停止", async()=>{
  await withPage(browser,app,async({page,mock,errors})=>{
    const rows=Array.from({length:45},(_,i)=>task(i+11,1000-i,i<8));
    mock.cloudRows.set(A,{revision:1,conversations:rows});
    mock.cloudProjects.set(A,{revision:1,projects:Array.from({length:8},(_,i)=>({...project(i+200),pinned:false}))});
    await login(page,A);await select(page,"manual");
    const state=()=>page.$eval('.sidebar-scroll',s=>{const r=s.getBoundingClientRect();return {x:r.left+48,top:r.top,bottom:r.bottom,mid:(r.top+r.bottom)/2,scroll:s.scrollTop,max:s.scrollHeight-s.clientHeight,right:r.right};});
    const startTask=async()=>{
      const row=await page.evaluate(()=>{const s=document.querySelector('.sidebar-scroll').getBoundingClientRect();return [...document.querySelectorAll('[data-sidebar-drop-zone="tasks"] [data-sidebar-drag-row]')].map(n=>({key:n.dataset.sidebarDragRow,r:n.getBoundingClientRect()})).filter(({r})=>r.top>s.top+70&&r.bottom<s.bottom-60).map(({key,r})=>({key,x:r.left+45,y:r.top+r.height/2}))[0];});
      assert.ok(row,"滚动视口内存在可拖动的普通任务");await page.mouse.move(row.x,row.y);await page.mouse.down();await page.mouse.move(row.x,row.y-10);await page.waitForSelector('[data-sidebar-drag-clone]');return row.key;
    };
    const waitMoved=async(start,direction,amount=100)=>page.waitForFunction(({start,direction,amount})=>direction*(document.querySelector('.sidebar-scroll').scrollTop-start)>amount,{timeout:10000},{start,direction,amount});
    const stable=async()=>{await sleep(80);const n=(await state()).scroll;await sleep(180);assert.equal((await state()).scroll,n,"非边缘、取消或释放都必须立即停止滚动");};
    await page.$eval('.sidebar-scroll',s=>s.scrollTop=s.scrollHeight);await sleep(80);
    const key=await startTask();let s=await state();const first=s.scroll;
    await page.mouse.move(s.x,s.top+5);await waitMoved(first,-1,180);
    assert.ok(await page.$('[data-sidebar-drag-clone]'),"停住鼠标时仍在拖动，同步向上滚动");
    s=await state();await page.mouse.move(s.x,s.mid);await stable();
    s=await state();await page.mouse.move(s.x,s.bottom-5);await waitMoved(s.scroll,1,100);
    s=await state();await page.mouse.move(s.right+12,s.bottom-5);await stable();
    assert.ok(await page.$('[data-sidebar-drag-clone]'),"离开滚动区只停止滚动，不取消拖拽");
    s=await state();await page.mouse.move(s.x,s.top+5);await page.waitForFunction(()=>document.querySelector('.sidebar-scroll').scrollTop<=1,{timeout:10000});
    const target=await page.$('[data-sidebar-pinned-task="11"]');const r=await target.boundingBox();await page.mouse.move(r.x+45,r.y+5,{steps:10});await page.waitForSelector('[data-sidebar-pinned-drop-indicator]');
    await page.mouse.up();await page.waitForFunction(()=>!document.querySelector('[data-sidebar-drag-clone]'));await stable();
    const order=await keys(page);assert.equal(order.indexOf(key)+1,order.indexOf('task:11'),"从底部拖到置顶后应落在实际插入线的位置");
    await page.$eval('.sidebar-scroll',s=>s.scrollTop=s.scrollHeight-150);await sleep(100);await startTask();s=await state();await page.mouse.move(s.x,s.top+5);await waitMoved(s.scroll,-1);await page.keyboard.press('Escape');await page.mouse.up();await page.waitForFunction(()=>!document.querySelector('[data-sidebar-drag-clone]'));await stable();assert.deepEqual(await keys(page),order,"取消拖放不改位置");
    assert.deepEqual(errors,[]);
  },{...opts,login:false,modelAutostart:false,ready:async()=>{}});
});

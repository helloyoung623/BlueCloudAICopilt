import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LocalArtifactStore } from '../../src/app/workbench/artifact.ts';
import { withPage, cloudTestToken, sleep } from './harness.mjs';
import { setupBrowserFixture } from './support/browser-fixture.mjs';
let app,browser;
setupBrowserFixture(f=>({app,browser}=f));
const A='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',B='bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const ID='artifact-account-nav', OTHER='artifact-other-nav';
const ORDER=['wb:'+ID,'projects','automation','library','meeting','extensions'];
async function login(page,owner,legacy){
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
  await page.evaluate(({owner,token,legacy})=>{localStorage.clear();localStorage.setItem('wb:login-session','google:'+owner);localStorage.setItem('wb:demo-mode','off');localStorage.setItem('wb:model-access',JSON.stringify({token,expiresAt:Date.now()+3600000}));if(legacy)localStorage.setItem('bluecloud.nav-workbenches',JSON.stringify(legacy));},{owner,token:cloudTestToken(owner),legacy});
  await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:15000});
}
async function openNavEditor(page){await page.waitForSelector('[data-sidebar-more-trigger]');await page.hover('[data-sidebar-more-trigger]');await sleep(400);await page.evaluate(()=>[...document.querySelectorAll('[data-sidebar-more-nav] button,[data-sidebar-more-nav] [role="menuitem"]')].find(b=>b.textContent.includes('自定义导航'))?.click());await page.waitForSelector('[data-nav-row-drag]',{timeout:8000});}
const rows=page=>page.$$eval('[data-nav-row]',els=>els.map(el=>el.getAttribute('data-nav-row')));
test('Google 同账号迁移导航，清空浏览器后恢复顺序和图标，换账号不串数据', {timeout:60000},async()=>{
  await withPage(browser,app,async({page,mock,errors})=>{
    const store=new LocalArtifactStore({getItem:()=>null,setItem:()=>{},removeItem:()=>{}});
    const artifact=await store.create({id:ID,title:'同步工作台',source:{conversationId:123,taskTitle:'同步来源任务'},ops:[]});
    mock.cloudWorkbenches.set(A+'/'+ID,{artifact_id:ID,revision:0,payload:artifact,deleted:false});
    mock.cloudRows.set(A,{revision:1,conversations:[{id:123,title:'同步来源任务',messages:[{role:'user',text:'搭建工作台'},{role:'ai',text:'<p>已搭好</p>',instant:true,workbench:{name:artifact.title,date:'2026.12.29',artifactId:ID}}]}]});
    const legacy={items:[{id:ID,name:'本地旧名称',icon:'book'},{id:OTHER,name:'无关账号',icon:'mail'}],icons:{[ID]:'table',[OTHER]:'mail'},layout:{order:['wb:'+ID,'projects','automation','library','meeting','extensions','wb:'+OTHER],displayed:4}};
    await login(page,A,legacy);
    assert.deepEqual(mock.navigationRows.get(A)?.payload.items,[{id:ID,icon:'table'}]);
    await page.waitForFunction(()=>document.body.innerText.includes('同步工作台'),{timeout:8000});
    await openNavEditor(page);assert.deepEqual(await rows(page),ORDER);
    assert.equal(await page.$eval('[data-nav-row="wb:artifact-account-nav"] img',img=>img.getAttribute('src')),'/assets/workbench-icon-table.svg');
    // a fresh device has no local legacy state. Account preferences must still be restored.
    await login(page,A,null);await page.waitForFunction(()=>document.body.innerText.includes('同步工作台'),{timeout:8000});await openNavEditor(page);assert.deepEqual(await rows(page),ORDER);
    assert.equal(mock.navigationRows.get(A).revision,0,'空设备读取不得覆盖已确认云端设置');
    // a different account on the same computer must not see or import A's preferences.
    await login(page,B,legacy);await openNavEditor(page);assert.ok(!(await rows(page)).includes('wb:'+ID));assert.equal(mock.navigationRows.has(B),false);
    // Actual editor mutation is persisted, not only initial bootstrap.
    await login(page,A,null);await page.waitForFunction(()=>document.body.innerText.includes('同步工作台'),{timeout:8000});await openNavEditor(page);
    await page.click('[data-nav-row-remove="wb:artifact-account-nav"]');
    for(let i=0;i<40&&mock.navigationRows.get(A).revision===0;i++)await sleep(100);
    assert.equal(mock.navigationRows.get(A).revision,1);
    assert.deepEqual(mock.navigationRows.get(A).payload.items,[]);
    assert.deepEqual(mock.navigationRows.get(A).payload.icons,{[ID]:'table'},'取消导航不删除工作台图标');
    await login(page,A,legacy);await openNavEditor(page);assert.ok(!(await rows(page)).includes('wb:'+ID),'旧设备缓存不得复活已移除导航');
    assert.deepEqual(errors,[]);
  },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});

test('导航偏好服务暂时不可用不阻断原登录，不把默认导航写回云端', {timeout:40000},async()=>{
  await withPage(browser,app,async({page,mock,errors})=>{
    mock.navigationFailRead=true;await login(page,A,null);assert.equal(mock.navigationRows.size,0);await openNavEditor(page);assert.deepEqual(await rows(page),['projects','automation','library','meeting','extensions']);
    assert.deepEqual(errors,[]);
  },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});

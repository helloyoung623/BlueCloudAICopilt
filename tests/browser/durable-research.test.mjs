import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {CHAT_TEXTAREA,cloudTestToken,sendMessage,waitForText,withPage,clickAria,sleep} from './harness.mjs';
import {setupBrowserFixture} from './support/browser-fixture.mjs';
let app,browser;
setupBrowserFixture(f=>({app,browser}=f));
const frame=(event,data)=>`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
test('后台公开调研：真实聊天界面展示查询和轮次，用户取消后保留任务回执',{timeout:35000},async()=>{
  await withPage(browser,app,async({page,mock})=>{
    const owner='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
    mock.reportJobsEnabled=true;
    await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
    await page.evaluate(({owner,token})=>{
      localStorage.clear();localStorage.setItem('wb:login-session','google:'+owner);localStorage.setItem('wb:demo-mode','off');
      localStorage.setItem('wb:model-access',JSON.stringify({token,expiresAt:Date.now()+3600000}));
    },{owner,token:cloudTestToken(owner)});
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForSelector(CHAT_TEXTAREA,{timeout:15000});
    mock.hold();
    assert.ok(await sendMessage(page,'后台深度调研：办公软件'));
    const session=await mock.waitForSession();
    const {key,conversationId}=session.body.reportExport;
    const id=randomUUID();
    const job={owner,conversationId,id,requestKey:key,title:'办公软件',formats:['md'],state:'running',notified:true,fileIds:[],
      researchProgress:{stage:'search',searches:[{query:'办公软件 官方资料',ok:true,count:8}],reads:0,readSuccess:0,sources:2,queryTotal:7}};
    mock.reportJobs.set(id,job);
    const text='<p>后台深度调研已提交。</p>';
    assert.ok(session.beginAnswer(text));
    session.write(frame('answer.end',{sources:[],reportJobKey:key}));
    assert.ok(session.finish());
    await waitForText(page,'办公软件 官方资料');
    assert.ok(await clickAria(page,'取消'));
    for(let i=0;i<40&&job.state!=='cancelled';i++)await sleep(100);
    assert.equal(job.state,'cancelled');
    for(let i=0;i<40;i++){
      if(await page.evaluate(()=>!document.querySelector('button[aria-label="取消"]') && ![...document.querySelectorAll('button')].some(b=>b.textContent==='取消')))break;
      await sleep(100);
    }
    assert.equal(await page.evaluate(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='取消')),false);
  },{isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}});
});

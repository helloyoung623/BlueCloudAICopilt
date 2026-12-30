import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_TEXTAREA, withPage } from "./harness.mjs";
import { setupBrowserFixture } from "./support/browser-fixture.mjs";
let app,browser;
setupBrowserFixture(fixture=>({app,browser}=fixture));
test("听写：原始图标与交互、音量波形、取消保留草稿、完成回填、拒绝只 Toast", {timeout:90000},async()=>{
 await withPage(browser,app,async({page})=>{
  await page.waitForSelector(CHAT_TEXTAREA);
  await page.evaluate(()=>{
   window.dictationFixture={ denied:false, count:0, level:0, stopped:0 };
   const setIntervalOriginal=window.setInterval;
   window.setInterval=function(fn,ms,...args){
     if(ms===55)window.dictationFixture.meter=fn;
     return setIntervalOriginal.call(this,fn,ms,...args);
   };
   Object.defineProperty(navigator.mediaDevices,"getUserMedia",{configurable:true,value:async()=>{
     const f=window.dictationFixture; f.count++;
     if(f.denied) throw new DOMException("Denied","NotAllowedError");
     return {getTracks:()=>[{stop(){f.stopped++;}}]};
   }});
   window.AudioContext=class {
      state="running"; createAnalyser(){return {fftSize:512,getFloatTimeDomainData(samples){samples.fill(window.dictationFixture.level);}};}
      createMediaStreamSource(){return {connect(){}};} resume(){return Promise.resolve();} close(){this.state="closed";return Promise.resolve();}
   };
   window.SpeechRecognition=class {
     start(){window.dictationFixture.recognition=this;this.onstart?.();}
     stop(){if(window.dictationFixture.delay){setTimeout(()=>{this.onresult?.({results:[[{transcript:"最终文本"}]]});this.onend?.();},700);}else this.onend?.();}
     abort(){}
   };
  });
  const mic='[data-dictation=mic]', cancel='[data-dictation=cancel]', done='[data-dictation=done]';
  const send='button[aria-label="发送消息"]';
  assert.deepEqual(await page.$eval(mic,el=>[el.offsetWidth,el.offsetHeight,el.querySelector("img").naturalWidth]),[30,30,16]);
  await page.hover(mic);
  assert.equal(await page.$eval(mic,el=>getComputedStyle(el).borderWidth),"0px");
  assert.equal(await page.evaluate((mic,send)=>document.querySelector(send).getBoundingClientRect().left-document.querySelector(mic).getBoundingClientRect().right,mic,send),8);
  await page.click(CHAT_TEXTAREA); await page.type(CHAT_TEXTAREA,"草稿");
  const addHandle=await page.$("[data-add-content-trigger]");
  await page.click(mic); await page.waitForSelector(cancel);
  assert.equal(await addHandle.evaluate(el=>el.dataset.dictation),"cancel");
  assert.ok(await addHandle.$eval("img",el=>el.classList.contains("rotate-45")));
  await page.waitForFunction(()=>!!window.dictationFixture.recognition);
  await page.evaluate(()=>{window.dictationFixture.level=.15;window.dictationFixture.recognition.onresult({results:[[{transcript:"这是听写"}]]});});
  await page.waitForFunction(sel=>document.querySelector(sel).value==="草稿 这是听写",{},CHAT_TEXTAREA);
  await page.waitForFunction(()=>[...document.querySelectorAll("[data-dictation-wave] span")].some(el=>parseInt(el.style.height)>6));
  assert.equal(await page.$eval("[data-dictation-wave]",el=>getComputedStyle(el).columnGap),"4px");
  await page.hover(cancel);
  assert.equal(await page.$eval(cancel,el=>getComputedStyle(el).borderWidth),"0px");
  await page.evaluate(()=>{
    const f=window.dictationFixture;const count=document.querySelector("[data-dictation-wave]").children.length;
    f.level=.15;f.meter();f.level=0;
    for(let i=1;i<count;i++)f.meter();
  });
  await page.waitForFunction(()=>parseInt(document.querySelector("[data-dictation-wave] span").style.height)>6);
  await page.screenshot({path:"/tmp/bluecloud-dictation-preview-v2.png"});
  assert.equal(await page.$(mic),null);
  await page.click(cancel);
  await page.waitForFunction(sel=>document.querySelector(sel).value==="草稿",{},CHAT_TEXTAREA);
  assert.ok(await addHandle.$eval("img",el=>!el.classList.contains("rotate-45")));
  await page.click(mic);await page.waitForSelector(done);
  await page.waitForFunction(()=>window.dictationFixture.count===2);
  await page.evaluate(()=>window.dictationFixture.recognition.onresult({results:[[{transcript:"完成文本"}]]}));
  await page.waitForFunction(sel=>document.querySelector(sel).value==="草稿 完成文本",{},CHAT_TEXTAREA);
  await page.click(done);await page.waitForSelector(mic);
  assert.equal(await page.$eval(CHAT_TEXTAREA,el=>el.value),"草稿 完成文本");
  assert.equal(await page.$('[data-dictation=done] img[src="/assets/send-loading.svg"]'),null);
  await page.evaluate(()=>window.dictationFixture.delay=true);
  const micBox=await page.$eval(mic,el=>el.getBoundingClientRect().left);
  await page.click(mic);await page.waitForSelector(done);
  assert.equal(await page.$eval(done,el=>el.getBoundingClientRect().left),micBox);
  await page.waitForFunction(()=>window.dictationFixture.count===3);
  await page.click(done);
  await page.waitForSelector('[data-dictation=done] img[src="/assets/send-loading.svg"]');
  assert.equal(await page.$eval(done,el=>el.disabled),true);
  await page.waitForSelector(mic);
  assert.equal(await page.$eval(mic,el=>el.getBoundingClientRect().left),micBox);
  assert.match(await page.$eval(CHAT_TEXTAREA,el=>el.value),/最终文本/);
  assert.ok(await addHandle.$eval("img",el=>!el.classList.contains("rotate-45")));

  await page.evaluate(()=>window.dictationFixture.denied=true);
  await page.click(mic);
  await page.waitForFunction(()=>document.body.textContent.includes("请在浏览器网站设置中开启麦克风权限"));
  await page.waitForSelector(mic);
  assert.equal(await page.$(cancel),null);
  assert.ok(await page.evaluate(()=>window.dictationFixture.stopped>=2));
 },{skipSplash:true});
});

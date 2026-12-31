import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { repoRoot, withPage } from './harness.mjs';
import { setupBrowserFixture } from './support/browser-fixture.mjs';

let app, browser;
setupBrowserFixture(fixture => ({app,browser}=fixture));
const mainMenu='[role="menu"][aria-label="添加内容"]';
const subMenu='[role="menu"][aria-label="添加文件"]';
const infoToast='[data-sonner-toast][data-type="info"]';
const options={isolated:true,skipSplash:true,path:'?demo=sidebar'};
function validateIcons(icons) {
  assert.ok(icons.length>0,'有可见图标');
  for(const icon of icons){
    assert.ok(icon.source,`缺原始图标路径：${icon.src}`);
    assert.ok(icon.loaded,`图标未显示：${icon.source}`);
    assert.ok(icon.src.startsWith('data:image/svg+xml,'));
    assert.equal(decodeURIComponent(icon.src.slice('data:image/svg+xml,'.length)),readFileSync(join(repoRoot,'public',icon.source),'utf8'),'内联SVG必须与原始资源完全一致');
  }
}
async function measure(page, action, selector) {
  return page.evaluate(async(action,selector)=>{
    const start=performance.now();
    if(action==='main')document.querySelector('button[aria-label="添加内容"]').click();
    else if(action==='sub') [...document.querySelectorAll('[role="menuitem"]')].find(e=>e.textContent.trim()==='添加文件').click();
    else if(action==='info') [...document.querySelectorAll('[role="menuitem"]')].find(e=>e.textContent.trim()==='来源').click();
    let textTime=null,iconTime=null,icons=[];
    await new Promise(resolve=>{const poll=()=>{const element=document.querySelector(selector);
      if(element?.getBoundingClientRect().height && element.textContent.trim()){
        if(textTime===null)textTime=performance.now()-start;
        const images=[...element.querySelectorAll('img')].filter(img=>{const r=img.getBoundingClientRect();return r.width&&r.height;});
        if(images.length && images.every(img=>img.complete&&img.naturalWidth>0)){
          iconTime=performance.now()-start;
          icons=images.map(img=>({src:img.getAttribute('src'),source:img.getAttribute('data-icon-source'),loaded:img.complete&&img.naturalWidth>0}));resolve();return;
        }
      }
      if(performance.now()-start>5000){resolve();return;}requestAnimationFrame(poll);
    };poll()});
    return {textTime,iconTime,icons};
  },action,selector);
}

test('慢网冷缓存/重复打开时：添加菜单、文件子菜单和来源提示无需另外加载系统图标', {timeout:90000}, async()=>{
  await withPage(browser,app,async({page,errors})=>{
    const network=await page.createCDPSession();await network.send('Network.enable');await network.send('Network.setCacheDisabled',{cacheDisabled:true});
    await network.send('Network.emulateNetworkConditions',{offline:false,latency:500,downloadThroughput:100*1024,uploadThroughput:100*1024});
    const requests=[];page.on('request',request=>{if(/^https?:/.test(request.url())&&request.url().endsWith('.svg'))requests.push(request.url());});
    for(const dark of [false,true]){
      await page.evaluate(dark=>document.documentElement.classList.toggle('dark',dark),dark);
      const before=requests.length;
      const main=await measure(page,'main',mainMenu);validateIcons(main.icons);assert.ok(main.iconTime-main.textTime<120,`菜单文字与图标差 ${main.iconTime-main.textTime}ms`);
      const sub=await measure(page,'sub',subMenu);validateIcons(sub.icons);assert.ok(sub.iconTime-sub.textTime<120,`子菜单文字与图标差 ${sub.iconTime-sub.textTime}ms`);
      await page.keyboard.press('Escape');await page.waitForSelector(mainMenu,{hidden:true});
      const again=await measure(page,'main',mainMenu);validateIcons(again.icons);
      const toast=await measure(page,'info',infoToast);validateIcons(toast.icons);assert.ok(toast.iconTime-toast.textTime<120,`提示文字与图标差 ${toast.iconTime-toast.textTime}ms`);
      assert.equal(requests.length,before,'这些系统控件不得发生独立SVG请求');
      await page.waitForSelector(infoToast,{hidden:true,timeout:8000});
    }
    assert.deepEqual(errors,[]);
  },options);
});

test('多种文件格式首次放入输入框，图标保留原格式与尺寸并且不是网络请求', {timeout:90000},async()=>{
  await withPage(browser,app,async({page,errors})=>{
    const network=await page.createCDPSession();await network.send('Network.enable');await network.send('Network.setCacheDisabled',{cacheDisabled:true});await network.send('Network.emulateNetworkConditions',{offline:false,latency:500,downloadThroughput:100*1024,uploadThroughput:100*1024});
    const requests=[];page.on('request',request=>{if(/^https?:/.test(request.url())&&request.url().endsWith('.svg'))requests.push(request.url());});
    await page.evaluate(()=>{const input=document.querySelector('input[type="file"]:not([aria-label])');const transfer=new DataTransfer();for(const [name,type,body] of [['demo.txt','text/plain','hello'],['demo.csv','text/csv','a,b\n1,2'],['demo.html','text/html','<p>Hello</p>']])transfer.items.add(new File([body],name,{type}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));});
    await page.waitForFunction(()=>document.querySelectorAll('.attachment-file img[data-icon-source]').length>=3);
    await page.waitForFunction(()=>[...document.querySelectorAll('.attachment-file img[data-icon-source]')].every(i=>i.complete&&i.naturalWidth));
    const cards=await page.evaluate(()=>[...document.querySelectorAll('.attachment-file')].map(card=>{const img=card.querySelector('img[data-icon-source]');return {name:card.getAttribute('title'),src:img?.getAttribute('src'),source:img?.getAttribute('data-icon-source'),loaded:img?.complete&&img.naturalWidth>0,width:img?.getBoundingClientRect().width,height:img?.getBoundingClientRect().height};}));
    assert.equal(cards.length,3);validateIcons(cards);assert.deepEqual(cards.map(c=>c.source),['/assets/attachment-word.svg','/assets/attachment-excel.svg','/assets/03e9e.svg']);assert.ok(cards.every(c=>c.width===32&&c.height===32));
    assert.ok(!requests.some(url=>cards.some(c=>url.endsWith(c.source))));assert.deepEqual(errors,[]);
  },options);
});

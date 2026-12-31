import {withOfflineExaFixture,OFFLINE_EXA_KEY} from '../../server/test-public-search-fixture.mjs'
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Readable} from 'node:stream'
import {issueModelToken} from '../../server/model-access.mjs'
import {withPage,sendMessage,waitForText,waitForIdle,cloudTestToken} from './harness.mjs'
import {setupBrowserFixture} from './support/browser-fixture.mjs'
let app,browser
setupBrowserFixture(fixture=>({app,browser}=fixture))
const owner='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',secret='test-only-cloud-history-signing-secret'
const sentence='星桐科技主营合成设备销售业务，提供面向企业客户的模拟设备与售后支持'
const rss=`<rss><channel><item><title>离线合成样本</title><link>https://example.org/company</link><description>${sentence}</description></item><item><title>离线合成财务甲</title><link>https://example.org/finance-a</link><description>星桐科技2025年营收为50亿元。星桐科技主营合成设备销售业务以及模拟客户的售后支持。</description></item><item><title>离线合成财务乙</title><link>https://example.net/finance-b</link><description>星桐科技2025年营收为60亿元。星桐科技主营合成设备销售业务以及模拟产品的配套支持。</description></item></channel></rss>`
const sample={title:'星桐科技调研',summary:sentence,sections:[{heading:'业务',points:[{text:sentence,sources:[1]}]}],limitations:[]}
const opts={isolated:true,skipSplash:true,login:false,modelAutostart:false,ready:async()=>{}}
async function google(page){
 await page.evaluate(({owner,token})=>{localStorage.clear();localStorage.setItem('wb:login-session','google:'+owner);localStorage.setItem('wb:demo-mode','off');localStorage.setItem('wb:model-access',JSON.stringify({token,expiresAt:Date.now()+3600000}))},{owner,token:cloudTestToken(owner)})
 await page.reload({waitUntil:'domcontentloaded'})
 await page.waitForSelector('textarea[placeholder="描述任务"]',{timeout:15000})
}
for(const demo of [true,false])test(`真实Chrome ${demo?'演示':'Google'}：企业调研真实有限检索，报告如实标注缺项`,{timeout:90000},async t=>{
 const env={MODEL_SWITCH_SECRET:secret,MODEL_SWITCH_PASSWORD:'483927',ZHIPU_API_KEY:'offline-company-browser-test',ZHIPU_BASE_URL:'https://zhipu.test',DEEPSEEK_API_KEY:'',EXA_API_KEY:OFFLINE_EXA_KEY,BRAVE_SEARCH_API_KEY:'',AGENT_APPROVAL_PERSISTENCE:'0',AGENT_REPORT_JOBS:'0',AGENT_METRICS:'0',UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:''}
 const previous=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env)
 t.after(()=>{for(const [k,v] of Object.entries(previous))v===undefined?delete process.env[k]:process.env[k]=v})
 const queries=[],model=[]
 t.mock.method(globalThis,'fetch',withOfflineExaFixture(async(url,init)=>{
  const u=new URL(url)
  if(u.hostname==='news.google.com'){queries.push(u.searchParams.get('q'));return new Response(rss)}
  assert.equal(u.hostname,'zhipu.test','no live upstream');const body=JSON.parse(init.body);model.push(body);assert.equal(body.stream,false);assert.match(body.messages[0].content,/调研报告整理/)
  return Response.json({choices:[{message:{content:JSON.stringify(sample)}}]})
 }))
 const {handleChat}=await import('../../server/index.mjs')
 await withPage(browser,app,async({page,mock,errors})=>{
  if(!demo)await google(page)
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}])
  mock.offlineCompanyFavicon=true
  mock.handleChat=async(req,res)=>{
   try{
    const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks).toString())
    if(body.modelToken==='browser-demo-token')body.modelToken=issueModelToken({secret,scope:'demo'})
    const incoming=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{headers:req.headers,method:req.method,socket:req.socket})
    await handleChat(incoming,res)
   }catch(error){mock.recordError(String(error));if(!res.headersSent)res.writeHead(500);res.end()}
  }
  assert.ok(await sendMessage(page,'调研一下星桐科技这家公司，生成 Markdown 报告'))
  await waitForText(page,'本轮企业调研覆盖',15000)
  await waitForText(page,'资料未覆盖',15000)
  await waitForText(page,'资料数据不一致：2025年营收',15000)
  await waitForText(page,'尚未核实，不选择单一数值作为结论',15000)
  await waitForIdle(page)
  await page.waitForSelector('[data-artifact-id]',{timeout:10000})
  assert.equal(queries.length,3);assert.equal(new Set(queries).size,3);assert.equal(model.length,1)
  assert.ok(queries.every(q=>q.startsWith('星桐科技 ')));assert.deepEqual(errors,[])
 },demo?{isolated:true,skipSplash:true}:opts)
})

test('真实Chrome：财务比较只有检索摘要时，聊天和报告均明确缺项', {timeout:90000},async t=>{
  const env={MODEL_SWITCH_SECRET:secret,MODEL_SWITCH_PASSWORD:'483927',ZHIPU_API_KEY:'offline-company-browser-test',
    ZHIPU_BASE_URL:'https://zhipu.test',DEEPSEEK_API_KEY:'',EXA_API_KEY:OFFLINE_EXA_KEY,BRAVE_SEARCH_API_KEY:'',AGENT_APPROVAL_PERSISTENCE:'0',
    AGENT_REPORT_JOBS:'0',AGENT_METRICS:'0',UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:''}
  const previous=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]))
  Object.assign(process.env,env)
  t.after(()=>{for(const [k,v] of Object.entries(previous))v===undefined?delete process.env[k]:process.env[k]=v})
  const queries=[]
  t.mock.method(globalThis,'fetch',withOfflineExaFixture(async url=>{
    const u=new URL(url)
    if(u.hostname==='news.google.com'){
      queries.push(u.searchParams.get('q'))
      if (u.searchParams.get('q').includes('市场规模')) {
        return new Response('<rss><channel><item><title>青岚2025年市场规模为50亿元</title><link>https://example.org/stat</link><description>青岚2025年市场份额为20%。</description></item></channel></rss>')
      }
      return new Response('<rss><channel><item><title>合成财务资料</title><link>https://example.org/finance</link><description>青岚2025年营收为10亿元。松岳2025年营收为7亿元。</description></item></channel></rss>')
    }
    assert.equal(u.hostname,'zhipu.test')
    return Response.json({choices:[{message:{content:'{"questions":[]}'}}]})
  }))
  const {handleChat}=await import('../../server/index.mjs')
  await withPage(browser,app,async({page,mock,errors})=>{
    mock.offlineCompanyFavicon=true
    mock.handleChat=async(req,res)=>{
      const chunks=[]
      for await(const c of req)chunks.push(c)
      const body=JSON.parse(Buffer.concat(chunks).toString())
      body.modelToken=issueModelToken({secret,scope:'demo'})
      await handleChat(Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),
        {headers:req.headers,method:req.method,socket:req.socket}),res)
    }
    for(const suffix of ['', '，生成 Markdown 报告']){
      const start=queries.length
      assert.ok(await sendMessage(page,'核实青岚和松岳2025年营收差异及原因'+suffix))
      if(suffix)await page.waitForSelector('[data-artifact-id]',{timeout:15000})
      await waitForText(page,'无法计算完整差额',15000)
      await waitForIdle(page)
      assert.ok(queries.slice(start).some(q=>q.startsWith('松岳 ')))
      assert.doesNotMatch(await page.evaluate(()=>document.body.innerText),/高出3亿元/)
    }
    const before=queries.length
    assert.ok(await sendMessage(page,'核实青岚2025年的市场规模和市场份额'))
    await waitForText(page,'青岚2025年市场规模未能确认',15000)
    await waitForText(page,'青岚2025年市场份额未能确认',15000)
    await waitForIdle(page)
    assert.ok(queries.slice(before).every(q=>q.includes('青岚') && q.includes('2025年')))
    assert.ok(queries.length>before)
    assert.ok(await sendMessage(page,'储能行业需求增长背后的原因和风险是什么？'))
    await waitForText(page,'同期变化不能证明因果',15000)
    await waitForIdle(page)
    assert.ok(await sendMessage(page,'青岚2025年比2024年市场规模和市场份额变了多少？'))
    await waitForText(page,'市场规模变化无法比较',15000)
    await waitForText(page,'市场份额变化无法比较',15000)
    await waitForIdle(page)
    assert.ok(await sendMessage(page,'青岚图书馆的到馆量从2022年到2025年呈什么趋势？'))
    await waitForText(page,'无法判断完整趋势',15000)
    await waitForIdle(page)
    assert.ok(await sendMessage(page,'对比星舟基础版和青岚基础版是否支持离线编辑、批量导出，哪个同时满足？'))
    await waitForText(page,'暂不作完整选择',15000)
    await waitForIdle(page)
    assert.deepEqual(errors,[])
  },{isolated:true,skipSplash:true})
})

test('明确指定网页不可读取时真实聊天如实结束，既不冒充正文也不擅自改来源',{timeout:90000},async t=>{
 const env={MODEL_SWITCH_SECRET:secret,MODEL_SWITCH_PASSWORD:'483927',ZHIPU_API_KEY:'offline-company-browser-test',ZHIPU_BASE_URL:'https://zhipu.test',DEEPSEEK_API_KEY:'',EXA_API_KEY:OFFLINE_EXA_KEY,BRAVE_SEARCH_API_KEY:'',AGENT_APPROVAL_PERSISTENCE:'0',AGENT_REPORT_JOBS:'0',AGENT_METRICS:'0',UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:''}
 const previous=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env)
 t.after(()=>{for(const [k,v] of Object.entries(previous))v===undefined?delete process.env[k]:process.env[k]=v})
 const requests=[]
 t.mock.method(globalThis,'fetch',withOfflineExaFixture(async url=>{
  requests.push(new URL(url).hostname)
  assert.equal(new URL(url).hostname,'zhipu.test','不得实际搜索指定不可读页面之外的来源或调用真实模型')
  return Response.json({choices:[{message:{content:'{"questions":[]}'}}]})
 }))
 const {handleChat}=await import('../../server/index.mjs')
 await withPage(browser,app,async({page,mock,errors})=>{
  mock.offlineCompanyFavicon=true
  mock.handleChat=async(req,res)=>{
   const chunks=[];for await(const c of req)chunks.push(c)
   const body=JSON.parse(Buffer.concat(chunks).toString());body.modelToken=issueModelToken({secret,scope:'demo'})
   await handleChat(Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{headers:req.headers,method:req.method,socket:req.socket}),res)
  }
  assert.ok(await sendMessage(page,'请总结 https://example.org/private-page 的内容'))
  await waitForText(page,'未能读取指定网页正文',15000)
  await waitForIdle(page)
  const root='[data-process-phase="closed"]'
  await page.waitForSelector(root+' button',{timeout:10000})
  await page.click(root+' button')
  await waitForText(page,'不符合公开网页访问规则',10000)
  const visible=await page.$eval(root,el=>el.innerText)
  assert.doesNotMatch(visible,/READ_TARGET/)
  assert.ok(!requests.includes('news.google.com'))
  assert.deepEqual(errors,[])
 },{isolated:true,skipSplash:true})
})

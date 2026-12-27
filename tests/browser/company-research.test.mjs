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
 const env={MODEL_SWITCH_SECRET:secret,MODEL_SWITCH_PASSWORD:'483927',ZHIPU_API_KEY:'offline-company-browser-test',ZHIPU_BASE_URL:'https://zhipu.test',DEEPSEEK_API_KEY:'',BRAVE_SEARCH_API_KEY:'',AGENT_APPROVAL_PERSISTENCE:'0',AGENT_REPORT_JOBS:'0',AGENT_METRICS:'0',UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:''}
 const previous=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env)
 t.after(()=>{for(const [k,v] of Object.entries(previous))v===undefined?delete process.env[k]:process.env[k]=v})
 const queries=[],model=[]
 t.mock.method(globalThis,'fetch',async(url,init)=>{
  const u=new URL(url)
  if(u.hostname==='news.google.com'){queries.push(u.searchParams.get('q'));return new Response(rss)}
  assert.equal(u.hostname,'zhipu.test','no live upstream');const body=JSON.parse(init.body);model.push(body);assert.equal(body.stream,false);assert.match(body.messages[0].content,/调研报告整理/)
  return Response.json({choices:[{message:{content:JSON.stringify(sample)}}]})
 })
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

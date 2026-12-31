import {withOfflineExaFixture,OFFLINE_EXA_KEY} from './test-public-search-fixture.mjs'
// Actual scheduler + internal chat + report engine at the existing production
// research budget; synthetic model replies and RSS only, no network or DB.
import test from 'node:test'
import assert from 'node:assert/strict'
process.env.ZHIPU_API_KEY='zhipu-scheduled-report-test-key-000000000'
process.env.ZHIPU_BASE_URL='https://zhipu.test'
process.env.DEEPSEEK_API_KEY='deepseek-scheduled-report-test-key-0000'
process.env.DEEPSEEK_BASE_URL='https://deepseek.test'
process.env.MODEL_SWITCH_PASSWORD='483927'
process.env.MODEL_SWITCH_SECRET='test-secret-for-scheduled-report-0123456789'
process.env.AGENT_METRICS='0'
process.env.EXA_API_KEY=OFFLINE_EXA_KEY
process.env.BRAVE_SEARCH_API_KEY=''
process.env.AGENT_APPROVAL_PERSISTENCE='0'
process.env.REPORT_TURN_BUDGET_MS='55000'
process.env.REPORT_RESERVE_MS='22000'
const {executeScheduledTask}=await import('./automation-scheduler.mjs')
const {REPORT_PROMPT_MARK}=await import('./report-build.mjs')
const owner='11111111-1111-4111-8111-111111111111',secret=process.env.MODEL_SWITCH_SECRET
const prompt='今天发生了什么大事，分析研究形成Markdown报告'
const content='新能源行业上半年装机量同比增长。'
const modelReport={title:'今日调研报告',summary:content,sections:[{heading:'实测资料',points:[{text:content,sources:[1]}]}],limitations:['仅依据公开摘要']}
const stream=text=>new Response('data: '+JSON.stringify({choices:[{delta:{content:text},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n')
const json=text=>Response.json({choices:[{message:{content:text},finish_reason:'stop'}]})
const run=async(reviewed)=>{
 const prev=globalThis.fetch,counts={headlines:0,reviews:0,reports:0,other:0}
 const rss='<rss><channel><item><title>'+content+'</title><link>https://example.org/energy</link><pubDate>'+new Date().toUTCString()+'</pubDate><description>'+content+'行业整体保持扩张态势，装机结构继续向风电光伏倾斜。</description></item></channel></rss>'
 globalThis.fetch=async (input,init)=>{
   const url=new URL(input)
   if(['news.google.com','www.bing.com'].includes(url.hostname)){
     counts.headlines++
     const q=url.searchParams.get('q')??'',key=encodeURIComponent(q)
     // Distinct synthetic evidence for each actual category, two articles per
     // group so the normal complete-report fixture is genuinely covered.
     const row=(label,link)=>'<item><title>'+content+label+'</title><link>https://example.org/'+link+'</link><pubDate>'+new Date().toUTCString()+'</pubDate><description>'+content+'行业整体保持扩张态势，装机结构继续向风电光伏倾斜。</description></item>'
     return new Response('<rss><channel>'+row(q,key+'/one')+row(q+' 补充',key+'/two')+'</channel></rss>')
   }
   if(['feeds.bbci.co.uk','www.theguardian.com','www.chinanews.com.cn'].includes(url.hostname)){counts.headlines++;return new Response(rss)}
   assert.ok(['zhipu.test','deepseek.test'].includes(url.hostname),'no actual external network: '+url.hostname)
   const body=JSON.parse(init.body),system=String(body.messages?.[0]?.content??'')
   if(system.includes(REPORT_PROMPT_MARK)){counts.reports++;return json(JSON.stringify(modelReport))}
   if(system.startsWith('只提取用户原话中需要交付')){return stream(JSON.stringify({tasks:['今天大事检索','分析研究形成报告']}))}
   if(system.startsWith('按原始要求逐项检查')){counts.reviews++;return stream(JSON.stringify({checks:[{id:1,done:reviewed},{id:2,done:reviewed}]}))}
   if(body.stream===true){
     if(Array.isArray(body.tools))for(const tool of body.tools)assert.ok(['get_current_time','calculate','get_weather','web_search','read_url','stock_quote'].includes(tool.function.name),tool.function.name)
     counts.other++;return stream('<p>'+content+'</p>')
   }
   return json('{}')
 }
 globalThis.fetch=withOfflineExaFixture(globalThis.fetch)
 try{return {result:await executeScheduledTask({owner_id:owner,task:{prompt}},{secret,prepareScheduledReport:true}),counts}}
 finally{globalThis.fetch=prev}
}
test('real internal scheduler at existing budget: verified oral multi-goal research prepares actual content; rejected review cannot prepare',async()=>{
 const ok=await run(true)
 assert.ok(ok.counts.headlines);assert.equal(ok.counts.reports,1);assert.equal(ok.counts.reviews,1)
 assert.equal(ok.result.code,'prepared_report',JSON.stringify(ok.result))
 assert.equal(ok.result.prepared.formats[0],'md');assert.equal(ok.result.prepared.report.complete,true)
 assert.ok(ok.result.prepared.sources[0].url);assert.doesNotMatch(ok.result.text,/可下载|完整链接见下载文件/)
 const failed=await run(false)
 assert.equal(failed.counts.reviews,1);assert.equal(failed.result.code,'unverified')
 assert.equal(failed.result.prepared,undefined)
})

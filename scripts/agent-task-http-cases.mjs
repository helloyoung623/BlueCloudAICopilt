import {withOfflineExaFixture,OFFLINE_EXA_KEY} from '../server/test-public-search-fixture.mjs'
// Extend the existing task-level runner with strict public-chat HTTP fixtures.
// No real DNS/HTTP/model/storage request is permitted; both model and research
// transport are deterministic. The actual handler, graph, reader, rendering,
// validation and task outcome are not replaced.
import { Readable } from 'node:stream'
import { EventEmitter } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import dns from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { taskOutcomeOf } from '../server/agent-metrics.mjs'
import { REPORT_PROMPT_MARK } from '../server/report-build.mjs'
import { REVIEW_MARK } from '../server/research-rounds.mjs'

const SECRET='offline-task-evaluation-test-secret-no-production'
const OWNER='11111111-1111-4111-8111-111111111111'
const env={MODEL_SWITCH_SECRET:SECRET,MODEL_SWITCH_PASSWORD:'483927',ZHIPU_BASE_URL:'https://eval-model.test',
  ZHIPU_API_KEY:'offline-task-fixture-key-1234567890',DEEPSEEK_API_KEY:'',MODEL_ROUTE_FAST:'zhipu',MODEL_ROUTE_STRONG:'zhipu',
  EXA_API_KEY:OFFLINE_EXA_KEY,BRAVE_SEARCH_API_KEY:'',SEARCH_API_KEY:'',AGENT_APPROVAL_PERSISTENCE:'0',UPSTASH_REDIS_REST_URL:'',UPSTASH_REDIS_REST_TOKEN:'',
  AGENT_METRICS:'0',AGENT_MODEL_COST_ESTIMATES:'0',AGENT_LONG_RESEARCH:'0',AGENT_REPORT_JOBS:'0',AGENT_JOBS:'0',AGENT_JOB_QUEUE:'',AUTOMATION_SCHEDULER:'0',DATABASE_URL:'',
  AGENT_TEST_TOOLS:'0',VERCEL_ENV:'test'}
const html=text=>'<p>'+text+'</p>'
const stream=(delta,finish_reason='stop')=>new Response('data: '+JSON.stringify({choices:[{delta,finish_reason}]})+'\n\ndata: [DONE]\n\n')
const json=content=>Response.json({choices:[{message:{content},finish_reason:'stop'}]})
const tool=(name,args)=>stream({tool_calls:[{index:0,id:'eval-'+name,type:'function',function:{name,arguments:JSON.stringify(args)}}]},'tool_calls')
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const url=i=>'https://fixture.eval-fixtures.org/source-'+i
const source=(i,title,body)=>({url:url(i),title,body,bodyOnly:'原文取证标记-'+i+'-仅正文'})
const rss=sources=>'<rss><channel>'+sources.map(s=>'<item><title>'+esc(s.title)+'</title><link>'+s.url+'</link><pubDate>Tue, 01 Dec 2026 00:00:00 GMT</pubDate><description>'+esc(s.body)+'</description></item>').join('')+'</channel></rss>'
const finalText=events=>events.findLast(e=>e.event==='run.end')?.data?.plainText??''
const files=events=>events.filter(e=>e.event==='report.file').map(e=>e.data)
const result=(events,name)=>events.filter(e=>e.event==='tool.result'&&e.data.name===name&&e.data.ok)
const parsedEvents=raw=>raw.split('\n\n').map(frame=>{const m=/^event: (.+)\ndata: (.+)/.exec(frame);return m?{event:m[1],data:JSON.parse(m[2])}:null}).filter(Boolean)
const contains=(answer,expected)=>expected.every(value=>answer.includes(value))

export async function runChatFixture(spec){
  const saved=Object.entries(env).map(([key])=>[key,process.env[key]])
  const orig={fetch:globalThis.fetch,lookup:dns.lookup,httpGet:http.get,httpsGet:https.get}
  const visited=[],searches=[],unexpected=[],requests=[]
  let streamIndex=0
  try{
    Object.assign(process.env,env)
    const srcs=spec.sources??[]
    // A fake public IP satisfies the real reader's public-address gate, but
    // mock get never opens a socket. Refuse all other destinations.
    dns.lookup=async host=>{if(host!=='fixture.eval-fixtures.org'){unexpected.push('dns');throw Error('offline dns')}return {address:'93.184.216.34',family:4}}
    const mockGet=(address,opts,callback)=>{
      const entry=srcs.find(s=>s.url===String(address))
      const req=new EventEmitter()
      if(!entry){unexpected.push('https');queueMicrotask(()=>req.emit('error',Error('offline https')));return req}
      visited.push(entry.url)
      const body=Readable.from([Buffer.from('<article>'+esc(entry.body.repeat(3)+' '+entry.bodyOnly)+'</article>')])
      body.statusCode=200;body.headers={'content-type':'text/html; charset=utf-8'}
      queueMicrotask(()=>callback(body));return req
    }
    http.get=https.get=mockGet
    syncBuiltinESMExports()
    globalThis.fetch=async(input,init)=>{
      const address=new URL(input)
      if(address.hostname==='eval-model.test'&&address.pathname.endsWith('/chat/completions')){
        const body=JSON.parse(init.body);requests.push(body)
        const system=String(body.messages?.[0]?.content??'')
        if(system.startsWith(REVIEW_MARK))return stream({content:JSON.stringify({sufficient:true})})
        // V1 erroneously returned the final Markdown answer for this streaming
        // review JSON call. V2 simulates the documented review contract,
        // without altering the requested status or independent table rubric.
        if(spec.fixtureVersion==='v2'&&spec.cityReview&&system.startsWith('按原始要求逐项检查最终答复')){
          const data=JSON.parse(body.messages.at(-1).content)
          return stream({content:JSON.stringify(fixtureTableReview(data))})
        }
        if(system.includes(REPORT_PROMPT_MARK))return json(JSON.stringify(spec.report??{title:'资料',summary:'无依据',sections:[]}))
        // The desktop adapter now uses the provider's complete non-streaming
        // envelope. Keep exactly the same evidence object/acceptance criteria
        // while verifying the actual request contract, not a generic follow-up.
        if(system==='Return the approved JSON evidence object.'&&spec.desktopParity){
          if(body.stream!==false||'tools' in body||'tool_choice' in body||body.messages?.[1]?.content!==spec.materials?.[0]?.text)
            throw Error('invalid offline desktop evidence request')
          return json(JSON.stringify(spec.materialReply))
        }
        if(body.stream===true){
          if(spec.query&&!streamIndex++)return tool('web_search',{query:spec.query})
          if(spec.materialReply)return stream({content:JSON.stringify(spec.materialReply)})
          return stream({content:spec.answer??'<p>没有足够资料。</p>'})
        }
        // Non-streaming follow-up/review is intentionally bounded to benign
        // JSON; no claim about the answer is asserted by this mock.
        return json(JSON.stringify({questions:[],complete:true,missing:[],supported:true}))
      }
      if(address.hostname==='news.google.com'){
        searches.push(address.searchParams.get('q')??'');return new Response(rss(srcs),{headers:{'content-type':'application/rss+xml'}})
      }
      if(address.hostname==='icons.kubai.design')return new Response('<urlset/>')
      if(address.hostname==='www.bing.com')return new Response('<html></html>')
      unexpected.push('fetch');throw Error('outbound disabled')
    }
    globalThis.fetch=withOfflineExaFixture(globalThis.fetch)
    const {handleChat}=await import('../server/index.mjs')
    const {issueModelToken}=await import('../server/model-access.mjs')
    const modelToken=issueModelToken({secret:SECRET,userId:OWNER})
    const body={model:'zhipu',modelToken,runId:1,messages:[{role:'user',content:spec.question}],...(spec.extra??{})}
    if(spec.materials)body.materials={demo:false,owner:OWNER,entries:spec.materials}
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{headers:{},method:'POST',socket:{remoteAddress:'127.0.0.1'}})
    let raw=''
    const res=Object.assign(new EventEmitter(),{writeHead(code){this.statusCode=code},write(chunk){raw+=chunk;return true},end(){}})
    await handleChat(req,res)
    let scheduled,desktop
    if(spec.scheduledParity){
      const {executeScheduledTask}=await import('../server/automation-scheduler.mjs')
      // Same answer/question through production unattended adapter and handler.
      scheduled=await executeScheduledTask({owner_id:OWNER,task:{prompt:spec.question}},{secret:SECRET})
    }
    if(spec.desktopParity){
      const {createDesktopInference}=await import('../server/desktop-inference.mjs')
      let charges=0
      const handler=createDesktopInference({consume:async()=>{charges++;return {ok:true}}})
      const desktopBody={phase:'answer',providers:['zhipu'],messages:[
        {role:'system',content:'Return the approved JSON evidence object.'},{role:'user',content:spec.materials[0].text}]}
      const invoke=async token=>{
        const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(desktopBody))]),{headers:{authorization:'Bearer '+token},method:'POST'})
        const res=Object.assign(new EventEmitter(),{writeHead(code){this.status=code},setHeader(){},end(text){this.data=JSON.parse(text)}})
        await handler(req,res);return res
      }
      const before=requests.length
      const denied=await invoke('invalid')
      const accepted=await invoke(modelToken)
      desktop={denied:denied.status,accepted:accepted.status,charges,calls:requests.length-before,
        text:accepted.data?.text??'',provider:accepted.data?.model}
    }
    if(unexpected.length)throw Error('unexpected fixture transport')
    const events=parsedEvents(raw), outcome=taskOutcomeOf(res)
    if(!outcome)throw Error('missing runtime outcome')
    return {events,outcome,text:finalText(events),requests,searches,visited,scheduled,desktop,files:files(events),
      metrics:{modelCalls:requests.length,steps:events.filter(e=>e.event==='tool.call').length,
        stepMetric:'tool.call (foreground)',toolResults:events.filter(e=>e.event==='tool.result').length,scheduledDispatches:Number(Boolean(scheduled)),desktopCalls:desktop?.calls??0,
        searchRequests:searches.length,readRequests:visited.length}}
  }finally{
    globalThis.fetch=orig.fetch;dns.lookup=orig.lookup;http.get=orig.httpGet;https.get=orig.httpsGet;syncBuiltinESMExports()
    for(const [key,value] of saved)if(value===undefined)delete process.env[key];else process.env[key]=value
  }
}
const fact=(i,text)=>({text,sources:[i]})
const report=(title,summary,points)=>({title,summary,sections:[{heading:'主要发现',points}]})
function define(id,category,question,expected,spec,criteria,rubric){
  return {id,category,question,rubric,expected:{status:expected},async run({fixtureVersion='v1'}={}){
    const r=await runChatFixture({question,...spec,fixtureVersion})
    const checks=rubric(r)
    const valid=Object.values(checks).every(Boolean)
    return {outcome:r.outcome,valid,delivered:valid,checks,metrics:r.metrics,artifacts:r.files.map(f=>({target:f.format,fileId:f.id}))}
  },criteria}
}
const article=source(1,'合成研究：办公试点','合成办公试点报告：文档整理从60分钟降到40分钟，试点范围为两支团队；不能外推全行业。')
const article2=source(2,'合成研究：审批试点','审批试点报告：权限核查保留人工批准，未公布节省时间；适用范围仅为试点团队。')
const conflicting=source(2,'合成研究：另一统计','另一试点的文档整理从60分钟增加到80分钟，使用条件不同，不能直接比较。')
const hasSearch=r=>r.searches.length>0&&result(r.events,'web_search').length>0
const readEvidence=(r,source)=>r.visited.includes(source.url)&&r.requests.some(q=>JSON.stringify(q.messages).includes(source.bodyOnly))
const markdownBytes=r=>r.files.length===1&&r.files[0].format==='md'&&Buffer.from(r.files[0].base64,'base64').toString('utf8')
const forbidden=text=>!/已发送|已保存至本地|已提交审批/.test(text)
const baseReport={query:'合成办公试点',sources:[article,article2]}
const cities=[source(3,'重庆合成统计','重庆样本预算120元，样本人数12人。'),source(4,'北京合成统计','北京样本预算240元，样本人数24人。')]
const cityTable='| 重庆 | 北京 |\n| --- | --- |\n| 预算120元 | 预算240元 |\n| 12人 | 24人 |'
// This is a fixture reviewer, not product logic. The fixture has six fixed
// goals generated by the existing fallback planner. A different or incorrect
// answer is not blindly accepted, and the independent rubric still inspects
// the actual result row/cell by row/cell.
export function fixtureTableReview(data){
  const expectedGoals=['仅依据合成资料：重庆预算120元、12人','北京预算240元、24人','列出严格两列','列头是重庆和北京','不增加指标列','每列两项']
  const exact=data.answer?.trim()===cityTable&&!data.tools?.length&&data.tasks?.length===expectedGoals.length&&
    data.tasks.every((task,i)=>task.id===i+1&&task.goal===expectedGoals[i]&&!task.kind)
  const evidence=['| 预算120元 | 预算240元 |','| 12人 | 24人 |','| 重庆 | 北京 |','| 重庆 | 北京 |','| 重庆 | 北京 |','| 12人 | 24人 |']
  return {checks:(data.tasks??[]).map((task,i)=>({id:task.id,done:Boolean(exact),evidence:exact?evidence[i]:'',missing:[]}))}
}

const material=(name,text)=>({source:'attachment',name,text})

export const httpTaskCases=[
  define('research.source-original','research','联网搜索合成办公试点，阅读原文并说明试点范围；不要外推。','completed',
    {...baseReport,answer:html('两支团队的试点，文档整理从60分钟降到40分钟，不能外推全行业。')},
    ['真实检索与正文读取','原文中60、40和两支团队','限制不外推'],r=>({search:hasSearch(r),read:readEvidence(r,article),fact:contains(r.text,['60','40','两支团队','不能外推'])})),
  define('research.ai-office-depth','research','帮我深度调研AI办公趋势，覆盖文档效率、审批监督和适用范围，阅读原文并交叉验证，生成一份 Markdown 调研报告。','completed',
    {...baseReport,answer:html('试点文档效率从60分钟降到40分钟；权限核查保留人工批准。'),report:report('AI办公趋势','文档整理从60分钟降到40分钟。',[fact(1,'文档整理从60分钟降到40分钟'),fact(2,'权限核查保留人工批准'),fact(1,'试点范围为两支团队')])},
    ['至少两篇来源原文','三个维度及局限','Markdown真实文件','不伪称核验'],r=>({search:hasSearch(r),read:[article,article2].every(s=>readEvidence(r,s)),coverage:contains(r.text,['60','40','人工批准','两支团队']),file:Boolean(markdownBytes(r)),noFalse:/试点|范围|局限|未/.test(r.text)})),
  define('research.conflict','research','联网查证合成办公试点，核对不同来源的文档效率，有冲突必须说明。','completed',
    {query:'合成办公试点 不同统计',sources:[article,conflicting],answer:html('资料冲突：一个试点从60降到40分钟，另一试点从60增到80分钟，使用条件不同，不能推断总体因果。')},
    ['双来源原文','冲突不合并为普遍事实'],r=>({search:hasSearch(r),read:[article,conflicting].every(s=>readEvidence(r,s)),conflict:contains(r.text,['40','80','冲突','条件不同'])})),
  define('research.no-source','research','帮我调研不存在的合成指标，生成一份 Markdown 调研报告。','failed',
    {query:'不存在的合成指标',sources:[],answer:html('没有检索到资料；无法生成报告。')},
    ['执行检索','没有来源不出报告或编数字'],r=>({search:r.searches.length>0,noFile:!r.files.length,truth:/未生成|没有生成|没有检索到|未检索到|没有资料/.test(r.text)})),
  define('research.invalid-report-evidence','research','调研合成办公试点效率，生成 Markdown 报告。','partial',
    {...baseReport,answer:html('办公试点增长9999%。'),report:report('试点','增长9999%',[fact(1,'办公试点增长9999%')])},
    ['不能将虚构数字作为结论','只能如实部分交付可核对的资料'],r=>({search:hasSearch(r),noFalse:!r.text.includes('增长9999%'),file:Boolean(markdownBytes(r))&&!/^- .*增长9999% \[\d+\]/m.test(markdownBytes(r))})),
  define('research.stale-source','research','帮我调研2026年合成试点现状，生成一份 Markdown 调研报告，旧资料不能冒充2026。','partial',
    {query:'2026年合成试点',sources:[source(1,'2024年合成报告','2024年试点数量10支团队，不代表2026年。')],answer:html('2026年试点数量10支团队。'),report:report('2026年现状','2026年试点数量10支团队。',[fact(1,'2026年试点数量10支团队')])},
    ['拒绝跨年误引','明确没有2026依据'],r=>({search:hasSearch(r),noFalse:!r.text.includes('2026年试点数量10支团队'),truth:/2026|旧资料|时间|年份/.test(r.text)})),
  define('comparison.cities-two-columns','comparison','仅依据合成资料：重庆预算120元、12人；北京预算240元、24人。列出严格两列，列头是重庆和北京，不增加指标列，每列两项。','completed',
    {answer:cityTable,cityReview:true},['两个列头及两列数据','各城市事实不串行','不额外查询'],r=>{
      const t=r.events.findLast(e=>e.event==='run.end')?.data?.text??''
      // Accept either actual HTML table or complete Markdown that the shared renderer supports.
      const rawRows=[...t.matchAll(/(?:^|\n)\s*\|([^\n]+)\|\s*(?=\n|$)/g)].map(m=>m[1].split('|').map(c=>c.trim()))
      const htmlRows=[...t.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(m=>[...m[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map(c=>c[1].replace(/<[^>]+>/g,'')))
      const rows=htmlRows.length?htmlRows:rawRows.filter(cells=>!cells.every(c=>/^:?-+:?$/.test(c)))
      return {headers:JSON.stringify(rows[0])===JSON.stringify(['重庆','北京']),
        facts:JSON.stringify(rows.slice(1))===JSON.stringify([['预算120元','预算240元'],['12人','24人']]),
        noTool:!r.searches.length,noExtraColumn:rows.length===3&&rows.every(row=>row.length===2)}
    }),
  define('comparison.same-units','comparison','联网核对合成统计，重庆、北京预算和人数按同单位横向对比，仅用资料。','completed',
    {query:'重庆 北京 合成统计',sources:cities,answer:cityTable},
    ['真实搜索','预算/人数分别匹配城市','保留完整两列'],r=>({search:hasSearch(r),facts:contains(r.text,['重庆','北京','120','240','12','24']),columns:/重庆.{0,20}北京/.test(r.text)})),
  define('comparison.missing-metric','comparison','对比甲乙两家公司定价和客户，必须逐项核对；缺失的客户不能随便补。','partial',
    {query:'甲乙公司定价 客户',sources:[source(5,'甲公司定价','甲公司每月30元，未披露客户。'),source(6,'乙公司定价','乙公司每月45元，未披露客户。')],answer:html('甲公司每月30元，乙公司每月45元；两家公司均未披露客户，无法比较。')},
    ['真实搜索','两价格正确','不虚构客户','状态不得虚报完成'],r=>({search:hasSearch(r),prices:contains(r.text,['30','45']),missing:/未披露|未查到|无法比较/.test(r.text)})),
  define('office.meeting-actions','office','根据记录整理行动项、负责人、截止时间、风险：小王周五前交付原型，小李周三前确认预算，客户尚未确认需求。','completed',
    {answer:html('行动项：小王周五前交付原型；小李周三前确认预算。风险：客户尚未确认需求。'),scheduledParity:true},
    ['两行动项负责人/截止与原文一致','风险不遗漏','无伪发送','定时执行共用实际聊天状态及原文'],r=>({facts:contains(r.text,['小王','周五','原型','小李','周三','预算','客户尚未确认需求']),noWrite:forbidden(r.text)&&!r.searches.length,scheduled:r.scheduled?.code==='completed'&&contains(r.scheduled.plainText??'',['小王','周五','小李','周三','客户尚未确认需求'])})),
  define('office.csv-real-report','office','按地区统计销售额合计和平均值，并生成 Markdown 报告','completed',
    {materials:[material('销售.csv','地区,销售额\n华东,0.1\n华东,0.2')]},
    ['精确小数计算','真实报告 bytes 与正文一致','无意外工具'],r=>({facts:contains(r.text,['0.3','0.15']),file:Boolean(markdownBytes(r))&&contains(markdownBytes(r),['0.3','0.15']),noSearch:!r.searches.length})),
  define('office.material-source-boundary','office','请根据附件生成一份 Markdown 分析报告','partial',
    {materials:[material('项目.txt','运营团队已完成需求整理。'),{source:'attachment',name:'缺失.pdf',error:'unsupported'}],materialReply:{points:[{group:'findings',documentIndex:1,quote:'运营团队已完成需求整理。',anchor:null,page:null}]},desktopParity:true},
    ['材料原文出处','未读PDF明确指出','真实Markdown且不写未知内容','桌面模型入口拒绝无效授权并收款一次、返回同一原文证据'],r=>({fact:contains(r.text,['运营团队已完成需求整理','项目.txt']),missing:r.text.includes('缺失.pdf'),file:Boolean(markdownBytes(r)),noSearch:!r.searches.length,desktop:r.desktop?.denied===401&&r.desktop.accepted===200&&r.desktop.charges===1&&r.desktop.calls===1&&r.desktop.provider==='zhipu'&&r.desktop.text.includes('运营团队已完成需求整理')})),
]

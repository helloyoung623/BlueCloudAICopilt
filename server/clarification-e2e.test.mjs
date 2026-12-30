// 意图确认卡片的结构化续接端到端链路（mock 上游模型，只验证服务端真实行为）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'

process.env.ZHIPU_API_KEY = 'test-key-for-local-agent-tests'
process.env.ZHIPU_BASE_URL = 'http://localhost:9876'
process.env.DEEPSEEK_API_KEY = 'test-key-for-local-agent-tests-deepseek'
process.env.DEEPSEEK_BASE_URL = 'http://localhost:9876'
process.env.MODEL_SWITCH_PASSWORD = '483927'
process.env.MODEL_SWITCH_SECRET = 'test-secret-for-local-agent-tests'
const { handleChat } = await import('./index.mjs')
const { issueModelToken } = await import('./model-access.mjs')
const { readContinuationToken } = await import('./continuation-token.mjs')

const MODEL_TOKEN = issueModelToken({ secret: process.env.MODEL_SWITCH_SECRET, ttlMs: 60 * 60 * 1000 })

function sseStream(delta) {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`)
}
function toolCallStream(name, args, id = 'call_1') {
  return sseStream({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
}
function textStream(text) {
  return sseStream({ content: text })
}

async function runChat(body, { modelScript, externalFetch }) {
  const originalFetch = globalThis.fetch
  let streamCalls = 0
  globalThis.fetch = async (input, options) => {
    const url = new URL(input)
    const payload = JSON.parse(options?.body ?? '{}')
    if (url.hostname === 'icons.kubai.design') return Response.json({ data: [] })
    if (url.hostname === 'localhost') {
      if (!payload.stream) {
        if (String(payload.messages?.[0]?.content ?? '').startsWith('你是「意图确认」判定器')) {
          return Response.json({ choices: [{ message: { content: JSON.stringify({ needsInput: false, questions: [] }) } }] })
        }
        return Response.json({ choices: [{ message: { content: JSON.stringify({ questions: [] }) } }] })
      }
      return modelScript(streamCalls++, payload)
    }
    if(externalFetch)return externalFetch(url,options)
    throw new Error(`Unexpected request: ${url.hostname}`)
  }
  try {
    const req = Readable.from([Buffer.from(JSON.stringify({ model: 'zhipu', modelToken: MODEL_TOKEN, ...body }))])
    const res = new EventEmitter()
    const chunks = []
    res.writeHead = () => {}
    res.write = chunk => chunks.push(chunk)
    res.end = () => {}
    await handleChat(req, res)
    return chunks.join('')
      .split('\n\n').filter(Boolean).map(block => {
        const lines = block.split('\n')
        const event = lines.find(line => line.startsWith('event: '))?.slice(7).trim()
        const data = JSON.parse(lines.find(line => line.startsWith('data: '))?.slice(6).trim() ?? '{}')
        return { event, data }
      })
  } finally {
    globalThis.fetch = originalFetch
  }
}

const ORIGINAL = '创建一个自动化任务，每天早上汇总未读邮件'
const CARD_INTRO = '好的，我先确认一下任务的执行条件。'

test('缺时间弹卡 → 选 09:00 → 创建成功，已知标题/目标/周期不丢', async () => {
  const first = await runChat({ messages: [{ role: 'user', content: ORIGINAL }] }, {
    modelScript: () => toolCallStream('create_automation', {
      title: '汇总未读邮件', goal: '汇总未读邮件', cycle: '每天',
    }),
  })
  const end = first.find(e => e.event === 'run.end')
  assert.equal(first.some(e => e.event === 'answer.start'), false, '不能先输出文字追问')
  assert.deepEqual(end.data.questionRequired.questions, [{
    id: '0', title: '希望每天几点执行？', type: 'single',
    options: ['08:00', '09:00', '10:00'], allowOther: true,
  }])
  const token = end.data.questionRequired.continuation.token
  assert.equal(readContinuationToken(token).source, 'automation')

  const second = await runChat({
    messages: [
      { role: 'user', content: ORIGINAL },
      { role: 'assistant', content: CARD_INTRO },
      { role: 'user', content: '希望每天几点执行？\n09:00' },
    ],
    continuation: {
      token,
      answers: { '0': { values: ['09:00'], other: '', otherSelected: false, text: '', skipped: false } },
    },
  }, {
    // 模型续接时故意漏了 title / cycle / time，服务端要用已知参数补齐
    modelScript: () => toolCallStream('create_automation', { goal: '汇总未读邮件' }),
  })
  const created = second.find(e => e.event === 'tool.result' && e.data.output?.created === true)
  assert.ok(created, '应创建成功')
  assert.equal(created.data.output.automation.time, '09:00')
  assert.equal(created.data.output.automation.cycle, '每天')
  assert.equal(created.data.output.automation.title, '汇总未读邮件')
  assert.equal(created.data.output.automation.goal, '汇总未读邮件')
  assert.equal(second.some(e => e.data?.questionRequired), false)
})

test('缺多项时所有缺项放进一张卡，回答后创建成功', async () => {
  const first = await runChat({ messages: [{ role: 'user', content: '创建一个自动化任务，汇总未读邮件' }] }, {
    modelScript: () => toolCallStream('create_automation', { title: '汇总未读邮件', goal: '汇总未读邮件' }),
  })
  const card = first.at(-1).data.questionRequired
  assert.deepEqual(card.questions.map(q => q.title), ['希望多久执行一次？', '希望几点执行？'])
  assert.equal(card.questions[0].type, 'single')
  assert.equal(card.questions[1].type, 'single')

  const second = await runChat({
    messages: [
      { role: 'user', content: '创建一个自动化任务，汇总未读邮件' },
      { role: 'assistant', content: CARD_INTRO },
      { role: 'user', content: '希望多久执行一次？\n每天\n\n希望几点执行？\n09:00' },
    ],
    continuation: {
      token: card.continuation.token,
      answers: {
        '0': { values: ['每天'], skipped: false },
        '1': { values: ['09:00'], skipped: false },
      },
    },
  }, { modelScript: () => toolCallStream('create_automation', { goal: '汇总未读邮件' }) })
  const created = second.find(e => e.event === 'tool.result' && e.data.output?.created === true)
  assert.ok(created)
  assert.equal(created.data.output.automation.cycle, '每天')
  assert.equal(created.data.output.automation.time, '09:00')
})

test('自定义时间通过「其他」填写也能创建成功', async () => {
  const first = await runChat({ messages: [{ role: 'user', content: ORIGINAL }] }, {
    modelScript: () => toolCallStream('create_automation', { goal: '汇总未读邮件', cycle: '每天' }),
  })
  const token = first.at(-1).data.questionRequired.continuation.token
  const second = await runChat({
    messages: [
      { role: 'user', content: ORIGINAL },
      { role: 'assistant', content: CARD_INTRO },
      { role: 'user', content: '希望每天几点执行？\n15:30' },
    ],
    continuation: {
      token,
      answers: { '0': { values: [], other: '15:30', otherSelected: true, text: '', skipped: false } },
    },
  }, { modelScript: () => toolCallStream('create_automation', { goal: '汇总未读邮件', cycle: '每天' }) })
  const created = second.find(e => e.event === 'tool.result' && e.data.output?.created === true)
  assert.ok(created)
  assert.equal(created.data.output.automation.time, '15:30')
})

test('用户跳过时不补默认值、不重复弹卡、不调用创建工具', async () => {
  const first = await runChat({ messages: [{ role: 'user', content: ORIGINAL }] }, {
    modelScript: () => toolCallStream('create_automation', { goal: '汇总未读邮件', cycle: '每天' }),
  })
  const token = first.at(-1).data.questionRequired.continuation.token
  const second = await runChat({
    messages: [
      { role: 'user', content: ORIGINAL },
      { role: 'assistant', content: CARD_INTRO },
      { role: 'user', content: '已跳过' },
    ],
    continuation: { token, answers: {}, skipped: true },
  }, { modelScript: () => { throw new Error('跳过轮不应调用模型') } })
  assert.equal(second.some(e => e.data?.questionRequired), false)
  assert.equal(second.some(e => e.event === 'tool.call'), false)
  assert.match(second.at(-1).data.text, /跳过了必要信息|没有替您补默认值/)
})

test('「立即执行」与新建任务弹窗不受影响', async () => {
  const run = await runChat({
    messages: [{ role: 'user', content: '汇总未读邮件' }],
    automationRun: true,
  }, { modelScript: () => textStream('<p>本次执行没有读取到未读邮件。</p>') })
  assert.equal(run.some(e => e.data?.questionRequired), false)
  assert.equal(run.some(e => e.data?.name === 'create_automation'), false)

  const dialog = await runChat({
    messages: [{ role: 'user', content: '新建自动化任务' }],
    automationSeed: { title: '汇总未读邮件', goal: '汇总未读邮件', cycle: '每天', time: '09:00', weekdays: [], monthDays: [] },
  }, { modelScript: () => toolCallStream('create_automation', { goal: '汇总未读邮件' }) })
  assert.equal(dialog.some(e => e.data?.questionRequired), false)
  assert.equal(dialog.find(e => e.event === 'tool.result')?.data.output.created, true)
  assert.equal(dialog.find(e => e.event === 'tool.result')?.data.output.automation.time, '09:00')
})


test('普通意图结构化多选续接真实内部入口：保留原调研任务、确认选项、拒绝重复追问',async()=>{
 const original='请按我先确认的景点类型整理近期重庆和北京景点开放动态成表格'
 const title='希望包含哪些类型的景点？'
 const q={title,type:'text',options:['自然风光','历史文化','美术馆'],allowOther:true}
 const first=await runChat({messages:[{role:'user',content:original}]},{
   modelScript:()=>toolCallStream('ask_user_question',{questions:[q]})
 })
 const card=first.at(-1).data.questionRequired
 assert.ok(card,JSON.stringify(first))
 assert.equal(card.questions[0].type,'multiple')
 assert.deepEqual(card.questions[0].options,q.options)
 assert.equal(card.intro,'')
 assert.equal(first.at(-1).data.text,title)
 const signed=readContinuationToken(card.continuation.token)
 assert.equal(signed.originalRequest,original)
 const body={messages:[
   {role:'user',content:original},{role:'assistant',content:first.at(-1).data.text},
   {role:'user',content:title+'\n自然风光、历史文化'}
 ],continuation:{token:card.continuation.token,answers:{'0':{values:['自然风光','历史文化'],text:'',other:'',otherSelected:false,skipped:false}}}}
 let repeated=false,sawTask=false
 const outcome=await runChat(body,{modelScript:(_n,payload)=>{
   const summary=payload.messages.find(m=>m.role==='user'&&m.content.includes('confirmedAnswers'))
   if(summary){assert.ok(summary.content.includes(original));assert.ok(summary.content.includes('自然风光'));assert.ok(summary.content.includes('历史文化'));sawTask=true}
   if(!repeated&&summary){repeated=true;return toolCallStream('ask_user_question',{questions:[q]})}
   return textStream('<p>已依据选中的自然风光、历史文化整理重庆和北京的景点表格。</p>')
 }})
 assert.equal(outcome.find(e=>e.event==='intent.mode')?.data.mode,'research')
 assert.ok(sawTask);assert.ok(repeated)
 assert.equal(outcome.some(e=>e.data?.questionRequired),false,'不能再次弹出已回答的相同问题')
 assert.equal(outcome.some(e=>e.event==='run.error'),false)
 assert.match(outcome.find(e=>e.event==='run.end')?.data?.text,/自然风光、历史文化/)
 const invalid=await runChat({...body,continuation:{...body.continuation,token:card.continuation.token+'invalid'}},{modelScript:()=>{throw Error('invalid answer must not call provider')}})
 assert.equal(invalid.length,0)
 const mismatched=await runChat({...body,continuation:{...body.continuation,answers:{'0':{values:['自然风光','伪造候选']}}}},{modelScript:()=>{throw Error('unlisted answer must not call provider')}})
 assert.equal(mismatched.length,0)
})


test('实际聊天入口的已签名时间与天气确认完整重述可继续执行，不再原地重复发卡',async()=>{
 const cases=[
  {original:'北京时间9点，伦敦几点',filled:'北京时间2026-12-30 09:00，伦敦几点',kind:'deterministicMeeting',expected:/伦敦 2026-12-30 01:00/},
  {original:'对比北京和上海的天气',filled:'对比当前北京和上海的气温，哪个城市更热',kind:'deterministicWeather',expected:/上海的所选气温最高（20°C）/},
 ]
 for(const item of cases){
  let modelCalls=0
  const weatherRequests=[]
  const modelScript=()=>{modelCalls++;throw Error('deterministic exact turn must not call main model')}
  const externalFetch=async u=>{
   weatherRequests.push(u.hostname)
   if(u.hostname==='geocoding-api.open-meteo.com'){
     const name=u.searchParams.get('name'),beijing=name==='Beijing, China'
     assert.ok(beijing||name==='Shanghai, China',name)
     return Response.json({results:[{name:beijing?'北京':'上海',country:'中国',latitude:beijing?40:31,longitude:beijing?116:121,population:100}]})
   }
   assert.equal(u.hostname,'api.open-meteo.com')
   assert.equal(u.searchParams.get('forecast_days'),'1')
   const temp=u.searchParams.get('latitude')==='40'?10:20
   return Response.json({timezone:'Asia/Shanghai',current:{time:'2026-12-30T12:00',temperature_2m:temp,weather_code:0},daily:{time:['2026-12-30'],temperature_2m_max:[temp+5],temperature_2m_min:[temp-5],weather_code:[0],precipitation_probability_max:[0]}})
  }
  const first=await runChat({messages:[{role:'user',content:item.original}]},{modelScript,externalFetch})
  const end=first.at(-1).data,card=end.questionRequired
  assert.ok(card,JSON.stringify(first));assert.equal(card.questions[0].type,'text')
  assert.equal(readContinuationToken(card.continuation.token).known[item.kind],true)
  assert.equal(readContinuationToken(card.continuation.token).originalRequest,item.original)
  const body={messages:[{role:'user',content:item.original},{role:'assistant',content:end.text},{role:'user',content:card.questions[0].title+'\n'+item.filled}],
    continuation:{token:card.continuation.token,answers:{'0':{text:item.filled,values:[],other:'',otherSelected:false,skipped:false}}}}
  const second=await runChat(body,{modelScript,externalFetch})
  assert.equal(second.some(e=>e.data?.questionRequired),false,JSON.stringify(second))
  assert.equal(second.some(e=>e.event==='run.error'),false,JSON.stringify(second))
  assert.match(second.at(-1).data.text,item.expected)
  assert.equal(second.filter(e=>e.event==='tool.call').length,item.kind==='deterministicWeather'?2:0)
  assert.equal(weatherRequests.length,item.kind==='deterministicWeather'?4:0)
  if(item.kind==='deterministicWeather')assert.equal(second.find(e=>e.event==='verify.result')?.data.ok,true)
  assert.equal(modelCalls,0)
  const modified=await runChat({...body,messages:[...body.messages.slice(0,-1),{role:'user',content:'其他无关内容'}]},{modelScript,externalFetch})
  assert.deepEqual(modified,[],'结构化回答同真实当前提交不匹配时禁止续接')
  assert.equal(modelCalls,0)
 }
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { needsPlan, advisoryPlanCandidate, planTasks, reviewTasks, describeTaskGaps } from './task-plan.mjs'

test('简单请求跳过规划，模型不可用时保留原始目标，不能误报完成', async () => {
  const question = '计算净利润，然后分析风险'
  assert.equal(needsPlan('你好'), false)
  assert.equal(needsPlan(question), true)
  const ctx = { isClosed: () => false, taskJson: async () => 'invalid' }
  const tasks = await planTasks(ctx, question)
  assert.deepEqual(tasks.map(t => t.goal), ['计算净利润', '分析风险'])
  const reviewed = await reviewTasks(ctx, { tasks, toolLog: [], input: { lastUserContent: question } }, '回答')
  assert.ok(reviewed.every(t => t.status === 'unchecked'))
})

const structured=[
  ['比较青舟和云岭','必须支持本地部署','最好有离线编辑','最后给出选型结论',['青舟','云岭'],['比较','本地部署','离线编辑','选型结论']],
  ['梳理海桥展会的参展资格','不得包含未登记机构','优先考虑公益组织','据此列出候选名单',['海桥展会'],['参展资格','未登记机构','公益组织','候选名单']],
  ['核对东岸步道和西岸步道','不能经过施工区','尽量避开拥堵路段','最后给出路线建议',['东岸步道','西岸步道'],['核对','施工区','拥堵路段','路线建议']]
]
function scenario([first,hard,soft,last,objects,anchors]){
  const goals=[first,hard,soft,last]
  const question=goals.join('，')
  const plan={objects,tasks:goals.map((goal,i)=>({goal,kind:['goal','must','prefer','deliver'][i],anchor:anchors[i],dependsOn:i===3?[1,2]:[]}))}
  const responses=[
    ['比较结果为青舟符合而云岭不符合','青舟支持本地部署','青舟含离线编辑','选型结论为青舟'],
    ['海桥展会参展资格限登记机构','不包含未登记机构','候选优先公益组织','候选名单为海风协会'],
    ['核对结果为东岸步道已封闭而西岸步道开放','西岸步道不经过施工区','避开拥堵路段可走西岸','路线建议走西岸步道']
  ][structured.findIndex(spec=>spec[0]===first)]
  const checks=responses.map((evidence,i)=>({id:i+1,done:true,evidence}))
  return {question,plan,checks,answer:responses.join('。')+'。'}
}
async function simulate({question,plan,checks,answer}){
  const calls=[]
  const ctx={isClosed:()=>false,taskJson:async messages=>{
    calls.push(JSON.parse(messages[1].content))
    return JSON.stringify(calls.length===1?plan:{checks})
  }}
  const tasks=await planTasks(ctx,question)
  const reviewed=await reviewTasks(ctx,{tasks,input:{lastUserContent:question},toolLog:[]},answer)
  return {calls,tasks,reviewed}
}
for(const spec of structured){
  test('retain exact priorities, subjects and dependencies '+spec[0],async()=>{
    const data=scenario(spec)
    const {tasks,reviewed,calls}=await simulate(data)
    assert.equal(needsPlan(data.question),true)
    assert.deepEqual(tasks.map(t=>t.goal),data.plan.tasks.map(t=>t.goal))
    assert.deepEqual(tasks.map(t=>t.kind),['goal','must','prefer','deliver'])
    assert.deepEqual(tasks[0].objects,spec[4])
    assert.deepEqual(tasks.at(-1).dependsOn,[1,2])
    assert.deepEqual(calls[1].tasks.at(-1).dependsOn,[1,2])
    assert.equal(calls.length,2)
    assert.ok(reviewed.every(t=>t.status==='done'))
  })
  test('invented answer evidence blocks a dependent conclusion '+spec[0],async()=>{
    const data=scenario(spec)
    data.answer=data.answer.replace(data.checks[1].evidence,'暂时未知')
    const {reviewed}=await simulate(data)
    assert.deepEqual(reviewed.map(t=>t.status),['done','missing','done','missing'])
  })
}
test('invalid structure never drops the prohibition or injects an invented requirement',async()=>{
  for(const edit of [
    p=>p.tasks.splice(1,1),p=>p.tasks[1].goal='包含未登记机构',p=>p.tasks[1].goal='必须有五星评价',
    p=>p.objects.push('无关展会'),p=>p.tasks[1].kind='prefer',p=>p.tasks[0].dependsOn=[4],
    p=>p.tasks[3].dependsOn=[3],p=>p.tasks[2].anchor='五星评价',p=>p.tasks=['整理材料','必须有五星评价']
  ]){
    const data=scenario(structured[1])
    edit(data.plan)
    const {tasks,calls}=await simulate(data)
    assert.ok(tasks.some(t=>t.goal.includes('不得包含未登记机构') && t.kind==='must'))
    assert.doesNotMatch(JSON.stringify(tasks),/五星评价|无关展会/)
    assert.equal(calls.length,2)
  }
})
test('a preference cannot veto a conclusion; a negated requirement cannot be inverted',async()=>{
  const data=scenario(structured[1])
  data.checks[2].done=false
  assert.equal((await simulate(data)).reviewed.at(-1).status,'done')
  data.answer=data.answer.replace('不包含','包含')
  data.checks[1].evidence='包含未登记机构'
  assert.equal((await simulate(data)).reviewed.at(-1).status,'missing')
})
test('a quotation cannot crop a denial or an unresolved condition',async()=>{
  for(const claim of ['青舟不支持本地部署','青舟是否支持本地部署尚未确认','青舟支持本地部署，但仅限升级版']){
    const data=scenario(structured[0])
    data.answer=data.answer.replace(data.checks[1].evidence,claim)
    data.checks[1].evidence='支持本地部署'
    const {reviewed}=await simulate(data)
    assert.equal(reviewed[1].status,'missing')
    assert.equal(reviewed[3].status,'missing')
  }
})
test('an explicit exception cannot disappear when checking a hard condition',async()=>{
  const data=scenario(structured[1])
  data.question=data.question.replace('未登记机构','未登记机构（公益项目除外）')
  data.plan.tasks[1].goal+='（公益项目除外）'
  assert.equal((await simulate(data)).reviewed[1].status,'missing')
  data.answer=data.answer.replace('不包含未登记机构','不包含未登记机构（公益项目除外）')
  data.checks[1].evidence+='（公益项目除外）'
  assert.equal((await simulate(data)).reviewed[1].status,'done')
})
test('repeating instructions or quoting unrelated prose is not coverage',async()=>{
  const data=scenario(structured[0])
  data.answer=data.question
  data.checks=data.plan.tasks.map(({goal},i)=>({id:i+1,done:true,evidence:goal}))
  assert.equal((await simulate(data)).reviewed[1].status,'missing')
  data.plan.tasks[1].goal='虚构要求'
  data.answer='已全部完成。'
  data.checks.forEach(c=>{c.evidence='已全部完成'})
  assert.ok((await simulate(data)).reviewed.every(t=>t.status==='missing'))
})

const longResearch = '帮我做一份面向企业办公场景的 AI Agent 竞品研究，对比 Microsoft 365 Copilot、ChatGPT Business 和 Claude Team。重点关注它们如何完成复杂跨应用任务，而不仅是聊天能力。\n\n请自行拆解研究任务，从官网、官方文档和实际产品案例搜集证据，逐一比较：文件与知识库访问、跨应用执行、任务规划、权限审批、自动化以及产物交付。明确哪些功能已正式可用、哪些仍有限制或处于预览阶段。对存在冲突或找不到证据的信息，继续查证，不要自行补全。\n\n最后结合我们的企业办公智能体产品，给出 3 个最值得优先改进的能力、实际用户场景、实现难点和优先级，并为关键结论附上可打开的原始来源链接。不要只给功能列表，要给出有依据的产品决策。'

test('长企业竞品研究的规划模型 JSON 不完整时，保留各完整要求而不是前五片段加整个尾部', async()=>{
  const options=[]
  const ctx={isClosed:()=>false,toolRemainingMs:()=>100_000,reportRemainingMs:()=>100_000,taskJson:async(_messages,o)=>{options.push(o);return '{"tasks":['}}
  const tasks=await planTasks(ctx,longResearch)
  assert.ok(tasks.length>=7)
  assert.ok(tasks.some(t=>t.goal.includes('文件与知识库访问、跨应用执行、任务规划、权限审批、自动化以及产物交付')))
  assert.ok(tasks.some(t=>t.goal.includes('实现难点和优先级')&&t.kind==='deliver'))
  assert.ok(tasks.some(t=>t.goal.includes('不要自行补全')&&t.kind==='must'))
  const clean=s=>s.replace(/[。！？!?\s]+/g,'')
  assert.equal(clean(tasks.map(t=>t.goal).join('')),clean(longResearch))
  assert.deepEqual(options,[{longRequest:true,scheduledDeep:false,maxTokens:1800,timeoutMs:12_000}])
})

test('明确缺项仅显示原要求中的具体维度，并区分复核不可靠或虚构维度', async()=>{
  const ctx={isClosed:()=>false,taskJson:async()=> 'invalid'}
  const tasks=await planTasks(ctx,longResearch)
  const target=tasks.find(t=>t.goal.includes('权限审批'))
  const other=tasks.find(t=>t.goal.includes('正式可用'))
  const reviewed=await reviewTasks({...ctx,taskJson:async()=>JSON.stringify({checks:[
    {id:target.id,done:false,missing:['权限审批','产物交付','不存在的需求','帮我做一份面向企业办公场景的 AI Agent 竞品研究']},
    {id:other.id,done:true,evidence:'没有出现的虚构证据'},
  ]})},{tasks,toolLog:[],input:{lastUserContent:longResearch}},'<p>这里只提供经过核实的部分文件访问情况。</p>')
  assert.equal(reviewed[target.id-1].status,'missing')
  assert.equal(reviewed[other.id-1].status,'missing')
  const summary=describeTaskGaps(reviewed,{longRequest:true})
  assert.deepEqual(summary.missing,['权限审批','产物交付'])
  assert.equal(summary.hasUnverified,true)
  assert.doesNotMatch(JSON.stringify(summary),/帮我做一份|不存在的需求|虚构证据/)
})

test('长研究复核可看到原来10000字之后的有效证据；真正截断时不冒充具体缺项', async()=>{
  const ctx={isClosed:()=>false,taskJson:async()=> 'invalid'}
  const tasks=await planTasks(ctx,longResearch)
  const target=tasks.find(t=>t.goal.includes('正式可用'))
  const evidence='正式可用范围已列出，预览阶段有单独说明'
  let reviewInput
  const reviewer={...ctx,taskJson:async(messages)=>{reviewInput=JSON.parse(messages[1].content);return JSON.stringify({checks:[{id:target.id,done:true,evidence}]})}}
  const reviewed=await reviewTasks(reviewer,{tasks,toolLog:[],input:{lastUserContent:longResearch}},'甲'.repeat(10_001)+evidence)
  assert.ok(reviewInput.answer.includes(evidence))
  assert.equal(reviewed[target.id-1].status,'done')
  const truncated=await reviewTasks({...ctx,taskJson:async(messages)=>{
    reviewInput=JSON.parse(messages[1].content)
    return JSON.stringify({checks:[{id:target.id,done:false,missing:['正式可用']}]})
  }},{tasks,toolLog:[],input:{lastUserContent:longResearch}},'甲'.repeat(24_001)+evidence)
  assert.equal(reviewInput.answerTruncated,true)
  assert.equal(truncated[target.id-1].status,'missing')
  assert.equal(truncated[target.id-1].reviewState,'unverified')
  assert.ok(!describeTaskGaps(truncated,{longRequest:true}).missing.includes('正式可用'))
})

test('长任务结构化检查预算不足时不额外消耗时间，也不宣布全部完成', async()=>{
  let attempts=0
  const ctx={isClosed:()=>false,toolRemainingMs:()=>5_500,reportRemainingMs:()=>100_000,taskJson:async()=>{attempts++;return '{}'}}
  const tasks=await planTasks(ctx,longResearch)
  const reviewed=await reviewTasks(ctx,{tasks,toolLog:[],input:{lastUserContent:longResearch}},'已有部分答案。')
  assert.equal(attempts,0)
  assert.ok(reviewed.every(t=>t.status!=='done'))
  assert.deepEqual(describeTaskGaps(reviewed,{longRequest:true}).missing,[])
})

test("短文本但明确深度任务允许7项规划，完整性审阅能看到长答复后段",async()=>{
 const goals=['深入研究企业AI','比较费用','分析权限','核对证据','识别风险','检查自动化','列出建议'];
 const question=goals.join('。')+'。';
 const opts=[];
 const ctx={isClosed:()=>false,toolRemainingMs:()=>100000,reportRemainingMs:()=>100000,
   taskJson:async(messages,o)=>{opts.push(o);return JSON.stringify({objects:[],tasks:goals.map(goal=>({goal,kind:'goal',anchor:goal.slice(-2),dependsOn:[]}))})}};
 const tasks=await planTasks(ctx,question);
 assert.equal(tasks.length,7);
 assert.equal(opts[0].maxTokens,1800);
 let seen;
 await reviewTasks({...ctx,taskJson:async(messages)=>{seen=JSON.parse(messages[1].content);return '{"checks":[]}' }},{input:{lastUserContent:question},tasks,toolLog:[]},'证据'.repeat(5500)+'末尾实际建议');
 assert.ok(seen.answer.includes('末尾实际建议'));
});

test('单一交付的连接词交给语义任务清单判断，不强拆；错误或遗漏的清单仍走保守回退',async()=>{
  const question='请写一篇关于团队协作以及沟通的短文'
  assert.equal(needsPlan(question),true)
  assert.equal(advisoryPlanCandidate(question),true)
  const proposal={objects:[],tasks:[{goal:question,kind:'goal',anchor:'短文',dependsOn:[]}]}
  assert.deepEqual(await planTasks({isClosed:()=>false,taskJson:async()=>JSON.stringify(proposal)},question,false,{advisory:true}),[])
  for(const invalid of [{...proposal,tasks:[{...proposal.tasks[0],goal:'请写一篇关于团队协作'}]},{...proposal,objects:['团队协作','沟通']}]){
    assert.ok((await planTasks({isClosed:()=>false,taskJson:async()=>JSON.stringify(invalid)},question,false,{advisory:true})).length>0)
  }
  for(const mandatory of ['计算利润以及分析风险','整理资料并且发送邮件','写计划以及最后给出建议','读取网页以及总结结论','比较产品以及成本','写短文以及必须提及风险']){
    assert.equal(advisoryPlanCandidate(mandatory),false,mandatory)
  }
})

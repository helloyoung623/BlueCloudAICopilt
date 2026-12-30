import test from 'node:test'
import assert from 'node:assert/strict'
import { needsPlan, planTasks, reviewTasks } from './task-plan.mjs'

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

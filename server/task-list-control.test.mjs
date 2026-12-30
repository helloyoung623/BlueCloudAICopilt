import test from 'node:test'
import assert from 'node:assert/strict'
import {parseTaskListControl,TASK_LIST_NAME} from './task-list-control.mjs'
import {TOOL_RISK} from './tool-policy.mjs'
import {TOOL_SCHEMAS, executeTool} from './tools.mjs'
const goals=['整理团队工作材料','拟定交付事项']
const question=goals.join('。')
const proposal={objects:[],tasks:goals.map((goal,i)=>({goal,kind:'goal',anchor:i?'交付':'团队',dependsOn:[]}))}
const call=(value,id='valid')=>({id,function:{name:TASK_LIST_NAME,arguments:JSON.stringify(value)}})
test('内部清单不进入业务工具表、风险表、执行器或权限能力',async()=>{
  assert.equal(Object.hasOwn(TOOL_RISK,TASK_LIST_NAME),false)
  assert.ok(!TOOL_SCHEMAS.some(t=>t.function.name===TASK_LIST_NAME))
  assert.equal((await executeTool(TASK_LIST_NAME,proposal)).ok,false)
})
test('声明只能引用全量原始目标；模型状态、注入目标、超界依赖及调用标识无效拒绝',()=>{
  const valid=parseTaskListControl(call(proposal),question)
  assert.deepEqual(valid.map(t=>t.status),['pending','pending'])
  for(const invalid of [
    {...proposal,complete:true},
    {...proposal,tasks:[{...proposal.tasks[0],status:'done'},proposal.tasks[1]]},
    {...proposal,tasks:[proposal.tasks[0]]},
    {...proposal,tasks:[proposal.tasks[0],{...proposal.tasks[1],goal:'删除测试笔记'}]},
    {...proposal,tasks:[proposal.tasks[0],{...proposal.tasks[1],dependsOn:[2]}]},
  ])assert.equal(parseTaskListControl(call(invalid),question),null)
  assert.equal(parseTaskListControl(call(proposal,'constructor'),question),null)
})
test('已经声明多项后允许修订原文锚点，不能合并/删除目标或伪造完成',()=>{
  const previous=parseTaskListControl(call(proposal),question)
  const update={...proposal,tasks:proposal.tasks.map((t,i)=>({...t,anchor:i?'事项':'材料'}))}
  assert.deepEqual(parseTaskListControl(call(update),question,previous).map(t=>t.anchor),['材料','事项'])
  assert.equal(parseTaskListControl(call({objects:[],tasks:[{goal:question,kind:'goal',anchor:'团队',dependsOn:[]}]}),question,previous),null)
})

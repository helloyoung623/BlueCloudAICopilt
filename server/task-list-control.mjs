// A graph-control operation, not an executor capability. Never register in
// TOOL_SCHEMAS or permit in pending/tools; only the currently offered model
// response may propose an advisory checklist, before any business tool runs.
import { validateTaskListProposal } from './task-plan.mjs'
export const TASK_LIST_NAME='set_task_list'
export const TASK_LIST_CONTROL_TOOL={
  type:'function',function:{name:TASK_LIST_NAME,
  description:'仅在原请求确有多个交付项时，声明本轮任务清单；也可在执行任何业务工具前修订一次。不是业务操作，不授予权限，不声明完成。逐段连续引用用户原话，按顺序覆盖全部内容，只能省略段间标点空格，不得引入新目标。单一交付不必拆分；不要和其他工具混合调用。',
  parameters:{type:'object',additionalProperties:false,required:['objects','tasks'],properties:{
    objects:{type:'array',maxItems:6,items:{type:'string'}},
    tasks:{type:'array',minItems:1,maxItems:6,items:{type:'object',additionalProperties:false,
      required:['goal','kind','anchor','dependsOn'],properties:{
        goal:{type:'string',maxLength:100},kind:{type:'string',enum:['goal','must','prefer','deliver']},
        anchor:{type:'string',maxLength:30},dependsOn:{type:'array',items:{type:'integer',minimum:1}},
      }}}
  }}}
}
const exactKeys=(object,keys)=>object&&typeof object==='object'&&!Array.isArray(object)&&
  Object.keys(object).length===keys.length&&keys.every(k=>Object.hasOwn(object,k))
export function parseTaskListControl(call,question,previous=[]) {
  if(typeof call?.id!=='string'||!call.id.trim()||call.id.length>128||Object.hasOwn(Object.prototype,call.id))return null
  if(typeof call.function?.arguments!=='string'||call.function.arguments.length>8000)return null
  let value
  try {value=JSON.parse(call.function.arguments)} catch {return null}
  if(!exactKeys(value,['objects','tasks'])||!Array.isArray(value.tasks)||value.tasks.some(t=>!exactKeys(t,['goal','kind','anchor','dependsOn'])))return null
  const parsed=validateTaskListProposal(value,question,{deep:false},{allowSingle:true})
  if(!parsed)return null
  // Once a multi-item checklist is accepted, a revision cannot merge/delete
  // its goals, constraints, objects or dependencies. No completion flags
  // supplied by the model can ever pass the exact-key validator.
  if(previous.length&&(parsed.length!==previous.length||previous.some((old,i)=>{
    const next=parsed[i]
    return next.goal!==old.goal||next.kind!==old.kind||
      old.objects?.some(o=>!next.objects.includes(o))||
      old.dependsOn?.some(id=>!next.dependsOn.includes(id))
  }))) return null
  return parsed.length===1?[]:parsed
}

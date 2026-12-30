import { durableResearchEnabled, makeResearchPayload, researchProduct, researchQuestion } from './durable-research.mjs'
import { reportExportContext } from './report-job-product.mjs'
import { jobPool, jobStore } from './agent-job-store.mjs'
import { createJobNotifier } from './agent-job-queue.mjs'
import { observeEvent } from './agent-metrics.mjs'
import { htmlToPlain } from './chat-text.mjs'
let store
function configuredStore(){
  if(!durableResearchEnabled())return null
  try{
    if(!store){const pool=jobPool();if(pool)store=jobStore(pool,{queueDispatch:true})}
    return store
  }catch{return null}
}
// Explicit prefix is reserved even if unavailable; never silently run a short
// foreground turn or send project/file material through this public route.
export function prepareDurableResearch(turn, {owner, demoMode, scheduledOwner, modelIds, enabled=durableResearchEnabled()}){
  const question=researchQuestion(turn.rawLastUserText)
  if(question===null)return null
  const {body}=turn
  if(!enabled)return {error:'后台深度调研暂未启用。'}
  if(!owner||demoMode||scheduledOwner||body.operationUnconfirmed||body.materials||body.answerQuotes?.length||
      body.workbench||body.automationRun||body.automationSeed||body.continuation||body.turnContext?.projectId!=null)
    return {error:'后台深度调研仅支持已保存的普通云端对话和公开资料。'}
  const context=reportExportContext(body,{enabled})
  if(!context||context.owner!==owner.toLowerCase())return {error:'后台深度调研需要已保存的会话与有效账号。'}
  const payload=makeResearchPayload(question,context,modelIds)
  return payload?{context,payload}:{error:'请输入明确的公开调研主题，不支持附件、私有文件或其他操作。'}
}
export async function findDurableResearch(input,{jobs=configuredStore(),notify=jobs&&createJobNotifier(jobs)}={}){
  if(!jobs||!notify)return null
  const {context}=input
  const prior=await jobs.findResearchByKey(context.owner,context.key,context.conversationId)
  if(!prior)return null
  return {job:prior,delivery:prior.state==='queued'||prior.state==='running' ? await notify(context.owner,prior).catch(()=> 'pending') : 'not_needed'}
}
export async function submitDurableResearch(input,{jobs=configuredStore(),notify=jobs&&createJobNotifier(jobs)}={}){
  if(!jobs||!notify)return {error:'后台调研服务暂不可用。'}
  const {context,payload}=input
  try{
    const prior=await findDurableResearch(input,{jobs,notify})
    if(prior)return prior
    const result=await jobs.enqueue(context.owner,context.key,payload,researchProduct(payload))
    if(!result.job||result.status)return {error:'后台调研任务未创建，请稍后重试。'}
    return {job:result.job,delivery:await notify(context.owner,result.job).catch(()=> 'pending')}
  }catch{return {error:'后台调研提交结果暂无法确认，请重新打开本会话检查状态。'}}
}
export function emitDurableResearch(res,sse,key,result,runId){
  const text=result.error?'<p>'+result.error+'</p>':result.delivery==='pending'?
    '<p>后台深度调研任务已保存，但通知尚未确认。请使用重试入口恢复任务。</p>':
    result.job?.state==='cancelled'?'<p>此后台调研任务已取消。</p>':result.job?.state==='failed'?'<p>此后台调研尚未完成，请使用重试入口。</p>':result.job?.state==='succeeded'?'<p>此后台调研任务已完成，请查看本会话中的报告文件。</p>':'<p>后台深度调研已提交。关闭网页不影响已经通知的任务；进度和研究报告会保留在本会话。</p>'
  const data={text,plainText:htmlToPlain(text),usage:null,sources:[],followUps:[],...(result.job?{reportJobKey:key}:{})}
  sse(res,'run.start',{runId})
  if(result.error)observeEvent(res,'task.signal','unknown')
  else if(result.job?.state==='cancelled'||result.job?.state==='failed')observeEvent(res,'task.export',result.job.state)
  sse(res,'answer.start',{})
  sse(res,'message.delta',{text})
  sse(res,'answer.end',{sources:[],...(result.job?{reportJobKey:key}:{})})
  sse(res,'run.end',data)
  res.end()
}

// The browser's locator does not authorize delivery. Reuse the existing
// narrow same-account conversation reader, only one task, read-only.
// No queue, reportExport, cloud write, external data or checkpoint.
import {createHash} from 'node:crypto'
import {createMemoryStore} from './cloud-memory.mjs'
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
function operationClaim(body,owner,e){
  const t=body.turnContext
  if(body.operationUnconfirmed===true||!uuid.test(owner??'')||!e||Object.keys(e).length!==2||
      !uuid.test(e.operationId??'')||!Number.isSafeInteger(e.conversationId)||e.conversationId<=0||
      !Number.isSafeInteger(body.runId)||body.runId<0||
      t&&(t.owner!==owner||t.demo!==false||t.conversationId!==e.conversationId))return null
  return {owner,operationId:e.operationId,conversationId:e.conversationId,runId:body.runId,demo:false}
}
export function dataTaskOperationClaim(body,owner){return operationClaim(body,owner,body.dataTaskOperation)}
export function dataTaskArtifactClaim(body,owner){
  const claim=operationClaim(body,owner,body.dataTaskExport)
  const op=dataTaskOperationClaim(body,owner)
  if(body.dataTaskOperation&&(!op||!claim||op.operationId!==claim.operationId||op.conversationId!==claim.conversationId))return null
  return claim
}
export const dataTaskQuestionDigest=question=>createHash('sha256').update(question,'utf8').digest('hex')
export function verifiedDataTaskOperation(conversation,claim,question,{digest=false}={}){
  if(!conversation||conversation.id!==claim.conversationId||conversation.archived||!Array.isArray(conversation.messages))return false
  const users=conversation.messages.filter(m=>m?.role==='user'),current=users.at(-1),scope=current?.contextScope
  // Existing cloud history stores this run's interrupted process/answer as
  // stopped after the user message. A canceled same-operation save must not
  // be admitted merely because the latest user message has not changed.
  const at=conversation.messages.lastIndexOf(current)
  if(Number.isSafeInteger(claim.runId)&&conversation.messages.slice(at+1).some(m=>m?.runId===claim.runId&&m.stopped===true))return false
  return Boolean(current&&current.operationId===claim.operationId&&users.filter(m=>m.operationId===claim.operationId).length===1
    &&(digest?typeof current.text==='string'&&dataTaskQuestionDigest(current.text)===question:current.text===question)&&!current.hidden&&!current.sendState&&!current.automationRun&&!current.automationLaunch
    &&scope?.owner===claim.owner&&scope.demo===false&&scope.conversationId===claim.conversationId
    &&scope.projectId===(conversation.projectId??null))
}
export async function verifyDataTaskOperation(claim,question,{getStore=createMemoryStore,signal,digest=false}={}){
  if(!claim||signal?.aborted)return false
  try {
    const store=getStore()
    if(!store)return false
    const current=await store.readConversation(claim.owner,claim.conversationId)
    return !signal?.aborted&&verifiedDataTaskOperation(current,claim,question,{digest})
  }catch{return false}
}

// Private data file publication proof. No raw question or content in token;
// signed fields are bound to this owner, saved operation and exact bytes.
import {createHmac,timingSafeEqual} from 'node:crypto'
import {loadModelSwitch} from './env.mjs'
import {dataTaskArtifactId} from './data-task-contract.mjs'
import {dataTaskQuestionDigest,verifyDataTaskOperation} from './data-task-operation.mjs'
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
export const isDataTaskFileId=id=>typeof id==='string'&&uuid.test(id)&&id[14]==='8'
const hash=/^[a-f0-9]{64}$/
const ttl=120_000
const mac=(secret,payload)=>createHmac('sha256',secret).update('data-task-file-v1\0'+payload).digest('base64url')
export function issueDataTaskFileReceipt({file,scope,question,secret=loadModelSwitch().secret,now=Date.now()}={}){
  if(!secret||!scope||!uuid.test(scope.owner??'')||!uuid.test(scope.operationId??'')||!Number.isSafeInteger(scope.conversationId)||scope.conversationId<=0||!Number.isSafeInteger(scope.runId)||scope.runId<0||typeof question!=='string'||!isDataTaskFileId(file?.id)||file.id!==dataTaskArtifactId(scope)||file.format!=='md'||!hash.test(file.sha256??''))return null
  const payload=Buffer.from(JSON.stringify({v:1,owner:scope.owner,conversationId:scope.conversationId,operationId:scope.operationId,runId:scope.runId,id:file.id,digest:file.sha256,question:dataTaskQuestionDigest(question),expires:now+ttl})).toString('base64url')
  return payload+'.'+mac(secret,payload)
}
export function verifyDataTaskFileReceipt(token,owner,file,{secret=loadModelSwitch().secret,now=Date.now()}={}){
  try{
    if(!secret||typeof token!=='string'||token.length>2048||!isDataTaskFileId(file?.id)||file.format!=='md'||file.name!=='数据分析结果.md')return null
    const [payload,sig,extra]=token.split('.');if(extra!==undefined||!payload||!sig)return null
    const expected=mac(secret,payload),a=Buffer.from(sig),b=Buffer.from(expected)
    if(a.length!==b.length||!timingSafeEqual(a,b))return null
    const p=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'))
    if(p.v!==1||p.owner!==owner||p.id!==file.id||p.conversationId!==file.conversationId||p.runId!==file.runId||p.digest!==file.digest||!uuid.test(p.operationId??'')||!hash.test(p.question??'')||!Number.isSafeInteger(p.expires)||p.expires<=now||p.expires>now+ttl||dataTaskArtifactId(p)!==file.id)return null
    return p
  }catch{return null}
}
export function dataTaskFileCurrent(proof,{now=Date.now(),verify=verifyDataTaskOperation}={}){
  return proof.expires>now&&verify(proof,proof.question,{digest:true})
}

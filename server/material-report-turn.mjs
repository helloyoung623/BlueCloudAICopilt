// Dedicated, tool-free, synchronous material report path. The caller has
// already validated the selected material bundle and operation save gate.
import {randomUUID} from 'node:crypto'
import TOOL_ICONS from './tool-icons.json' with {type:'json'}
import {htmlToPlain} from './chat-text.mjs'
import {renderReportHtml} from './report-build.mjs'
import {renderReportFile,reportFileName} from './report-file.mjs'
import {MATERIAL_REPORT_PROMPT,materialReportInput,prepareMaterialCalculation,prepareMaterialExtracts} from './material-report.mjs'

const MAX_FILE_BYTES=1_500_000
const label='整理资料报告'
const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
export async function runMaterialReport(ctx,question,request,bundle,{demo=false,render=renderReportFile}={}){
  const stopped=()=>ctx.isClosed()||ctx.signal.aborted
  if(stopped())return
  // Later formats (e.g. spreadsheet parsing) need their own evidence adapter.
  // Do not infer unsupported data from its filename or silently call a model.
  const supported=bundle.documents.filter(d=>d.pdf||d.docx||typeof d.text==='string')
  bundle={documents:supported,skipped:[...bundle.skipped,...bundle.documents.filter(d=>!supported.includes(d)).map(d=>({name:d.name,reason:'此格式尚不支持资料报告'}))]}
  const finish=answer=>{
    if(stopped())return
    ctx.emit('answer.start',{})
    ctx.emit('message.delta',{text:answer})
    ctx.emit('answer.end',{sources:[]})
    // Local citations are in the numbered body and downloaded file; do not
    // disguise them as web links or publish the source text in logs.
    ctx.emit('run.end',{text:answer,plainText:htmlToPlain(answer),sources:[],followUps:[],usage:ctx.usage})
  }
  const fail=reason=>{
    ctx.taskSignal('incomplete')
    const missed=bundle.skipped.map(d=>'<p>未读取「'+escape(d.name)+'」：'+escape(d.reason)+'。</p>').join('')
    finish(missed+'<p>'+reason+'，未生成报告文件。</p>')
  }
  if(!bundle.documents.length)return fail('没有取得可用的本轮材料原文')
  let prepared
  if(request.calculate){
    prepared=prepareMaterialCalculation(request,bundle)
    if(!prepared)return fail('无法可靠完成明确的统计或计算要求，目前资料报告只支持已读单个 CSV 的明确统计，不能猜测结果')
  }else{
    if(ctx.reportRemainingMs()<5000)return fail('本轮剩余时间不足以整理材料')
    const reply=await ctx.callModel({
      messages:[{role:'system',content:MATERIAL_REPORT_PROMPT},{role:'user',content:JSON.stringify({question,documents:materialReportInput(bundle)})}],
      maxTokens:2500,temperature:0,
      budget:{remainingMs:ctx.reportRemainingMs,reserveMs:4000,minAgentMs:1000,modelTimeoutMs:Math.min(25000,ctx.modelCallTimeoutMs??25000)},
    })
    if(stopped())return
    if(reply.toolCalls?.length||reply.finishReason==='length')return fail('模型没有返回完整可核对的材料摘录')
    prepared=prepareMaterialExtracts(reply.text,bundle)
    if(!prepared)return fail('无法核对模型摘录与本轮实际原文')
  }
  if(stopped())return
  const {report,sources}=prepared
  if(!report.complete)ctx.taskSignal('report_incomplete')
  if(ctx.reportRemainingMs()<3000)return fail('本轮剩余时间不足以安全生成文件')
  const format=request.format
  ctx.emit('plan.summary',{text:'已整理本轮可核对的材料，接下来生成报告文件。',title:'资料报告',round:0,intents:[{type:'generate',text:label,status:'running'}],slots:[0]})
  ctx.emit('tool.call',{callId:'material-report-0',name:'report',label,icon:TOOL_ICONS.report,running:'正在'+label,round:0,args:{formats:[format]}})
  let file
  try {
    const rendered=await render(report,{format,sources,demo,generatedAt:new Date()})
    if(!rendered.bytes.length||rendered.bytes.length>MAX_FILE_BYTES)throw new Error('invalid report file size')
    if(stopped())return
    file={id:randomUUID(),name:reportFileName(report.title,format,{demo}),format,mime:rendered.mime,size:rendered.bytes.length,base64:rendered.bytes.toString('base64'),...(demo?{demo:true}:{})}
  }catch{
    if(stopped())return
  }
  ctx.emit('tool.result',{callId:'material-report-0',name:'report',label:file?label:label+'未完成',ok:!!file,round:0,output:{formats:[format],files:file?[{name:file.name,format,size:file.size}]:[],failed:file?[]:[format]}})
  if(stopped())return
  if(file)ctx.emit('report.file',file)
  else ctx.taskSignal('incomplete')
  const answer=renderReportHtml(report,{sources,demo,formats:file?[format]:[]})+(file?'':'<p>本次报告文件未生成成功；上面的内容仍可阅读。</p>')
  finish(answer)
}

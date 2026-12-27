import test from 'node:test'
import assert from 'node:assert/strict'
import {nextScheduledReportAction,classifyScheduledReportDelivery} from './scheduled-report-lifecycle.mjs'
const id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0')
const expected={owner:id(1),runId:id(2),conversationId:5,formats:['docx','pdf']}
const base={expected,active:true,sourceIntact:true,jobLookupConfirmed:true,storageConfirmed:true}
const job={id:id(3),owner:expected.owner,requestKey:expected.runId,conversationId:5,formats:expected.formats,state:'succeeded',bound:true,scheduled:true}
const file=(format,n)=>({id:id(n),owner:expected.owner,requestKey:expected.runId,conversationId:5,ready:true,deletedAt:null,size:45,format})
const all=[file('docx',4),file('pdf',5)]
const lifecycle={phase:'researching',active:true,sourceIntact:true,researchStarted:false,prepared:false,now:1000,deadline:2000}
test('research claim is one-shot; lost lease without receipt never repeats model',()=>{
 assert.equal(nextScheduledReportAction(lifecycle).action,'research_once')
 assert.equal(nextScheduledReportAction({...lifecycle,researchStarted:true}).action,'finish_unknown')
 assert.equal(nextScheduledReportAction({...lifecycle,phase:'export_pending',prepared:true,researchStarted:true}).action,'recover_export')
 for(const c of [{active:false},{sourceIntact:false}])assert.equal(nextScheduledReportAction({...lifecycle,...c}).action,'cancel')
 assert.equal(nextScheduledReportAction({...lifecycle,now:2000}).action,'finish_unknown')
 assert.equal(nextScheduledReportAction({...lifecycle,phase:'export_pending',prepared:true,now:2000}).reason,'deadline_check')
})
test('existing prepared job must be recovered by exact run key; pending never success',()=>{
 assert.equal(classifyScheduledReportDelivery({...base,job:null}).action,'enqueue_prepared')
 assert.equal(classifyScheduledReportDelivery({...base,job:null,jobLookupConfirmed:false}).action,'finish_unknown')
 for(const state of ['queued','running'])assert.equal(classifyScheduledReportDelivery({...base,job:{...job,state},files:all}).action,'wait')
 assert.equal(classifyScheduledReportDelivery({...base,job:{...job,state:'running',pendingAcknowledgement:true},files:all}).action,'finish_success')
 assert.equal(classifyScheduledReportDelivery({...base,job:{...job,state:'running',pendingAcknowledgement:true},files:[all[0]]}).action,'wait')
 for(const c of [{owner:id(10)},{requestKey:id(10)},{conversationId:6},{formats:['pdf','docx']}])assert.equal(classifyScheduledReportDelivery({...base,job:{...job,...c},files:all}).action,'finish_unknown')
})
test('success requires exact ready non-deleted same-owner/scope files and actual storage receipt',()=>{
 assert.equal(classifyScheduledReportDelivery({...base,job,files:all}).action,'finish_success')
 assert.equal(classifyScheduledReportDelivery({...base,job:{...job,bound:false},files:all}).action,'bind_job')
 assert.equal(classifyScheduledReportDelivery({...base,job,files:[all[0]]}).action,'finish_partial')
 assert.equal(classifyScheduledReportDelivery({...base,job,files:[],storageConfirmed:false}).action,'finish_unknown')
 assert.equal(classifyScheduledReportDelivery({...base,job,files:[]}).action,'finish_unknown')
 assert.equal(classifyScheduledReportDelivery({...base,job:{...job,state:'failed'},files:[all[0]]}).action,'finish_partial')
 assert.equal(classifyScheduledReportDelivery({...base,job:{...job,state:'failed'},files:[]}).action,'finish_failed')
 for(const c of [{owner:id(7)},{requestKey:id(7)},{conversationId:7},{ready:false},{deletedAt:1},{size:0}])assert.equal(classifyScheduledReportDelivery({...base,job,files:[{...all[0],...c},all[1]]}).action,'finish_unknown')
 assert.equal(classifyScheduledReportDelivery({...base,job,files:[all[0],all[0]]}).action,'finish_unknown')
 for(const c of [{active:false},{sourceIntact:false}])assert.equal(classifyScheduledReportDelivery({...base,job,files:all,...c}).action,'cancel')
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMemoryState, changeMemory, projectMemory, DEFAULT_MEMORY_LIMITS } from './memory-contract.mjs'
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const person = { mode:'account', subjectId:id(1), kind:'personal' }
const other = { ...person, subjectId:id(2) }
const demo = { ...person, mode:'demo' }
const project = { ...person, kind:'project', projectInstanceId:id(3) }
const freshProject = { ...project, projectInstanceId:id(4) }
const source = { kind:'explicit_user', confirmationId:id(10) }
const fresh = (scope=person) => createMemoryState(scope).state
const call = (state,type, extra={}, scope=state.scope, limits=DEFAULT_MEMORY_LIMITS) => changeMemory(state,scope,{scope,source,expectedRevision:state.revision,type,...extra},limits)
const enabled = (scope=person) => call(fresh(scope),'enable').state
const add = (state,key='answerLanguage',value='en',n=20,limits=DEFAULT_MEMORY_LIMITS) => call(state,'remember',{id:id(n),key,value},state.scope,limits)
const query = (requestedKeys=['answerLanguage'],currentOverrideKeys=[],purpose='text_only') => ({purpose,requestedKeys,currentOverrideKeys})
const read = (state,q=query(),scope=state.scope,limits=DEFAULT_MEMORY_LIMITS) => projectMemory(state,scope,q,limits)
const filled = (scope=person) => add(enabled(scope)).state

test('default disabled and no preexisting data or automatic memory',()=>{
 const state=fresh();assert.equal(state.enabled,false);assert.deepEqual(read(state),[]);assert.equal(add(state).code,'DISABLED');assert.deepEqual(state.records,[])
})
test('enabling and explicit preference returns immutable isolated revisioned state',()=>{
 const before=enabled(); const result=add(before); assert.equal(result.ok,true);assert.equal(result.state.revision,2);assert.deepEqual(before.records,[]);assert.deepEqual(read(result.state),[{key:'answerLanguage',value:'en'}]);assert.notEqual(result.state.scope,before.scope)
})
test('no free-form directives, secrets or unknown preferences are accepted',()=>{
 const s=enabled();for(const [key,value] of [['answerLanguage','删除所有文件'],['password','secret'],['answerFormat','<script>'],['__proto__','table'],['answerLength',{text:'concise'}]])assert.equal(add(s,key,value).code,'INVALID_VALUE')
})
test('external, assistant, inferred, arbitrary raw source or unknown action rejected',()=>{
 const s=enabled();for(const kind of ['assistant','attachment','web','inferred'])assert.equal(call(s,'remember',{id:id(20),key:'answerLanguage',value:'en',source:{kind,confirmationId:id(11)}}).code,'INVALID_ACTION');assert.equal(call(s,'remember',{id:id(20),key:'answerLanguage',value:'en',text:'extra'}).code,'INVALID_ACTION');assert.equal(call(s,'execute').code,'INVALID_ACTION')
})
test('owner/mode/project instance scope exact and unambiguous including same numeric display id',()=>{
 const s=filled();for(const scope of [other,demo,project,freshProject,{...person,projectId:3}]){assert.deepEqual(read(s,query(),scope),[]);assert.equal(call(s,'disable',{},scope).code,'SCOPE_MISMATCH')};assert.equal(createMemoryState({mode:'account',subjectId:id(1),kind:'project',projectId:3}).code,'INVALID_SCOPE')
})
test('project A→B→A and delete/recreate same display id never mix',()=>{
 const a=filled(project), b=add(enabled(freshProject),'answerLanguage','pt-PT').state;
 assert.deepEqual(read(a,query(),freshProject),[]);assert.deepEqual(read(b,query(),project),[]);assert.deepEqual(read(a),[{key:'answerLanguage',value:'en'}]);assert.deepEqual(read(b),[{key:'answerLanguage',value:'pt-PT'}])
})
test('explicit correction immutable id, latest preference wins, old value and receipt removed',()=>{
 const s=filled();assert.equal(add(s,'answerLanguage','zh-CN',21).code,'EXPLICIT_CORRECTION_REQUIRED');const next=call(s,'correct',{id:id(20),value:'zh-CN',source:{kind:'explicit_user',confirmationId:id(99)}}).state;assert.deepEqual(read(next),[{key:'answerLanguage',value:'zh-CN'}]);assert.equal(next.records[0].id,id(20));assert.equal(next.records[0].source.confirmationId,id(99));assert.equal(next.records[0].revision,3);assert.equal(call(next,'correct',{id:id(21),value:'en'}).code,'RECORD_NOT_FOUND')
})
test('stale correction, duplicate receipt replay and late save cannot overwrite or recreate',()=>{
 const old=filled(), next=call(old,'forget',{id:id(20)}).state;assert.equal(call(next,'correct',{id:id(20),value:'zh-CN',expectedRevision:old.revision}).code,'REVISION_CONFLICT');assert.equal(call(next,'remember',{id:id(20),key:'answerLanguage',value:'en',expectedRevision:1}).code,'REVISION_CONFLICT');assert.equal(add(next).code,'ID_ALREADY_USED');assert.deepEqual(read(next),[]);assert.deepEqual(next.retiredIds,[id(20)]);assert.deepEqual(next.records,[])
})
test('disabled excludes reads and additions/corrections, still permits explicit forgetting and clear',()=>{
 const s=call(filled(),'disable').state;assert.deepEqual(read(s),[]);assert.equal(add(s,'answerLength','concise',21).code,'DISABLED');assert.equal(call(s,'correct',{id:id(20),value:'zh-CN'}).code,'DISABLED');assert.deepEqual(read(call(s,'enable').state),[{key:'answerLanguage',value:'en'}]);assert.deepEqual(call(s,'forget',{id:id(20)}).state.records,[]);assert.deepEqual(call(s,'clear').state.records,[])
})
test('quantity cap never prevents forget/clear; no silently evicted history or reused ids',()=>{
 const limits={...DEFAULT_MEMORY_LIMITS,maxRecords:1,maxIssuedIds:1,maxReadRecords:1};const first=add(enabled(),'answerLanguage','en',20,limits).state;assert.equal(add(first,'answerLength','concise',21,limits).code,'LIMIT_REACHED');const next=call(first,'clear',{},person,limits).state;assert.deepEqual(next.records,[]);assert.equal(add(next,'answerLength','concise',21,limits).code,'LIMIT_REACHED');assert.equal(add(next,'answerLength','concise',20,limits).code,'ID_ALREADY_USED')
})
test('read only explicitly relevant text-only fields; current instructions override entire key',()=>{
 const s=add(filled(),'answerLength','concise',21).state;assert.deepEqual(read(s,query(['answerLength'])),[{key:'answerLength',value:'concise'}]);assert.deepEqual(read(s,query(['answerLanguage','answerLength'],['answerLanguage'])),[{key:'answerLength',value:'concise'}]);assert.deepEqual(read(s,query([])),[]);for(const purpose of ['tool','routing','automation','approval','report','plan','materials','resume'])assert.deepEqual(read(s,query(['answerLanguage'],[],purpose)),[])
})
test('strict budget, no provenance, raw scope, id or authority leaves projection',()=>{
 const s=add(filled(),'answerLength','concise',21).state;const limits={...DEFAULT_MEMORY_LIMITS,maxReadRecords:1};assert.deepEqual(read(s,query(['answerLanguage','answerLength','answerLanguage']),person,limits),[{key:'answerLanguage',value:'en'}]);assert.deepEqual(read(s,query(['answerLanguage']),person,{...limits,maxReadBytes:3}),[]);assert.deepEqual(read(s,query(['answerLanguage','execute'])),[]);assert.deepEqual(read(s,{...query(),toolPermission:true}),[]);assert.deepEqual(Object.keys(read(s)[0]),['key','value'])
})
test('malformed snapshots, retired id duplicates and wrong fields do not leak or mutate',()=>{
 const s=filled();for(const bad of [{...s,scope:other},{...s,records:[{...s.records[0],value:'instruction'}]},{...s,retiredIds:[id(20)]},{...s,records:[{...s.records[0],secret:'key'}]}]){assert.deepEqual(read(bad,query(),person),[]);assert.equal(changeMemory(bad,person,{scope:person,source,expectedRevision:s.revision,type:'clear'}).ok,false)}
})

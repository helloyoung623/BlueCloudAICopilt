import { createClient } from '@supabase/supabase-js'
import { authenticatedChatOwner } from './cloud-conversations.mjs'
import { loadModelSwitch, parseEnvFile } from './env.mjs'

const BUILTIN = ['projects','automation','library','meeting','extensions']
const ICONS = new Set(['app','book','user','group','team','table','date','region','goods','phone','mail','webhook','upload','company','global','bot'])
const idValid = id => typeof id === 'string' && /^artifact-[a-zA-Z0-9-]{1,100}$/.test(id)
const MAX_BYTES=64*1024, MAX_ITEMS=200
const json=(res,status,payload)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(payload))}
const validRevision=v=>Number.isSafeInteger(v)&&v>=0
export function normalizeNavigation(value, owned) {
  const items=[], seen=new Set(), icons={}
  for(const item of value.items) {
    if(!owned.has(item.id)||seen.has(item.id))continue
    seen.add(item.id); items.push({id:item.id,icon:ICONS.has(item.icon)?item.icon:'app'})
  }
  for(const [id,icon] of Object.entries(value.icons))if(owned.has(id)&&ICONS.has(icon))icons[id]=icon
  for(const item of items){if(icons[item.id])item.icon=icons[item.id];else icons[item.id]=item.icon}
  const known=new Set([...BUILTIN,...items.map(x=>'wb:'+x.id)]), order=[]
  let displayed=0
  value.layout.order.forEach((id,index)=>{if(known.has(id)&&!order.includes(id)){order.push(id);if(index<value.layout.displayed)displayed++}})
  for(const id of known)if(!order.includes(id))order.push(id)
  return {items,icons,layout:{order,displayed:Math.min(displayed,5)}}
}
function valid(value) {
  return value&&typeof value==='object'&&Array.isArray(value.items)&&value.items.length<=MAX_ITEMS&&value.items.every(i=>i&&idValid(i.id)&&ICONS.has(i.icon))&&value.icons&&typeof value.icons==='object'&&!Array.isArray(value.icons)&&Object.keys(value.icons).length<=MAX_ITEMS&&Object.entries(value.icons).every(([id,icon])=>idValid(id)&&ICONS.has(icon))&&Array.isArray(value.layout?.order)&&value.layout.order.length<=MAX_ITEMS+BUILTIN.length&&value.layout.order.every(id=>BUILTIN.includes(id)||(typeof id==='string'&&id.startsWith('wb:')&&idValid(id.slice(3))))&&Number.isInteger(value.layout.displayed)&&value.layout.displayed>=0&&value.layout.displayed<=5
}
function ids(value){return [...new Set([...value.items.map(i=>i.id),...Object.keys(value.icons)])]}
function presentation(value, titles){const safe=normalizeNavigation(value,titles);return {...safe,items:safe.items.map(i=>({...i,name:titles.get(i.id)}))}}
async function readBody(req){if(req.body&&typeof req.body==='object'&&!Buffer.isBuffer(req.body)){if(Buffer.byteLength(JSON.stringify(req.body))>MAX_BYTES)throw Error('too large');return req.body}let n=0;const chunks=[];for await(const c of req){n+=Buffer.byteLength(c);if(n>MAX_BYTES)throw Error('too large');chunks.push(Buffer.from(c))}return JSON.parse(Buffer.concat(chunks).toString('utf8'))}
export function createNavigationStore({client}={}) {
  if(!client){const env=parseEnvFile(),url=process.env.SUPABASE_URL||env.SUPABASE_URL,key=process.env.SUPABASE_SERVER_SECRET_KEY||env.SUPABASE_SERVER_SECRET_KEY;if(!url||!key||!key.startsWith('sb_secret_'))return null;client=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:(url,init)=>fetch(url,{...init,signal:AbortSignal.timeout(10000)})}})}
  return {
    async read(owner){const {data,error}=await client.from('bluecloud_navigation_preferences').select('revision,payload').eq('owner_id',owner).maybeSingle();if(error)throw Error('read failed');return data},
    async titles(owner,keys){if(!keys.length)return new Map();const {data,error}=await client.from('bluecloud_workbenches').select('artifact_id,title:payload->>title').eq('owner_id',owner).eq('deleted',false).in('artifact_id',keys);if(error)throw Error('workbench lookup failed');return new Map((data??[]).map(row=>[row.artifact_id,typeof row.title==='string'&&row.title.trim()?row.title:'工作台']))},
    async write(owner,revision,payload){
      if(revision===null){const {data,error}=await client.from('bluecloud_navigation_preferences').insert({owner_id:owner,revision:0,payload}).select('revision').single();if(error?.code==='23505')return null;if(error)throw Error('insert failed');return data.revision}
      const {data,error}=await client.from('bluecloud_navigation_preferences').update({revision:revision+1,payload,updated_at:new Date().toISOString()}).eq('owner_id',owner).eq('revision',revision).select('revision').maybeSingle();if(error)throw Error('update failed');return data?.revision??null
    }
  }
}
export function createCloudNavigationHandler({secret=loadModelSwitch().secret,now=Date.now,store=createNavigationStore()}={}){
  return async(req,res)=>{
    const auth=req.headers.authorization,owner=authenticatedChatOwner(typeof auth==='string'&&auth.startsWith('Bearer ')?auth.slice(7):null,secret,now())
    if(!owner)return json(res,401,{ok:false,error:'请重新登录 Google 账号'})
    if(!['GET','PUT'].includes(req.method))return json(res,405,{ok:false})
    if(!store)return json(res,503,{ok:false,error:'云端导航偏好尚未配置'})
    try{
      if(req.method==='GET'){const row=await store.read(owner);if(!row)return json(res,200,{ok:true,revision:null,prefs:null});if(!validRevision(row.revision)||!valid(row.payload))throw Error('invalid snapshot');const titles=await store.titles(owner,ids(row.payload));return json(res,200,{ok:true,revision:row.revision,prefs:presentation(row.payload,titles)})}
      let body;try{body=await readBody(req)}catch{return json(res,400,{ok:false,error:'导航偏好无效'})}
      if(!body||!(body.revision===null||validRevision(body.revision))||!valid(body.prefs))return json(res,400,{ok:false,error:'导航偏好无效'})
      const titles=await store.titles(owner,ids(body.prefs)),prefs=normalizeNavigation(body.prefs,titles)
      if(body.migration===true&&(!titles.size||body.revision!==null))return json(res,200,{ok:true,revision:null,prefs:null})
      const revision=await store.write(owner,body.revision,prefs)
      if(revision===null)return json(res,409,{ok:false,error:'其他设备已更新导航，未覆盖云端设置'})
      return json(res,200,{ok:true,revision,prefs:presentation(prefs,titles)})
    }catch{return json(res,503,{ok:false,error:'暂时无法同步导航设置'})}
  }
}

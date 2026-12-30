export const DATA_COMPUTE_NAME='data_compute'
export function dataTaskLocalEnabled(env=process.env){
  return env.AGENT_DATA_TASK_LOCAL==='1'&&!env.VERCEL&&!env.VERCEL_ENV&&env.NODE_ENV!=='production'
}

// Production stays off until a separate, explicitly approved configuration
// and actual Vercel WASM/runtime isolation verification. All prerequisites
// must be present, never silently fall back to in-memory quota.
export function dataTaskProductionEnabled(env=process.env){
  return env.AGENT_DATA_TASK_PRODUCTION==='1'&&env.AGENT_DATA_TASK_WASM_VERIFIED==='1'
    &&env.VERCEL_ENV==='production'&&env.AGENT_JOBS==='1'
    &&Boolean(env.DATABASE_URL?.trim())&&Boolean(env.DATABASE_CA_CERT?.trim())
}
export function dataTaskExecutionEnabled(env=process.env){return dataTaskLocalEnabled(env)||dataTaskProductionEnabled(env)}
// One PG charge uses the same full-account point weights/limits already
// resolved by the chat request. Server settings can only reduce hard caps.
export function productionDataTaskCharge(points,full,env=process.env){
  if(![1,5].includes(points)||!Number.isSafeInteger(full?.dailyPoints)||full.dailyPoints<0
      ||!Number.isSafeInteger(full?.burstPerMin)||full.burstPerMin<1)return null
  const values={}
  for(const [key,name] of [['dailyCalls','AGENT_DATA_TASK_DAILY_CALLS'],['dailyPoints','AGENT_DATA_TASK_DAILY_POINTS'],
      ['burstCalls','AGENT_DATA_TASK_BURST_PER_MIN'],['global','AGENT_DATA_TASK_GLOBAL_CONCURRENCY']]){
    const raw=String(env[name]??'').trim()
    if(!raw)continue
    if(!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw)))return null
    values[key]=Number(raw)
  }
  return {points,fullDailyPoints:full.dailyPoints,fullBurstPerMin:full.burstPerMin,...values}
}

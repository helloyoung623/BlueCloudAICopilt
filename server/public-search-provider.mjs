// A public search URL is only a candidate; the authorized page reader must
// still validate its address and independently read publisher content.
const AGGREGATE = url => /^(?:news\.google\.com|consent\.google\.com)$/i.test(url.hostname)
  || (/^(?:www\.)?bing\.com$/i.test(url.hostname) && /^\/news(?:\/|$)/i.test(url.pathname))

export function publicSearchSourceType(raw) {
  try {
    const url=new URL(raw)
    if (!['https:','http:'].includes(url.protocol) || url.username || url.password || url.port || !url.hostname.includes('.')
      || url.hostname.includes(':') || /(?:^|\.)(?:localhost|local|internal|invalid|test)\.?$/i.test(url.hostname)
      || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(url.hostname) || url.href.length>2048) return null
    return AGGREGATE(url)?'aggregate':'candidate'
  } catch { return null }
}

export function searchProviderError(code,message,provider='none') {
  return Object.assign(new Error(message),{code,searchProvider:provider})
}

export function assertPublicSearchQuery(query) {
  // Only the authorized model-generated search terms (never full materials,
  // messages, file path or source bodies) cross this independent provider boundary.
  if(typeof query!=='string'||!query.trim()||query.length>500||/[\r\n]/.test(query)
    || /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[\w.-]{16,}|\b(?:sk-|ghp_|tvly-|vca_)[\w-]{12,}|\b[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}|[?&](?:token|access_token|api_key|password|signature)=)/i.test(query))
    throw searchProviderError('SEARCH_QUERY_REJECTED','检索词含有不适合公开搜索的信息，未发送给搜索服务')
  return query.trim()
}

async function boundedJson(response, signal, provider) {
  const max=1_048_576
  if(Number(response.headers.get('content-length'))>max)throw searchProviderError('SEARCH_PROVIDER_RESPONSE','搜索结果无法解析',provider)
  const reader=response.body?.getReader()
  if(!reader)throw searchProviderError('SEARCH_PROVIDER_RESPONSE','搜索结果无法解析',provider)
  const chunks=[];let size=0
  try {
    while(true){
      signal?.throwIfAborted()
      const {value,done}=await reader.read()
      if(done)break
      size+=value.byteLength
      if(size>max)throw searchProviderError('SEARCH_PROVIDER_RESPONSE','搜索结果无法解析',provider)
      chunks.push(value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } finally { await reader.cancel().catch(()=>{});reader.releaseLock() }
}

async function requestSearch({query,limit,apiKey,signal,fetcher=fetch,provider}) {
  const safe=assertPublicSearchQuery(query)
  // Provider endpoint and mode are chosen by trusted server configuration,
  // never by the model. 8 results stays below Exa's 10-result billing threshold.
  if(!Number.isInteger(limit)||limit<1||limit>8)throw searchProviderError('SEARCH_QUERY_REJECTED','检索结果数超出本轮限制',provider)
  signal?.throwIfAborted()
  const exa=provider==='exa_lite'
  const endpoint=exa?'https://api.exa.ai/search':'https://api.tavily.com/search'
  const payload=exa?{query:safe,type:'lite',numResults:limit,contents:{highlights:true}}
    :{query:safe,topic:'general',search_depth:'basic',max_results:limit,
        include_answer:false,include_raw_content:false,include_images:false,auto_parameters:false}
  let response
  try {
    response=await fetcher(endpoint,{
      method:'POST',redirect:'error',signal,
      headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json'},
      body:JSON.stringify(payload),
    })
  } catch(error) {
    if(signal?.aborted||error?.name==='TimeoutError'||error?.name==='AbortError')throw error
    throw searchProviderError('SEARCH_PROVIDER_UNAVAILABLE','通用网页搜索暂时不可用',provider)
  }
  if(!response.ok) {
    // 402 is the provider's hard prepaid-credit or per-key budget limit.
    // Never auto-upgrade, buy credits, switch providers or parse raw errors.
    if([401,403].includes(response.status))throw searchProviderError('SEARCH_PROVIDER_AUTH','通用网页搜索尚未正确配置',provider)
    if([402,429,432,433].includes(response.status))throw searchProviderError('SEARCH_PROVIDER_LIMIT','通用网页搜索额度或访问频率受限，请稍后重试',provider)
    throw searchProviderError('SEARCH_PROVIDER_UNAVAILABLE','通用网页搜索暂时不可用',provider)
  }
  let data
  try { data=await boundedJson(response,signal,provider) }
  catch(error) {
    if(signal?.aborted||error?.name==='AbortError'||error?.name==='TimeoutError')throw error
    throw searchProviderError('SEARCH_PROVIDER_RESPONSE','搜索结果无法解析',provider)
  }
  if(!Array.isArray(data?.results))throw searchProviderError('SEARCH_PROVIDER_RESPONSE','搜索结果无法解析',provider)
  const seen=new Set(),results=[]
  for(const item of data.results) {
    if(results.length>=limit)break
    if(!item||typeof item.url!=='string'||typeof item.title!=='string'||!item.title.trim()||!publicSearchSourceType(item.url)||seen.has(item.url))continue
    seen.add(item.url)
    const snippet=exa?(Array.isArray(item.highlights)?item.highlights.filter(x=>typeof x==='string').join('\n'):''):typeof item.content==='string'?item.content:''
    results.push({title:item.title.trim().slice(0,500),url:item.url,snippet:snippet.trim().slice(0,1500),
      ...(exa&&typeof item.publishedDate==='string'&&!Number.isNaN(Date.parse(item.publishedDate))?{publishedAt:item.publishedDate}:{})})
  }
  return results
}
export const tavilySearch=options=>requestSearch({...options,provider:'tavily'})
export const exaLiteSearch=options=>requestSearch({...options,provider:'exa_lite'})

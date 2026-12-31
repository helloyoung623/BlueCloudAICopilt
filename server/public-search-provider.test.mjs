import assert from 'node:assert/strict'
import {test} from 'node:test'
import {tavilySearch,exaLiteSearch,publicSearchSourceType,assertPublicSearchQuery} from './public-search-provider.mjs'
process.env.EXA_API_KEY=''
process.env.TAVILY_API_KEY=''
process.env.BRAVE_SEARCH_API_KEY=''
const {executeTool}=await import('./tools.mjs')
const key='synthetic-only-not-real-key'
const docs='https://learn.microsoft.com/en-us/copilot/microsoft-365/'
const result=()=>Response.json({results:[{title:'Microsoft Learn official',url:docs,content:'Product overview and enterprise features'}, {title:'duplicate',url:docs,content:'duplicate'},{title:'aggregate',url:'https://news.google.com/rss/articles/aggregate',content:'summary'}, {title:'unsafe',url:'http://127.0.0.1/private',content:'must not pass'}]})

test('official basic Tavily contract, fixed endpoint, no file/raw/answer, redirects disabled, content only snippets',async()=>{
 const calls=[]
 const rows=await tavilySearch({query:'Microsoft 365 Copilot enterprise overview',limit:3,apiKey:key,signal:AbortSignal.timeout(3000),fetcher:async (url,opts)=>{calls.push({url,opts});return result()}})
 assert.equal(calls.length,1);assert.equal(calls[0].url,'https://api.tavily.com/search');assert.equal(calls[0].opts.redirect,'error')
 assert.deepEqual(JSON.parse(calls[0].opts.body),{query:'Microsoft 365 Copilot enterprise overview',topic:'general',search_depth:'basic',max_results:3,include_answer:false,include_raw_content:false,include_images:false,auto_parameters:false})
 assert.equal(calls[0].opts.headers.Authorization,'Bearer '+key)
 assert.deepEqual(rows.map(x=>x.url),[docs,'https://news.google.com/rss/articles/aggregate'])
 assert.equal(rows[0].body,undefined);assert.equal(publicSearchSourceType(docs),'candidate');assert.equal(publicSearchSourceType(rows[1].url),'aggregate')
})

test('public search ordinary path no-key fail closed; keyed direct candidate; news isolated; no private prompt/body or quota retries',async t=>{
 const original=globalThis.fetch
 const calls=[]
 globalThis.fetch=async (url,opts)=>{calls.push([String(url),opts]);if(String(url).includes('api.tavily.com'))return result();return new Response('<rss><channel><item><title>新闻标题</title><link>https://news.google.com/articles/demo</link></item></channel></rss>')}
 try {
   const args={query:'Microsoft 365 Copilot overview',count:3},ctx={userText:'比较两款企业办公Agent，依据官方文档',searchTimeoutMs:10000}
   assert.equal((await executeTool('web_search',args,ctx)).output.code,'SEARCH_PROVIDER_NOT_CONFIGURED');assert.equal(calls.length,0)
   process.env.TAVILY_API_KEY=key
   const linked=await executeTool('web_search',args,ctx)
   assert.equal(linked.ok,true);assert.equal(linked.output.searchProvider,'tavily')
   assert.deepEqual(linked.output.results.map(x=>[x.url,x.sourceType]),[[docs,'candidate']]);assert.deepEqual(linked.output.sources.map(x=>x.url),[docs])
   const request=JSON.parse(calls[0][1].body);assert.equal(request.query,args.query);assert.ok(!JSON.stringify(request).includes(ctx.userText))
   const news=await executeTool('web_search',{query:'最近新闻'},{userText:'搜索最新科技新闻'})
   assert.equal(news.ok,true);assert.equal(news.output.searchProvider,'news_rss');assert.equal(news.output.results[0].sourceType,'aggregate')
   assert.match(calls[1][0],/^https:\/\/news.google.com/)
   globalThis.fetch=async()=>{calls.push('rate-limit');return new Response('internal private error text',{status:429})}
   const failed=await executeTool('web_search',args,ctx);assert.equal(failed.ok,false);assert.equal(failed.output.code,'SEARCH_PROVIDER_LIMIT');assert.equal(calls.length,3);assert.doesNotMatch(JSON.stringify(failed),/internal private error text/)
   const stopped=new AbortController();stopped.abort()
   assert.equal((await executeTool('web_search',args,{...ctx,signal:stopped.signal})).output.code,'SEARCH_ABORTED')
   assert.equal((await executeTool('web_search',args,{...ctx,searchTimeoutMs:0})).output.code,'SEARCH_BUDGET_EXHAUSTED')
   assert.throws(()=>assertPublicSearchQuery('Bearer abcdefghijklmnop123456789'),{code:'SEARCH_QUERY_REJECTED'})
   assert.equal(calls.length,3)
 } finally{globalThis.fetch=original;process.env.TAVILY_API_KEY=''}
})

test('Exa Lite official transport has fixed 8-result ceiling and cached highlights only; no automatic fallback on exhausted free balance',async()=>{
 const original=globalThis.fetch
 const calls=[]
 const fake=async(url,opts)=>{calls.push([String(url),opts]);return Response.json({results:[{title:'Microsoft Learn overview',url:docs,highlights:['public evidence excerpt'],publishedDate:'2026-12-01T00:00:00Z'}]})}
 globalThis.fetch=fake
 process.env.EXA_API_KEY=key
 process.env.TAVILY_API_KEY='synthetic-other-key'
 try{
   const args={query:'Microsoft 365 Copilot pricing',count:8}
   const ctx={userText:'依据官方资料比较产品与功能',searchTimeoutMs:10000}
   const actual=await executeTool('web_search',args,ctx)
   assert.equal(actual.ok,true);assert.equal(actual.output.searchProvider,'exa_lite')
   assert.deepEqual(actual.output.results,[{title:'Microsoft Learn overview',url:docs,snippet:'public evidence excerpt',publishedAt:'2026-12-01T00:00:00Z',sourceType:'candidate'}])
   assert.deepEqual(JSON.parse(calls[0][1].body),{query:args.query,type:'lite',numResults:8,contents:{highlights:true}})
   assert.equal(calls[0][0],'https://api.exa.ai/search');assert.equal(calls[0][1].redirect,'error')
   await assert.rejects(()=>exaLiteSearch({query:args.query,limit:11,apiKey:key,fetcher:fake}),{code:'SEARCH_QUERY_REJECTED'})
   globalThis.fetch=async(url)=>{calls.push([String(url)]);return new Response('private provider balance response',{status:402})}
   const failed=await executeTool('web_search',args,ctx)
   assert.equal(failed.ok,false);assert.equal(failed.output.code,'SEARCH_PROVIDER_LIMIT');assert.equal(failed.output.searchProvider,'exa_lite')
   assert.equal(calls.length,2);assert.ok(calls.every(x=>x[0]==='https://api.exa.ai/search'))
   assert.equal((await executeTool('web_search',{query:key},ctx)).output.code,'SEARCH_QUERY_REJECTED');assert.equal(calls.length,2)
   assert.doesNotMatch(JSON.stringify(failed),/private provider balance response/)
 } finally {globalThis.fetch=original;process.env.EXA_API_KEY='';process.env.TAVILY_API_KEY=''}
})

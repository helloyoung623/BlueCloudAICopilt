// Offline fixtures only: transform the existing synthetic dataset into the Exa wire format.
import assert from 'node:assert/strict'
export const OFFLINE_EXA_KEY='offline-exa-fixture-only'
function xmlText(value){return String(value??'').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&apos;/g,"'").replace(/&amp;/g,'&').replace(/<[^>]+>/g,'').trim()}
export function withOfflineExaFixture(original) {
 return async (input,init)=>{
  const url=new URL(input)
  if(url.hostname!=='api.exa.ai')return original(input,init)
  assert.equal(url.href,'https://api.exa.ai/search')
  assert.equal(init.method,'POST');assert.equal(init.redirect,'error')
  assert.equal(init.headers.Authorization,'Bearer '+OFFLINE_EXA_KEY)
  const request=JSON.parse(init.body)
  assert.deepEqual(Object.keys(request).sort(),['contents','numResults','query','type'])
  assert.equal(request.type,'lite');assert.deepEqual(request.contents,{highlights:true})
  assert.ok(request.numResults>=1&&request.numResults<=8)
  // Existing tests have in-memory datasets keyed by the old RSS query shape.
  const fixtureURL=new URL('https://news.google.com/rss/search')
  fixtureURL.searchParams.set('q',request.query)
  const response=await original(fixtureURL,init)
  if(!response.ok)return response
  const content=await response.text()
  const results=[...content.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([,item])=>{
    const val=tag=>xmlText(new RegExp('<'+tag+'>([\\s\\S]*?)</'+tag+'>').exec(item)?.[1])
    const date=val('pubDate'),title=val('title'),excerpt=val('description')
    return {title,url:val('link'),highlights:excerpt?[excerpt]:[],...(date&&!isNaN(Date.parse(date))?{publishedDate:new Date(date).toISOString()}:{})}
  })
  return Response.json({results})
 }
}

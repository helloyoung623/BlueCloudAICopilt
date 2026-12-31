import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { requestedPages, enrichSources, publicAddress, readPage, validateTarget } from './web-reader.mjs'
import { assessPointSupport, buildReportPrompt, reportBasis, REPORT_BASIS_NOTE } from './report-build.mjs'
import { renderReportMarkdown } from './report-file.mjs'
import { executeTool } from './tools.mjs'

const url = 'https://www.iana.org/help/example-domains'
const response = (body, headers = { 'content-type': 'text/html' }, statusCode = 200) =>
  Object.assign(Readable.from([Buffer.from(body)]), { headers, statusCode })

test('拒绝非公网地址、特殊协议、凭据和端口，重定向逐跳校验', async () => {
  for (const ip of ['127.0.0.1','10.1.2.3','169.254.169.254','192.168.1.1','100.64.0.1','0.0.0.0','::1','198.18.0.1']) {
    assert.throws(() => publicAddress(ip))
  }
  assert.equal(publicAddress('8.8.8.8'), '8.8.8.8')
  for (const target of ['file:///etc/passwd', 'http://user@host.com/', 'http://host.com:8080', 'http://[::1]']) {
    assert.throws(() => validateTarget(target))
  }
  await assert.rejects(readPage(url, { transport: async () => response('', { location: 'file:///x' }, 302) }))
  assert.equal((await executeTool('read_url', { url }, { readableUrls: [], canRead: true })).ok, false)
})

test('抽取静态正文，跳过脚本和隐藏节点，超限、取消和非文本均失败', async () => {
  const result = await readPage(url, { transport: async () => response('<nav>跳过</nav><script>跳过</script><p hidden>跳过</p><article>甲&amp;乙' + '资料'.repeat(6500) + '</article>') })
  assert.ok(result.text.startsWith('甲&乙'))
  assert.equal(result.truncated, true)
  assert.equal(result.text.length, 12000)
  await assert.rejects(readPage(url, { transport: async () => response('x'.repeat(1048577)) }))
  await assert.rejects(readPage(url, { transport: async () => response('x'.repeat(100), { 'content-type': 'image/png' }) }))
  await assert.rejects(readPage(url, { signal: AbortSignal.abort() }))
})

test('报告只对成功读取的编号标注正文，并将摘录用于提示、证据校验和下载文件', async () => {
  const sources = [1,2,3,4].map(index => ({ index, url: url + index, title: '公司年报', snippet: '' }))
  const text = '公司营业收入增长23%'
  let attempts = 0
  const reader = async () => {
    if (++attempts > 1) throw Error()
    return { text }
  }
  assert.equal(await enrichSources(sources, { timeoutMs: 100 }, reader), sources)
  const enriched = await enrichSources(sources, { timeoutMs: 1000 }, reader)
  assert.equal(attempts, 3)
  assert.equal(reportBasis(sources), REPORT_BASIS_NOTE)
  assert.match(reportBasis(enriched), /\[1\] 的网页正文/)
  assert.equal(assessPointSupport(text, sources).ok, false)
  assert.equal(assessPointSupport(text, enriched).ok, true)
  assert.match(JSON.stringify(buildReportPrompt({ sources: enriched })), /营业收入增长23%/)
  assert.match(renderReportMarkdown({ title: '测试' }, { sources: enriched }), /\[1\] 的网页正文/)
})

test('仅明确要求阅读时预取，不因网址本身的单词或否定指示取网页', () => {
  assert.deepEqual(requestedPages('请总结 ' + url + ' 的内容'), [url])
  assert.deepEqual(requestedPages('不要打开 ' + url), [])
  assert.deepEqual(requestedPages(url + '/read'), [])
})

test('复杂研究完整保留更长原文及更多明确指定页面，旧默认和网页安全边界保持', async()=>{
  const long='<article>'+'真实来源正文。'.repeat(4000)+'</article>'
  const expanded=await readPage(url,{maxChars:18000,maxTimeoutMs:8000,timeoutMs:8000,transport:async()=>response(long)})
  assert.equal(expanded.text.length,18000);assert.equal(expanded.truncated,true)
  const ordinary=await readPage(url,{transport:async()=>response(long)})
  assert.equal(ordinary.text.length,12000)
  const candidates=Array.from({length:12},(_,i)=>({url:url+'/'+i,title:'材料'+i}))
  const request='请阅读 '+candidates.map(s=>s.url).join(' ')
  assert.equal(requestedPages(request).length,3)
  assert.equal(requestedPages(request,10).length,10)
  assert.equal(requestedPages(request,0).length,0)
  let count=0
  const enriched=await enrichSources(candidates,{timeoutMs:8000,maxPages:10,excerptChars:8000},async()=>{count++;return expanded})
  assert.equal(count,10)
  assert.equal(enriched.filter(s=>s.body?.length===8000).length,10)
  await assert.rejects(readPage(url,{maxChars:18000,maxTimeoutMs:8000,transport:async()=>response('x'.repeat(1048577))}))
  await assert.rejects(readPage(url,{maxChars:18000,maxTimeoutMs:8000,transport:async()=>response('',{location:'file:///private'},302)}))
})

test('原始Google聚合页面不算文章正文，真实安全重定向到发布文章才读取',async()=>{
  const aggregate='https://news.google.com/rss/articles/abc'
  await assert.rejects(readPage(aggregate,{transport:async()=>response('<p>'+('聚合内容').repeat(80)+'</p>')}),{code:'READ_AGGREGATE'})
  const direct='https://www.iana.org/help/example-domains'
  const seen=[]
  const page=await readPage(aggregate,{transport:async(u)=>{seen.push(u.href);return u.href===aggregate?response('',{location:direct},302):response('<article>'+('实际文章正文').repeat(80)+'</article>')}})
  assert.deepEqual(seen,[aggregate,direct])
  assert.equal(page.url,aggregate)
  assert.equal(page.resolvedUrl,direct)
  assert.match(page.text,/实际文章正文/)
})

test('公开正文失败统一分类，不返回敏感网络内容或扩大访问',async()=>{
  const {readFailure}=await import('./web-reader.mjs')
  for(const [status,code] of [[403,'READ_DENIED'],[429,'READ_RATE_LIMIT'],[503,'READ_HTTP']])
    await assert.rejects(readPage(url,{transport:async()=>response('secret upstream body',{'content-type':'text/html'},status)}),{code})
  await assert.rejects(readPage(url,{transport:async()=>response('<script>dynamic</script>')}),{code:'READ_EMPTY'})
  await assert.rejects(readPage(url,{transport:async()=>response('x',{'content-type':'application/pdf'})}),{code:'READ_TYPE'})
  await assert.rejects(readPage(url,{transport:async()=>{throw Object.assign(Error('private URL credentials'),{code:'ENOTFOUND'})}}),{code:'READ_DNS'})
  const result=readFailure(Object.assign(Error('private URL credentials'),{code:'unknown-secret'}))
  assert.equal(result.code,'READ_UNKNOWN')
  assert.doesNotMatch(JSON.stringify(result),/private|secret/)
})

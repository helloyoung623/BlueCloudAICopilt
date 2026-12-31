import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installAcceleratedClock } from './test-clock.mjs'

// 超时 / 取消场景走测试专用加速时钟，虚拟 Date.now 与定时器保持同一倍率。
installAcceleratedClock()

process.env.EXA_API_KEY = ''
process.env.TAVILY_API_KEY = ''
process.env.BRAVE_SEARCH_API_KEY = ''
const { executeTool } = await import('./tools.mjs')

test('演示模式使用真实行情接口，接口故障时不回退模拟报价', async () => {
  const originalFetch = globalThis.fetch
  const fields = Array(37).fill('')
  fields[1] = 'Example'
  fields[2] = 'sh600000'
  fields[3] = '12.34'
  fields[4] = '12'
  const hosts = []
  globalThis.fetch = async url => {
    hosts.push(url.hostname)
    return new Response(`v_sh600000="${fields.join('~')}";`)
  }
  try {
    const result = await executeTool('stock_quote', { symbols: 'sh600000' }, { demo: true })
    assert.equal(result.ok, true)
    assert.equal(result.output.quotes[0].price, 12.34)
    assert.deepEqual(hosts, ['qt.gtimg.cn'])
    globalThis.fetch = async () => new Response('unavailable', { status: 503 })
    const failure = await executeTool('stock_quote', { symbols: 'sh600000' }, { demo: true })
    assert.equal(failure.ok, false)
    assert.match(failure.output.error, /503/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('新闻搜索保留真实标题、链接和时间，并限制结果数', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async url => {
    calls.push(url)
    return new Response(`<rss><channel>
      <item><title>最新 &amp; 消息</title><link>https://news.google.com/articles/one</link><pubDate>Thu, 03 Dec 2026 10:00:00 GMT</pubDate></item>
      <item><title>第二条</title><link>https://example.com/two</link></item>
    </channel></rss>`)
  }
  try {
    const result = await executeTool('web_search', { query: '最新新闻', count: 1 })
    assert.equal(result.ok, true)
    assert.equal(calls[0].searchParams.get('q'), '最新新闻')
    assert.equal(result.output.results.length, 1)
    assert.equal(result.output.results[0].title, '最新 & 消息')
    assert.match(result.output.results[0].snippet, /发布时间/)
    assert.equal(result.output.sources[0].url, 'https://news.google.com/articles/one')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('新闻源故障或空结果时尝试另一新闻源，两者失败则明确返回错误', async () => {
  const originalFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    return calls === 1
      ? new Response('<rss><channel></channel></rss>')
      : new Response('<rss><channel><item><title>Bing 结果</title><link>https://example.com/news</link></item></channel></rss>')
  }
  try {
    const fallback = await executeTool('web_search', { query: '新闻' })
    assert.equal(fallback.ok, true)
    assert.equal(fallback.output.results[0].url, 'https://example.com/news')
    globalThis.fetch = async () => new Response('unavailable', { status: 503 })
    const failure = await executeTool('web_search', { query: '新闻' })
    assert.equal(failure.ok, false)
    assert.match(failure.output.error, /Google 新闻.*503.*Bing 新闻.*503/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('今日宽泛新闻提供可供总结的摘要，排除过期、无日期和历史回顾', async () => {
  const originalFetch = globalThis.fetch
  const now = new Date()
  const shanghaiDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(now)
  const today = new Date(`${shanghaiDay}T00:00:00+08:00`)
  const yesterday = new Date(today.getTime() - 86400000)
  const requested = []
  globalThis.fetch = async url => {
    requested.push(String(url))
    return new Response(`<rss><channel>
      <item><title>旧新闻</title><link>https://example.com/old</link><pubDate>${yesterday.toUTCString()}</pubDate><description>这条报道提供了足够长度的摘要内容，但是文章发布日期不是今天。</description></item>
      <item><title>39年前的今天，发生了件大事</title><link>https://example.com/history</link><pubDate>${today.toUTCString()}</pubDate><description>这篇文章提供了足够长度的摘要内容，但是所讲的是过去发生的历史。</description></item>
      <item><title>没有日期</title><link>https://example.com/no-date</link><description>这篇报道提供了足够长度的摘要内容，但是它没有可以验证的发布日期。</description></item>
      <item><title>没有摘要</title><link>https://example.com/no-summary</link><pubDate>${today.toUTCString()}</pubDate></item>
      <item><title>今日报道</title><link>https://example.com/today</link><pubDate>${today.toUTCString()}</pubDate><description>某位官员说明有关事件正在调查之中，并表示将会在调查之后进一步公布结果。</description></item>
    </channel></rss>`)
  }
  try {
    const result = await executeTool('web_search', { query: '今天发生的大事', count: 1 }, { userText: '今天发生了哪些大事？' })
    assert.equal(result.ok, true)
    assert.deepEqual(requested, [
      'https://feeds.bbci.co.uk/zhongwen/simp/rss.xml',
      'https://feeds.bbci.co.uk/news/world/rss.xml',
      'https://www.theguardian.com/world/rss',
      'https://www.chinanews.com.cn/rss/scroll-news.xml',
    ])
    assert.deepEqual(result.output.results.map(item => item.title), ['今日报道'])
    assert.match(result.output.results[0].snippet, /事件正在调查/)
    assert.match(result.output.notice, /发布时间不等于事件发生时间/)
    assert.deepEqual(result.output.sources.map(item => item.url), ['https://example.com/today'])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('海外摘要源超时但国内源可用时仍返回今日实质摘要，不混入旧消息或纯标题', async () => {
  const originalFetch = globalThis.fetch
  const keepAlive = setTimeout(() => {}, 1500)
  const calls = []
  const today = new Date().toUTCString()
  const yesterday = new Date(Date.now() - 86400000).toUTCString()
  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    calls.push(url.hostname)
    if (url.hostname !== 'www.chinanews.com.cn') {
      return new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
      })
    }
    return new Response(`<rss><channel>
      <item><title>昨日报道</title><link>https://example.com/old</link><pubDate>${yesterday}</pubDate><description>这条报道提供了足够长度的摘要内容，但是文章发布日期不是今天，不能进入今日报告。</description></item>
      <item><title>只有标题</title><link>https://example.com/title</link><pubDate>${today}</pubDate></item>
      <item><title>今日报道</title><link>https://example.com/today</link><pubDate>${today}</pubDate><description>有关部门公布了本次事件的调查进展，并明确说明后续安排仍需等待进一步公告，尚未形成最终结论。</description></item>
    </channel></rss>`)
  }
  try {
    const started = Date.now()
    const result = await executeTool('web_search', { query: '今天重要新闻' }, {
      userText: '帮我调研今天发生的重要新闻，整理成一份 Word 报告，附上检索来源。',
      searchTimeoutMs: 1200,
    })
    assert.equal(result.ok, true, JSON.stringify(result.output))
    assert.deepEqual(result.output.results.map(item => item.url), ['https://example.com/today'])
    assert.ok(calls.includes('www.chinanews.com.cn'), '海外源不可用时仍应尝试国内公开 RSS 摘要源')
    assert.ok(Date.now() - started < 1500, '不能额外消费报告整理预留')
    assert.ok(result.output.warnings.length > 0, '来源故障与回退必须如实说明')
  } finally {
    clearTimeout(keepAlive)
    globalThis.fetch = originalFetch
  }
})

test('今日摘要检索被用户停止时中止全部来源请求', async () => {
  const originalFetch = globalThis.fetch
  const controller = new AbortController()
  const calls = []
  const aborted = []
  globalThis.fetch = async (input, init) => {
    const host = new URL(input).hostname
    calls.push(host)
    return new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        aborted.push(host)
        reject(init.signal.reason)
      }, { once: true })
    })
  }
  const timer = setTimeout(() => controller.abort(), 30)
  try {
    const result = await executeTool('web_search', { query: '今天重要新闻' }, {
      userText: '今天发生了哪些大事？',
      searchTimeoutMs: 1200,
      signal: controller.signal,
    })
    assert.equal(result.ok, false)
    assert.equal(result.output.code, 'SEARCH_ABORTED')
    assert.deepEqual(aborted, calls)
  } finally {
    clearTimeout(timer)
    globalThis.fetch = originalFetch
  }
})

test('不同问法和错别字仍识别为新闻概览，不丢失明确的主题', async () => {
  const { isBroadTodayNewsRequest } = await import('./tools.mjs')
  for (const prompt of [
    '今天发生了那些大事',
    '今天有哪些值得关注的重要新闻？',
    '今日有什么大事情？',
    '今天发生啥事了',
    '请帮我总结今天的重要新闻',
    '帮我调研今天发生的重要新闻，整理成一份 Word 报告，附上检索来源。',
  ]) {
    assert.equal(isBroadTodayNewsRequest(prompt), true, prompt)
  }
  for (const prompt of [
    '今天发生了哪些财经大事？',
    '历史上的今天发生了哪些大事？',
    '今天的新闻和北京天气怎么样？',
    '帮我调研今天新能源汽车的重要新闻，整理成一份 Word 报告，附上检索来源。',
  ]) {
    assert.equal(isBroadTodayNewsRequest(prompt), false, prompt)
  }
})

test('部分新闻源不可用时返回可用摘要并明确标记故障', async () => {
  const originalFetch = globalThis.fetch
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
  const published = new Date(`${day}T00:00:00+08:00`).toUTCString()
  globalThis.fetch = async url => String(url).includes('theguardian.com')
    ? new Response('unavailable', { status: 503 })
    : new Response(`<rss><channel><item><title>最新报道</title><link>https://example.com/news</link><pubDate>${published}</pubDate><description>这条报道说明官员正在调查相关问题，并计划在调查完成之后公布详细的结果。</description></item></channel></rss>`)
  try {
    const result = await executeTool('web_search', { query: '新闻' }, { userText: '今天有哪些新闻？' })
    assert.equal(result.ok, true)
    assert.equal(result.output.results.length, 1)
    assert.match(result.output.warnings[0], /卫报国际.*503/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('有主题的今日搜索保留关键词，历史问题不加今日限制', async () => {
  const originalFetch = globalThis.fetch
  const urls = []
  const shanghaiDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
  const today = new Date(`${shanghaiDay}T00:00:00+08:00`).toUTCString()
  globalThis.fetch = async url => {
    urls.push(url)
    return new Response(`<rss><channel><item><title>科技动态</title><link>https://example.com/news</link><pubDate>${today}</pubDate></item></channel></rss>`)
  }
  try {
    const focused = await executeTool('web_search', { query: '科技 新闻' }, { userText: '今天科技领域发生了什么新闻？' })
    assert.equal(focused.ok, true)
    assert.equal(urls[0].pathname, '/rss/search')
    assert.equal(urls[0].searchParams.get('q'), '科技 新闻 when:1d')
    const historical = await executeTool('web_search', { query: '历史上的今天', freshness: 'today' }, { userText: '历史上的今天发生了什么？' })
    assert.equal(historical.ok, true)
    assert.equal(urls[1].searchParams.get('q'), '历史上的今天')
    assert.equal(historical.output.notice, undefined)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('今日搜索没有可确认的结果时返回失败，不把旧消息当成今日新闻', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('<rss><channel><item><title>旧报道</title><link>https://example.com/old</link><pubDate>Wed, 01 Jan 2020 00:00:00 GMT</pubDate></item></channel></rss>')
  try {
    const result = await executeTool('web_search', { query: '今日新闻' }, { userText: '今天有什么新闻？' })
    assert.equal(result.ok, false)
    assert.match(result.output.error, /今天.*摘要/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

// ── 检索的时间上限（报告轮次）───────────────────────────────────────────────
// 报告轮次里检索只能用掉「剩余预算 - 报告预留」。上限必须真的压到请求上：
// 不能只在开始前判一次「还剩 12s」，否则 Google 8s + Bing 8s 的回退仍会把预留吃光。

/** 一个「一直不返回、但会响应 abort」的假上游，用来量这次请求被限制在多长时间内。 */
function hangingFetch(hosts) {
  return (url, init) => new Promise((resolve, reject) => {
    hosts.push(url.hostname)
    const timer = setTimeout(() => resolve(new Response('<rss><channel></channel></rss>')), 5000)
    init?.signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(init.signal.reason ?? new Error('aborted'))
    }, { once: true })
  })
}

test('检索超出自身上限就被取消：不把报告预留吃光', async () => {
  const originalFetch = globalThis.fetch
  const hosts = []
  globalThis.fetch = hangingFetch(hosts)
  const startedAt = Date.now()
  try {
    const result = await executeTool('web_search', { query: '新能源 行业 新闻' }, { searchTimeoutMs: 400 })
    const elapsed = Date.now() - startedAt
    assert.equal(result.ok, false)
    assert.equal(result.output.code, 'SEARCH_TIMEOUT', '应标记成「检索没跑完」，不是「搜了没结果」')
    assert.ok(elapsed < 1500, `检索应在 400ms 上限附近被取消，实际 ${elapsed}ms`)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Google 失败后的 Bing 回退也受同一个上限约束', async () => {
  const originalFetch = globalThis.fetch
  const hosts = []
  const hanging = hangingFetch(hosts)
  globalThis.fetch = (url, init) => {
    if (url.hostname === 'news.google.com') return Promise.resolve(new Response('unavailable', { status: 500 }))
    return hanging(url, init)
  }
  const startedAt = Date.now()
  try {
    const result = await executeTool('web_search', { query: '新能源 行业 新闻' }, { searchTimeoutMs: 400 })
    const elapsed = Date.now() - startedAt
    assert.equal(result.ok, false)
    assert.ok(['SEARCH_TIMEOUT', 'SEARCH_BUDGET_EXHAUSTED'].includes(result.output.code), `实际 code=${result.output.code}`)
    assert.deepEqual(hosts, ['www.bing.com'], 'Google 失败后应该回退 Bing，但不应该跑满 8s')
    assert.ok(elapsed < 1500, `回退也不该超过上限，实际 ${elapsed}ms`)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('预算已经是 0：一个检索请求都不发', async () => {
  const originalFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => { calls += 1; throw new Error('不应该发起检索请求') }
  try {
    const result = await executeTool('web_search', { query: '新能源 行业 新闻' }, { searchTimeoutMs: 0 })
    assert.equal(result.ok, false)
    assert.equal(result.output.code, 'SEARCH_BUDGET_EXHAUSTED')
    assert.equal(calls, 0, '没时间了就不该再发请求')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('外部中止（用户停止）与「搜了没结果」区分开', async () => {
  const originalFetch = globalThis.fetch
  const hosts = []
  globalThis.fetch = hangingFetch(hosts)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('用户停止')), 100)
  try {
    const result = await executeTool('web_search', { query: '新能源 行业 新闻' }, {
      searchTimeoutMs: 10_000,
      signal: controller.signal,
    })
    assert.equal(result.ok, false)
    assert.equal(result.output.code, 'SEARCH_ABORTED')
  } finally {
    clearTimeout(timer)
    globalThis.fetch = originalFetch
  }
})

// ── 原生 DOMException TimeoutError：回退的边界 ────────────────────────────────
// 真正的 fetch 超时抛 DOMException(name='TimeoutError')，code/message 都是只读 getter。
// 上面两条 handleChat 用例已证明「还有预算时会回退 Bing」；这里钉住另半边：
// 预算耗尽 / 用户停止时，即便 Google 抛的是原生 TimeoutError，也不该再发 Bing 请求。

test('原生 TimeoutError：预算已耗尽时不再回退 Bing', async () => {
  const originalFetch = globalThis.fetch
  const hosts = []
  globalThis.fetch = (url) => new Promise((resolve, reject) => {
    hosts.push(new URL(url).hostname)
    // 故意不响应 signal，等到过了 deadline 再抛原生 TimeoutError
    setTimeout(() => reject(new DOMException('The operation was aborted due to timeout.', 'TimeoutError')), 300)
  })
  try {
    const result = await executeTool('web_search', { query: '新能源 行业 新闻' }, { searchTimeoutMs: 200 })
    assert.equal(result.ok, false)
    assert.equal(result.output.code, 'SEARCH_TIMEOUT')
    assert.deepEqual(hosts, ['news.google.com'], '预算耗尽后不该再发 Bing 请求')
    assert.doesNotMatch(result.output.error, /Cannot set property|only a getter/, '不能把只读属性赋值的 TypeError 暴露出去')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('原生 TimeoutError：用户停止时不再回退 Bing', async () => {
  const originalFetch = globalThis.fetch
  const hosts = []
  globalThis.fetch = (url) => new Promise((resolve, reject) => {
    hosts.push(new URL(url).hostname)
    setTimeout(() => reject(new DOMException('The operation was aborted due to timeout.', 'TimeoutError')), 300)
  })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('用户停止')), 100)
  try {
    const result = await executeTool('web_search', { query: '新能源 行业 新闻' }, {
      searchTimeoutMs: 10_000,
      signal: controller.signal,
    })
    assert.equal(result.ok, false)
    assert.equal(result.output.code, 'SEARCH_ABORTED')
    assert.deepEqual(hosts, ['news.google.com'], '用户停止后不该再发 Bing 请求')
    assert.doesNotMatch(result.output.error, /Cannot set property|only a getter/)
  } finally {
    clearTimeout(timer)
    globalThis.fetch = originalFetch
  }
})

test('分类搜索实际使用指定新闻关键词，Google纯标题不能冒充摘要，回退Bing时排除重复与过期报道',async()=>{
  const {TODAY_NEWS_QUERIES}=await import('./tools.mjs')
  const query=TODAY_NEWS_QUERIES[2]
  const now=new Date()
  const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(now)
  const today=new Date(day+'T00:00:00+08:00').toUTCString()
  const yesterday=new Date(new Date(today).getTime()-86400000).toUTCString()
  const summary='这是虚构资料中有实际新增信息的摘要，明确介绍这个事项的最新进展和仍需要核实的安排。'
  const calls=[]
  const original=globalThis.fetch
  globalThis.fetch=async input=>{
    const url=new URL(input)
    calls.push([url.hostname,url.searchParams.get('q')])
    if(url.hostname==='news.google.com')return new Response('<rss><channel><item><title>重复标题</title><link>https://example.com/title</link><pubDate>'+today+'</pubDate><description>重复标题</description></item></channel></rss>')
    const row=(title,link,publishedAt,excerpt,source)=>'<item><title>'+title+'</title><link>'+link+'</link><pubDate>'+publishedAt+'</pubDate><description>'+excerpt+'</description><News:Source>'+source+'</News:Source></item>'
    return new Response('<rss><channel>'+row('有效科技报道','https://example.com/1',today,summary,'来源一')+row('有效科技报道','https://example.com/duplicate',today,summary,'来源一')+row('昨日科技报道','https://example.com/old',yesterday,summary,'来源二')+row('无摘要','https://example.com/title2',today,'无摘要','来源二')+row('另一则科技报道','https://example.com/2',today,summary,'来源二')+'</channel></rss>')
  }
  try{
    const result=await executeTool('web_search',{query,count:4,freshness:'today'},{userText:'今天发生了哪些大事？'})
    assert.equal(result.ok,true)
    assert.deepEqual(calls,[['news.google.com',query+' when:1d'],['www.bing.com',query]])
    assert.equal(result.output.category,query)
    assert.deepEqual(result.output.results.map(s=>s.title),['有效科技报道','另一则科技报道'])
    assert.ok(result.output.results.every(s=>s.summary===summary))
    assert.match(result.output.notice,/发布时间不等于事件发生时间/)
  }finally{globalThis.fetch=original}
})

test('Google RSS preserves real article URL and publisher hints, diversifies by publisher homepage without inventing original links',async()=>{
  const original=globalThis.fetch
  const item=(id,publisher,home)=>'<item><title>独立标题 '+id+'</title><link>https://news.google.com/articles/'+id+'</link><source url="'+home+'">'+publisher+'</source><description>这是该报道提供的独立摘要内容，用于公开资料检索。</description></item>'
  globalThis.fetch=async()=>new Response('<rss><channel>'+item('one','媒体甲','https://publisher-one.org/a')+item('two','甲媒体别名','https://publisher-one.org/b')+item('three','媒体乙','https://publisher-two.org')+'</channel></rss>')
  try{
    const r=await executeTool('web_search',{query:'公开新闻',count:2})
    assert.equal(r.ok,true)
    assert.deepEqual(r.output.results.map(x=>x.url),['https://news.google.com/articles/one','https://news.google.com/articles/three'])
    assert.deepEqual(r.output.results.map(x=>x.publisherHomepage),['https://publisher-one.org','https://publisher-two.org'])
    assert.deepEqual(r.output.sources.map(x=>x.url),r.output.results.map(x=>x.url))
  }finally{globalThis.fetch=original}
})

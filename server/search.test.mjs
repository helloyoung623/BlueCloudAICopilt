import assert from 'node:assert/strict'
import { test } from 'node:test'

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
    ])
    assert.deepEqual(result.output.results.map(item => item.title), ['今日报道'])
    assert.match(result.output.results[0].snippet, /事件正在调查/)
    assert.match(result.output.notice, /发布时间不等于事件发生时间/)
    assert.deepEqual(result.output.sources.map(item => item.url), ['https://example.com/today'])
  } finally {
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
  ]) {
    assert.equal(isBroadTodayNewsRequest(prompt), true, prompt)
  }
  for (const prompt of ['今天发生了哪些财经大事？', '历史上的今天发生了哪些大事？', '今天的新闻和北京天气怎么样？']) {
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

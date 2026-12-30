import { archivePublicText, evidenceOfPage, relevantPassages } from './evidence-context.mjs'
import { lookup } from 'node:dns/promises'
import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import { parse } from 'parse5'
import ipaddr from 'ipaddr.js'
import { forbidsAllWeb } from './research-task-profile.mjs'

export function userUrls(text) {
  if (forbidsAllWeb(text) || /(?:不要|不必|别|禁止|无需|不用|不可|do not|don't|without)\s*(?:访问|打开|阅读|读取|点击|open|read|visit|fetch)/i.test(text)) return []
  return (String(text).match(/https?:\/\/[^\s<>"'，。！？；、（）【】]+/gi) ?? []).map(url => url.replace(/[).,;]+$/, ''))
}

// Only prefetch when the user explicitly asks to read content, never for a bare link.
export function requestedPages(text, maxPages = 3) {
  const urls = userUrls(text)
  const instruction = String(text).replace(/https?:\/\/[^\s<>"'，。！？；、（）【】]+/gi, '')
  if (!/(?:阅读|读取|打开|总结|概括|提取|摘要|解读|读一下|看看这(?:个)?链接|summari[sz]e|read\b)/i.test(instruction)) return []
  return [...new Set(urls)].slice(0, pageLimit(maxPages))
}

export function validateTarget(raw) {
  const url = new URL(raw)
  if (!['https:', 'http:'].includes(url.protocol) || url.port || url.username || url.password ||
      !url.hostname.includes('.') || url.hostname.includes(':') || raw.length > 2048 ||
      /(?:^|\.)(?:localhost|local|internal|invalid|test|example|example\.(?:com|org|net))\.?$/i.test(url.hostname)) {
    throw new Error('仅支持公开网页的标准 HTTP(S) 地址')
  }
  return url
}

// Only route to a public IPv4. Pin the checked address on this connection, including on redirects.
export function publicAddress(address) {
  if (!ipaddr.IPv4.isValid(address) || ipaddr.parse(address).range() !== 'unicast' ||
      /^192\.88\.99\./.test(address)) throw new Error('无法访问非公网地址')
  return address
}

async function request(url, signal) {
  signal.throwIfAborted()
  const { address } = await Promise.race([
    lookup(url.hostname, { family: 4 }),
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
  ])
  publicAddress(address)
  const get = url.protocol === 'https:' ? httpsGet : httpGet
  return new Promise((resolve, reject) => {
    get(url, {
      signal, agent: false, family: 4,
      lookup: (_host, _options, cb) => cb(null, address, 4),
      headers: { Accept: 'text/html,text/plain', 'Accept-Encoding': 'identity', 'User-Agent': 'BlueCloud-Reader/1.0' },
    }, resolve).on('error', reject)
  })
}

export function extractText(html) {
  const skip = new Set(['script', 'style', 'nav', 'footer', 'aside', 'form', 'svg', 'noscript', 'template', 'iframe'])
  const stack = [parse(html)]
  const chunks = []
  while (stack.length) {
    const node = stack.pop()
    if (skip.has(node.tagName) || node.attrs?.some(a => a.name === 'hidden' || (a.name === 'aria-hidden' && a.value === 'true'))) continue
    if (node.nodeName === '#text') chunks.push(node.value)
    if (node.childNodes) for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i])
  }
  return chunks.join(' ').replace(/\s+/g, ' ').trim()
}

const isAggregator = url => /^(?:news\.google\.com|consent\.google\.com)$/i.test(url.hostname) || (/^(?:www\.)?bing\.com$/i.test(url.hostname) && /^\/news(?:\/|$)/i.test(url.pathname))
const pageLimit=value=>Math.max(0,Number.isFinite(value)?Math.floor(value):3)
const boundedLimit=(value,fallback,ceiling)=>Math.max(1,Math.min(ceiling,Number.isFinite(value)?Math.floor(value):fallback))

export async function readPage(raw, { signal, timeoutMs = 5000, maxTimeoutMs = 5000, maxChars = 12000, question, retainText = false, transport = request } = {}) {
  const deadline = AbortSignal.timeout(boundedLimit(timeoutMs, 5000, boundedLimit(maxTimeoutMs,5000,8000)))
  const characters=boundedLimit(maxChars,12000,18000)
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline
  let url = validateTarget(raw)
  const startsAggregate=isAggregator(url)
  const secretParam=/^(?:access[_-]?token|auth(?:orization)?|api[_-]?key|token|session(?:id)?|sig(?:nature)?|password|credential|secret|code)$/i
  let publicArchive=retainText&&![...url.searchParams.keys()].some(key=>secretParam.test(key))
  for (let hop = 0; hop <= 3; hop++) {
    stop.throwIfAborted()
    const res = await transport(url, stop)
    try {
      if ([301,302,303,307,308].includes(res.statusCode) && res.headers.location) {
        url = validateTarget(new URL(res.headers.location, url).href)
        publicArchive=publicArchive&&![...url.searchParams.keys()].some(key=>secretParam.test(key))
        continue
      }
      if(isAggregator(url)||(startsAggregate&&url.pathname==='/'))throw Object.assign(new Error('只取得聚合页，未读取发布者文章正文'),{code:'READ_AGGREGATE'})
      const type = res.headers['content-type'] ?? ''
      if (res.statusCode !== 200 || !/^text\/(html|plain)\b/i.test(type)) throw new Error('没有可读取的公开文本')
      const chunks = []
      let size = 0
      for await (const chunk of res) {
        stop.throwIfAborted()
        size += chunk.length
        if (size > 1024 * 1024) throw new Error('网页超过 1 MB')
        chunks.push(chunk)
      }
      const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] || 'utf-8'
      const body = new TextDecoder(charset).decode(Buffer.concat(chunks))
      const text = /^text\/html/i.test(type) ? extractText(body) : body.trim()
      if (text.length < 40) throw new Error('网页可读内容不足')
      if(!retainText&&!question)return { url: raw, ...(url.href!==raw?{resolvedUrl:url.href}:{}), text: text.slice(0, characters), truncated: text.length > characters }
      const selection=relevantPassages(text,question,characters)
      const archive=publicArchive?archivePublicText(text):null
      return {url:raw,...(url.href!==raw?{resolvedUrl:url.href}:{}),text:selection.text,truncated:selection.omitted,
        ...(selection.omitted?{passages:selection.ranges,originalChars:text.length}:{}),
        ...(archive?{archive}:{fullTextRetained:false})}
    } finally {
      res.destroy()
    }
  }
  throw new Error('网页跳转次数过多')
}

export async function enrichSources(sources, options, reader = readPage) {
  if (options.timeoutMs < 500) return sources
  const slots = Math.max(0, pageLimit(options.maxPages) - sources.filter(s => s.body).length)
  const candidates = sources.filter(s => s.url && !s.demo && !s.body).slice(0, slots)
  const pages = await Promise.all(candidates.map(s => reader(s.url, options).catch(() => null)))
  return sources.map(s => {
    const page = pages[candidates.indexOf(s)]
    if(!page)return s
    const text=evidenceOfPage(page)
    const chars=boundedLimit(options.excerptChars,4000,8000)
    const selected=options.question?relevantPassages(text,options.question,chars):{text:page.text.slice(0,chars)}
    return {...s,body:selected.text,...(page.archive?{archive:page.archive}:{}),...(selected.omitted?{bodyRanges:selected.ranges,bodyOriginalChars:selected.originalChars}:{}),
      ...(page.fullTextRetained===false?{fullTextRetained:false}:{})}
  })
}

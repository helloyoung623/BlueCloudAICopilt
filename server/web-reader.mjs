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

const READ_ERRORS=Object.freeze({
 READ_TARGET:'网址不符合公开网页访问规则',READ_ADDRESS:'公网地址校验未通过',READ_DNS:'网址暂未解析成功',
 READ_TIMEOUT:'网页读取在本轮时间内未完成',READ_CANCELLED:'本轮网页阅读已停止',READ_NETWORK:'网页连接未完成',
 READ_DENIED:'网页拒绝公开访问',READ_RATE_LIMIT:'网页访问频率受限',READ_HTTP:'网站未返回可读取正文',
 READ_TYPE:'当前阅读器不支持此文件类型',READ_ENCODING:'网站返回不支持的内容编码',
 READ_SIZE:'网页正文超出本轮读取大小限制',READ_EMPTY:'未取得足够静态正文（可能需要页面渲染）',
 READ_MISMATCH:'网页与所选来源未能匹配',READ_AGGREGATE:'聚合页不是发布者原文',READ_REDIRECT:'网页跳转未取得正文',READ_UNKNOWN:'未能读取网页正文',
});
function readError(code){return Object.assign(new Error(READ_ERRORS[code]),{code})}
// Fixed allowlist only; never expose raw network errors, URL, address, headers or credentials.
export function readFailure(error,signal){
 let code=error?.code;
 if(signal?.aborted)code='READ_CANCELLED';
 else if(error?.name==='TimeoutError'||code==='ETIMEDOUT'||code==='TOOL_TIMEOUT')code='READ_TIMEOUT';
 else if(['ENOTFOUND','EAI_AGAIN','EAI_FAIL'].includes(code))code='READ_DNS';
 else if(['ECONNREFUSED','ECONNRESET','EPIPE','ENETUNREACH','EHOSTUNREACH','ERR_TLS_CERT_ALTNAME_INVALID','CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(code))code='READ_NETWORK';
 else if(code==='TOOL_ABORTED'||error?.name==='AbortError')code='READ_CANCELLED';
 if(!Object.hasOwn(READ_ERRORS,code))code='READ_UNKNOWN';
 return {code,readStatus:code==='READ_AGGREGATE'?'aggregate':'failed',error:READ_ERRORS[code]+'；未读取正文，不得声称已读。'};
}
export function validateTarget(raw) {
  let url;try{url=new URL(raw)}catch{throw readError('READ_TARGET')}
  if (!['https:', 'http:'].includes(url.protocol) || url.port || url.username || url.password ||
      !url.hostname.includes('.') || url.hostname.includes(':') || raw.length > 2048 ||
      /(?:^|\.)(?:localhost|local|internal|invalid|test|example|example\.(?:com|org|net))\.?$/i.test(url.hostname)) {
    throw readError('READ_TARGET')
  }
  return url
}

// Only route to a public IPv4. Pin the checked address on this connection, including on redirects.
export function publicAddress(address) {
  if (!ipaddr.IPv4.isValid(address) || ipaddr.parse(address).range() !== 'unicast' ||
      /^192\.88\.99\./.test(address)) throw readError('READ_ADDRESS')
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
      signal, agent: false, family: 4, autoSelectFamily:false,
      lookup: (_host, options, cb) => options?.all ? cb(null,[{address,family:4}]) : cb(null,address,4),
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
  try {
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
      if(isAggregator(url)||(startsAggregate&&url.pathname==='/'))throw readError('READ_AGGREGATE')
      const type = res.headers['content-type'] ?? ''
      if([401,403,451].includes(res.statusCode))throw readError('READ_DENIED')
      if(res.statusCode===429)throw readError('READ_RATE_LIMIT')
      if(res.statusCode!==200)throw readError('READ_HTTP')
      if(!/^text\/(html|plain)\b/i.test(type))throw readError('READ_TYPE')
      if(res.headers['content-encoding']&&!/^identity$/i.test(res.headers['content-encoding']))throw readError('READ_ENCODING')
      const chunks = []
      let size = 0
      for await (const chunk of res) {
        stop.throwIfAborted()
        size += chunk.length
        if (size > 1024 * 1024) throw readError('READ_SIZE')
        chunks.push(chunk)
      }
      const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] || 'utf-8'
      let body;try{body=new TextDecoder(charset).decode(Buffer.concat(chunks))}catch{throw readError('READ_ENCODING')}
      const text = /^text\/html/i.test(type) ? extractText(body) : body.trim()
      if (text.length < 40) throw readError('READ_EMPTY')
      if(/^(?:access denied|403 forbidden|verify you are human|checking your browser|sign in to (?:continue|read)|subscribe to (?:continue|read)|登录后(?:阅读|查看|继续)|请输入验证码|订阅后(?:阅读|查看)|付费后(?:阅读|查看))(?:[\s:：。.!！]|$)/i.test(text.slice(0,400)))throw readError('READ_DENIED')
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
  throw readError('READ_REDIRECT')
  }catch(error){
    const fixed=readFailure(deadline.aborted&&!signal?.aborted?{name:'TimeoutError'}:error,signal)
    throw readError(fixed.code)
  }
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

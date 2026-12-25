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

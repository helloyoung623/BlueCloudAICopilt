import test from 'node:test'
import assert from 'node:assert/strict'
import { materialFileBytes } from './material-capacity.mjs'
import { bindAttachment, collectMaterials, selectionCurrent } from './materials.ts'

const context = (extra = {}) => ({
  demo: false, owner: null, signal: new AbortController().signal, current: () => true,
  question: '请总结附件', attachments: [], download: () => assert.fail('unexpected download'), ...extra,
})
function upload(name, bytes, owner = null, demo = false) {
  const file = bindAttachment(new File([bytes], name), demo, owner)
  return { id: 'upload', status: 'ready', file, size: file.size, name }
}
const source = (id, name, text) => ({ id, name, status: 'enabled', blob: new Blob([text]) })
const project = { id: 7, files: {
  sources: [source('a', '甲.md', '预算 120'), source('b', '乙.txt', '库存 6'),
    { ...source('c', '丙.txt', '禁止传输'), status: 'disabled' }],
  artifacts: [source('d', '结果.csv', '产品,数量')],
} }
const collect = async opts => (await collectMaterials(context(opts)))?.entries

test('本轮附件按真实 File 字节解码，不读取文件名、虚拟条目、占位文件或刷新后缺失的旧附件', async () => {
  const file = upload('日报.TXT', '实际数据：28')
  const rows = await collect({ attachments: [file, upload('表格.csv', '名称,数量'), upload('来源.md', '# 计划'),
    { ...file, id: 'virtual-1' }, { ...file, id: 'library-1' }, { ...file, file: undefined }] })
  assert.deepEqual(rows.map(r => r.text ?? r.error), ['实际数据：28', '名称,数量', '# 计划', 'missing', 'missing', 'missing'])
  assert.equal((await collect({}))[0].error, 'missing')
  assert.equal(await collect({ question: '你好' }), undefined)
})

test('只处理本轮相同模式和账号所选的文件，切换后不能移用旧内存内容', async () => {
  const attachments = [upload('私有.txt', '私有内容', 'A')]
  assert.equal((await collect({ attachments, owner: 'A' }))[0].text, '私有内容')
  for (const identity of [{ owner: 'B' }, { demo: true, owner: 'A' }, { owner: null }]) {
    assert.equal((await collect({ attachments, ...identity }))[0].error, 'missing')
  }
})

test('内容与数量受限，乱码、空文档、二进制、过大文件和不支持格式不能当正文', async () => {
  const huge = upload('大.txt', 'x'.repeat(materialFileBytes.txt+1))
  let reads = 0
  huge.file.arrayBuffer = async () => { reads++ }
  const rows = await collect({ attachments: [huge, upload('错.txt', new Uint8Array([255])),
    upload('空.txt', ' '), upload('二进制.txt', '\0data'), upload('扫描.pdf', 'x'), upload('长.txt', '字'.repeat(12001))] })
  assert.deepEqual(rows.map(r => r.error), ['limit', 'invalid', 'invalid', 'invalid', 'unsupported', 'limit'])
  assert.equal(reads, 0)
  const max = upload('a.md', 'a'.repeat(12000))
  assert.equal((await collect({ attachments: [max, max, max] }))[2].error, 'limit')
  assert.equal((await collect({ attachments: Array(11).fill(max) }))[0].error, 'limit')
})

test('项目资料需明确请求，点名只取目标，禁用、归档、跨项目及产物不能隐式混入', async () => {
  const options = { project, projectId: 7, question: '请总结项目资料' }
  assert.equal(await collect({ ...options, question: '天气如何' }), undefined)
  assert.deepEqual((await collect(options)).map(r => r.text), ['预算 120', '库存 6'])
  assert.deepEqual((await collect({ ...options, question: '请阅读甲.md' })).map(r => r.text), ['预算 120'])
  for (const patch of [{ projectId: 8 }, { project: { ...project, archived: true } },
    { question: '请总结项目资料丙.txt' }, { question: '请总结项目文件未知.md' }]) {
    assert.equal((await collect({ ...options, ...patch }))[0].error, 'missing')
  }
})

test('刷新后的项目附件按当前启用 ID 重新获取，绝不回退到同名旧 Blob 或远程 URL', async () => {
  const item = { ...upload('甲.md', '过期数据'), origin: '项目资料:a', projectScope: { owner: null, demo: false, projectId: 7, origin: '项目资料:a' } }
  const opts = { project, projectId: 7, attachments: [item] }
  assert.equal((await collect(opts))[0].text, '预算 120')
  assert.equal((await collect({ ...opts, attachments: [{ ...item, origin: '项目资料:z' }] }))[0].error, 'missing')
  const remote = { ...project, files: { sources: [{ ...project.files.sources[0], blob: undefined, url: 'https://example.invalid' }] } }
  assert.equal((await collect({ ...opts, project: remote }))[0].error, 'missing')
})

test('账号私有项目必须走作用域下载，切换账号、项目变化或停止后丢弃异步结果', async () => {
  const cloud = { id: 7, files: { sources: [{ ...project.files.sources[0], cloudContent: true }] } }
  const opts = { project: cloud, projectId: 7, owner: 'A', token: 'token', question: '总结项目资料' }
  const requests = []
  const download = async (id, scope) => {
    requests.push([id, scope.owner, scope.projectId, scope.group, scope.token])
    return new Blob(['云端回执'])
  }
  assert.equal((await collect({ ...opts, download }))[0].text, '云端回执')
  assert.deepEqual(requests, [['a', 'A', 7, 'sources', 'token']])
  assert.equal((await collect({ ...opts, demo: true, download }))[0].error, 'missing')
  assert.equal(requests.length, 1)
  assert.equal((await collect({ ...opts, download: async () => null }))[0].error, 'missing')
  for (const stop of [true, false]) {
    const controller = new AbortController()
    let current = true
    await assert.rejects(collect({ ...opts, signal: controller.signal, current: () => current, download: async () => {
      if (stop) controller.abort()
      else current = false
      return new Blob(['不能发送'])
    } }), { name: 'AbortError' })
  }
})

test('否定、操作咨询和不同分句不能扩大授权，重名不猜测、短文件名不匹配长文件名', async () => {
  const opts = { projectId: 7, project: { id: 7, files: { sources: [
    source('a', 'a.txt', 'A'), source('b', 'a.txt', 'B'), source('c', 'ba.txt', 'C'),
  ], artifacts: [] } } }
  for (const question of ['不要读取项目资料', '如何读取项目资料', '请总结会议，项目资料在哪里']) {
    assert.equal(await collect({ ...opts, question }), undefined)
  }
  const rows = await collect({ ...opts, question: '请总结附件，不要读取项目资料', attachments: [upload('附件.txt', 'D')] })
  assert.deepEqual(rows.map(r => r.text), ['D'])
  assert.deepEqual((await collect({ ...opts, question: '请读取a.txt' })).map(r => r.error), ['missing'])
  assert.deepEqual((await collect({ ...opts, question: '请读取ba.txt' })).map(r => r.text), ['C'])
})

test('明确排除附件或仅请求项目资料的未识别子集时，不上传全部材料', async () => {
  assert.equal(await collect({ attachments: [upload('a.md', '秘密')], question: '不要使用附件' }), undefined)
  const rows = await collect({ project, projectId: 7, question: '请总结项目资料中的销售计划' })
  assert.deepEqual(rows.map(r => r.error), ['missing'])
})

test('单项缺失及并列点名缺失逐项记录，不能拿同项目其他资料补齐', async () => {
  const opts = { projectId: 7, project: { ...project, files: { sources: [project.files.sources[0], source('x', '其他.md', '不应发送')] } } }
  const list = async question => (await collect({ ...opts, question })).map(r => [r.name, r.text ?? r.error])
  assert.deepEqual(await list('请读取年度总结.md'), [['年度总结.md', 'missing']])
  assert.deepEqual(await list('请阅读不存在.md'), [['不存在.md', 'missing']])
  assert.deepEqual(await list('请阅读项目资料甲.md和不存在.md'), [['甲.md', '预算 120'], ['不存在.md', 'missing']])
  assert.deepEqual(await list('请总结甲.md，乙.md也一起读'), [['甲.md', '预算 120'], ['乙.md', 'missing']])
  assert.deepEqual(await list('请总结甲.md与“未提交 2.csv”'), [['甲.md', '预算 120'], ['未提交 2.csv', 'missing']])
})

test('点击后异步下载完成前切换账号、模式、项目、草稿或离开后返回均不可写入', async () => {
  const clicked = { owner: 'A', demo: false, projectId: 7, draftId: 1, epoch: 0 }
  const added = []
  for (const change of [{ owner: 'B' }, { demo: true }, { projectId: 8 }, { draftId: 2 }, { epoch: 2 }, {}]) {
    let current = clicked
    const pending = Promise.resolve().then(() => { if (selectionCurrent(clicked, current)) added.push(change) })
    current = { ...clicked, ...change }
    await pending
  }
  assert.deepEqual(added, [{}])
})

test('刷新后的项目来源必须与当前身份及范围一致，同名同 ID 不允许重新关联', async () => {
  const origin = '项目资料:a'
  const projectScope = { demo: false, owner: 'A', projectId: 7, origin }
  const item = JSON.parse(JSON.stringify({ id: 'old', name: '甲.md', status: 'ready', origin, projectScope }))
  const files = { sources: [{ ...project.files.sources[0], cloudContent: true }] }
  const opts = { question: '阅读项目资料甲.md', attachments: [item], project: { id: 7, files }, projectId: 7, owner: 'A', token: 'token' }
  const downloads = []
  const download = async id => { downloads.push(id); return new Blob(['A 的当前正文']) }
  for (const patch of [{ owner: 'B' }, { demo: true }, { projectId: 8, project: { id: 8, files } },
    { attachments: [{ ...item, projectScope: undefined }] }, { attachments: [{ ...item, projectScope: { ...projectScope, origin: '产物:a' } }] }]) {
    const rows = await collect({ ...opts, download, ...patch })
    assert.deepEqual(rows.map(r => r.error), ['missing'])
  }
  assert.deepEqual(downloads, [])
  assert.equal((await collect({ ...opts, download }))[0].text, 'A 的当前正文')
  assert.deepEqual(downloads, ['a'])
})

test('读取权限只限有读取动作的分句及其直接并列清单，位置、格式咨询不读取正文', async () => {
  const sources = [source('a', '甲.md', 'A'), source('b', '乙.md', 'B'), source('c', '年度总结.md', 'C')]
  const list = async question => (await collect({ projectId: 7, project: { id: 7, files: { sources } }, question }))
    ?.map(r => [r.name, r.text ?? r.error])
  const a = [['甲.md', 'A']], both = [...a, ['乙.md', 'B']]
  assert.deepEqual(await list('请总结甲.md，乙.md在哪里'), a)
  assert.equal(await list('请总结会议，乙.md在哪里'), undefined)
  assert.deepEqual(await list('请总结甲.md，查看乙.md的格式'), a)
  assert.deepEqual(await list('请总结甲.md，查看乙.md是否存在'), a)
  assert.equal(await list('请总结会议，查看有没有乙.md'), undefined)
  assert.equal(await list('请查看乙.md还在吗'), undefined)
  assert.equal(await list('请总结会议，年度总结.md是什么格式'), undefined)
  assert.deepEqual(await list('请总结甲.md，乙.md也一起读'), both)
  assert.deepEqual(await list('请总结甲.md，乙.md'), both)
  assert.deepEqual(await list('请总结甲.md、乙.md、丙.md'), [...both, ['丙.md', 'missing']])
  assert.deepEqual(await list('请阅读甲.md和不存在.md'), [...a, ['不存在.md', 'missing']])
  assert.deepEqual(await list('请总结甲.md。乙.md'), a)
  assert.deepEqual(await list('请总结甲.md，会议在哪里，乙.md'), a)
})

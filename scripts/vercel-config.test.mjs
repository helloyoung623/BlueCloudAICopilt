import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// Vercel 的 vercel.json schema 只接受字符串形式的 includeFiles。写成数组时本地
// `pnpm check` 全绿、GitHub CI 也全绿，但部署会在 build 之前直接失败：
//   The `vercel.json` schema validation failed … `functions.api/chat.mjs.includeFiles` should be string
// 这条用例就是给这个「只有线上才报」的坑留的守卫。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const config = JSON.parse(readFileSync(path.join(root, 'vercel.json'), 'utf8'))

test('vercel.json: includeFiles 是字符串（数组会被 schema 拒绝，部署直接失败）', () => {
  const fn = config.functions?.['api/chat.mjs']
  assert.ok(fn, 'api/chat.mjs 的函数配置不能丢')
  assert.equal(typeof fn.includeFiles, 'string', 'includeFiles 必须是字符串，不能是数组')
  assert.ok(fn.includeFiles.length > 0)
})

test('vercel.json: includeFiles 覆盖技能与 PDF 字体', () => {
  const glob = config.functions['api/chat.mjs'].includeFiles
  // 现在用的是 server/** 一把带上；换成更窄的写法时这条会提醒确认没有漏掉字体目录
  assert.ok(glob === 'server/**' || (glob.includes('server/skills') && glob.includes('server/assets')), `includeFiles=${glob} 没有同时覆盖 server/skills 与 server/assets`)
})

test('vercel.json: 独立 Node 函数显式获得复杂任务所需的 300 秒时限', () => {
  const fn = config.functions['api/chat.mjs']
  // 独立 Node 函数不读取 Next.js 的顶层 maxDuration 导出，不能依赖平台默认时限。
  assert.equal(fn.maxDuration, 300, '前台聊天显式配置5分钟')
  assert.equal(config.functions['api/chat-resume.mjs'].maxDuration,300,'审批续接同样有5分钟')
  assert.deepEqual(config.regions, ['hkg1'])
})

test('Vercel report queue consumer is a private Node trigger with bounded concurrency and PDF assets', () => {
  const fn=config.functions['api/agent-job-consumer.mjs']
  assert.equal(fn.maxDuration,120)
  assert.equal(fn.includeFiles,'server/**')
  assert.deepEqual(fn.experimentalTriggers,[{type:'queue/v2beta',topic:'bluecloud-report-job-v1',maxConcurrency:1,retryAfterSeconds:60}])
  assert.ok(!config.rewrites.some(r=>r.destination.includes('agent-job-consumer')))
})


test('Hobby function count stays within 12; agent-jobs public URL is rewritten to shared authenticated API only', () => {
  const functions = readdirSync(path.join(root,'api'),{recursive:true}).filter(file=>/\.(mjs|cjs|js|ts)$/.test(file))
  assert.ok(functions.length <= 12, `Vercel Hobby maximum: 12, actual: ${functions.length}`)
  assert.ok(!functions.includes('agent-jobs.mjs'))
  assert.deepEqual(config.rewrites.find(r=>r.source==='/api/agent-jobs'),{source:'/api/agent-jobs',destination:'/api/automation?__bluecloud_agent_jobs=1'})
})

test('Workbench API multiplexes into one existing function and respects Hobby limit',()=>{assert.ok(config.rewrites.some(r=>r.source==='/api/workbenches'&&r.destination==='/api/generated-reports?__bluecloud_workbenches=1'));const files=readdirSync(path.join(root,'api'),{recursive:true}).filter(f=>typeof f==='string'&&/\.[cm]?[jt]s$/.test(f));assert.ok(files.length<=12);assert.ok(!files.includes('workbenches.mjs'));});
test('automation scheduler reuses authenticated automation function without adding Hobby slots',()=>{
  assert.equal(config.functions['api/automation.mjs'].maxDuration,120)
  assert.equal(config.functions['api/automation.mjs'].includeFiles,'server/**')
  assert.ok(!readdirSync(path.join(root,'api'),{recursive:true}).some(f=>/automation-scheduler/.test(f)))
})

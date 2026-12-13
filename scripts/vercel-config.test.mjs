import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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

test('vercel.json: 函数时长与区域没被顺手改掉', () => {
  const fn = config.functions['api/chat.mjs']
  // 报告轮次的 55 秒预算依赖 api/chat.mjs 的 maxDuration=60（Vercel Hobby 上限）
  assert.ok(fn.maxDuration === undefined || fn.maxDuration === 60, `maxDuration=${fn.maxDuration} 超出了 60 秒预算`)
  assert.deepEqual(config.regions, ['hkg1'])
})

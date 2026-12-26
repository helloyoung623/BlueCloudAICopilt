import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))

async function freePort() {
  const reservation = createServer()
  reservation.listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const port = reservation.address().port
  await new Promise(resolve => reservation.close(resolve))
  return port
}

function get(port, path) {
  return new Promise((resolve, reject) => {
    // 保留原始 URL 路径，不能由浏览器/URL 构造器预先转义畸形百分号。
    const req = request({ hostname: '127.0.0.1', port, path, method: 'GET' }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.setTimeout(3000, () => req.destroy(new Error('local HTTP timeout')))
    req.on('error', reject)
    req.end()
  })
}

async function startLocal(t, enabled) {
  const port = await freePort()
  // 运行真实 npm run serve 入口，但不继承可能存在的云端凭证；模型地址固定在回环。
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    HOST: '127.0.0.1',
    PORT: String(port),
    ZHIPU_API_KEY: 'local-http-test-only-key-0123456789',
    ZHIPU_BASE_URL: 'http://127.0.0.1:9',
    MODEL_SWITCH_PASSWORD: '483927',
    MODEL_SWITCH_SECRET: 'local-http-test-only-secret-0123456789',
    ...(enabled === undefined ? {} : { COPILOTKIT_ENABLED: enabled }),
  }
  const child = spawn(process.execPath, ['server/index.mjs'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  let spawnError
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  child.on('error', error => { spawnError = error })
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null || spawnError) return
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    await exited
  })
  for (let attempt = 0; attempt < 100; attempt++) {
    if (spawnError) throw spawnError
    if (child.exitCode !== null) throw new Error(`local serve exited: ${child.exitCode}\n${output}`)
    try { if ((await get(port, '/api/health')).status === 200) return port } catch { /* 等待 HTTP 服务启动 */ }
    await sleep(50)
  }
  throw new Error(`local serve did not start\n${output}`)
}

test('畸形 URL 返回 400，且真实自建服务进程继续提供健康接口', { timeout: 15000 }, async t => {
  const port = await startLocal(t)
  for (const malformed of ['/%', '/%E0%A4']) {
    assert.equal((await get(port, malformed)).status, 400)
    const health = await get(port, '/api/health')
    assert.equal(health.status, 200)
    assert.equal(JSON.parse(health.body).ok, true)
  }
})

test('自建服务默认关闭 CopilotKit Runtime，返回 404', { timeout: 15000 }, async t => {
  const port = await startLocal(t)
  assert.equal((await get(port, '/api/copilotkit/info')).status, 404)
  assert.equal((await get(port, '/api/health')).status, 200)
})

test('仅 COPILOTKIT_ENABLED=1 允许本机启用原 Runtime', { timeout: 20000 }, async t => {
  const disabled = await startLocal(t, 'true')
  assert.equal((await get(disabled, '/api/copilotkit/info')).status, 404)
  const enabled = await startLocal(t, '1')
  const info = await get(enabled, '/api/copilotkit/info')
  assert.equal(info.status, 200)
  assert.ok(JSON.parse(info.body).agents.default)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { RevisionReceipt } from './revision-receipt.ts'

// 仅替代浏览器登录、提示模块；读写、分批、冲突及重试走两套真实 session。
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (/\/(cloud-automation|cloud-conversations)\.ts$/.test(context.parentURL ?? '')) {
      if (specifier === '../chat/cloud-conversations') return { shortCircuit: true, url: new URL('./cloud-conversations.ts', import.meta.url).href }
      const stubs = {
        '../model-store': 'export const getModelToken=()=>null',
        '../mode-data': 'export const getDemoMode=()=>false',
        '../toast': 'export const toast={},currentToastDismissal=()=>{}',
      }
      if (Object.hasOwn(stubs, specifier)) return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(stubs[specifier]) }
    }
    return next(specifier, context)
  },
})
const { CloudConversationSession } = await import('./cloud-conversations.ts')
const { CloudAutomationSession } = await import('../automation/cloud-automation.ts')
hooks.deregister()

for (const [Session, field, id] of [[CloudConversationSession, 'conversations', 1], [CloudAutomationSession, 'tasks', 'automation-item']]) {
  const value = { id, title: '任务' }
  const page = (revision, rows) => Response.json({ ok: true, revision, [field]: rows, next: null })
  test(field + ' 写入已提交但回执丢失，读回同版本内容后不重写，另一账号独立', async () => {
    const calls = []
    const session = new Session('A', 'token-a', { revision: 7, [field]: [] }, async (_, init) => {
      calls.push([init.method ?? 'GET', init.headers.Authorization])
      if (init.method === 'PUT') throw Error('lost acknowledgement')
      return page(8, [{ title: '任务', id }])
    })
    const other = new Session('B', 'token-b', { revision: 7, [field]: [] }, async () => assert.fail('跨账号读写'))
    session.queue([value], false)
    assert.deepEqual(await Promise.all([session.flush(false), session.flush(false)]), [true, true])
    session.queue([value], false)
    assert.equal(await session.flush(false), true)
    assert.deepEqual(calls, [['PUT', 'Bearer token-a'], ['GET', 'Bearer token-a']])
    assert.equal(session.revisionNumber(), 8)
    assert.deepEqual(other.initial(), [])
  })

  test(field + ' 保存失败且查询不可用时重试只能读，确认未写入后才能再提交', async () => {
    const calls = []
    const session = new Session('A', 'token', { revision: 0, [field]: [] }, async (_, init) => {
      calls.push(init.method ?? 'GET')
      if (calls.length <= 3) throw Error('offline')
      return init.method === 'PUT' ? Response.json({ ok: true, revision: 1 }) : page(0, [])
    })
    session.queue([value], false)
    assert.equal(await session.flush(false), false)
    assert.equal(await session.flush(false), false)
    assert.deepEqual(calls, ['PUT', 'GET', 'GET'])
    assert.equal(await session.flush(false), true)
    assert.deepEqual(calls, ['PUT', 'GET', 'GET', 'GET', 'PUT'])
  })

  test(field + ' 409 后读取到过时快照也不得重放', async () => {
    let puts = 0
    const session = new Session('A', 'token', { revision: 1, [field]: [] }, async (_, init) => {
      if (init.method === 'PUT') { puts++; return new Response(null, { status: 409 }) }
      return page(1, [])
    })
    session.queue([value], false)
    assert.equal(await session.flush(false), false)
    assert.equal(await session.flush(false), false)
    assert.equal(puts, 1)
  })

  test(field + ' 并发版本不同或内容不一致时保留冲突保护', async () => {
    let puts = 0
    const session = new Session('A', 'token', { revision: 1, [field]: [] }, async (_, init) => {
      if (init.method === 'PUT') { puts++; return new Response(null, { status: 409 }) }
      return page(2, [{ id, title: '其他设备改动' }])
    })
    session.queue([value], false)
    assert.equal(await session.flush(false), false)
    assert.equal(await session.flush(false), false)
    assert.equal(puts, 1)
    assert.equal(session.revisionNumber(), 1)
    assert.equal(session.canAdopt(1), false)
  })
}

test('读回结果必须覆盖本次删除和未改动记录，不能只凭新任务 ID 判定成功', async () => {
  const receipt = new RevisionReceipt()
  const base = new Map([['a', '{"id":"a"}'], ['b', '{"id":"b"}']])
  receipt.begin(2, [{ id: 'c' }], ['b'])
  for (const rows of [[{ id: 'a' }, { id: 'b' }, { id: 'c' }], [{ id: 'a', extra: true }, { id: 'c' }]]) {
    assert.equal(await receipt.reconcile(base, async () => ({ revision: 3, rows })), 'conflict')
  }
  assert.equal(await receipt.reconcile(base, async () => ({ revision: 3, rows: [{ id: 'a' }, { id: 'c' }] })), 3)
  assert.deepEqual([...base.keys()], ['a', 'c'])
})

test('报告前置保存只确认用户操作，结束和通知重试并发刷新必须等真实正文及回执落盘', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const writes = []
  const session = new CloudConversationSession('A', 'token', { revision: 0, conversations: [] }, async (_, init) => {
    const { revision, upserts } = JSON.parse(init.body)
    writes.push(upserts[0])
    if (revision === 1) await gate
    return Response.json({ ok: true, revision: revision + 1 })
  })
  const user = { role: 'user', operationId: 'op', reportExportKey: 'op', text: '导出' }
  const answer = { role: 'ai', bodyDone: true, text: '实际正文' }
  session.queue([{ id: 7, messages: [user] }], false)
  assert.equal(session.hasOperation(7, 'op'), false)
  assert.equal(await session.flush(false), true)
  assert.equal(session.hasOperation(7, 'op'), true)
  assert.equal(session.hasOperation(8, 'op'), false)
  assert.equal(session.hasOperation(7, 'other'), false)
  session.queue([{ id: 7, messages: [user, answer] }], false)
  const body = session.flush(false)
  session.queue([{ id: 7, messages: [user, { ...answer, reportJobKey: 'op' }] }], false)
  const retry = session.flush(false)
  assert.equal(session.initial()[0].messages.length, 1)
  release()
  assert.deepEqual(await Promise.all([body, retry]), [true, true])
  assert.equal(session.initial()[0].messages[1].text, '实际正文')
  assert.equal(session.initial()[0].messages[1].reportJobKey, 'op')
  assert.equal(writes.length, 3)
})

test('自动化目标证据只承认已提交同ID同快照，不能用其他成功flush冒充', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const task = {id:'target', title:'原任务'};
  const prior = {id:'different',title:'其他任务'};
  const session = new CloudAutomationSession('A','token',{revision:0,tasks:[prior]},async (_,init)=>{
    assert.equal(init.method,'PUT');
    await gate;
    return Response.json({ok:true,revision:1});
  });
  session.queue([prior,task],false);
  const pending=session.flush(false);
  assert.equal(session.hasConfirmedTask(task),false);
  assert.equal(session.hasConfirmedTask(prior),true);
  release();
  assert.equal(await pending,true);
  assert.equal(session.hasConfirmedTask(task),true);
  assert.equal(session.hasConfirmedTask({...task,title:'别的版本'}),false);
  assert.equal(session.hasConfirmedTask({...task,id:'别的ID'}),false);
});

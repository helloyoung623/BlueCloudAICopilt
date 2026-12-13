// Skill 机制：解析、加载、按意图匹配、技能目录、load_skill 查找，以及 model_tier 对路由的影响。
// 这里只造临时目录和内存字符串，绝不读仓库外的真实文件；真实目录另有一条用例守着格式。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  PROJECT_SKILLS,
  PROJECT_SKILLS_ERROR,
  assertUniqueSkillNames,
  loadSkillByName,
  loadSkills,
  parseSkill,
  renderSkillCatalog,
  resolveSkillsDir,
  skillRouteTier,
  skillToolEnabled,
  skillsForIntent,
} from './skills.mjs'
import { classifyTask, orderModels } from './model-router.mjs'
import { executeTool } from './tools.mjs'

/** 拼一份合法的 SKILL.md：fields 是 frontmatter 的行，body 是正文。 */
const skillFile = (fields, body = '正文') => `---\n${fields.join('\n')}\n---\n${body}\n`

/** 在系统临时目录里造一组技能（目录名 → 文件内容；内容传 null 表示不写 SKILL.md）。 */
function withSkillDir(skills, fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'skill-test-'))
  try {
    for (const [name, content] of Object.entries(skills)) {
      mkdirSync(path.join(dir, name), { recursive: true })
      if (content !== null) writeFileSync(path.join(dir, name, 'SKILL.md'), content)
    }
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const REAL = Object.fromEntries(PROJECT_SKILLS.map(skill => [skill.name, skill]))

test('parseSkill：合法文件解析出全部字段，正文去掉首尾换行、保留内部换行', () => {
  const text = skillFile([
    'name: demo-skill',
    'description: 一句话说明',
    'when: [research, chat]',
    'model_tier: strong',
    'tools: [web_search]',
  ], '第一行\n第二行\n\n')
  assert.deepEqual(parseSkill(text, 'demo-skill'), {
    name: 'demo-skill',
    description: '一句话说明',
    when: ['research', 'chat'],
    modelTier: 'strong',
    tools: ['web_search'],
    body: '第一行\n第二行',
  })
})

test('parseSkill：可选字段缺省时是空列表 / null，不是 undefined', () => {
  const parsed = parseSkill(skillFile(['name: demo', 'description: 只填必填项']), 'demo')
  assert.deepEqual(parsed.when, [])
  assert.deepEqual(parsed.tools, [])
  assert.equal(parsed.modelTier, null)
  assert.equal(parsed.body, '正文')
})

test('parseSkill：结束标记后的空行只吃掉一个换行，末尾换行全部去掉', () => {
  const parsed = parseSkill('---\nname: demo\ndescription: 说明\n---\n\n甲\n\n乙\n\n\n', 'demo')
  assert.equal(parsed.body, '甲\n\n乙')
})

test('parseSkill：CRLF 换行按 LF 解析，正文不跟着变', () => {
  const parsed = parseSkill('---\r\nname: demo\r\ndescription: 说明\r\n---\r\n甲\r\n乙\r\n', 'demo')
  assert.equal(parsed.body, '甲\n乙')
})

test('parseSkill：缺 name / 缺 description / 正文为空都明确报错', () => {
  assert.throws(() => parseSkill(skillFile(['description: 说明']), 'demo'), /技能 demo 缺少必填字段 name/)
  assert.throws(() => parseSkill(skillFile(['name: demo']), 'demo'), /技能 demo 缺少必填字段 description/)
  assert.throws(() => parseSkill('---\nname: demo\ndescription: 说明\n---\n\n', 'demo'), /技能 demo 的正文为空/)
})

test('parseSkill：name 与目录名不一致时报错', () => {
  assert.throws(
    () => parseSkill(skillFile(['name: other', 'description: 说明']), 'demo'),
    /name「other」与目录名不一致/,
  )
})

test('parseSkill：非法技能名明确拒绝（大写、下划线、空格、路径穿越）', () => {
  for (const bad of ['Demo', 'demo_skill', 'de mo', '../escape', 'demo/skill', '-demo']) {
    assert.throws(
      () => parseSkill(skillFile([`name: ${bad}`, 'description: 说明']), bad),
      /不合法：只能用小写字母、数字和连字符/,
      `应拒绝 ${bad}`,
    )
  }
})

test('parseSkill：tools 里写了不存在的工具时报错', () => {
  assert.throws(
    () => parseSkill(skillFile(['name: demo', 'description: 说明', 'tools: [web_search, delete_all]']), 'demo'),
    /tools 含未知工具 delete_all/,
  )
})

test('parseSkill：无效 model_tier 明确报错', () => {
  assert.throws(
    () => parseSkill(skillFile(['name: demo', 'description: 说明', 'model_tier: medium']), 'demo'),
    /model_tier「medium」不合法/,
  )
})

test('parseSkill：when 里的意图必须是 intent.mode 的取值', () => {
  assert.throws(
    () => parseSkill(skillFile(['name: demo', 'description: 说明', 'when: [research, podcast]']), 'demo'),
    /when 含未知意图 podcast/,
  )
})

test('parseSkill：when 写 workbench 明确拒绝，不静默接受一个不会生效的配置', () => {
  assert.throws(
    () => parseSkill(skillFile(['name: demo', 'description: 说明', 'when: [workbench]']), 'demo'),
    /when 含本阶段不支持的意图 workbench：该通道不读技能正文/,
  )
  // 混在合法通道里也要拒：不能因为另一个通道有效就把这条配置放过。
  assert.throws(
    () => parseSkill(skillFile(['name: demo', 'description: 说明', 'when: [research, workbench]']), 'demo'),
    /不支持.*workbench/,
  )
  // 真正会读技能正文的通道照旧通过。
  for (const mode of ['chat', 'ppt', 'research', 'automation']) {
    const parsed = parseSkill(skillFile(['name: demo', 'description: 说明', `when: [${mode}]`]), 'demo')
    assert.deepEqual(parsed.when, [mode])
  }
  // when 留空是合法配置：不参与预加载，只能通过 load_skill 取用。
  assert.deepEqual(parseSkill(skillFile(['name: demo', 'description: 说明']), 'demo').when, [])
})

test('parseSkill：frontmatter 格式错误一律报错，不静默忽略', () => {
  // 没有起始标记
  assert.throws(() => parseSkill('name: demo\ndescription: 说明\n', 'demo'), /没有以 --- 开头的 frontmatter/)
  // 没有结束标记
  assert.throws(() => parseSkill('---\nname: demo\ndescription: 说明\n', 'demo'), /没有结束标记 ---/)
  // 未知字段（防手滑把 model_tier 写成 modelTier 后被悄悄忽略）
  assert.throws(
    () => parseSkill(skillFile(['name: demo', 'description: 说明', 'modelTier: strong']), 'demo'),
    /frontmatter 第 4 行不是 key: value 格式/,
  )
  assert.throws(
    () => parseSkill(skillFile(['name: demo', 'description: 说明', 'tier: strong']), 'demo'),
    /未知字段 tier/,
  )
  // 字段重复
  assert.throws(
    () => parseSkill(skillFile(['name: demo', 'description: 说明', 'name: demo']), 'demo'),
    /字段 name 重复/,
  )
  // 列表写成逗号串
  assert.throws(
    () => parseSkill(skillFile(['name: demo', 'description: 说明', 'when: research, chat']), 'demo'),
    /when 必须写成 \[a, b\] 的列表形式/,
  )
})

test('loadSkills：临时目录里的技能按 name 排序加载', () => {
  withSkillDir({
    'zeta-skill': skillFile(['name: zeta-skill', 'description: 后一个']),
    'alpha-skill': skillFile(['name: alpha-skill', 'description: 前一个']),
  }, (dir) => {
    const skills = loadSkills(dir)
    assert.deepEqual(skills.map(skill => skill.name), ['alpha-skill', 'zeta-skill'])
  })
})

test('loadSkills：缺 SKILL.md、目录名非法、空目录都明确报错', () => {
  withSkillDir({ demo: null }, (dir) => {
    assert.throws(() => loadSkills(dir), /技能 demo 缺少 SKILL.md/)
  })
  withSkillDir({ Bad_Dir: skillFile(['name: Bad_Dir', 'description: 说明']) }, (dir) => {
    assert.throws(() => loadSkills(dir), /技能目录名 Bad_Dir 不合法/)
  })
  withSkillDir({}, (dir) => {
    assert.throws(() => loadSkills(dir), /没有任何技能/)
  })
  assert.throws(() => loadSkills(path.join(tmpdir(), 'skill-test-not-exists')), /技能目录不可读/)
})

test('loadSkills：一个技能格式坏掉就整体失败，不做部分加载', () => {
  withSkillDir({
    good: skillFile(['name: good', 'description: 好']),
    broken: 'name: broken\n',
  }, (dir) => {
    assert.throws(() => loadSkills(dir), /技能 broken 的 SKILL.md 没有以 --- 开头的 frontmatter/)
  })
})

test('assertUniqueSkillNames：技能名重复时报错', () => {
  // 目录名必须唯一，按目录加载不会重名；这里直接守住这条不变量，给以后新增来源留硬约束。
  const skill = parseSkill(skillFile(['name: demo', 'description: 说明']), 'demo')
  assert.throws(() => assertUniqueSkillNames([skill, { ...skill }]), /技能名 demo 重复/)
  assert.deepEqual(assertUniqueSkillNames([skill]), [skill])
})

test('真实技能目录能加载，且至少包含 research 和 automation', () => {
  assert.equal(PROJECT_SKILLS_ERROR, null, PROJECT_SKILLS_ERROR?.message)
  assert.ok(PROJECT_SKILLS.length >= 2)
  assert.ok(REAL.research, '缺少 research 技能')
  assert.ok(REAL.automation, '缺少 automation 技能')
  assert.deepEqual(REAL.research.when, ['research'])
  assert.deepEqual(REAL.automation.when, ['automation'])
  assert.equal(REAL.research.modelTier, 'strong')
  assert.equal(REAL.automation.modelTier, 'strong')
})

test('迁移过来的两段提示词正文仍是原来的形状：不带开头换行、单行、结尾有句号', () => {
  // 迁移前它们是 '\n' + 一行正文；拼回系统提示词时补回那一个 '\n'，
  // 逐字节一致由 agent-golden 的 messages 哈希证明，这里守住「不许被写成多行」。
  for (const [name, prefix] of [['research', '【本轮是调研 / 资讯类问题】'], ['automation', '【本轮是自动化任务意图】']]) {
    const body = REAL[name].body
    assert.ok(body.startsWith(prefix), `${name} 正文开头被改动了`)
    assert.equal(body.includes('\n'), false, `${name} 正文不该有换行`)
    assert.ok(body.endsWith('。'), `${name} 正文结尾被改动了`)
    assert.equal(`\n${body}`.startsWith('\n'), true)
  }
})

test('resolveSkillsDir：按 import.meta.url 找到真实技能目录，找不到时报出全部候选', () => {
  const dir = resolveSkillsDir()
  assert.ok(dir.endsWith(`${path.sep}skills`), `意外目录：${dir}`)
  assert.throws(
    () => resolveSkillsDir([new URL('./no-such-dir/', import.meta.url)]),
    /找不到技能目录，已尝试/,
  )
})

test('loadSkillByName：按名字取正文，未知名字和路径穿越都读不到任何文件', () => {
  const hit = loadSkillByName('research')
  assert.equal(hit.ok, true)
  assert.equal(hit.output.name, 'research')
  assert.equal(hit.output.instructions, REAL.research.body)

  for (const bad of ['nope', '../package.json', '../../server/index.mjs', '', 'RESEARCH', 'research/../automation']) {
    const miss = loadSkillByName(bad)
    assert.equal(miss.ok, false, `${bad} 不该被加载`)
    assert.match(miss.output.error, /没有名为/)
    assert.equal(miss.output.instructions, undefined)
    assert.match(miss.output.error, /可用技能：/)
  }
  // 模型偶尔会带首尾空白：去掉空白后仍是名字精确匹配，不做模糊或前缀匹配。
  assert.equal(loadSkillByName(' research ').output.name, 'research')
  assert.equal(loadSkillByName('resear').ok, false)
})

test('skillToolEnabled：只有 AGENT_SKILL_TOOL=1 才算开启', () => {
  assert.equal(skillToolEnabled({ AGENT_SKILL_TOOL: '1' }), true)
  assert.equal(skillToolEnabled({ AGENT_SKILL_TOOL: ' 1 ' }), true)
  for (const value of ['0', '', 'true', 'yes', '2', undefined]) {
    assert.equal(skillToolEnabled({ AGENT_SKILL_TOOL: value }), false, `${value} 不该开启`)
  }
  assert.equal(skillToolEnabled({}), false)
})

test('skillsForIntent：只取 when 命中意图的技能，按 name 排序', () => {
  assert.deepEqual(skillsForIntent(PROJECT_SKILLS, 'research').map(skill => skill.name), ['research'])
  assert.deepEqual(skillsForIntent(PROJECT_SKILLS, 'automation').map(skill => skill.name), ['automation'])
  assert.deepEqual(skillsForIntent(PROJECT_SKILLS, 'chat'), [])
  assert.deepEqual(skillsForIntent(PROJECT_SKILLS, 'ppt'), [])

  const fake = [
    { name: 'b-skill', when: ['chat'], modelTier: null },
    { name: 'a-skill', when: ['chat'], modelTier: null },
    { name: 'c-skill', when: ['research'], modelTier: null },
  ]
  assert.deepEqual(skillsForIntent(fake, 'chat').map(skill => skill.name), ['a-skill', 'b-skill'])
})

test('renderSkillCatalog：列出技能名和说明，没有技能时返回空串', () => {
  const catalog = renderSkillCatalog(PROJECT_SKILLS)
  assert.match(catalog, /【可用技能】/)
  assert.match(catalog, /load_skill/)
  for (const skill of PROJECT_SKILLS) {
    assert.ok(catalog.includes(`- ${skill.name}：${skill.description}`), `清单缺少 ${skill.name}`)
  }
  assert.equal(renderSkillCatalog([]), '')
})

test('skillRouteTier：只要有一个命中技能声明 strong 就返回 strong', () => {
  assert.deepEqual(skillRouteTier([{ name: 'x', modelTier: 'fast' }]), null)
  assert.deepEqual(skillRouteTier([]), null)
  assert.deepEqual(
    skillRouteTier([{ name: 'a', modelTier: 'fast' }, { name: 'b', modelTier: 'strong' }]),
    { tier: 'strong', skill: 'b' },
  )
})

test('新增技能的 strong 声明能改动预加载路由，但选不到未解锁的模型', () => {
  withSkillDir({
    'chat-booster': skillFile([
      'name: chat-booster',
      'description: 普通对话也要强模型',
      'when: [chat]',
      'model_tier: strong',
    ]),
  }, (dir) => {
    const skills = loadSkills(dir)
    const route = skillRouteTier(skillsForIntent(skills, 'chat'))
    assert.deepEqual(classifyTask({ intentMode: 'chat', userText: '你好', skillRoute: route }), {
      tier: 'strong',
      reason: 'skill:chat-booster',
    })

    // 只解锁了智谱：强模型不在列表里，排序不增不减，也不会把 DeepSeek 塞进来。
    const onlyZhipu = [{ model: 'zhipu', config: { apiKey: 'fake' } }]
    assert.deepEqual(orderModels(onlyZhipu, 'strong').map(item => item.model), ['zhipu'])
  })
})

test('已有技能不改变原有路由事件：research / automation 仍是 intent 规则命中', () => {
  for (const [intentMode, skillName] of [['research', 'research'], ['automation', 'automation']]) {
    const skills = skillsForIntent(PROJECT_SKILLS, intentMode)
    assert.deepEqual(classifyTask({ intentMode, userText: '随便', skillRoute: skillRouteTier(skills) }), {
      tier: 'strong',
      reason: `intent:${intentMode}`,
    }, `${skillName} 不该改动已有的 reason`)
  }
  // 没有技能预加载的普通对话仍然走快模型。
  assert.deepEqual(classifyTask({ intentMode: 'chat', userText: '你好', skillRoute: null }), {
    tier: 'fast',
    reason: 'default-fast',
  })
})

test('executeTool(load_skill)：开启时查表取正文，未知名字和路径穿越都读不到文件', async () => {
  const ok = await executeTool('load_skill', { name: 'research' }, { loadSkill: loadSkillByName, skillToolEnabled: true })
  assert.equal(ok.ok, true)
  assert.equal(ok.output.name, 'research')
  assert.equal(ok.output.instructions, REAL.research.body)

  for (const bad of ['../../etc/passwd', 'nope', '']) {
    const miss = await executeTool('load_skill', { name: bad }, { loadSkill: loadSkillByName, skillToolEnabled: true })
    assert.equal(miss.ok, false, `${bad} 不该被执行`)
    assert.match(miss.output.error, /没有名为/)
    assert.equal(miss.output.instructions, undefined)
  }

  // 开关打开但执行体没接上：明确报「未就绪」，不能假装加载成功。
  const notReady = await executeTool('load_skill', { name: 'research' }, { skillToolEnabled: true })
  assert.equal(notReady.ok, false)
  assert.match(notReady.output.error, /加载器未就绪/)
})

test('executeTool(load_skill)：默认关闭时服务端直接拒绝，连执行体都不碰', async () => {
  let called = 0
  const spy = () => { called += 1; return { ok: true, output: { name: 'research', instructions: '不该出现' } } }
  // 没传开关、显式 false、以及传了「真值字符串」都必须拒：只认严格 true。
  for (const context of [{ loadSkill: spy }, { loadSkill: spy, skillToolEnabled: false }, { loadSkill: spy, skillToolEnabled: '1' }]) {
    const result = await executeTool('load_skill', { name: 'research' }, context)
    assert.equal(result.ok, false)
    assert.match(result.output.error, /未启用，服务端拒绝执行/)
    assert.equal(result.output.instructions, undefined)
  }
  assert.equal(called, 0, '关闭时执行体一次都不该被调用')
})

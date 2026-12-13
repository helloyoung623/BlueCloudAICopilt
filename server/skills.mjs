// Agent Skill 加载器。
//
// 一个 Skill = 项目里受版本管理的一个目录 server/skills/<技能名>/SKILL.md：
// frontmatter 声明名称 / 说明 / 触发意图 / 模型分档 / 需要的工具，正文是给模型看的完整说明。
// 这里只读这个固定目录，绝不接受任意路径、目录以外的文件，也不读用户在界面上传的指令；
// load_skill 也只按「已经加载成功的技能名」查找，输入不参与任何路径拼接。
//
// frontmatter 只有 key: value 和 key: [a, b] 两种写法，解析自己写，不引入 YAML 库。
// 任何格式问题都直接抛错并带上技能名 —— 不允许静默跳过，否则线上会悄悄少一段提示词。
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TOOL_SCHEMAS } from './tools.mjs'

// 技能名同时是目录名：只允许小写字母、数字和连字符。
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
// when 的取值必须与 server/intent.mjs 的 mode 一致；model_tier 必须与 model-router 的分档一致。
export const INTENT_MODES = Object.freeze(['chat', 'ppt', 'research', 'automation', 'workbench'])
// when 只接受「这一轮真的会把技能正文拼进系统提示词」的意图。
// workbench 轮次不进 Agent 循环（页面结构由 page-generator 单独生成，见 index.mjs 的 runWorkbenchRound），
// 技能正文在里面一次都不会被读到；早先把它算成合法取值，等于静默接受了一个永远不生效的配置。
// 以后 intent.mjs 新增 mode 时，先确认该通道真的读技能正文，再加进这里。
export const UNSUPPORTED_SKILL_INTENTS = Object.freeze(['workbench'])
export const MODEL_TIERS = Object.freeze(['fast', 'strong'])
const FRONTMATTER_KEYS = Object.freeze(['name', 'description', 'when', 'model_tier', 'tools'])
// 技能 tools 里只能写真实工具名（load_skill 自己不进技能的 tools 清单）。
const KNOWN_TOOLS = new Set(TOOL_SCHEMAS.map(tool => tool.function?.name).filter(Boolean))

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
const label = dirName => `技能 ${dirName || '(未命名)'}`

/** 把 frontmatter 里的 [a, b] 读成数组；不是列表写法就报错。 */
function readList(fields, key, name) {
  const raw = fields.get(key)
  if (raw === undefined) return []
  const match = /^\[(.*)\]$/.exec(raw)
  if (!match) throw new Error(`${label(name)} 的 ${key} 必须写成 [a, b] 的列表形式，当前是「${raw}」`)
  return match[1].split(',').map(item => item.trim()).filter(Boolean)
}

/**
 * 解析一份 SKILL.md。
 * @param {string} text 文件内容
 * @param {string} dirName SKILL.md 所在目录名，必须与 frontmatter 的 name 一致
 * @returns {{ name: string, description: string, when: string[], modelTier: string|null, tools: string[], body: string }}
 */
export function parseSkill(text, dirName) {
  const name = String(dirName ?? '')
  // 换行统一成 LF：Windows 检出成 CRLF 时正文必须仍是同一串字节，提示词才不会跟着变。
  const source = String(text ?? '').replace(/\r\n/g, '\n')
  const lines = source.split('\n')
  if (lines[0] !== '---') throw new Error(`${label(name)} 的 SKILL.md 没有以 --- 开头的 frontmatter`)

  const end = lines.indexOf('---', 1)
  if (end < 0) throw new Error(`${label(name)} 的 frontmatter 没有结束标记 ---`)

  const fields = new Map()
  for (const [offset, raw] of lines.slice(1, end).entries()) {
    const line = raw.trim()
    if (!line) continue
    const match = /^([a-z_]+):\s*(.*)$/.exec(line)
    if (!match) throw new Error(`${label(name)} 的 frontmatter 第 ${offset + 2} 行不是 key: value 格式：${line}`)
    const [, key, value] = match
    if (!FRONTMATTER_KEYS.includes(key)) {
      throw new Error(`${label(name)} 的 frontmatter 出现未知字段 ${key}，只支持 ${FRONTMATTER_KEYS.join(' / ')}`)
    }
    if (fields.has(key)) throw new Error(`${label(name)} 的 frontmatter 字段 ${key} 重复`)
    fields.set(key, value.trim())
  }

  const declared = fields.get('name')
  if (!declared) throw new Error(`${label(name)} 缺少必填字段 name`)
  if (!SKILL_NAME_PATTERN.test(declared)) {
    throw new Error(`${label(name)} 的 name「${declared}」不合法：只能用小写字母、数字和连字符`)
  }
  if (name && declared !== name) {
    throw new Error(`${label(name)} 的 name「${declared}」与目录名不一致`)
  }

  const description = fields.get('description') ?? ''
  if (!description) throw new Error(`${label(name)} 缺少必填字段 description`)

  const when = readList(fields, 'when', name)
  // when 留空是合法配置：这类技能不参与预加载，只能靠 load_skill 按需取用（清单里会列出）。
  // 但只要写了 when，就必须是本轮真的会读技能正文的通道。
  for (const mode of when) {
    if (UNSUPPORTED_SKILL_INTENTS.includes(mode)) {
      throw new Error(`${label(name)} 的 when 含本阶段不支持的意图 ${mode}：该通道不读技能正文（工作台轮次由 page-generator 单独生成），可用的是 ${INTENT_MODES.filter(item => !UNSUPPORTED_SKILL_INTENTS.includes(item)).join(' / ')}`)
    }
    if (!INTENT_MODES.includes(mode)) {
      throw new Error(`${label(name)} 的 when 含未知意图 ${mode}，只支持 ${INTENT_MODES.join(' / ')}`)
    }
  }

  const modelTier = fields.get('model_tier') ?? null
  if (modelTier !== null && !MODEL_TIERS.includes(modelTier)) {
    throw new Error(`${label(name)} 的 model_tier「${modelTier}」不合法，只能是 ${MODEL_TIERS.join(' / ')}`)
  }

  const tools = readList(fields, 'tools', name)
  for (const tool of tools) {
    if (!KNOWN_TOOLS.has(tool)) throw new Error(`${label(name)} 的 tools 含未知工具 ${tool}`)
  }

  // 正文 = 结束标记之后的内容，去掉开头的一个换行和末尾的所有换行。
  // 迁移原有提示词时就按这条规定写：原提示词是 '\n' + 正文一行，拼回去时再补回那一个 '\n'。
  let body = lines.slice(end + 1).join('\n')
  if (body.startsWith('\n')) body = body.slice(1)
  body = body.replace(/\n+$/, '')
  if (!body.trim()) throw new Error(`${label(name)} 的正文为空`)

  return { name: declared, description, when, modelTier, tools, body }
}

/**
 * 技能名唯一性：基于目录的加载器不可能产生重名（name 必须等于互不相同的目录名），
 * 这条校验是给以后新增别的来源（例如多个根目录）留的硬约束。
 */
export function assertUniqueSkillNames(skills) {
  const seen = new Set()
  for (const skill of skills) {
    if (seen.has(skill.name)) throw new Error(`技能名 ${skill.name} 重复`)
    seen.add(skill.name)
  }
  return skills
}

/**
 * 读取 rootDir 下每个子目录的 SKILL.md。任一技能格式不对、目录名非法、缺少 SKILL.md
 * 或一个技能都没有，都直接抛错，不做部分加载。
 */
export function loadSkills(rootDir) {
  const dir = path.resolve(String(rootDir ?? ''))
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    throw new Error(`技能目录不可读：${dir}（${error?.code ?? error?.message ?? 'unknown'}）`)
  }

  const skills = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (!SKILL_NAME_PATTERN.test(entry.name)) {
      throw new Error(`技能目录名 ${entry.name} 不合法：只能用小写字母、数字和连字符`)
    }
    const file = path.join(dir, entry.name, 'SKILL.md')
    let text
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      throw new Error(`技能 ${entry.name} 缺少 SKILL.md（${file}）`)
    }
    skills.push(parseSkill(text, entry.name))
  }

  if (!skills.length) throw new Error(`技能目录 ${dir} 下没有任何技能`)
  assertUniqueSkillNames(skills)
  return skills.sort(byName)
}

// 技能目录固定跟着本文件走，绝不用 process.cwd()：
// - 本地直接跑源码：server/skills/；
// - Vercel 打包后函数入口在 api/ 下，被 includeFiles 带进来的文件保持项目相对路径，
//   所以再从上一级找 server/skills/。
const SKILL_DIR_CANDIDATES = [
  new URL('./skills/', import.meta.url),
  new URL('../server/skills/', import.meta.url),
  new URL('../skills/', import.meta.url),
]

export function resolveSkillsDir(candidates = SKILL_DIR_CANDIDATES) {
  // 候选里可能有重复（本地跑源码时 ./skills 与 ../server/skills 指的是同一个目录），去重后再试，
  // 免得报错信息里出现两遍同一路径。
  const dirs = [...new Set(candidates.map(candidate => path.resolve(fileURLToPath(candidate))))]
  for (const dir of dirs) {
    try {
      if (statSync(dir).isDirectory()) return dir
    } catch { /* 试下一个候选 */ }
  }
  throw new Error(`找不到技能目录，已尝试：${dirs.join('；')}`)
}

// 模块加载时读一次并缓存。失败不在这里抛：Serverless 里 import 抛错会让函数加载失败，
// 报错比「配置不完整」更难定位；错误交给 index.mjs 的 getStartupErrors() 统一报出去。
function readProjectSkills() {
  try {
    return { skills: loadSkills(resolveSkillsDir()), error: null }
  } catch (error) {
    return { skills: [], error }
  }
}

const PROJECT = readProjectSkills()

/** 项目里已加载的技能（按 name 排序）；加载失败时为空数组，原因见 PROJECT_SKILLS_ERROR。 */
export const PROJECT_SKILLS = PROJECT.skills
/** 技能目录加载失败的原因；正常时为 null。 */
export const PROJECT_SKILLS_ERROR = PROJECT.error

/** 本轮意图命中的技能（when 含该意图），按 name 排序。 */
export function skillsForIntent(skills, intentMode) {
  const list = Array.isArray(skills) ? skills : []
  return list.filter(skill => Array.isArray(skill.when) && skill.when.includes(intentMode)).slice().sort(byName)
}

/** 命中意图的技能里只要有一个声明 strong，就按复杂任务处理；否则不干预路由。 */
export function skillRouteTier(skills) {
  const list = Array.isArray(skills) ? skills : []
  const strong = list.find(skill => skill.modelTier === 'strong')
  return strong ? { tier: 'strong', skill: strong.name } : null
}

/** 给 load_skill 模式用：把可用技能名和一句话说明列给模型。 */
export function renderSkillCatalog(skills) {
  const list = Array.isArray(skills) ? skills : []
  if (!list.length) return ''
  return [
    '【可用技能】下面每个技能都有一份完整说明，需要时用 load_skill 按名称加载后再照做；与本轮问题无关就不要调用。',
    ...list.map(skill => `- ${skill.name}：${skill.description}`),
  ].join('\n')
}

/**
 * 按名称取技能正文。名字去掉首尾空白后精确匹配已加载的技能名，不碰文件系统：
 * 不存在的名字（包括 ../../ 这类路径穿越写法）一律返回 ok:false。
 */
export function loadSkillByName(name, skills = PROJECT_SKILLS) {
  const list = Array.isArray(skills) ? skills : []
  const key = String(name ?? '').trim()
  const skill = list.find(item => item.name === key)
  if (!skill) {
    const available = list.map(item => item.name).join('、') || '（无）'
    return { ok: false, output: { error: `没有名为「${key}」的技能。可用技能：${available}` } }
  }
  return { ok: true, output: { name: skill.name, instructions: skill.body } }
}

/** load_skill 默认关闭：弱模型多一个工具容易乱调，只有 AGENT_SKILL_TOOL=1 才挂上。 */
export function skillToolEnabled(env = process.env) {
  return String(env?.AGENT_SKILL_TOOL ?? '').trim() === '1'
}

export const LOAD_SKILL_TOOL = {
  type: 'function',
  function: {
    name: 'load_skill',
    description: '按名称加载一个技能的完整说明。只有当用户需求明显匹配下面某个技能时才调用。',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '技能名，必须是技能清单里列出的名字' },
      },
      required: ['name'],
    },
  },
}

// 统一的「必须等用户回答才能继续」判定：宽松初筛 + 一次结构化模型判定。
//
// 设计原则：
// - 不用正则去猜助手的追问句式（旧 plainClarificationQuestion 漏掉了大量真实追问）；
// - 只在初筛命中时多调一次模型，避免每条正常回答都增加延迟；
// - 判定在 answer.start 之前完成，不会先流式吐出文字追问再跳成卡片；
// - 判定失败 / 超时一律保留原文并记日志，绝不让用户看到空白回答。

import { prepareQuestionGroup, questionChoiceType } from './ask-user-question.mjs'
import { isOtherOption } from '../src/app/chat/intent-options.mjs'

export const CLARIFY_INTRO = '<p>好的，我先确认几个细节。</p>'
export const AUTOMATION_QUESTION_INTRO = '<p>好的，我先确认一下任务的执行条件。</p>'

export function stripHtml(text) {
  return String(text ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

// 宽松初筛：宁可多进一次判定，也不要漏掉真正的追问。
const CLARIFICATION_HINT = /(?:[?？]|请告诉|请提供|请确认|请选择|请补充|请填写|请说明|给我一个|能否告知|能否告诉我|麻烦提供|需要您提供|需要你提供|告诉我|说一下)/

export function looksLikeClarification(text, { maxLength = 1600 } = {}) {
  const plain = stripHtml(text)
  if (!plain || plain.length > maxLength) return false
  return CLARIFICATION_HINT.test(plain)
}


// Bounded public discovery intent: geographic scope is explicit,
// not a private itinerary or a list of already selected attractions.
export function delegatedPublicDiscoveryQueries(question) {
  const text=stripHtml(question)
  const category=/(?:旅游景区|景点|博物馆|大学|高等院校|公共图书馆)/u.exec(text)?.[0]
  if(!/(?:整理|查询|搜集|搜索|推荐|列出|汇总|对比)/u.test(text)||!category
    ||/(?:我(?:去过|选好|指定|收藏)|先确认|等我确认|由我选择|让我选择|附件|上述|以下|预订|购买|发送|删除|不要联网|不联网|不搜索|仅凭|不使用网络|不要搜索)/u.test(text))return ''
  const cities=[...new Set(text.match(/北京|上海|广州|深圳|成都|杭州|重庆|西安|南京|武汉|天津|苏州|长沙|厦门|青岛|昆明|大理|丽江|三亚|香港|澳门|东京|大阪|京都|首尔|新加坡|巴黎|伦敦|里斯本|罗马|纽约|悉尼|(?:[\p{Script=Han}]{2,5})市/gu)??[])].filter(city=>!/城市|列名|列头|表头|字段/u.test(city))
  if(!cities.length || /(?:哪个|哪些|什么|某个|另一个|另一座|其他)(?:城市|地方|地区)/u.test(text))return ''
  const topic=/(?:景点|景区)/u.test(category)?'代表性旅游景点 官方旅游介绍':category+' 官方公开介绍'
  return cities.slice(0,4).map(city=>city+' '+topic)
}
// For simple lists, groups are columns, not repeated row labels. Only apply
// when the entire request describes this list: explicit field layouts, dates,
// prices, addresses, rankings or other detailed comparison tasks are untouched.
export function publicDiscoveryListColumns(question) {
  const queries=delegatedPublicDiscoveryQueries(question)
  if(!Array.isArray(queries)||queries.length<2)return []
  const groups=queries.map(q=>q.split(' ')[0])
  let text=stripHtml(question)
  if(!/表格/u.test(text)||/(?:列名|列头|表头|字段|列标题|城市列|景点列|门票|开放时间|具体地址)/u.test(text))return []
  for(const group of groups)text=text.replaceAll(group,'')
  const remaining=text.replace(/(?:请帮我|麻烦|帮我|请|整理|查询|搜集|搜索|推荐|列出|汇总|对比|旅游景区|景点|博物馆|大学|高等院校|公共图书馆|表格|给我|做成|制成|成|一个|一份|代表性|知名|著名|各|每个|每座|[0-9一二三四五六七八九十]+个|的|和|与|以及|及|、|，|。|！|？|,|\s)/gu,'')
  return remaining?[]:groups
}

// A lossless pivot of a straightforward two-column group/name table. Keep
// original item markup and citations verbatim; refuse complex tables or labels
// with extra meaning. Empty cells mean different list lengths, not a match.
// Merge only contiguous plain tables with identical header markup and a
// uniform cell count. A title, explanation, caption, attributes, merged cells,
// or any other intervening content marks a real semantic boundary.
function mergeMatchingListTables(html) {
  const table=/<table><thead><tr>([\s\S]*?)<\/tr><\/thead><tbody>([\s\S]*?)<\/tbody><\/table>/gi
  const matches=[...html.matchAll(table)]
  const simple=(content,tag)=>{
    const cells=[...content.matchAll(new RegExp('<'+tag+'>([\\s\\S]*?)<\\/'+tag+'>','gi'))]
    const rest=content.replace(new RegExp('<'+tag+'>[\\s\\S]*?<\\/'+tag+'>','gi'),'').trim()
    return rest||cells.some(cell=>/<(?:table|tr|td|th)\b/i.test(cell[1]))?0:cells.length
  }
  const valid=m=>{
    const n=simple(m[1],'th')
    const rows=[...m[2].matchAll(/<tr>([\s\S]*?)<\/tr>/gi)]
    return n>0&&rows.length>0&&!m[2].replace(/<tr>[\s\S]*?<\/tr>/gi,'').trim()&&rows.every(row=>simple(row[1],'td')===n)
  }
  let out='',end=0,i=0
  while(i<matches.length){
    const first=matches[i++]
    let last=first,body=first[2]
    if(valid(first)){
      while(i<matches.length){
        const next=matches[i]
        const gap=html.slice(last.index+last[0].length,next.index)
        if(gap.trim()||first[1]!==next[1]||!valid(next))break
        body+=next[2];last=next;i++
      }
    }
    out+=html.slice(end,first.index)+(last===first?first[0]:'<table><thead><tr>'+first[1]+'</tr></thead><tbody>'+body+'</tbody></table>')
    end=last.index+last[0].length
  }
  return out+html.slice(end)
}

export function pivotPublicDiscoveryList(html,groups) {
  if(!Array.isArray(groups)||groups.length<2||/<(?:pre|code)\b/i.test(html))return html
  const clean=value=>stripHtml(value).trim()
  const pivoted=html.replace(/<table>([\s\S]*?)<\/table>/gi,(original,inside)=>{
    const rows=[...inside.matchAll(/<tr>([\s\S]*?)<\/tr>/gi)]
    if(rows.length<2||inside.replace(/<tr>[\s\S]*?<\/tr>|<\/?(?:thead|tbody)>|\s/gi,''))return original
    const cells=row=>[...row.matchAll(/<(th|td)>([\s\S]*?)<\/\1>/gi)]
    const header=cells(rows[0][1])
    if(header.length!==2||!/^(?:城市|地区|地点)$/u.test(clean(header[0][2]))||
       !/^(?:景点|旅游景区|景区|博物馆|大学|高等院校|公共图书馆)(?:名称|名字)?$/u.test(clean(header[1][2])))return original
    if(rows[0][1].replace(/<(th|td)>[\s\S]*?<\/\1>|\s/gi,''))return original
    const map=new Map(groups.map(g=>[g,[]]))
    for(const row of rows.slice(1)){
      const parts=cells(row[1])
      if(parts.length!==2||row[1].replace(/<(th|td)>[\s\S]*?<\/\1>|\s/gi,''))return original
      const group=clean(parts[0][2])
      // Do not discard a citation, link, or note from a group cell.
      if(!map.has(group)||parts[0][2].trim()!==group||!clean(parts[1][2]))return original
      map.get(group).push(parts[1][2])
    }
    if([...map.values()].some(list=>!list.length))return original
    const escape=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    const body=Array.from({length:Math.max(...[...map.values()].map(x=>x.length))},(_,i)=>
      '<tr>'+groups.map(g=>'<td>'+(map.get(g)[i]??'')+'</td>').join('')+'</tr>').join('')
    return '<table><thead><tr>'+groups.map(g=>'<th>'+escape(g)+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table>'
  })
  return mergeMatchingListTables(pivoted)
}

// Remove only a clearly labelled unsourced section in an explicit public
// research result. A customer's quoted words or arbitrary prose are untouched.
export function stripUnsourcedResearchSection(html) {
  if(/<(?:pre|code)\b/i.test(html))return {text:html,removed:false}
  const heading=/<h[1-6](?:\s[^>]*)?>([\s\S]*?)<\/h[1-6]>/gi
  const headings=[...html.matchAll(heading)]
  let text='',start=0,removed=false
  for(let i=0;i<headings.length;i++){
    const h=headings[i],label=stripHtml(h[1])
    if(!/常识性补充|常识补充|非本轮检索所得|非本轮检索结果|未经过本轮检索/u.test(label))continue
    text+=html.slice(start,h.index)
    start=headings[i+1]?.index??html.length
    removed=true
  }
  return {text:removed?text+html.slice(start):html,removed}
}

export function asksForDiscoveryItems(questions) {
  return Array.isArray(questions)&&questions.length>0&&questions.every(q=>
    /(?:景点|景区|博物馆|大学|高等院校|公共图书馆)/u.test(q.title??'')&&/(?:名称|名字|哪些|具体|清单|列表)/u.test(q.title??'')
    &&!/(?:城市|所在|目的地|出发|日期|预算|门票|开放时间)/u.test(q.title??''))
}

export const CLARIFICATION_JUDGE_SYSTEM = [
  '你是「意图确认」判定器。根据用户原话、助手准备发送的回答和本轮已执行的工具记录，判断这份回答是否必须等用户回答才能继续完成任务。',
  '只输出一个 JSON 对象，不要输出解释、代码块或 Markdown：',
  '{"needsInput": true或false, "questions": [{"title": "问题", "type": "single或multiple或text", "options": ["选项"], "allowOther": true或false}]}',
  '',
  '判定标准：',
  '1. needsInput=true：不回答就无法完成任务。例如缺少执行时刻、地点、收件人、目标、输出格式等关键信息；用户请求存在多种理解且无法自行确定；需要用户在几个方案之间做选择。',
  '2. needsInput=false：回答本身已经是完整结果；回答末尾顺带问「还需要别的吗 / 还有什么可以帮您 / 需要我继续吗」；反问句；引用或转述别人话里的问号；解释性文字里的修辞问句；可选但跳过也不影响完成任务的礼貌询问。',
  '   特别地，以下三类一律 needsInput=false：',
  '   - 引号或书名号（「」『』“”《》）里的问句只是被讨论的内容；',
  '   - 「需要我帮您…吗 / 要不要我… / 我可以…吗」属于可选的继续协助提议；',
  '   - 用户只是征求评价、判断或看法（例如「您觉得这个安排合适吗」），助手为给出评价而请用户补充背景或具体内容的，属于正常对话，不是执行任务前必须确认的条件。',
  '3. 关键区分：用户是在「提问题 / 征求评价」（如「怎么排版」「什么是调研」「您觉得这个安排合适吗」），还是在「要求执行具体任务」（创建、查询、生成、发送、安排、预订等）？前者即使助手请用户补充上下文或说明细节才能作答，也属于正常对话，一律 needsInput=false；后者只有缺少执行所必需的条件时才 needsInput=true。',
  '公开调研、推荐、对比时，只要范围明确，主动检索和选代表性对象，不能把用户要查的信息当成用户必须提供的条件。例如城市明确的景点整理，不问具体景点名字；城市本身缺失仍可确认。',
  '4. needsInput=true 时 questions 为 1~4 题，只问完成所必需的信息，用户已经说过的不要重复问。单选/多选题给 1~5 个候选答案（连同「其他」最多 5 个），可同时选多个候选用 multiple，逐项提供 options，不能把候选拼成逗号文本让用户输入；只有确实无法给出合理候选或需要自由描述时才用 type="text" 且 options 为空数组。',
  '5. questions 里每一题都要是可以直接给用户作答的完整问句，不要夹带工具名或内部字段。',
].join('\n')

export function buildClarificationJudgeMessages({ userText, answerHtml, toolLog = [] }) {
  const tools = Array.isArray(toolLog)
    ? toolLog.slice(-6).map(entry => ({ name: entry?.name, ok: Boolean(entry?.ok), output: entry?.output ?? null }))
    : []
  return [
    { role: 'system', content: CLARIFICATION_JUDGE_SYSTEM },
    {
      role: 'user',
      content: JSON.stringify({
        userText: String(userText ?? '').slice(0, 4000),
        answerText: stripHtml(answerHtml).slice(0, 4000),
        toolLog: tools,
      }),
    },
  ]
}

// 模型偶尔会输出「single + 空 options」「把『其他』塞进 options」这类格式瑕疵。
// 只做无损归一化（不够就降级为 text、去掉显式的「其他」由 allowOther 统一表达），
// 再用 prepareQuestionGroup 严格校验；题目数量与标题合法性仍按原规则拒绝。
function normalizeVerdictQuestions(data) {
  const list = Array.isArray(data?.questions) ? data.questions : []
  return {
    ...data,
    questions: list.map(question => {
      const title = typeof question?.title === 'string' ? question.title.trim().slice(0, 200) : ''
      const type = ['single', 'multiple', 'text'].includes(question?.type) ? questionChoiceType(question) : 'text'
      const allowOther = question?.allowOther === true || (Array.isArray(question?.options)&&question.options.some(isOtherOption))
      if (type === 'text') return { title, type, options: [], allowOther: false }
      const options = [...new Set(
        (Array.isArray(question.options) ? question.options : [])
          .map(option => String(option ?? '').trim())
          .filter(option => option && option.length <= 100 && !isOtherOption(option)),
      )].slice(0, allowOther ? 4 : 5)
      if (!options.length) return { title, type: 'text', options: [], allowOther: false }
      return { title, type, options, allowOther }
    }),
  }
}

/** 解析一次模型判定并校验题目结构；不合法时返回 null（由调用方保留原文）。 */
export function parseClarificationVerdict(raw, userText = '') {
  const match = /\{[\s\S]*\}/.exec(String(raw ?? ''))
  if (!match) return null
  const data = JSON.parse(match[0])
  if (typeof data?.needsInput !== 'boolean') return null
  if (!data.needsInput) return { needsInput: false, questions: [] }
  try {
    const questions = prepareQuestionGroup(normalizeVerdictQuestions(data), userText)
    if (!Array.isArray(questions) || !questions.length) return null
    return { needsInput: true, questions }
  } catch {
    return null
  }
}

import { reviewCausality } from './industry-evidence.mjs'
import { difference } from './finance-values.mjs'
import { companyCoverage, explicitFinanceClaims, financePassages } from './company-research-coverage.mjs'
import { assessPointSupport } from './report-build.mjs'

// Keep discovery hints separate from evidence. Only retained, read pages count.
// Reuse host grouping and duplicate passage rejection from the breadth check.
export function bodyCoverage(plan, sources) {
  return companyCoverage(plan, sources.map(s => ({ ...s, snippet: '' })))
}

const numeric = /\d[\d,.]*\s*(?:万亿|亿|万|千)?(?:美元|人民币|元|欧元|港元|[%％])|(?:营收|收入|净利润|利润|毛利|现金流|市场份额|市占率)[^。；\n]{0,40}\d/
const comma = /，|,(?!\d{3}(?:\D|$))/
const citation = /\[(\d+)\]/g
const sameKey = (a,b) => a.period === b.period && a.metric === b.metric && a.unit === b.unit
const escape = s => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')

export function companyFacts(plan, sources) {
  const pages = sources.filter(s => s.body && !s.demo && s.url)
  const claims = pages.flatMap(s => financePassages(s.body, plan.subject)
    .map(c => ({...c, index:s.index})))
  const hints = sources.filter(s => !s.demo && s.url).flatMap(s => financePassages(s.snippet,plan.subject))
  const evidence = [...claims, ...hints]
  const breadth = bodyCoverage(plan, pages)
  function supports(text, ids, corrections) {
    const refs = Array.from(text.matchAll(citation), m=>Number(m[1]))
    const clause = text.replace(citation,'').trim()
    if (!numeric.test(clause)) return true
    const allowed = index => (!ids || ids.includes(index)) && (!refs.length || refs.includes(index))
    const [fact] = explicitFinanceClaims(clause,plan.subject)
    if (fact) {
      // Never select a winner from contradictory values, including an unread warning.
      const matches = claims.filter(c=>sameKey(c,fact) && c.amount===fact.amount)
      const first = claims.find(c=>sameKey(c,fact))
      if (!first || evidence.some(c=>sameKey(c,fact) && c.amount!==first.amount)) return false
      if (!matches.length && corrections) {
        corrections.add(plan.subject+fact.period+fact.metric+'为'+first.amount+fact.unit+'['+first.index+']。')
      }
      return matches.some(c=>allowed(c.index)) && refs.every(id=>matches.some(c=>c.index===id && allowed(id)))
    }
    // Other numeric claims need a matching passage, not a bag of numbers
    // assembled from unrelated subjects, years or metrics.
    if (!clause.toLowerCase().includes(plan.subject.toLowerCase())) return false
    const matching = pages.filter(s=>allowed(s.index) && s.body.split(/[。！？；;\n]/u).some(line=>
      line.trim().startsWith(plan.subject) && line.replace(/\s/g,'').includes(clause.replace(/\s/g,'')) &&
      assessPointSupport(clause,[{title:'',snippet:'',body:line}]).ok))
    return matching.length>0 && refs.every(id=>matching.some(s=>s.index===id))
  }

  function review(text, ids, corrections) {
    return reviewSentences(text, (sentence, chunks) => {
      if (!numeric.test(sentence)) return sentence
      const [first] = explicitFinanceClaims(chunks[0].replace(citation,''),plan.subject)
      if (!first || chunks.length===1) return supports(sentence,ids,corrections) ? sentence : ''
      const kept=[]
      let anchor=first
      let accepted=false
      for (const chunk of chunks) {
        const clean=chunk.replace(citation,'').trim()
        if (!numeric.test(clean)) { kept.push(chunk); continue }
        const inherited=/^(?:营业收入|营收|收入|净利润|利润|毛利|经营现金流)/.test(clean)
        const named=inherited ? plan.subject+anchor.period+chunk.trim() : chunk
        const [fact]=explicitFinanceClaims(named.replace(citation,''),plan.subject)
        if (fact) {
          anchor=fact
          accepted=supports(named,ids,corrections)
          if (accepted) kept.push(inherited && !kept.length ? named : chunk)
          continue
        }
        const conversion=/^(?:折合|即|相当于|换算为)\s*(-?\d+(?:\.\d+)?)\s*((?:万亿|千|万|亿)?(?:美元|欧元|港元|人民币|元))$/.exec(clean)
        if (conversion && accepted && difference(anchor,{amount:conversion[1],unit:conversion[2]})?.order===0) {
          kept.push(chunk)
        } else if (accepted && /^(?:同比|环比)/.test(clean) && supports(sentence,ids)) {
          kept.push(chunk)
        } else if (supports(chunk,ids)) kept.push(chunk)
      }
      return kept.length===chunks.length ? sentence : kept.join('，')
    })
  }
  return {breadth,review}
}

function reviewSentences(text, check) {
  const reviewed=text.replace(/([^。！？；;\n]+)([。！？；;]?)/gu,(_,sentence,end)=>{
    const result=check(sentence,sentence.split(comma))
    return result ? result+end : ''
  })
  return {ok:reviewed===text,text:reviewed}
}

export function checkCompanyAnswer(plan, sources, plain, question) {
  const {breadth,review}=plan ? companyFacts(plan,sources)
    : {breadth:{dimensions:[]},review:reviewNamedFinance(question,sources)}
  const corrections = new Set()
  const causal=reviewCausality(question,sources,plain)
  const result=review(causal.text, undefined, corrections)
  const notes=[]
  if (!causal.ok) notes.push('同期变化不能证明因果，已略去缺少直接正文依据的归因。')
  if (!result.ok) notes.push('部分数字未能与引用的原文对应，已略去未确认的说法。')
  if (corrections.size) notes.push('更正后的数据来自本轮已读取的原文。')
  const missing=breadth.dimensions.filter(d=>d.status!=='supported').map(d=>d.label)
  if (missing.length) notes.push('以下维度缺少可交叉对照的不同来源正文：'+missing.join('、')+'。')
  return {complete:!notes.length, note:notes.join(''), corrections:[...corrections],
    replacement:result.ok && causal.ok ? null : [...result.text.split('\n'), ...corrections].filter(Boolean).map(s=>'<p>'+escape(s)+'</p>').join('')}
}

// Outside the four-dimension route check only unambiguous, named monetary
// statements. This never decides what to search or changes tool permissions.
export function reviewNamedFinance(question, sources) {
  const checks = new Map()
  return (text, ids) => {
    if (/^\s*(?:请|帮我)?(?:改写|翻译|润色|换算)/.test(question)) return {ok:true,text}
    return reviewSentences(text,(sentence,chunks)=>{
      // A second explicitly named company starts its own evidence group.
      // Keep growth and converted units attached to their preceding claim.
      const groups=[]
      for (const chunk of chunks) {
        const named=/^\s*([\p{L}][\p{L}\d.-]{1,29}?)(?:的)?\s*20\d{2}年.*(?:营收|收入|利润|毛利|现金流)/u.exec(chunk)
        if (named || !groups.length) groups.push({subject:named?.[1],chunks:[]})
        groups.at(-1).chunks.push(chunk)
      }
      let changed=false
      const kept=[]
      for (const group of groups) {
        const {subject}=group
        const part=group.chunks.join('，')
        if (!subject || !numeric.test(part)) { kept.push(part); continue }
        if (!question.includes(subject)) { changed=true; continue }
        if (!checks.has(subject)) checks.set(subject,companyFacts({subject,dimensions:[]}, sources))
        const result=checks.get(subject).review(part,ids)
        if (!result.ok) changed=true
        if (result.text) kept.push(result.text)
      }
      return changed ? kept.join('，') : sentence
    })
  }
}

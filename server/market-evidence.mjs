import {annualGoals,annualRows,annualRun} from './annual-evidence.mjs'
import {hostOf} from './company-research-coverage.mjs'
import {difference} from './finance-values.mjs'

// Two endpoints only. "A 比 B" asks for A minus B; "从 B 到 A" specifies
// the direction explicitly. Never discard additional deliverables.
function periodComparison(text) {
  if (/翻译|改写|润色|写作|预测|离线|禁止|联网|附件|材料|仅|根据|搜索|不要|不用|不必|发送|创建|删除|分析|推测|文档|上网|只看/.test(text)) return null
  const raw=text.trim().replace(/[，,]?\s*(?:并)?(?:生成|输出|整理|写|出)(?:一份)?\s*(?:Word|PDF|Markdown|DOCX|MD)?\s*(?:调研)?报告[。！？?]*$/i,'').replace(/[。！？?]*$/,'')
  const core=raw.replace(/^(?:请|帮我)?(?:比较|对比|核实|调研|查证)(?:一下)?/,'')
  const question=core.replace(/(?:变了多少|有何变化|如何变化|变化了多少|差多少|相差多少|的变化|的差额)$/,'')
  if (core===raw && question===core) return null
  const pair=/^(20\d{2}年)(相比|比|和|与|至|到)(20\d{2}年)$/
  const indicators=/^(市场规模|市场份额|市占率)(?:[和与、及](市场规模|市场份额|市占率))?$/
  const parts=/^([\p{Script=Han}]{2,18}?)(?:的)?(?:从)?(20\d{2}年(?:相比|比|和|与|至|到)20\d{2}年)(?:的)?(.+)$/u.exec(question)
  const reverse=!parts && /^([\p{Script=Han}]{2,18}?)(?:的)?(市场规模.*|市场份额.*|市占率.*)从(20\d{2}年(?:到|至)20\d{2}年)$/u.exec(question)
  if (!parts && !reverse) return null
  const subject=(parts||reverse)[1]
  if (/和|与|比较|对比|请|帮我|之前|上述|这家|该公司|分别|估算|解释|总结|查询|如何|为什么|不要|生成|交叉验证|不许/.test(subject)) return null
  const [,a,link,b]=pair.exec(parts?parts[2]:reverse[3])
  const match=indicators.exec(parts?parts[3]:reverse[2])
  if (!match || a===b) return null
  const metrics=match.slice(1).filter(Boolean).map(m=>m==='市占率'?'市场份额':m)
  if (metrics[0]===metrics[1]) return null
  const periods=link.endsWith('比')?[b,a]:/[和与]/.test(link)?[a,b].sort():[a,b]
  const period=periods.join('至')
  const cells=periods.flatMap(year=>metrics.map(metric=>({period:year,metric})))
  const goals=[...cells.map(c=>c.period+c.metric),...metrics.map(m=>period+m+'变化')]
  return {subject,period,periods,metrics,cells,tasks:goals.map((g,i)=>({id:i+1,goal:subject+g,status:'pending'}))}
}

// Explicit period, exact subject and only these requested indicators.
// Leave forecasts, interpretation and open-ended research on the normal route.
export function marketGoals(text) {
  if (typeof text!=='string' || text.length>130) return null
  if (/20\d{2}年.*20\d{2}年/.test(text)) return annualGoals(text) ?? periodComparison(text)
  if (/不要|禁止|不必|不许|不用|仅|只看|联网|搜索|文档|材料|附件|结合|根据|离线|预测|预计|推测|比较|对比|分别|分析|上网|创建|发送|删除/.test(text)) return null
  const match=/^(?:请|帮我)?(调研|研究|查证|核实|交叉验证)\s*(?:(20\d{2}年))?([\p{Script=Han}]{2,20}|[A-Za-z][A-Za-z0-9.-]{1,24})(?:的)?(20\d{2}年)?(?:的)?(市场规模|市场份额)(?:[和与、及](市场规模|市场份额))?(?:[，,]?\s*(?:并)?(?:生成|输出|整理|写|出)(?:一份)?\s*(?:Word|PDF|Markdown|DOCX|MD)?\s*(?:调研)?报告)?[。！？?]*$/iu.exec(text.trim())
  if (!match || Boolean(match[2])===Boolean(match[4]) || match[5]===match[6]) return null
  const subject=match[3].replace(/的$/,'')
  if (subject.length<2 || /和|与|分别|上述|这家|他们|之前|该公司/.test(subject)) return null
  const period=match[2]||match[4], metrics=[match[5],match[6]].filter(Boolean)
  return {subject,period,metrics,cross:match[1]==='交叉验证',
    tasks:metrics.map((metric,i)=>({id:i+1,goal:subject+period+metric,status:'pending'}))}
}

export function marketTurn(input) {
  if (input.intentMode!=='research' || input.scheduled || input.automationSeed || input.automationRun || input.continuation ||
      input.materials!==undefined || input.workbenchRound || input.workbenchNeedsClarify || input.reportNeedsFormatChoice) return null
  return marketGoals(input.lastUserContent)
}

function claims(plan,metric,page,text) {
  const matches=[]
  for (const line of String(text??'').split(/[。！？；;\n]/)) {
    const clause=line.trim().normalize('NFKC').replace(/\s/g,'')
    const before=plan.periods && /^按([\p{Script=Han}]{2,16})口径,([^()]+)$/u.exec(clause)
    const after=plan.periods && /^([^()]+)\(([\p{Script=Han}]{2,16})口径\)$/u.exec(clause)
    let fact=before?.[2] ?? after?.[1] ?? clause
    const scope=before?.[1] ?? after?.[2] ?? ''
    if (/不明|未知|不同|不详|预测|估计|预计|暂定|各自|未披露|其他/.test(scope)) continue
    if (plan.periods && fact.startsWith(plan.subject)) {
      const pair=/^(20\d{2}年)[和与、](20\d{2}年)的?(市场份额|市占率|市场规模)分别(?:为|达到|是)([^和与、]+)[和与、]([^和与、]+)$/.exec(fact.slice(plan.subject.length))
      if (pair && pair[1]!==pair[2] && plan.periods.includes(pair[1]) && plan.periods.includes(pair[2])) {
        const value=plan.period===pair[1]?pair[4]:pair[5]
        fact=plan.subject+plan.period+pair[3]+'为'+value
      }
    }
    const prefix=[plan.subject+plan.period,plan.period+plan.subject].find(p=>fact.startsWith(p))
    if (!prefix) continue
    const rest=fact.slice(prefix.length)
    const m=metric==='市场规模'
      ? /^的?市场规模(?:为|达|达到|是|:)?(\d+(?:\.\d+)?)((?:万亿|亿|万|千)?(?:美元|欧元|港元|人民币|元))$/.exec(rest)
      : /^的?(?:市场份额|市占率)(?:为|达|达到|是|:)?(\d+(?:\.\d+)?)(%)$/.exec(rest)
    if (!m || m[1].length>40 || (m[2]==='%' && Number(m[1])>100)) continue
    matches.push({amount:m[1],unit:m[2],host:hostOf(page.url),index:page.index,clause,scope})
  }
  if (plan.periods) for (const r of annualRows(text,plan.subject,metric)) {
    if (r.period!==plan.period) continue
    if (metric==='市场份额' ? r.unit!=='%' || Number(r.amount)>100 : !/^(?:万亿|亿|万|千)?(?:美元|欧元|港元|人民币|元)$/.test(r.unit)) continue
    matches.push({...r,index:page.index,host:hostOf(page.url),clause:plan.subject+metric+r.period+r.amount+r.unit+r.scope})
  }
  return matches
}
const disagree=(a,b)=>Boolean(a.scope && b.scope && a.scope!==b.scope) || difference(a,b)?.order!==0

export function marketRun(plan) {
  if (plan.annual) return annualRun(plan)
  const cells=plan.cells ?? plan.metrics.map(metric=>({metric,period:plan.period}))
  function project(sources) {
    const pages=sources.filter(s=>!s.demo && hostOf(s.url))
    const tasks=plan.tasks.map(t=>({...t,status:'missing'}))
    const limitations=[],points=[],missing=[]
    const facts=[]
    const rows=cells.map(cell=>pages.flatMap(s=>claims({...plan,...cell},cell.metric,s,s.body)))
    for (const [i,cell] of cells.entries()) {
      const {metric,period}=cell
      const target={...plan,period}
      // Choose a basis only if exactly one is present in both periods.
      // Retain unlabeled contradictions and all same-basis disagreements.
      let found=rows[i]
      if (plan.periods) {
        const peer=rows[(i+plan.metrics.length)%cells.length]
        const common=new Set(found.filter(c=>c.scope && peer.some(p=>p.scope===c.scope)).map(c=>c.scope))
        if (common.size===1) found=found.filter(c=>!c.scope || common.has(c.scope))
      }
      const first=found.find(c=>c.scope) ?? found[0]
      const other=first && found.find(c=>c.scope===first.scope && c.host!==first.host && c.clause!==first.clause)
      const conflict=first && found.find(c=>disagree(first,c))
      const pending=first && pages.some(s=>!s.body && claims(target,metric,s,s.snippet).some(c=>disagree(first,c)))
      if (!first || conflict || pending || (plan.cross && !other)) {
        const peer=plan.periods ? rows[(i+plan.metrics.length)%cells.length] : []
        const scopes=new Set(peer.map(c=>c.scope).filter(Boolean))
        missing.push({...cell,basis:scopes.size===1?[...scopes][0]:''})
        const reason=!first?'未从已读取的正文中取得对应数据'
          :conflict?'来源['+first.index+']与['+conflict.index+']口径或数值冲突'
          :pending?'有不同数值的摘要，尚未读到对应正文':'缺少不同站点且表述不同的正文，无法交叉对照'
        limitations.push(tasks[i].goal+'未能确认，'+reason+'。')
        continue
      }
      tasks[i].status='done'
      facts[i]=first
      const label=first.scope?'（'+first.scope+'口径）':''
      points.push({text:tasks[i].goal+'为'+first.amount+first.unit+label,sources:other?[first.index,other.index]:[first.index]})
    }
    if (plan.periods) for (const [i,metric] of plan.metrics.entries()) {
      const task=tasks[cells.length+i]
      const a=facts[i], b=facts[i+plan.metrics.length]
      const delta=a && b && a.scope && a.scope===b.scope && difference(b,a)
      if (!delta) {
        const reason=!a || !b?'两期数据未齐或存在冲突':!a.scope || !b.scope?'缺少明确的统计口径':a.scope!==b.scope?'统计口径不一致':'币种不一致'
        limitations.push(task.goal+'无法比较，'+reason+'。')
        if (a && b) {
          if (!a.scope) missing.push({...cells[i],basis:b.scope})
          if (!b.scope || a.scope) missing.push({...cells[i+plan.metrics.length],basis:a.scope})
        }
        continue
      }
      task.status='done'
      const unit=metric==='市场份额'?'个百分点':delta.unit
      const change=delta.order===0?'持平':(delta.order>0?'增加':'下降')+delta.amount+unit
      points.push({text:plan.subject+plan.period+metric+change+'（'+a.scope+'口径）',sources:[...new Set([a.index,b.index])]})
    }
    const complete=tasks.every(t=>t.status==='done')
    const report={title:plan.subject+plan.period+plan.metrics.join('、'),complete,limitations,uncertain:[],
      summary:complete?'按已读取的正文整理，来源编号不代表独立性或官方身份。':'部分数据未能确认，详见资料限制。',
      sections:points.length?[{heading:'指标与来源',points}]:[]}
    const text=[...points.map(p=>p.text+p.sources.map(id=>'['+id+']').join('')+'。'),...limitations].join('\n')
    return {report,text,complete,completed:points.length,tasks,missing}
  }
  function candidate(sources,attempted) {
    const {missing}=project(sources)
    if (!missing.length) return
    const score=s=>{
      const hint=s.title+' '+s.snippet
      return Number(hint.includes(plan.subject))*2+Number(missing.some(c=>hint.includes(c.period)))+
        Number(/原始数据|统计公报|年度报告|官方公告/.test(s.title))*4+
        missing.filter(c=>hint.includes(c.metric)).length
    }
    return sources.filter(s=>!s.demo && !s.body && s.url && !attempted.has(s.url) && score(s)>0)
      .sort((a,b)=>score(b)-score(a))[0]
  }
  function next(sources,seen,normalize) {
    const {missing}=project(sources)
    if (!missing.length) return ''
    const periods=[...new Set(missing.map(c=>c.period))]
    const metrics=[...new Set(missing.map(c=>c.metric))]
    const terms=[plan.subject,...periods,...metrics]
    if (plan.periods) {
      const basis=missing[0].basis
      terms.push(basis && missing.every(c=>c.basis===basis)?basis+'口径':'统计口径')
    }
    return ['原始数据','统计公报'].map(suffix=>[...terms,suffix].join(' ')).find(q=>!seen.has(normalize(q)))
  }
  return {candidate,project,next}
}

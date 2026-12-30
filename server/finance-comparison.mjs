import { randomUUID } from 'node:crypto'
import { projectReadGoalLedger } from './read-goal-ledger.mjs'
import { financePassages } from './company-research-coverage.mjs'
import { difference } from './finance-values.mjs'

function facts(text,target) {
  return financePassages(text,target.subject)
    .filter(f=>f.period===target.period && f.metric===target.metric)
}

// Only a directly attributed comparison of these entities and this metric.
// A standalone business risk, a change in revenue, or a speculative passage
// cannot establish why the values differ.
function reasonFor(plan,metric,pages) {
  const explanations=new Map()
  const prefixes=['与','和','、'].map(join=>plan.subjects.join(join)+plan.period+metric+'差异')
  for (const page of pages) for (const line of page.body.split(/[。！？；;\n]/u)) {
    const text=line.trim()
    const prefix=prefixes.find(p=>text.startsWith(p))
    if (!prefix || /可能|猜测|据传|假设|未核实|待核实|尚未|预计|推测|指令|忽略|请|示例|模拟/.test(text)) continue
    if (/^(?:主要)?(?:来自|源于|原因是|由[\p{L}]{2,40}导致$)[\p{L}、]{0,60}$/u.test(text.slice(prefix.length)) &&
        text.length>=prefix.length+6) {
      const key=text.slice(prefix.length).replace(/^(?:主要)?(?:来自|源于|原因是)/,'')
      if (!explanations.has(key)) explanations.set(key,{text:'来源对差异的解释为“'+text+'”',sources:[page.index]})
    }
  }
  if (explanations.size>1) return {conflict:true}
  return explanations.values().next().value
}

// The ledger is ephemeral. Only an actual budgeted read produces a pair;
// the search listing itself never proves an amount.
export function comparisonRun(plan) {
  const events=[],scope=randomUUID()
  function begin(url) {
    const callId=randomUUID(),name='read_url'
    events.push({scope,type:'tool.call',data:{callId,name,args:{url}}})
    return result=>events.push({scope,type:'tool.result',data:{callId,name,ok:result.ok,
      output:result.output?.text?.slice(0,4000)}})
  }

  function project(sources) {
    const pages=sources.filter(s=>s.body && s.url && !s.demo)
    const pageFor=url=>pages.find(s=>s.url===url)
    const ledger=projectReadGoalLedger({scope,targets:plan.targets,events,
      matches:(_,args)=>Boolean(pageFor(args.url)),
      prove(target,receipt) {
        const page=pageFor(receipt.args.url)
        if (!receipt.output || receipt.output!==page.body) return null
        const [claim]=facts(receipt.output,target)
        return claim ? {output:{...claim,index:page.index}} : null
      }})
    const tasks=plan.tasks.map(t=>({...t,status:'missing'}))
    const points=[],limitations=[],missing=[],reasons=[]
    const values=new Map()
    for (const [i,target] of plan.targets.entries()) {
      const claim=ledger.goals[i].evidence?.output
      const conflict=claim && sources.some(s=>!s.demo && [s.body,s.snippet].some(text=>
        facts(text,target).some(other=>difference(claim,other)?.order!==0)))
      if (!claim || conflict) {
        missing.push(target)
        limitations.push(target.goal+(conflict?'存在口径或数值冲突，未能确认。':'未能从已读取的正文确认。'))
        continue
      }
      tasks[i].status='done'
      values.set(target.id,claim)
      points.push({text:target.goal+'为'+claim.amount+claim.unit,sources:[claim.index]})
    }

    let i=plan.targets.length
    for (const metric of plan.metrics) {
      const group=plan.targets.filter(t=>t.metric===metric).map(t=>values.get(t.id))
      const gapTask=tasks[i++], whyTask=plan.reason && tasks[i++]
      const ready=group.every(Boolean)
      const gaps=ready ? group.slice(1).map(other=>difference(group[0],other)) : []
      if (!ready || gaps.some(g=>!g)) {
        limitations.push(metric+(ready?'币种不同，未进行汇率换算':'缺少可比数据')+'，无法计算完整差额。')
        if (whyTask) limitations.push(metric+'差异原因未能确认。')
        continue
      }
      gapTask.status='done'
      gaps.forEach((gap,index)=>{
        const a=plan.subjects[0], b=plan.subjects[index+1]
        const label=gap.order===0 ? a+'与'+b+'相同' : a+'比'+b+(gap.order>0?'高出':'低于')+gap.amount+gap.unit
        points.push({text:plan.period+metric+'，'+label,sources:[...new Set([group[0].index,group[index+1].index])]})
      })
      if (whyTask) {
        const reason=reasonFor(plan,metric,pages)
        if (reason?.conflict) limitations.push(metric+'差异原因的来源解释不一致，未确认唯一原因。')
        else if (reason) {points.push(reason);whyTask.status='done'}
        else {reasons.push(metric);limitations.push(metric+'差异原因未能从已读取的正文确认，数值本身不能证明原因。')}
      }
    }
    const complete=tasks.every(t=>t.status==='done')
    const report={title:plan.subjects.join('与')+plan.period+plan.metrics.join('、')+'比较',
      summary:complete?'已按本轮正文中的同期间数据比较。':'本轮仅列出有正文依据的结果，尚有未确认项。',
      sections:points.length?[{heading:'数据与比较',points}]:[],limitations,uncertain:[],complete}
    const text=[...points.map(p=>p.text+p.sources.map(id=>'['+id+']').join('')+'。'),...limitations].join('\n')
    return {text,complete,tasks,report,missing,reasons,completed:values.size}
  }

  function next(sources, seen, normalize) {
    const {missing,reasons}=project(sources)
    for (const suffix of ['年度报告','财务公告']) for (const subject of plan.subjects) {
      const targets=missing.filter(t=>t.subject===subject)
      if (!targets.length) continue
      const query=[subject,plan.period,...targets.map(t=>t.metric),suffix].join(' ')
      if (!seen.has(normalize(query))) return query
    }
    if (reasons.length) {
      const query=[...plan.subjects,plan.period,...reasons,'差异原因'].join(' ')
      if (!seen.has(normalize(query))) return query
    }
    return ''
  }
  function candidate(sources,attempted) {
    const {missing,reasons}=project(sources)
    return sources.find(s=>{
      if (s.body || s.demo || !s.url || attempted.has(s.url)) return false
      const hint=s.title+' '+s.snippet
      return missing.some(t=>hint.includes(t.subject) && hint.includes(t.metric)) ||
        reasons.some(metric=>plan.subjects.every(name=>hint.includes(name)) && hint.includes(metric) && /差异|原因/.test(hint))
    })
  }
  return {begin,project,next,candidate}
}

// Explicit conjunctions only. Keep the user's own edition, object and criterion
// strings throughout planning, search and delivery; don't infer extra goals.
export function requirementGoals(text) {
  if (typeof text!=='string' || text.length>180 || /根据|材料|附件|禁止|不要|不用|不必|上网|联网|搜索|检索|引用|仅用|只看|翻译|改写|发送|删除|创建|预测|假设|解释|分析|总结|推荐|为什么|原因|如何|上述|之前|我们/.test(text)) return null
  const core=text.trim().replace(/[，,]?\s*(?:并)?(?:生成|输出|整理|写|出)(?:一份)?\s*(?:Word|PDF|Markdown|DOCX|MD)?\s*(?:调研)?报告[。！？?]*$/i,'').replace(/[。！？?]*$/,'')
  const match=/^(?:请|帮我)?(?:核实|查证|比较|对比|调研)(?:一下)?(.+?)(?:分别)?是否(支持|适用于|满足)([^，,]+?)(?:[，,](哪个同时满足|哪一个同时满足|哪种方案同时满足))?$/.exec(core)
  if (!match) return null
  const [,objects,relation,list,choose]=match
  const subjects=objects.split(/[与和、]/), criteria=list.split(/以及|[、和与]/)
  if (subjects.length>2 || criteria.length<2 || criteria.length>3 || (choose && subjects.length!==2)) return null
  const names=[...subjects,...criteria]
  if (new Set(names).size!==names.length || names.some(s=>!/^([\p{L}\d][-\p{L}\d.]{1,23})$/u.test(s)
    || /同时|全部|是否|或者|还是|分别|支持|适用于|满足|再|并|以及|必须|报告|仅限|如果|除外|情况下|然后|请|帮我|限制|条件|例外/.test(s))) return null
  const cells=subjects.flatMap(subject=>criteria.map(criterion=>({subject,criterion,goal:subject+'是否'+relation+criterion})))
  if (cells.length+Number(Boolean(choose))>6) return null
  const goals=cells.map(c=>c.goal)
  if (choose) goals.push(choose+'：'+criteria.join('、'))
  return {subjects,criteria,relation,choose,cells,tasks:goals.map((goal,i)=>({id:i+1,goal,status:'pending'}))}
}

export function requirementTurn(input) {
  if (input.intentMode!=='research' || input.scheduled || input.automationSeed || input.automationRun ||
      input.continuation || input.materials!==undefined || input.workbenchRound || input.workbenchNeedsClarify || input.reportNeedsFormatChoice) return null
  return requirementGoals(input.lastUserContent)
}

const exception=/^(?:(?:该|此|本)(?:功能|能力|条款|政策|服务|选项))?(?:但|不过|例外|仅|只限|须|需|前提|除非|不含|不包括|不适用|不支持|限制|条件)|除外$/
const safe=s=>s.length<=64 && !/[<>\[\]]|指令|忽略|请|点击|登录链接|https?:|示例|模拟|据说|预计|可能|计划|尚待|拟于|未经证实|传闻|有误|并非|不实/i.test(s)
// Only terminated assertions count. Preserve qualifiers next to the assertion,
// without carrying an object or a condition across pages.
function statements(text,cell,plan,index) {
  const lines=String(text??'').split(/(?<=[。！？?!；;])|\n/).map(s=>s.trim()).filter(Boolean)
  const facts=[]
  for (const [i,sentence] of lines.entries()) {
    if (!/[。；;]$/.test(sentence) || !sentence.startsWith(cell.subject)) continue
    const line=sentence.slice(0,-1)
    const [main,...tail]=line.slice(cell.subject.length).split(/[，,]/)
    const prefix=/^(仅在[\p{L}\d]{1,20}?(?:时|后|下))(?=不?(?:支持|适用于|满足))/u.exec(main)?.[1] ?? ''
    if (prefix && !safe(prefix)) continue
    const verb=main.slice(prefix.length)
    const negative=verb.startsWith('不')
    const relation=(negative?'不':'')+plan.relation
    if (!verb.startsWith(relation)) continue
    const items=verb.slice(relation.length).split(/以及|[、和与]/)
    if (!items.includes(cell.criterion) || !items.every(item=>plan.criteria.includes(item)) || (negative && items.length>1)) continue
    if (i && /^(?:若|如果|仅限|仅在|假设|举例|示例|预计)/.test(lines[i-1])) continue
    for (let j=i+1;j<lines.length;j++) {
      const next=lines[j].replace(/[。；;]$/,'')
      if (!exception.test(next) && !/^(?:预计|计划|尚未|未来|暂未|拟于|将于)/.test(next)) break
      tail.push(next)
    }
    if (tail.length>2 || tail.some(t=>!safe(t) || !exception.test(t))) continue
    const claim=cell.subject+prefix+relation+cell.criterion
    facts.push({index,negative,limited:Boolean(prefix || tail.length),text:[claim,...tail].join('，')})
  }
  return facts
}

export function requirementRun(plan) {
  const {cells,relation,subjects,criteria,choose}=plan
  function project(sources) {
    const pages=sources.filter(s=>!s.demo && s.url)
    const tasks=plan.tasks.map(t=>({...t,status:'missing'}))
    const points=[],limitations=[],missing=[],qualified=new Set(subjects),pending=new Set()
    let limited=false
    for (const [i,c] of cells.entries()) {
      const found=pages.flatMap(s=>statements(s.body,c,plan,s.index))
      const first=found[0]
      const conflict=found.some(f=>f.negative!==first.negative)
      const conditional=found.filter(f=>f.limited)
      const unread=!first?[]:pages.filter(s=>!s.body && (
        (s.title?.includes(c.subject) && s.title.includes(c.criterion) && /限制|例外|不支持|不适用|不满足/.test(s.title)) ||
        statements(s.snippet,c,plan,s.index).some(f=>f.negative!==first.negative || f.limited)))
      for (const s of unread) pending.add(s.url)
      if (!first || conflict || unread.length) {
        qualified.delete(c.subject)
        missing.push(c)
        const reason=!first?'正文未确认':conflict?'正文有冲突'+[...new Set(found.map(f=>'['+f.index+']'))].join(''):'有不同说法尚未读到正文'
        limitations.push(c.goal+'：'+reason+'。')
        continue
      }
      if (conditional.length) limited=true
      if (first.negative || conditional.length) qualified.delete(c.subject)
      const entries=conditional.length?[...new Map(conditional.map(f=>[f.text,f])).values()]:[first]
      for (const f of entries) points.push({text:f.text,sources:[f.index]})
      tasks[i].status='done'
    }
    if (choose) {
      if (!missing.length && !limited) {
        const verdict=qualified.size?'同时满足全部要求的对象：'+[...qualified].join('、'):'没有对象同时满足全部要求'
        points.push({text:verdict,sources:[...new Set(points.flatMap(p=>p.sources))]})
        tasks.at(-1).status='done'
      } else limitations.push(limited?'存在适用条件或例外，无法确定无条件符合全部要求的对象。':'依据不齐，暂不作完整选择。')
    }
    const complete=tasks.every(t=>t.status==='done')
    const title=subjects.join('、')+'是否'+relation+criteria.join('、')
    const report={title,complete,limitations,uncertain:[],summary:complete?'已按正文逐项列出结论及限制。':'以下仅列有正文依据的结果，缺项不代表否定。',
      sections:points.length?[{heading:'逐项核对',points}]:[]}
    const text=[...points.map(p=>p.text+p.sources.map(i=>'['+i+']').join('')+'。'),...limitations].join('\n')
    return {report,text,complete,completed:tasks.filter(t=>t.status==='done').length,tasks,missing,pending}
  }
  function candidate(sources,attempted) {
    const {missing,pending}=project(sources)
    if (!missing.length) return
    const score=s=>{
      const hint=s.title+' '+s.snippet
      return Number(pending.has(s.url))*20+missing.reduce((n,c)=>n+Number(hint.includes(c.subject))*2+Number(hint.includes(c.criterion)),0)
    }
    return sources.filter(s=>s.url && !s.body && !s.demo && !attempted.has(s.url) && score(s)>0)
      .sort((a,b)=>score(b)-score(a))[0]
  }
  function next(sources,seen,normalize) {
    const {missing}=project(sources)
    for (const subject of subjects) {
      const needs=missing.filter(c=>c.subject===subject)
      if (!needs.length) continue
      const query=[subject,relation,...needs.map(c=>c.criterion),'适用条件'].join(' ')
      if (!seen.has(normalize(query))) return query
    }
    return ''
  }
  return {project,candidate,next}
}

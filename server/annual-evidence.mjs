// Open subject and measure names, bounded to a single numerical series.
// Leave forecasts, explanations and composite requests to normal synthesis.
export function annualGoals(text) {
  if (/翻译|改写|润色|写作|预测|估算|离线|禁止|联网|附件|材料|仅|根据|搜索|不要|不用|不必|发送|创建|删除|分析|推测|文档|上网|只看|交叉验证|结合|并且|以及|分别|比较|对比|和|与|我们|上述|我的|你的|不许|之前/.test(text)) return null
  const core=text.trim().replace(/[，,]?\s*(?:并)?(?:生成|输出|整理|写|出)(?:一份)?\s*(?:Word|PDF|Markdown|DOCX|MD)?\s*(?:调研)?报告[。！？?]*$/i,'').replace(/[。！？?]*$/,'')
  const m=/^(?:请|帮我)?(?:调研|研究|核实|查证)?([\p{Script=Han}]{2,18})的([\p{Script=Han}]{1,12}(?:量|数|率|额|规模|时长|面积|里程|收入|支出|成本|价格))从(20\d{2})年(?:至|到)(20\d{2})年(?:呈什么趋势|的变化趋势|的趋势|有何变化|如何变化|趋势如何|走势如何)$/u.exec(core)
  if (!m || m[1].includes('的') || m[2].includes('的')) return null
  const [,subject,metric,start,end]=m
  const count=Number(end)-Number(start)+1
  if (count<3 || count>5) return null
  const periods=Array.from({length:count},(_,i)=>String(Number(start)+i)+'年')
  const title=subject+metric+periods[0]+'至'+periods.at(-1)+'趋势'
  const tasks=[...periods.map(p=>subject+p+metric),title].map((goal,i)=>({id:i+1,goal,status:'pending'}))
  return {annual:true,subject,metric,periods,tasks,title}
}

// Accept a whole unit, never arbitrary trailing prose as part of a value.
const unitPattern=/^(?:%|(?:千|万|亿|万亿)?(?:元|美元|欧元|港元|人民币|人次|人|次|台|辆|件|个|户|套|家|册|份|吨|千克|公斤|公里|千米|米|平方米|公顷|立方米|千瓦时|度|天|小时|分钟|秒|毫秒)|kg|km|m|ms|kWh|GB|TB)$/
const vague=/不明|未知|不同|不详|预测|预计|暂定|各自|未披露|估算|待定|同上/

// A heading and its rows must be contiguous in ONE body. Never carry subject,
// basis or units from a search extract, another page or an intervening sentence.
export function annualRows(body,subject,metric) {
  const rows=[]
  const title=subject+'的'+metric
  let headed=false,scope=''
  for (const sentence of String(body??'').normalize('NFKC').split(/[。；;！？\n]/)) {
    let line=sentence.trim().replace(/\s+/g,'')
    if (!line) continue
    if (line===title || line===title+':') {
      headed=true
      scope=''
      continue
    }
    const label=headed && /^统计口径:([\p{Script=Han}]{2,16})$/u.exec(line)
    if (label && !scope && !vague.test(label[1])) {
      scope=label[1]
      continue
    }
    const direct=/^按([\p{Script=Han}]{2,16})口径,(.+)$/u.exec(line)
    if (direct) {
      headed=false
      scope=''
      if (!direct[2].startsWith(title) || vague.test(direct[1])) continue
      line=direct[2].slice(title.length)
    }
    const basis=direct?.[1] || scope
    const row=basis && /^(20\d{2}年)(?:为|达到|是|:)(\d{1,20}(?:\.\d{1,10})?)(%|[a-zA-Z]{1,6}|[\p{Script=Han}]{1,6})$/u.exec(line)
    if (!row || !unitPattern.test(row[3])) {
      headed=false
      scope=''
      continue
    }
    rows.push({period:row[1],amount:row[2],unit:row[3],scope:basis})
  }
  return rows
}

// Fixed scale matches the parser's fractional precision, including large counts.
function scaled({amount}) {
  const [whole,part='']=amount.split('.')
  return BigInt(whole+part.padEnd(10,'0'))
}

function direction(rows) {
  const values=rows.map(scaled)
  const steps=values.slice(1).map((v,i)=>v===values[i]?'持平':v>values[i]?'上升':'下降')
  const turns=steps.filter((s,i)=>s!==steps[i-1])
  if (turns.length===1) return turns[0]==='持平'?'各年持平':'逐年'+turns[0]
  return '先'+turns.join('后')
}

export function annualRun(plan) {
  const {subject,metric,periods,tasks,title}=plan
  function project(sources) {
    const rows=sources.filter(s=>!s.demo && s.body && s.url)
      .flatMap(s=>annualRows(s.body,subject,metric).map(r=>({...r,index:s.index})))
    const hints=sources.filter(s=>!s.demo && !s.body && s.url)
      .flatMap(s=>annualRows(s.snippet,subject,metric))
    const points=[],limitations=[],missing=[],confirmed=[]
    const progress=tasks.map(t=>({...t,status:'missing'}))
    for (const [i,period] of periods.entries()) {
      const hits=rows.filter(r=>r.period===period)
      const first=hits[0]
      const disagrees=r=>r.scope!==first.scope || r.unit!==first.unit || scaled(first)!==scaled(r)
      const pending=first && hints.some(r=>r.period===period && disagrees(r))
      if (!first || hits.some(disagrees) || pending) {
        missing.push(period)
        const reason=!first?'缺少可核对的正文':hits.some(disagrees)?'正文数值、单位或口径存在冲突':'有不一致的摘要，尚未核对正文'
        limitations.push(period+reason+'。')
        continue
      }
      confirmed.push(first)
      points.push({text:tasks[i].goal+'为'+first.amount+first.unit+'（'+first.scope+'口径）',sources:[first.index]})
      progress[i].status='done'
    }
    const scopes=new Set(confirmed.map(r=>r.scope))
    const units=new Set(confirmed.map(r=>r.unit))
    const complete=!missing.length && scopes.size===1 && units.size===1
    if (complete) {
      points.push({text:title+'：'+direction(confirmed),sources:[...new Set(confirmed.map(r=>r.index))]})
      progress.at(-1).status='done'
    } else limitations.push(missing.length?'年度资料不齐，无法判断完整趋势。':'统计口径或单位不一致，无法判断完整趋势。')
    const report={title,complete,limitations,uncertain:[],summary:complete?'按同口径年度数据逐年比较。':'仅列出有正文依据的年度数据。',
      sections:points.length?[{heading:'年度数据与趋势',points}]:[]}
    const text=[...points.map(p=>p.text+p.sources.map(i=>'['+i+']').join('')+'。'),...limitations].join('\n')
    return {report,text,complete,completed:points.length,tasks:progress,missing,basis:scopes.size===1?confirmed[0].scope:''}
  }
  function candidate(sources,attempted) {
    const {complete,missing}=project(sources)
    if (complete) return
    const score=s=>{
      const hint=s.title+' '+s.snippet
      return Number(hint.includes(subject))*3 + Number(hint.includes(metric))*2 + missing.filter(p=>hint.includes(p)).length
    }
    return sources.filter(s=>s.url && !s.demo && !s.body && !attempted.has(s.url) && score(s)>0)
      .sort((a,b)=>score(b)-score(a))[0]
  }
  function next(sources,seen,normalize) {
    const {missing,basis}=project(sources)
    if (!missing.length) return ''
    const query=[subject,metric,...missing,basis?basis+'口径':'年度统计'].join(' ')
    return seen.has(normalize(query))?'':query
  }
  return {project,candidate,next}
}

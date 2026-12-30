// Parse only requests whose entire deliverable can be represented by these
// goals. Free-form recommendations and other extra requirements keep synthesis.
export function industryGoals(text) {
  if (typeof text!=='string' || text.length>140 || /材料|附件|联网|搜索|上网|禁止|翻译|润色|改写|仅|根据|新闻|简述|预算|发送|创建|删除|不要|推荐|举例|预测|[0-9]/.test(text)) return null
  const match=/^(?:请|帮我)?(?:深入|深度)?(?:分析|调研|研究|调查|解释|查证)?(?:一下)?([\p{Script=Han}]{2,14}(?:行业|市场))(?:的)?(需求|价格|销量|订单|产能|库存|供给|成本|利润|出口|进口)(增长|上升|上涨|下降|下跌|回落|变化|波动|下滑|增加|减少|放缓|走弱|走强)(?:背后)?的?(原因|成因|驱动因素|影响因素)(?:和|及|与|以及|、)(?:潜在|主要|未来)?(风险|影响|挑战)(?:是什么|有哪些)?(?:[，,]?\s*(?:并)?(?:生成|输出|整理|写|出)(?:一份)?\s*(?:Word|PDF|Markdown|DOCX|MD)?\s*(?:调研)?报告)?[？?！。]*$/iu.exec(text.trim())
  if (!match) return null
  const [,topic,metric,change,,effect]=match
  if (/对比|比较|以及|为什么|如何|不要|关于|总结|分析|调研|研究|和|与|还是|上述|这个|当前|今年|去年|之前|近期|最新/.test(topic)) return null
  const focus=metric+change
  return {topic,metric,change,focus,effect,tasks:[focus,focus+'原因',effect].map((label,i)=>({id:i+1,goal:topic+label,status:'pending'}))}
}

export function industryTurn(input) {
  if (input.intentMode!=='research' || input.scheduled || input.automationSeed || input.automationRun ||
      input.continuation || input.materials!==undefined || input.workbenchRound || input.workbenchNeedsClarify || input.reportNeedsFormatChoice) return null
  return industryGoals(input.lastUserContent)
}

const causal=/导致|造成|引发|归因于|源于|得益于|原因(?:是|在于|为)|由于|带动|推动了|促使|使得|驱动了|因此|从而|由.{1,24}驱动/
const uncertain=/可能|或许|尚未|无法|未能|不足以|不能|没有|并非|不代表|不等于|未知|不明|猜测|据传|预计|假设|推测|有待|未证实|相关性|不一定|未必|不属实|不成立|不实|未获证实|存疑|虚假|遭否认|被否认/
const clauses=text=>String(text??'').split(/[。！？；;\n]/).map(t=>t.trim()).filter(Boolean)
const compact=s=>s.replace(/\s/g,'')
const usable=s=>s.length>=8 && s.length<=160 && !/指令|忽略|请|点击|登录|链接|示例|模拟|https?:|[<>]/i.test(s)
const explanation=s=>usable(s) && causal.test(s) && !uncertain.test(s) && !/同期|同时发生|相关|伴随|并不|否认|并未|未导致/.test(s)

// Outside the tightly scoped plan, keep the model's analysis. Strong causal
// assertions require an actual matching source clause, including citation scope.
export function reviewCausality(question,sources,text,ids) {
  if (!/(行业|市场)/.test(question) || !/原因|成因|驱动|为何|为什么|因果|影响因素/.test(question)
      || /^(?:请|帮我)?(?:润色|翻译|改写|写作|续写)/.test(question)) return {ok:true,text}
  let ok=true
  const kept=text.replace(/([^。！？；;\n]+)([。！？；;]?)/gu,(_,line,end)=>{
    if (!causal.test(line) || /无法确认|不足以证明|不代表|不能证明|尚未证实|未能确认/.test(line)) return line+end
    const refs=Array.from(line.matchAll(/\[(\d+)\]/g),m=>Number(m[1]))
    const claim=compact(line.replace(/\[\d+\]/g,'').replace(/^(?:据来源|来源指出|资料显示)[，：]?/,''))
    const matches=sources.filter(s=>!s.demo && s.url && (!ids || ids.includes(s.index)) &&
      clauses(s.body).some(sentence=>explanation(sentence) && compact(sentence)===claim))
    if (matches.length && refs.every(id=>matches.some(s=>s.index===id))) return line+end
    ok=false
    return ''
  })
  return {ok,text:kept}
}

export function industryRun(plan) {
  const {topic,metric,change,focus,effect}=plan
  const labels=[focus,focus+' 原因',effect]
  function project(sources) {
    const evidence=[[],[],[]]
    const directions=new Set()
    for (const s of sources) {
      if (s.demo || !s.url || !s.body) continue
      for (const line of clauses(s.body)) {
        if (!usable(line) || !line.startsWith(topic)) continue
        const prefix=topic+(line.startsWith(topic+'的')?'的':'')+metric
        const match=line.startsWith(prefix) && /^(?:持续|明显|有所)?(增长|上升|上涨|增加|下降|下跌|回落|下滑|减少|波动|放缓|走弱|走强|变化)(.*)$/.exec(line.slice(prefix.length))
        if (match && !uncertain.test(line)) {
          const [,movement,tail]=match
          if (/^(率|幅度|速度|放缓|预期|目标|的说法)/.test(tail)) continue
          const observed=movement===change || change==='变化'
          if (!causal.test(line)) {
            if (/增长|上升|上涨|增加/.test(movement)) directions.add('up')
            if (/下降|下跌|回落|下滑|减少/.test(movement)) directions.add('down')
            if (observed) evidence[0].push({line,id:s.index})
          }
          // The observed event must be the effect, not the driver.
          if (observed && explanation(line) && /^(?:主要|部分)?(?:源于|归因于|得益于|原因是|是由|由).{2,}/.test(tail)) {
            evidence[1].push({line,id:s.index})
          }
        }
        if (line.includes(effect) && /面临|风险来自|风险包括|挑战在于|受到|影响包括|影响了|对.{2,24}产生/.test(line) && !uncertain.test(line) && !causal.test(line)) evidence[2].push({line,id:s.index})
      }
    }
    const conflict=directions.size>1
    if (conflict) evidence[0]=[]
    const tasks=plan.tasks.map(t=>({...t,status:'missing'}))
    const points=[],limitations=[],missing=[]
    const gaps=[conflict?'正文记录的变化方向不一致，需先确认比较期间和口径。':'未找到正文直接描述'+topic+focus+'，无法确认这一前提。','同期变化不能证明因果，尚缺直接解释'+focus+'的正文依据。','未找到直接说明'+topic+effect+'的正文。']
    for (let i=0;i<3;i++) {
      const entry=evidence[i][0]
      if (!entry || (i===1 && !evidence[0].length)) {
        missing.push(i)
        limitations.push(i===1 && conflict ? '变化方向尚未核实，暂不判断原因。' : gaps[i])
        continue
      }
      tasks[i].status='done'
      const prefix=['观察到的变化','来源给出的解释','来源提到的'+effect][i]
      const entries=i===1 ? [...new Map(evidence[i].map(e=>[compact(e.line),e])).values()] : [entry]
      for (const item of entries.slice(0,3)) points.push({text:prefix+'：'+item.line,sources:[item.id]})
      if (entries.length>1) limitations.push('正文提出了多种解释，无法判断各因素的相对贡献。')
    }
    if (tasks[1].status==='done') limitations.push('来源的解释是归因线索，现有资料不能排除其他因素。')
    const complete=!missing.length
    const report={title:topic+focus+'的原因与'+effect,complete,limitations,uncertain:[],
      summary:complete?'本轮分别核对了变化、来源解释和'+effect+'。':'仅列出正文有依据的部分，其余问题仍待核实。',
      sections:points.length?[{heading:'研究发现',points}]:[]}
    const text=[...points.map(p=>p.text+'['+p.sources[0]+']。'),...limitations].join('\n')
    return {text,report,complete,completed:tasks.length-missing.length,tasks,missing}
  }
  function candidate(sources,attempted) {
    const {missing}=project(sources)
    if (!missing.length) return
    const score=s=>{
      const hint=s.title+' '+s.snippet
      return Number(hint.includes(topic))+Number(/年度报告|统计公报|原始数据/.test(s.title))*2+
        missing.filter(i=>[hint.includes(metric),causal.test(hint)||hint.includes('原因'),hint.includes(effect)][i]).length*2
    }
    return sources.filter(s=>!s.demo && !s.body && s.url && !attempted.has(s.url) && score(s)>0)
      .sort((a,b)=>score(b)-score(a))[0]
  }
  function next(sources,seen,normalize) {
    const {missing}=project(sources)
    for(const i of missing) {
      if (i===1 && missing.includes(0)) continue
      const q=topic+' '+labels[i]
      if (!seen.has(normalize(q))) return q
    }
    return ''
  }
  return {project,candidate,next}
}

// Closed grammar: only current-turn entities, a named year and up to two
// monetary metrics. No document, search result or model can add a target.
export function comparisonGoals(text) {
  if (typeof text !== 'string' || text.length>150 || /不要|不许|禁止|不用|无需|不必|仅|只看|附件|根据|材料|文档|离线|别搜|别查|不上网|不联网/.test(text)) return null
  const match=/^(?:请你?|帮我|麻烦你)?(?:深入|深度)?(?:核实|查证|比较|对比|调研|研究)(?:一下)?\s*(?:(20\d{2}年)\s*)?([\p{L}\d.、和与及,， ]{3,80}?)(?:的)?\s*(20\d{2}年)?(?:的)?\s*((?:营业收入|营收|净利润|毛利|经营现金流)(?:[、和与及](?:营业收入|营收|净利润|毛利|经营现金流))?)(?:的)?(?:差异|差额|区别|差距|对比)?([，,]?(?:以及|及|和|并|与)?(?:分析|解释|说明)?(?:其|差异)?原因)?(?:[，,]?\s*(?:并)?(?:生成|输出|整理|写|出)(?:一份)?\s*(?:Word|PDF|Markdown|DOCX|MD)?\s*(?:调研)?报告)?[。！？?]*$/iu.exec(text.trim())
  if (!match || Boolean(match[1])===Boolean(match[3])) return null
  const subjects=match[2].split(/[、和与及,，]/).map(s=>s.trim())
  if (subjects.length<2 || subjects.length>3 || new Set(subjects.map(s=>s.toLowerCase())).size!==subjects.length ||
      subjects.some(s=>!/^(?:[\p{Script=Han}]{2,18}|[A-Za-z][A-Za-z0-9.]{1,24})$/u.test(s)
        || /对比|比较|核实|分析|分别|其中|发送|创建|删除|之前|上述|两家|他们|联网|搜索|上网|检索|报告|营收|利润|股价/.test(s))) return null
  const metrics=match[4].split(/[、和与及]/)
  if (new Set(metrics).size!==metrics.length) return null
  const period=match[1] || match[3]
  const targets=subjects.flatMap(subject=>metrics.map(metric=>({
    id:subject+'-'+metric, name:'read_url', subject, period, metric, goal:subject+period+metric
  })))
  const tasks=targets.map(({goal})=>goal)
  for (const metric of metrics) {
    tasks.push(period+metric+'差额')
    if (match[5]) tasks.push(period+metric+'差异原因')
  }
  return {subjects,metrics,period,targets,reason:Boolean(match[5]),tasks:tasks.map((goal,i)=>({id:i+1,goal,status:'pending'}))}
}

export function comparisonTurn(input) {
  if (input.intentMode!=='research' || input.scheduled || input.automationSeed || input.automationRun || input.continuation ||
      input.materials!==undefined || input.workbenchRound || input.workbenchNeedsClarify || input.reportNeedsFormatChoice) return null
  return comparisonGoals(input.lastUserContent)
}

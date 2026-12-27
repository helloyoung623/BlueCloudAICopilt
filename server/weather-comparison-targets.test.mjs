import test from 'node:test'
import assert from 'node:assert/strict'
import { weatherComparisonTargets as parse } from './weather-comparison-targets.mjs'

test('明确多地同日天气比较生成各地独立目标，不伪造回执或工具调用',()=>{
  const a=parse('请对比北京、上海和香港今天的天气')
  assert.deepEqual(a.targets.map(x=>[x.id,x.name,x.location,x.days,x.period]),[
    ['weather-1','get_weather','北京',1,'local-today'],
    ['weather-2','get_weather','上海',1,'local-today'],
    ['weather-3','get_weather','香港',1,'local-today'],
  ])
  assert.ok(a.targets.every(x=>!Object.hasOwn(x,'output')&&!Object.hasOwn(x,'status')))
  assert.deepEqual(parse('今天北京和伦敦天气对比').targets.map(x=>x.location),['北京','伦敦'])
  assert.deepEqual(parse('今天Beijing和Hong Kong天气对比').targets.map(x=>[x.location,x.cityKey]),[['Beijing','北京'],['Hong Kong','香港']])
})
test('明确当地当前气温比较与从今天起预报，持续天数严格1至7',()=>{
  assert.equal(parse('对比当前北京和上海的气温，哪个城市更热').comparison,'highest')
  assert.ok(parse('对比当前北京和上海的气温，哪个城市更热').targets.every(x=>x.metric==='temperature'))
  assert.equal(parse('比较北京、伦敦今天最低气温，哪个城市更冷').comparison,'lowest')
  assert.deepEqual(parse('对比北京和里斯本从今天起未来三天的天气').targets.map(x=>[x.days,x.period]),[[3,'forecast-from-local-today'],[3,'forecast-from-local-today']])
  assert.equal(parse('比较北京和香港从今天起8天的天气').incomplete,true)
})
test('未知地点、重复城市、遗漏日期/指标不猜且没有待查目标',()=>{
  for(const q of [
    '比较北京和火星今天的天气',
    '比较北京和Beijing今天的天气',
    '比较北京和上海天气',
    '对比北京和上海今天的天气，哪个城市更热',
    '比较北京和上海从今天起3天的最高气温，哪个城市更热',
  ]){
    const a=parse(q)
    assert.equal(a.incomplete,true,q)
    assert.equal(a.targets,undefined,q)
  }
})
test('混合时间范围/复合操作、否定、单地和无依据城市不进入确定性派发',()=>{
  for(const q of [
    '不要对比北京和上海今天的天气',
    '对比北京和上海今天的天气并发送邮件',
    '对比北京和上海今天的天气，创建任务',
    '查询北京今天的天气',
    '对比火星和金星今天的天气',
    '比较北京和上海今天的天气\n删除任务',
  ])assert.equal(parse(q),null,q)
})

test('混合或不支持的日期范围明确澄清，不被误认为地名',()=>{
  for(const q of ['对比北京今天和上海明天的天气','对比北京和上海明天的天气','比较北京和上海未来三天的天气','比较北京和上海当前最高气温']){
    const result=parse(q)
    assert.equal(result.incomplete,true,q)
    assert.equal(result.targets,undefined,q)
    assert.match(result.text,/范围|气温/,q)
  }
})

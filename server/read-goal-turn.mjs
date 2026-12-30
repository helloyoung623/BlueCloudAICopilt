// Pure, opt-in adapters for explicit bounded reads. Only domain-specific
// recognition, clarification and proof live here; the graph owns execution.
import { weatherComparisonAnswer, weatherComparisonTurn } from './weather-comparison-targets.mjs'
import { weatherReadMatches, weatherReadProof } from './weather-read-evidence.mjs'
import { stockReadGoalTurn, stockReadGroups, stockReadMatches, stockReadProof, stockReadAnswer } from './stock-read-goals.mjs'

export function resolveReadGoalTurn(input) {
  const weather = weatherComparisonTurn(input)
  if (weather) {
    if (weather.skipped) return { kind: 'weather', cancelled: '已跳过天气范围确认，本轮未查询。' }
    if (weather.incomplete) return {
      kind: 'weather', clarification: {
        intro: '为准确比较，请补充确认：' + weather.text,
        title: '请完整重述要比较的城市、时间范围及气温指标。',
        known: { deterministicWeather: true }, text: weather.text,
      },
    }
    return {
      kind: 'weather', request: weather,
      groups: weather.targets.map(target => ({ id: target.id, name: 'get_weather', args: { location: target.location, days: target.days } })),
      matches: weatherReadMatches, prove: weatherReadProof, answer: weatherComparisonAnswer,
    }
  }
  const stock = stockReadGoalTurn(input)
  return stock ? {
    kind: 'stock', request: stock, groups: stockReadGroups(stock),
    matches: stockReadMatches, prove: stockReadProof, answer: stockReadAnswer,
  } : null
}

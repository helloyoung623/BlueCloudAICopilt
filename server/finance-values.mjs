// Exact decimal arithmetic within one currency or between two percentages. No inferred currency or FX.
const scales = { '':0, 千:3, 万:4, 亿:8, 万亿:12 }
function decimal({amount,unit}) {
  const [,scale,currency] = /^(万亿|千|万|亿)?(美元|欧元|港元|人民币|元)$/.exec(unit) ?? []
  const denomination=unit==='%'?'%':currency
  if (!denomination || !/^-?\d+(?:\.\d+)?$/.test(amount) || amount.length>300) return null
  return {currency:denomination, exponent:scales[scale ?? '']-(amount.split('.')[1]?.length ?? 0),
    digits:BigInt(amount.replace('.',''))}
}

export function difference(left,right) {
  const a=decimal(left), b=decimal(right)
  if (!a || !b || a.currency!==b.currency) return null
  const exponent=Math.min(a.exponent,b.exponent,0)
  const scaled=value=>value.digits*10n**BigInt(value.exponent-exponent)
  const delta=scaled(a)-scaled(b)
  const unit=left.unit===right.unit ? left.unit : a.currency
  const precision=(scales[unit.slice(0,-a.currency.length)] ?? 0)-exponent
  const digits=String(delta<0n ? -delta : delta).padStart(precision+1,'0')
  const amount=precision ? (digits.slice(0,-precision)+'.'+digits.slice(-precision)).replace(/\.?0+$/,'') : digits
  return {amount,unit,order:delta>0n?1:delta<0n?-1:0}
}

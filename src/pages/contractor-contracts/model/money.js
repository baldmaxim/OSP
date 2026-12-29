// Деньги и количества раздела «Договоры» — только целые числа: деньги в копейках, количества в стотысячных
// (5 знаков, как volume в ПСДЦ). Двоичная дробь на больших объёмах теряет копейки.

// Десятичное значение базы (строка или число) → целое число долей 10^-scale; пусто и не число — null.
export function toScaled(value, scale) {
  if (value == null || value === '') return null
  const text = typeof value === 'number' ? value.toFixed(scale) : String(value).trim()
  const match = /^(-?)(\d+)(?:\.(\d*))?$/.exec(text)
  if (!match) return null
  const [, sign, int, frac = ''] = match
  let units = BigInt(int + frac.padEnd(scale, '0').slice(0, scale))
  if (frac[scale] >= '5') units += 1n
  return Number(sign ? -units : units)
}

export const toKopecks = (value) => toScaled(value, 2)
export const toQtyUnits = (value) => toScaled(value, 5)
export const fromQtyUnits = (units) => units / 1e5

// a × b ÷ c с округлением половины от нуля, как round() в PostgreSQL. Все три — целые, c больше нуля или меньше.
export function mulDiv(a, b, c) {
  const num = BigInt(a) * BigInt(b)
  const den = BigInt(c)
  const top = num < 0n ? -num : num
  const bottom = den < 0n ? -den : den
  const whole = top / bottom + ((top % bottom) * 2n >= bottom ? 1n : 0n)
  return Number((num < 0n) !== (den < 0n) ? -whole : whole)
}

// Стоимость количества по цене за единицу: round(объём × цена, 2).
export const lineAmount = (qtyUnits, priceKopecks) => mulDiv(qtyUnits, priceKopecks, 100000)

// НДС внутри суммы с НДС и НДС сверх суммы без НДС; ставка — проценты, не больше двух знаков.
export function vatIn(kopecks, rate) {
  const percent = toScaled(rate, 2)
  return mulDiv(kopecks, percent, 10000 + percent)
}
export const vatOnTop = (kopecks, rate) => mulDiv(kopecks, toScaled(rate, 2), 10000)

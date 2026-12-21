// Срок «с … по …» коротким текстом: «10.09 — 23.09.2026»; год у начала —
// только если годы разные. Даты — строки 'YYYY-MM-DD'.

function parts(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''))
  return m ? { y: m[1], m: m[2], d: m[3] } : null
}

export function formatDateRange(start, end) {
  const s = parts(start)
  const e = parts(end)
  if (s && e) {
    const left = s.y === e.y ? `${s.d}.${s.m}` : `${s.d}.${s.m}.${s.y}`
    return `${left} — ${e.d}.${e.m}.${e.y}`
  }
  if (s) return `с ${s.d}.${s.m}.${s.y}`
  if (e) return `до ${e.d}.${e.m}.${e.y}`
  return ''
}

// Срок приёма «до 30.11.2026» — столбец «Приём КП» в реестре кабинета подрядчика и на /public/tenders (решение
// 18.12.2026: везде одинаково, с годом). Дата — 'YYYY-MM-DD' (допустима и метка времени: берутся первые десять
// знаков, без часового пояса). Нет даты или она не разобрана — пустая строка, подставляет «—» вызывающий.
export function formatUntilDate(end) {
  const e = parts(end)
  return e ? `до ${e.d}.${e.m}.${e.y}` : ''
}

// Диапазон, который в узкой колонке может перенестись только после тире:
// «21.12.2026 —» / «15.01.2027». Перед тире — неразрывный пробел, сами даты
// пробелов не содержат и не разрываются. Где стоит white-space: nowrap
// (одна строка), вид не меняется. «до 10.08.2026» / «с 01.09.2026» тоже не
// разрываются после предлога.
export function breakAfterDash(text) {
  return String(text ?? '')
    .replace(' — ', '\u00A0— ')
    .replace(/^(до|с) /, '$1\u00A0')
}

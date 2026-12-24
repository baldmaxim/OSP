// Поиск и отбор в уже построенном списке строк VorTable: остаются совпавшие позиции и путь к ним — документ, разделы и работа
// материала. Номера посчитаны до отбора и не меняются. Пока отбор включён, сворачивать нечего: foldKey у строк снимается, а
// свёрнутое вручную вызывающий не передаёт и получает обратно после снятия отбора.
const normalize = (value) => String(value ?? '').toLowerCase().replace(/ё/g, 'е')

export const searchWords = (query) => normalize(query).split(/\s+/).filter(Boolean)

export const nameMatches = (name, words) => {
  const text = normalize(name)
  return words.every((word) => text.includes(word))
}

// matches(row) → подходит ли позиция (не документ и не раздел).
export function filterVorRows(rows, matches) {
  const out = []
  let path = [] // ещё не показанные или уже показанные предки: { row, level, shown }
  let work = null
  const show = (entry) => {
    if (entry && !entry.shown) {
      entry.shown = true
      out.push({ ...entry.row, foldKey: null, collapsed: false })
    }
  }
  for (const row of rows) {
    if (row.kind === 'doc' || row.kind === 'section') {
      const level = row.kind === 'doc' ? -1 : row.depth || 0
      path = path.filter((entry) => entry.level < level)
      path.push({ row, level, shown: false })
      work = null
      continue
    }
    if (row.kind === 'work') work = { row, shown: false }
    if (!matches(row)) continue
    path.forEach(show)
    if (row.kind === 'work') show(work)
    else {
      if (row.kind === 'material') show(work)
      out.push({ ...row, foldKey: null, collapsed: false })
    }
  }
  return out
}

// КОПИЯ src/utils/bidNotes.js — не править здесь: правка в оригинале, затем node scripts/sync-osp-api-shared.mjs
// Примечания к ВОР — «В единичных расценках должно быть учтено: …», пункты под таблицей «КП» (решение владельца 28.12.2026: показывать в
// «Особых условиях» отдельным блоком). Разбор книги отдаёт их отдельно ({ title, items }), а в базе и в ответе bid_positions они лежат в том
// же списке строк conditions: после условий — заголовок с отметкой NOTES_MARK, за ним пункты. Отдельной колонки нет намеренно: подпись
// функции не меняется, а страница, открытая до выкатки, показывает их обычными строками условий.
export const NOTES_MARK = '!!!!!! '

export const packConditions = (conditions, notes) => [
  ...(conditions || []), ...(notes?.items?.length ? [NOTES_MARK + notes.title, ...notes.items] : []),
]

export function unpackConditions(list) {
  const rows = Array.isArray(list) ? list : []
  const at = rows.findIndex((row) => String(row).startsWith(NOTES_MARK))
  if (at < 0) return { conditions: rows }
  const items = rows.slice(at + 1)
  return { conditions: rows.slice(0, at), ...(items.length ? { notes: { title: rows[at].slice(NOTES_MARK.length), items } } : {}) }
}

// «ГУ в размере 5 %» из книги отдела подрядчику показываем словами (решение владельца 28.12.2026). Только в начале строки: там подходит
// именительный падеж; в базе и в скачанной книге текст прежний.
const spelledOut = (row) => String(row).replace(/^ГУ(?![\p{L}\p{N}])/u, 'Гарантийное удержание')

// Условия и примечания всех ведомостей — без повторов: шаблонный перечень у книг тендера один. files — [{ parsed }].
// → { conditions: [строки], notes: [{ title, items }] }
export function mergeConditions(files) {
  const conditions = new Set()
  const notes = new Map()
  for (const { parsed } of files) {
    for (const row of parsed.conditions || []) conditions.add(spelledOut(row))
    if (!parsed.notes) continue
    const items = notes.get(parsed.notes.title) || new Set()
    for (const row of parsed.notes.items) items.add(row)
    notes.set(parsed.notes.title, items)
  }
  return { conditions: [...conditions], notes: [...notes].map(([title, items]) => ({ title, items: [...items] })) }
}

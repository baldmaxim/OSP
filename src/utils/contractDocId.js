// ID документа «Реестра по договорам» для человека (решение владельца 24.12.2026).
//
//   договор — его ID портала: 131;
//   ДС      — ID договора и № ДС: 131.1, 111.1.1; составной номер — через точку: «2/1» → 258.2.1, «2-2» → 1205.2.2; прочие номера —
//             как записаны: 258.02, 143.СКУД; номера нет — 134.б/н.
//
// В базе у каждого документа по-прежнему свой сквозной display_id: по нему идут ссылки ?id= и ?ds=, импорт, ПСДЦ, журнал и
// сообщения триггеров. Он не меняется; здесь — только то, что человек видит и вводит. № ДС исправили — изменится и ID.
// Повторить № ДС внутри договора база не даёт (uq_contracts_amendment_number), но «2/1» и «2.1» для неё — разные номера, а ID у них
// один: ввод такого ID ничего не выбирает (docByLabel), документы различает прежний сквозной.

import { DOC_TYPE } from './contractAmendments.js'

export const NO_DS_NUMBER = 'б/н'

// № ДС внутри ID. Косая черта и дефис — разделители только у номера из одних чисел: «Дав-1» остаётся как есть.
const dsNumberText = (number) => {
  const text = String(number ?? '').trim()
  return /^\d+(?:[./-]\d+)+$/.test(text) ? text.replace(/[/-]/g, '.') : text
}

const isDs = (doc) => !!doc?.record_type && doc.record_type !== DOC_TYPE.CONTRACT

// ID по документу и display_id его договора. Договор неизвестен — прежний сквозной ID: он всегда находит документ.
export function docIdText(doc, rootDisplayId = null) {
  if (doc?.display_id == null) return ''
  if (!isDs(doc) || rootDisplayId == null) return String(doc.display_id)
  return `${rootDisplayId}.${dsNumberText(doc.contract_number) || NO_DS_NUMBER}`
}

// То же по индексу дерева (buildDocIndex) — договор берётся из него.
export function docIdLabel(doc, index) {
  const rootId = isDs(doc) ? doc.root_contract_id || doc.parent_contract_id : null
  const root = rootId ? index?.byId?.get(rootId) : null
  return docIdText(doc, root && !isDs(root) ? root.display_id : null)
}

// Строка для поиска ДС по ID вида 131.1 — только при точке в запросе: «131» — это поиск договора, и все его ДС им не найдены.
export const docIdSearchText = (doc, index, query) => (isDs(doc) && String(query).includes('.') ? docIdLabel(doc, index) : '')

const labelKey = (value) => String(value ?? '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim()

// Все ID вида 131.1 индекса: ключ → документы. Считается один раз на индекс.
const labelCache = new WeakMap()
function labelsOf(index) {
  let map = labelCache.get(index)
  if (!map) {
    map = new Map()
    for (const doc of index.byId.values()) {
      if (!isDs(doc)) continue
      const key = labelKey(docIdLabel(doc, index))
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(doc)
    }
    labelCache.set(index, map)
  }
  return map
}

// Документ по точному ID вида 131.1. Среди удалённых ДС номера повторяются: важнее действующий; не один — null.
export function docByLabel(label, index) {
  // «258.2/1», как номер записан в документе, — тоже 258.2.1.
  const list = labelsOf(index).get(labelKey(dsNumberText(label))) || []
  if (list.length === 1) return list[0]
  const live = list.filter((d) => !d.deleted_at)
  return live.length === 1 ? live[0] : null
}

// Что ввёл человек (131, 131.1, прежний 2168, «ID 131.1») → { doc, reason }. Сверяется целиком: «131.2» не должно находить 1312.
// Число из ячейки Excel (typeof 'number'): 131.10 хранится там как 131.1 — если у договора есть оба ДС, выбор за человеком.
export function resolveDocId(raw, index) {
  const text = String(raw ?? '').trim().replace(/^(?:id|ид|№)[\s:№#]*/i, '')
  const notFound = { doc: null, reason: `Документ ID ${text} не найден` }
  if (!text) return notFound
  if (/^\d[\d\s]*$/.test(text)) {
    const doc = index.byDisplayId.get(Number(text.replace(/\s/g, '')))
    return doc ? { doc, reason: null } : notFound
  }
  const doc = docByLabel(text, index) || docByLabel(text.replace(',', '.'), index)
  if (typeof raw === 'number') {
    const longer = docByLabel(`${text}0`, index)
    if (longer) {
      return { doc: null, reason: `ID ${text} или ${text}0 — Excel убирает ноль на конце: сделайте ячейку текстовой и введите ID заново` }
    }
  }
  return doc ? { doc, reason: null } : notFound
}

// Сквозные ID в готовом тексте (сообщения триггеров, причины отказа, записи «Истории») → ID для человека: «ДС ID 597 ещё не
// завершено» → «ДС ID 131.3 …», «ID 597, 705» → «ID 131.3, 131.1». Документа нет в индексе — число остаётся как было.
export function labelDocIds(text, index) {
  if (!text || !index) return text
  return String(text).replace(/(^|[^\p{L}\p{N}])ID (\d+(?:, \d+)*)(?!\d|\.\S)/gu, (whole, before, list) => {
    const shown = list.split(', ').map((id) => {
      const doc = index.byDisplayId.get(Number(id))
      return doc ? docIdLabel(doc, index) : id
    })
    return `${before}ID ${shown.join(', ')}`
  })
}

// ── Выбор изменяемого документа в форме нового ДС ───────────────────────────
//
// Список для выбора: ДС на доп. работы создаётся к договору, ДС на изменение ВОР — к любому документу ветки (к последнему её
// документу форма прикрепит сама). plan(doc) → { ok, reason } — правила planAmendment: к чему создать нельзя, видно с причиной.
export function amendmentTargets({ docs, index, type, plan, objectId = null, partyNames = () => [] }) {
  const rows = []
  for (const doc of docs) {
    if (doc.deleted_at || (type === DOC_TYPE.EXTRA && isDs(doc))) continue
    const root = isDs(doc) ? index.byId.get(doc.root_contract_id || doc.parent_contract_id) : doc
    const id = docIdLabel(doc, index)
    const number = doc.contract_number ? `№ ${doc.contract_number}` : 'без номера'
    const kind = !isDs(doc) ? 'Договор' : doc.record_type === DOC_TYPE.EXTRA ? 'ДС, доп. работы' : 'ДС, изменение ВОР'
    const about = [partyNames(root || doc).join(', '), (root || doc).objects?.name].filter(Boolean).join(' · ')
    const verdict = plan(doc)
    rows.push({
      value: doc.id,
      label: `ID ${id} · ${number} · ${kind}`,
      about,
      // В списке — только суть отказа, первое предложение: «ДС ID 131.4 ещё не завершено».
      note: verdict.ok ? '' : labelDocIds(verdict.reason, index).split('. ')[0],
      disabled: !verdict.ok,
      docId: id,
      hay: [id, doc.display_id, doc.contract_number, isDs(doc) ? root?.contract_number : '', about, doc.work_name].filter(Boolean).join(' ').toLowerCase(),
      near: !!objectId && (root || doc).object_id === objectId,
      order: [Number((root || doc).display_id) || 0, isDs(doc) ? 1 : 0, Number(doc.display_id) || 0],
    })
  }
  // Сначала документы выбранного объекта, затем новые договоры; ДС — сразу под своим договором.
  return rows.sort((a, b) => Number(b.near) - Number(a.near) || b.order[0] - a.order[0] || a.order[1] - b.order[1] || a.order[2] - b.order[2])
}

// Поиск по списку: все слова запроса; точный ID — первым.
export function findAmendmentTargets(options, query) {
  const words = labelKey(query).split(' ').filter(Boolean)
  const found = options.filter((o) => words.every((w) => o.hay.includes(w)))
  const exact = (o) => labelKey(o.docId) === words.join(' ')
  return [...found.filter(exact), ...found.filter((o) => !exact(o))]
}

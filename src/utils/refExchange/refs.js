// Обмен справочников: ссылки на записи портала (подрядчик, объект, тендер, вид работ). Два назначения, оба по одним правилам:
//  • подпись, которую выгрузка пишет в ячейку для текущего значения (cellValue), — по ней план узнаёт «ячейку не меняли» и
//    сохраняет текущий id без распознавания (даже если запись удалена, а ИНН подрядчика встречается дважды);
//  • распознавание текста ячейки в запись портала (recognize*) — для новых строк и изменённых ячеек.
// Распознавание объекта и тендера — resolveObject / resolveTender из utils/supplyRegistryImport (правила загрузки вкладки СУ-10).
import { counterpartySearchIndex, searchKey } from '../counterpartySearch.js'
import { objectIndex, resolveObject, resolveTender } from '../supplyRegistryImport.js'
import { normName } from '../supplyRateHelpers.js'
import { normText, ruDay } from './normalize.js'
import { FILE_MARK } from './schemas.js'
import { formatPercent } from '../counterpartyVat.js'

const lowRu = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е')
const digitsOf = (s) => String(s ?? '').replace(/\D/g, '')
const push = (map, key, item) => {
  if (!key) return
  const list = map.get(key)
  if (list) list.push(item)
  else map.set(key, [item])
}

export const workTypeKey = (s) => lowRu(normText(s))

// Справочники ссылок → индексы (строятся один раз на загрузку файла).
// refs: { counterparties: [{ id, name, inn, deleted_at }], objects: [{ id, name }], tenders: [{ id, public_tender_number,
// work_description, object_id, tender_type, deleted_at }], workTypes: [{ id, name }] }. Удалённые подрядчики и тендеры
// остаются для подписей выгрузки и неизменённых ячеек, но не распознаются и не предлагаются в окне.
export function buildRefIndex(refs = {}) {
  const counterparties = refs.counterparties || []
  const objects = refs.objects || []
  const tenders = refs.tenders || []
  const workTypes = refs.workTypes || []
  const cpById = new Map()
  const cpByInn = new Map()
  const cpByFull = new Map()
  const cpByCore = new Map()
  const cpKeys = new Map()
  for (const cp of counterparties) {
    cpById.set(cp.id, cp)
    if (cp.deleted_at) continue
    const ix = counterpartySearchIndex({ name: cp.name })
    const keys = { full: ix.full, core: ix.core }
    cpKeys.set(cp.id, keys)
    push(cpByInn, digitsOf(cp.inn), cp)
    push(cpByFull, keys.full, cp)
    push(cpByCore, keys.core, cp)
  }
  const objById = new Map(objects.map((o) => [o.id, o]))
  const objByKey = new Map()
  for (const o of objects) push(objByKey, searchKey(o.name), o)
  const tenderById = new Map(tenders.map((t) => [t.id, t]))
  const activeTenders = tenders.filter((t) => !t.deleted_at)
  const wtByKey = new Map()
  const wtById = new Map()
  for (const wt of workTypes) {
    wtById.set(wt.id ?? wt.name, wt)
    wtByKey.set(workTypeKey(wt.name), wt)
  }
  const tendersByObject = new Map()
  for (const t of tenders) if (t.object_id) tendersByObject.set(t.object_id, (tendersByObject.get(t.object_id) || 0) + 1)
  return {
    counterparties, objects, tenders, activeTenders, workTypes,
    cpById, cpByInn, cpByFull, cpByCore, cpKeys, objById, objByKey, objectIndex: objectIndex(objects), tenderById, wtByKey, wtById,
    tendersByObject,
  }
}

// ── Подписи для выгрузки ──────────────────────────────────────────────────────────────────────────────
// Тендер: «№ <номер>», нет номера — описание работ.
export const tenderText = (t) => (t ? normText(t.public_tender_number ? `№ ${t.public_tender_number}` : t.work_description || '') : '')

export const counterpartyName = (idx, id) => normText(idx.cpById.get(id)?.name)
export const counterpartyInn = (idx, id) => normText(idx.cpById.get(id)?.inn)

// Объект: у ссылки на запись портала — название записи (нет её среди справочников — подпись, прочитанная со строкой, затем
// текст из файла); нет ссылки — текст из файла (у цен СУ-10).
export function objectLabelText(idx, db, hints) {
  if (!db.object_id) return normText(db.object_label)
  const o = idx.objById.get(db.object_id)
  return normText(o ? o.name : hints?.object_name ?? db.object_label)
}
export function tenderLabelText(idx, db, hints) {
  if (!db.tender_id) return normText(db.tender_label)
  const t = idx.tenderById.get(db.tender_id)
  return t ? tenderText(t) : normText(hints?.tender_desc ?? db.tender_label)
}

// Ставка НДС текстом: «22 %», «Без НДС», пусто — не указана.
export function vatCellText(db) {
  if (db.vat_exempt) return 'Без НДС'
  return db.vat_rate == null ? '' : `${formatPercent(db.vat_rate)} %`
}

// Значение ячейки книги для текущего значения столбцов базы: строка или число ('' — пусто). Одна функция на выгрузку, на
// «было → станет» и на проверку «ячейку не меняли».
export function cellValue(kind, col, db, idx, hints = {}) {
  switch (col.type) {
    case 'text':
    case 'longtext':
    case 'url':
    case 'inn':
    case 'kpp':
    case 'list':
      return db[col.db] ?? ''
    case 'number':
      return db[col.db] ?? ''
    case 'date':
      return ruDay(db[col.db])
    case 'enum': {
      const v = col.values.find((x) => x.value === db[col.db])
      return v ? v.label : (db[col.db] ?? '')
    }
    case 'vat':
      return vatCellText(db)
    case 'doc':
      return db.s3_document_id ? FILE_MARK : (db.doc_url ?? '')
    case 'innHelper':
      return db.counterparty_id ? counterpartyInn(idx, db.counterparty_id) : ''
    case 'ref':
      if (col.ref === 'counterparty') return db.counterparty_id ? counterpartyName(idx, db.counterparty_id) : ''
      if (kind === 'supply_rates') return col.ref === 'object' ? objectLabelText(idx, db, hints) : tenderLabelText(idx, db, hints)
      if (col.ref === 'object') return db.object_id ? normText(idx.objById.get(db.object_id)?.name) : ''
      return db.tender_id ? tenderText(idx.tenderById.get(db.tender_id)) : ''
    default:
      return ''
  }
}

// ── Распознавание ─────────────────────────────────────────────────────────────────────────────────────
const cand = (items, label) => items.map((it) => ({ id: it.id, label: label(it) }))
const cpLabel = (cp) => normText(`${cp.name}${cp.inn ? ` (ИНН ${normText(cp.inn)})` : ''}`)

// Подрядчик: по ИНН, затем по названию (нормализованному: регистр, ё/е, кавычки, форма организации). Удалённые не берём.
// Несколько с одним ИНН (дубль) — по названию среди них. Название совпало, а ИНН у найденного другой — не он.
// Ответ: { status: 'found' | 'many' | 'none' | 'empty', item, candidates: [{ id, label }] }.
export function recognizeCounterparty(idx, name, inn) {
  const nameText = normText(name)
  const innDigits = digitsOf(inn)
  if (!nameText && !innDigits) return { status: 'empty', item: null, candidates: [] }
  const keys = nameText ? counterpartySearchIndex({ name: nameText }) : null
  const sameName = (cp) => {
    const k = idx.cpKeys.get(cp.id)
    return !!keys && !!k && (k.full === keys.full || k.core === keys.core)
  }
  if (innDigits) {
    const byInn = idx.cpByInn.get(innDigits) || []
    if (byInn.length === 1) return { status: 'found', item: byInn[0], candidates: cand(byInn, cpLabel) }
    if (byInn.length > 1) {
      const narrowed = nameText ? byInn.filter(sameName) : []
      if (narrowed.length === 1) return { status: 'found', item: narrowed[0], candidates: cand(byInn, cpLabel) }
      return { status: 'many', item: null, candidates: cand(byInn, cpLabel) }
    }
  }
  if (!nameText) return { status: 'none', item: null, candidates: [] }
  let byName = idx.cpByFull.get(keys.full) || []
  if (!byName.length) byName = idx.cpByCore.get(keys.core) || []
  if (innDigits) byName = byName.filter((cp) => !digitsOf(cp.inn))
  if (byName.length === 1) return { status: 'found', item: byName[0], candidates: cand(byName, cpLabel) }
  if (byName.length > 1) return { status: 'many', item: null, candidates: cand(byName, cpLabel) }
  // Подсказки окну: название содержит искомое или искомое содержит название.
  const near = []
  if (keys.core.length >= 4) {
    for (const cp of idx.counterparties) {
      if (cp.deleted_at) continue
      const k = idx.cpKeys.get(cp.id)
      if (k && k.core.length >= 4 && (k.core.includes(keys.core) || keys.core.includes(k.core))) near.push(cp)
      if (near.length >= 8) break
    }
  }
  return { status: 'none', item: null, candidates: cand(near, cpLabel) }
}

// Объект: сначала название целиком (регистр, пробелы, знаки не важны), затем правила resolveObject (слова и числа названия).
export function recognizeObject(idx, text) {
  const t = normText(text)
  if (!t) return { status: 'empty', item: null, candidates: [] }
  const exact = idx.objByKey.get(searchKey(t)) || []
  if (exact.length === 1) return { status: 'found', item: exact[0], candidates: cand(exact, (o) => o.name) }
  if (exact.length > 1) return { status: 'many', item: null, candidates: cand(exact, (o) => o.name) }
  const res = resolveObject(t, idx.objectIndex)
  const candidates = res.candidates.map((o) => ({ id: o.id, label: o.name }))
  if (res.status === 'found') return { status: 'found', item: idx.objById.get(res.object.id) || res.object, candidates }
  return { status: res.status === 'empty' ? 'empty' : res.status, item: null, candidates }
}

const TENDER_NUMBER_RE = /^(?:тендер\s*)?№?\s*(\d{1,7})$/

// Тендер: «№ 1157» / число — по номеру; иначе описание работ однозначно (resolveTender; objectId — объект строки).
export function recognizeTender(idx, text, objectId = null) {
  const t = normText(text)
  if (!t) return { status: 'empty', item: null, candidates: [] }
  const found = resolveTender(t, idx.activeTenders, objectId)
  const label = (x) => normText(`${tenderText(x)}${x.public_tender_number && x.work_description ? ` · ${x.work_description}` : ''}`)
  if (found) return { status: 'found', item: found, candidates: [{ id: found.id, label: label(found) }] }
  const num = TENDER_NUMBER_RE.exec(lowRu(t))
  let near = []
  if (num) {
    near = idx.activeTenders.filter((x) => Number(x.public_tender_number) === Number(num[1]))
  } else {
    const key = normName(t)
    if (key) {
      near = idx.activeTenders.filter((x) => x.work_description && normName(x.work_description) === key)
      if (!near.length && key.length >= 5) {
        near = idx.activeTenders.filter((x) => {
          const k = normName(x.work_description || '')
          return k && (k.includes(key) || key.includes(k)) && k.length >= 5
        })
      }
    }
  }
  near = near.slice(0, 10)
  return { status: near.length > 1 ? 'many' : 'none', item: null, candidates: near.map((x) => ({ id: x.id, label: label(x) })) }
}

// Вид работ: по названию справочника (регистр, ё/е, пробелы не важны).
export function recognizeWorkType(idx, text) {
  const t = normText(text)
  if (!t) return { status: 'empty', item: null, candidates: [] }
  const hit = idx.wtByKey.get(workTypeKey(t))
  if (hit) return { status: 'found', item: hit, candidates: [{ id: hit.id ?? hit.name, label: hit.name }] }
  const key = workTypeKey(t)
  const near = idx.workTypes.filter((wt) => {
    const k = workTypeKey(wt.name)
    return k.length >= 4 && key.length >= 4 && (k.includes(key) || key.includes(k))
  }).slice(0, 8)
  return { status: 'none', item: null, candidates: near.map((wt) => ({ id: wt.id ?? wt.name, label: wt.name })) }
}

// Обмен справочников: план загрузки — что произойдёт с каждой строкой файла (без запросов к серверу и без React).
// Вход: разобранные строки (parse.js), текущие данные справочника «как прочитаны из базы», справочники ссылок, выбор
// пользователя. Выход: статус и причина каждой строки, «было → станет», «похожее уже есть», значения ссылок, которые надо
// сопоставить, предупреждения о побочных действиях, итог, признак «можно записать» и готовый p_rows (контракт этапов 1 и 2).
//
// Правила (план .local/ref-exchange-plan-2026-12-09.md, разделы 3 и 4):
//  • ключ — только «Код записи»; без кода — новая запись; код не найден (или запись удалена) — ошибка;
//  • у строки с кодом ячейка, текст которой равен тому, что выгрузка пишет для текущего значения, не меняет запись и не
//    проверяется (ссылка сохраняет текущий id даже на удалённую запись; устаревшее значение базы не мешает загрузке);
//  • сравнение — нормализованное с нормализованным: в values только то, что изменилось после нормализации;
//  • пустая ячейка у существующей записи очищает значение (у столбцов с «пусто — не менять» — нет); нет столбца в файле —
//    значение не трогается;
//  • всё или ничего: пока есть ошибка или несопоставленная ссылка, canApply = false.
import { searchKey } from '../counterpartySearch.js'
import { kpNormName } from '../supplyRegistryImport.js'
import { splitWorkTypes } from '../workTypeDivisions.js'
import { normUnit } from '../supplySimilarity.js'
import {
  normMultiline, normText, numText, rowSet, ruDay, sameValue,
} from './normalize.js'
import { expectOf, readCurrent } from './records.js'
import {
  buildRefIndex, cellValue, counterpartyInn, recognizeCounterparty, recognizeObject, recognizeTender, recognizeWorkType,
} from './refs.js'
import {
  DEFAULT_SUPPLY_SOURCE, FILE_MARK, REF_ROWS_MAX, schemaOf,
} from './schemas.js'

export const ROW_STATUS_LABEL = {
  new: 'новая',
  update: 'изменится',
  same: 'без изменений',
  error: 'ошибка',
  excluded: 'исключена',
}
export const REF_TYPE_LABEL = { counterparty: 'Подрядчик', object: 'Объект', tender: 'Тендер', workType: 'Вид работ' }
const REF_TYPE_ORDER = ['counterparty', 'object', 'tender', 'workType']

const lowRu = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е')
const digitsOf = (s) => String(s ?? '').replace(/\D/g, '')
const show = (v) => (typeof v === 'number' ? numText(v) : String(v ?? ''))
const dash = (s) => (s === '' || s == null ? '—' : s)

// ── Ключи и «похожие» ─────────────────────────────────────────────────────────────────────────────────
// Ключ уникального индекса цен СУ-10 (supply_registry_rates_uniq): наименование, ед. изм., цена, день, объект (запись или
// текст), источник.
export const supplyKey = (db) => [
  kpNormName(db.item_name), normUnit(db.unit), Number(db.price).toFixed(2), db.rate_date,
  db.object_id || normText(db.object_label || '').toLowerCase(), normText(db.source_name || '').toLowerCase(),
].join('|')

// Похожая цена КП: тот же подрядчик, наименование, ед. изм., цена и дата.
export const kpSimilarKey = (db) => [
  db.counterparty_id, kpNormName(db.item_name), normUnit(db.unit), Number(db.price).toFixed(2), db.rate_date,
].join('|')

function similarIndex(kind, currentList) {
  const map = new Map()
  const add = (key, cur) => {
    if (!key) return
    if (map.has(key)) map.get(key).push(cur)
    else map.set(key, [cur])
  }
  for (const cur of currentList) {
    if (kind === 'kp_rates') add(cur.db.counterparty_id && cur.db.price != null ? kpSimilarKey(cur.db) : null, cur)
    else if (kind === 'counterparties') {
      const inn = digitsOf(cur.db.inn)
      if (inn) add(`inn:${inn}`, cur)
      if (cur.db.name) add(`name:${searchKey(cur.db.name)}`, cur)
    } else if (kind === 'objects') add(cur.db.name ? `name:${searchKey(cur.db.name)}` : null, cur)
  }
  return map
}

function similarMatches(kind, final, simIdx) {
  if (kind === 'kp_rates') {
    if (!final.counterparty_id || final.price == null || !final.item_name || !final.rate_date) return []
    return simIdx.get(kpSimilarKey(final)) || []
  }
  if (kind === 'counterparties') {
    const inn = digitsOf(final.inn)
    if (inn) return simIdx.get(`inn:${inn}`) || []
    // Без ИНН — то же нормализованное название у записи тоже без ИНН (с ИНН — другая организация).
    return (simIdx.get(`name:${searchKey(final.name)}`) || []).filter((c) => !digitsOf(c.db.inn))
  }
  if (kind === 'objects') return simIdx.get(`name:${searchKey(final.name)}`) || []
  return []
}

function matchLabel(kind, cur, idx) {
  const d = cur.db
  if (kind === 'kp_rates') {
    return normText(`${idx.cpById.get(d.counterparty_id)?.name || 'подрядчик'} · ${d.item_name} · ${numText(d.price)} ₽ · ${ruDay(d.rate_date)}`)
  }
  if (kind === 'counterparties') return normText(`${d.name}${d.inn ? ` (ИНН ${d.inn})` : ''}${cur.deleted ? ' — удалён' : ''}`)
  if (kind === 'objects') return normText(`${d.name}${d.address ? ` (${d.address})` : ''}`)
  return normText(`${d.item_name} · ${numText(d.price)} ₽ · ${ruDay(d.rate_date)}`)
}

// ── Одна строка ───────────────────────────────────────────────────────────────────────────────────────
const sameList = (a, b) => (a || []).length === (b || []).length && (a || []).every((x, i) => x === b[i])
// Столбцы базы сравниваются как значения; виды работ — как списки (в базе их пишут и «А,Б», и «А, Б»).
const sameDb = (col, a, b) => (col === 'work_type' ? sameList(splitWorkTypes(a), splitWorkTypes(b)) : sameValue(a, b))
const rowError = (col, message) => ({ key: col?.key ?? null, header: col?.header ?? '', message })

// Ячейку не меняли: её текст равен тому, что выгрузка пишет для текущего значения записи.
function cellUnchanged(kind, col, prow, live, idx) {
  if (col.type === 'list') return sameList(prow.values[col.key], splitWorkTypes(live.db.work_type))
  const text = prow.cells[col.key]
  const exported = (col.type === 'longtext' ? normMultiline : normText)(String(cellValue(kind, col, live.db, idx, live.hints)))
  if (col.ref === 'counterparty') {
    const innCell = prow.values.counterparty_inn
    return text === exported && (!innCell || innCell === digitsOf(counterpartyInn(idx, live.db.counterparty_id)))
  }
  return text === exported
}

function groupFor(env, type, text, extra, rowNo) {
  const key = [type, lowRu(text), extra.inn || ''].join('|')
  let g = env.groups.get(key)
  if (!g) {
    g = {
      key, type, typeLabel: REF_TYPE_LABEL[type], text, inn: extra.inn || null, reason: extra.reason,
      candidates: extra.candidates || [], allowText: !!extra.allowText, rowNos: [], choice: null,
    }
    const ch = env.mappings[key]
    if (ch) g.choice = ch
    env.groups.set(key, g)
  }
  if (!g.rowNos.includes(rowNo)) g.rowNos.push(rowNo)
  return g
}

// Выбор пользователя по значению: { id } | { text: true } (только цены СУ-10) | { exclude: true }; негодный выбор — как нет выбора.
function usableChoice(g, env) {
  const ch = g.choice
  if (!ch) return null
  if (ch.exclude) return { exclude: true }
  if (ch.text) return g.allowText ? { text: true } : null
  if (ch.id == null) return null
  if (g.type === 'counterparty') {
    const cp = env.idx.cpById.get(ch.id)
    return cp && !cp.deleted_at ? { id: ch.id } : null
  }
  if (g.type === 'object') return env.idx.objById.has(ch.id) ? { id: ch.id } : null
  if (g.type === 'tender') return env.idx.tenderById.has(ch.id) ? { id: ch.id } : null
  return env.idx.wtById.has(ch.id) ? { id: ch.id } : null
}

function evaluateRow(prow, env) {
  const {
    kind, schema, idx, byCode, present,
  } = env
  const res = {
    rowNo: prow.rowNo, code: prow.code, op: null, id: null, status: 'new', reason: '', errors: [], changes: [], values: {}, expect: null,
    similar: null, excludedBy: null, excludedText: '', pending: [], cells: prow.cells, raws: prow.raws,
  }
  const cur = prow.code ? byCode.get(prow.code) : null
  const errors = []
  if (prow.code) {
    if (!cur) errors.push(rowError(null, 'запись с таким кодом не найдена'))
    else if (cur.deleted) errors.push(rowError(null, 'запись удалена — обновить её нельзя'))
    else if (env.seenCodes.has(prow.code)) errors.push(rowError(null, `код повторяется: запись уже есть в строке ${env.seenCodes.get(prow.code)}`))
    else env.seenCodes.set(prow.code, prow.rowNo)
  }
  const live = cur && !cur.deleted ? cur : null
  const cols = schema.columns.filter((c) => present.has(c.key))

  const waived = new Set()
  if (live) for (const col of cols) if (col.key !== 'code' && col.type !== 'innHelper' && cellUnchanged(kind, col, prow, live, idx)) waived.add(col.key)
  for (const e of prow.errors) if (!(e.key && waived.has(e.key))) errors.push(e)
  const parseFailed = new Set(prow.errors.filter((e) => e.key && !waived.has(e.key)).map((e) => e.key))

  const next = {}
  for (const col of cols) {
    if (col.key === 'code' || col.type === 'innHelper' || waived.has(col.key) || parseFailed.has(col.key)) continue
    const value = prow.values[col.key]
    const text = prow.cells[col.key]
    if (col.type === 'ref') {
      resolveRefCell(col, text, prow, live, next, res, env)
    } else if (col.type === 'list') {
      resolveWorkTypes(col, value, prow, next, res, env)
    } else if (col.type === 'vat') {
      next.vat_rate = value.rate
      next.vat_exempt = value.exempt
    } else if (col.type === 'doc') {
      if (text === '') {
        if (!(live && live.db.s3_document_id)) next.doc_url = null
      } else if (value === FILE_MARK) {
        if (!(live && live.db.s3_document_id)) errors.push(rowError(col, `отметка «${FILE_MARK}» бывает только у строки, к которой уже прикреплён файл`))
      } else {
        next.doc_url = value
        if (live && live.db.s3_document_id) next.s3_document_id = null
      }
    } else if (value == null) {
      if (col.emptyKeeps) {
        if (!live && col.defaultValue != null) next[col.db] = col.defaultValue
      } else next[col.db] = null
    } else {
      next[col.db] = value
    }
  }
  res.errors = errors

  // Значения для записи.
  if (live) {
    const changed = {}
    for (const [c, v] of Object.entries(next)) if (!sameDb(c, v, live.db[c])) changed[c] = v
    res.values = changed
    res.op = 'update'
    res.id = live.code
    res.expect = expectOf(kind, live.raw)
  } else {
    const values = { ...next }
    if (kind === 'supply_rates' && !('source_name' in values)) values.source_name = DEFAULT_SUPPLY_SOURCE
    res.values = values
    res.op = 'insert'
  }
  const final = live ? { ...live.db, ...res.values } : { ...Object.fromEntries(schema.tracked.map((c) => [c, null])), ...res.values }
  res.final = final

  // «Было → станет».
  if (live) {
    const after = { ...live.db, ...res.values }
    for (const col of cols) {
      if (!col.db) continue
      const dbs = Array.isArray(col.db) ? col.db : [col.db]
      if (!dbs.some((c) => c in res.values)) continue
      res.changes.push({
        key: col.key,
        header: col.header,
        before: show(cellValue(kind, col, live.db, idx, live.hints)),
        after: show(cellValue(kind, col, after, idx, {})),
      })
    }
  }
  return res
}

function resolveRefCell(col, text, prow, live, next, res, env) {
  const { kind, idx } = env
  const supply = kind === 'supply_rates'
  const idCol = Array.isArray(col.db) ? col.db[0] : col.db
  const labelCol = Array.isArray(col.db) ? col.db[1] : null
  const setTo = (id, label) => {
    next[idCol] = id
    if (labelCol) next[labelCol] = label
  }
  if (!text) {
    setTo(null, null)
    return
  }
  const extra = { allowText: !!col.allowText }
  let objectId = null
  if (col.ref === 'counterparty') extra.inn = prow.values.counterparty_inn
  // Тендер ищется на объекте строки: объект — уже распознанный или выбранный, а у ячейки без изменений — текущий.
  else if (col.ref === 'tender') objectId = ('object_id' in next ? next.object_id : live?.db.object_id) || null
  // Одно и то же значение встречается в сотнях строк: распознаём один раз.
  const cacheKey = [col.ref, text, extra.inn || '', objectId || ''].join('\u0001')
  let rec = env.recognized.get(cacheKey)
  if (!rec) {
    if (col.ref === 'counterparty') rec = recognizeCounterparty(idx, text, extra.inn)
    else if (col.ref === 'object') rec = recognizeObject(idx, text)
    else rec = recognizeTender(idx, text, objectId)
    env.recognized.set(cacheKey, rec)
  }
  if (rec.status === 'found') {
    setTo(rec.item.id, supply ? text : null)
    return
  }
  const g = groupFor(env, col.ref, text, {
    ...extra, reason: rec.status === 'many' ? 'найдено несколько подходящих' : 'не найдено в портале', candidates: rec.candidates,
  }, prow.rowNo)
  const ch = usableChoice(g, env)
  if (!ch) {
    res.pending.push(g.key)
    return
  }
  if (ch.exclude) {
    res.excludedBy = res.excludedBy || 'value'
    res.excludedText = res.excludedText || `значение «${text}» не загружать`
    return
  }
  if (ch.text) setTo(null, text)
  else setTo(ch.id, supply ? text : null)
}

function resolveWorkTypes(col, items, prow, next, res, env) {
  const names = []
  let blocked = false
  for (const item of items || []) {
    const rec = recognizeWorkType(env.idx, item)
    if (rec.status === 'found') {
      names.push(rec.item.name)
      continue
    }
    const g = groupFor(env, 'workType', item, { reason: 'нет в справочнике видов работ', candidates: rec.candidates }, prow.rowNo)
    const ch = usableChoice(g, env)
    if (!ch) {
      blocked = true
      if (!res.pending.includes(g.key)) res.pending.push(g.key)
    } else if (ch.exclude) {
      res.excludedBy = res.excludedBy || 'value'
      res.excludedText = res.excludedText || `значение «${item}» не загружать`
    } else {
      names.push(env.idx.wtById.get(ch.id).name)
    }
  }
  if (blocked) return
  const unique = names.filter((n, i) => names.indexOf(n) === i)
  next[col.db] = unique.length ? unique.join(', ') : null
}

// ── Предупреждения о побочных действиях ───────────────────────────────────────────────────────────────
function buildWarnings(kind, rows, env, accountCounts) {
  const out = []
  const active = (r) => r.status === 'new' || r.status === 'update'
  if (kind === 'counterparties') {
    const accountsOf = (r) => {
      if (!accountCounts) return null
      const own = Number(accountCounts[r.id] ?? 0)
      const inn = digitsOf(r.final.inn)
      const dups = inn ? (env.idx.cpByInn.get(inn) || []).filter((c) => c.id !== r.id) : []
      return own + dups.reduce((s, c) => s + Number(accountCounts[c.id] ?? 0), 0)
    }
    const toBl = rows.filter((r) => r.status === 'update' && r.values.status === 'blacklist')
    if (toBl.length) {
      const items = toBl.map((r) => ({ rowNo: r.rowNo, code: r.id, name: r.final.name, inn: r.final.inn, accounts: accountsOf(r) }))
      const total = accountCounts ? items.reduce((s, i) => s + i.accounts, 0) : null
      out.push({
        code: 'blacklist_update', level: 'warn', rowNos: toBl.map((r) => r.rowNo), items,
        text: `В «Чёрный список» переходит контрагентов: ${toBl.length}${total != null ? `; под блокировку попадёт учёток: ${total}` : ''}. `
          + 'Блокируются все учётки подрядчика и дублей с тем же ИНН, сеансы завершаются; снятие статуса и отмена загрузки блокировку не снимают.',
      })
    }
    const newBl = rows.filter((r) => r.status === 'new' && r.values.status === 'blacklist')
    if (newBl.length) {
      out.push({
        code: 'blacklist_new', level: 'warn', rowNos: newBl.map((r) => r.rowNo),
        items: newBl.map((r) => ({ rowNo: r.rowNo, name: r.final.name, inn: r.final.inn })),
        text: `Новых контрагентов со статусом «Чёрный список»: ${newBl.length}. Учётки дублей с тем же ИНН не блокируются — переведите дубль в ЧС отдельно.`,
      })
    }
  }
  if (kind === 'objects') {
    const changed = rows.filter((r) => r.status === 'update' && 'status' in r.values)
    if (changed.length) {
      const items = changed.map((r) => ({ rowNo: r.rowNo, code: r.id, name: r.final.name, tenders: env.idx.tendersByObject.get(r.id) || 0 }))
      const total = items.reduce((s, i) => s + i.tenders, 0)
      out.push({
        code: 'object_status', level: 'warn', rowNos: changed.map((r) => r.rowNo), items, tenders: total,
        text: `Смена статуса перепишет отдел у ${total} ${total % 10 === 1 && total % 100 !== 11 ? 'тендера' : 'тендеров'} (объектов: ${changed.length}). `
          + 'Отмена загрузки вернёт статус, но отделы перепишутся снова.',
      })
    }
    const renamed = rows.filter((r) => r.status === 'update' && 'name' in r.values)
    if (renamed.length) {
      out.push({
        code: 'object_rename', level: 'info', rowNos: renamed.map((r) => r.rowNo),
        text: `Переименование объектов: ${renamed.length}. Объект встанет в очередь Signal, названия в реестре СУ-10 пересчитаются.`,
      })
    }
  }
  if (kind === 'kp_rates') {
    const unlink = rows.filter((r) => active(r) && r.values.s3_document_id === null)
    if (unlink.length) {
      out.push({
        code: 'kp_file_unlink', level: 'info', rowNos: unlink.map((r) => r.rowNo),
        text: `У строк: ${unlink.length} новая ссылка заменит файл документа — файл откроется от строки (сам файл останется в хранилище).`,
      })
    }
  }
  return out
}

// ── План целиком ──────────────────────────────────────────────────────────────────────────────────────
// input: { kind, parsed (результат parseRefWorkbook), current (строки справочника из базы), refs, choices, accountCounts,
// fileName, includeUnchanged }.
// choices: { mappings: { [ключ значения]: { id } | { text: true } | { exclude: true } }, excluded: [номера строк] («не загружать»),
// skipSimilar: [номера строк] («не добавлять») }. accountCounts — { id контрагента: число учёток } (необязательно).
export function planRefImport(input) {
  const {
    kind, parsed, current = [], refs = {}, choices = {}, accountCounts = null, fileName = '', includeUnchanged = false,
  } = input
  const schema = schemaOf(kind)
  const idx = buildRefIndex(refs)
  const currentList = current.map((raw) => readCurrent(kind, raw)).filter((c) => c.code)
  const byCode = new Map(currentList.map((c) => [c.code, c]))
  const env = {
    kind, schema, idx, byCode, present: new Set(parsed.present), mappings: choices.mappings || {}, groups: new Map(), seenCodes: new Map(),
    recognized: new Map(),
  }
  const excludedRows = rowSet(choices.excluded)
  const skipSimilar = rowSet(choices.skipSimilar)

  const rows = parsed.rows.map((prow) => evaluateRow(prow, env))

  // Выбор «не загружать» у строки.
  for (const r of rows) {
    if (excludedRows.has(r.rowNo)) {
      r.excludedBy = 'row'
      r.excludedText = 'не загружать (отмечено в окне)'
    }
  }
  const eligible = (r) => !r.excludedBy && !r.errors.length && !r.pending.length

  // Цены СУ-10: ключ уникального индекса — повторы внутри файла и коллизии обновлений ошибки, точный повтор без кода —
  // принудительное исключение «уже в реестре».
  if (kind === 'supply_rates') {
    const moving = rows.filter((r) => r.op === 'update' && eligible(r) && Object.keys(r.values).length)
    const movingCodes = new Set(moving.map((r) => r.id))
    const claimed = new Map()
    for (const cur of currentList) if (!movingCodes.has(cur.code) && cur.db.price != null) claimed.set(supplyKey(cur.db), { code: cur.code, label: matchLabel(kind, cur, idx) })
    for (const r of moving) {
      const key = supplyKey(r.final)
      const owner = claimed.get(key)
      if (owner && owner.code !== r.id) {
        r.errors.push(rowError(null, owner.rowNo ? `такая же цена уже в строке ${owner.rowNo} файла` : `такая цена уже есть в реестре: ${owner.label}`))
      } else claimed.set(key, { code: r.id, rowNo: r.rowNo })
    }
    for (const r of rows) {
      if (r.op !== 'insert' || !eligible(r)) continue
      const key = supplyKey(r.final)
      const owner = claimed.get(key)
      if (!owner) {
        claimed.set(key, { rowNo: r.rowNo })
      } else if (owner.rowNo) {
        r.errors.push(rowError(null, `повтор строки ${owner.rowNo} файла: то же наименование, единица, цена, дата, объект и источник`))
      } else {
        r.similar = { matches: [{ code: owner.code, label: owner.label, deleted: false }], forced: true }
        r.excludedBy = 'exists'
        r.excludedText = `уже в реестре: ${owner.label}`
      }
    }
  } else {
    // Похожие записи — только для новых строк (без кода).
    const simIdx = similarIndex(kind, currentList)
    for (const r of rows) {
      if (r.op !== 'insert' || !eligible(r)) continue
      const matches = similarMatches(kind, r.final, simIdx)
      if (!matches.length) continue
      r.similar = { matches: matches.slice(0, 5).map((m) => ({ code: m.code, label: matchLabel(kind, m, idx), deleted: !!m.deleted })), forced: false }
      if (skipSimilar.has(r.rowNo)) {
        r.excludedBy = 'similar'
        r.excludedText = 'не добавлять: похожее уже есть'
      }
    }
  }

  // Статусы и причины.
  for (const r of rows) {
    const errText = r.errors.map((e) => `${e.header ? `${e.header}: ` : ''}${e.message}`).join('; ')
    if (r.excludedBy) {
      r.status = 'excluded'
      r.reason = r.excludedText + (r.errors.length ? ` (ошибка: ${errText})` : '')
    } else if (r.errors.length) {
      r.status = 'error'
      r.reason = errText
    } else if (r.op === 'update') {
      r.status = Object.keys(r.values).length || r.pending.length ? 'update' : 'same'
      if (r.status === 'update') {
        r.reason = r.changes.length ? `Изменится: ${r.changes.map((c) => `${c.header}: ${dash(c.before)} → ${dash(c.after)}`).join('; ')}` : ''
      }
    } else {
      r.status = 'new'
      if (r.similar) r.reason = `Похожее уже есть: ${r.similar.matches.map((m) => m.label).join('; ')}`
    }
  }

  // Значения ссылок, которые надо сопоставить: открыта группа, если выбора нет и есть строка, не отмеченная «не загружать».
  const rowByNo = new Map(rows.map((r) => [r.rowNo, r]))
  const unmatched = [...env.groups.values()].map((g) => {
    const live = g.rowNos.filter((n) => rowByNo.get(n).excludedBy !== 'row')
    const choice = usableChoice(g, env)
    return {
      key: g.key, type: g.type, typeLabel: g.typeLabel, text: g.text, inn: g.inn, reason: g.reason, candidates: g.candidates, allowText: g.allowText, rowNos: g.rowNos, count: live.length,
      choice, open: !choice && live.length > 0,
    }
  }).filter((g) => g.count > 0)
    .sort((a, b) => REF_TYPE_ORDER.indexOf(a.type) - REF_TYPE_ORDER.indexOf(b.type) || b.count - a.count || a.text.localeCompare(b.text, 'ru'))

  const count = (status) => rows.filter((r) => r.status === status).length
  const summary = {
    total: rows.length,
    new: count('new'),
    update: count('update'),
    same: count('same'),
    error: count('error'),
    similar: rows.filter((r) => r.similar).length,
    excluded: count('excluded'),
  }
  const blockers = []
  if (summary.error) blockers.push(`ошибок: ${summary.error}`)
  const open = unmatched.filter((g) => g.open)
  if (open.length) blockers.push(`не сопоставлено значений: ${open.length}`)
  if (summary.total > REF_ROWS_MAX) blockers.push(`строк больше ${REF_ROWS_MAX}`)
  if (!blockers.length && !summary.new && !summary.update) blockers.push('нечего записывать: новых и изменяемых строк нет')
  const canApply = blockers.length === 0

  const plan = {
    kind,
    columns: parsed.columns,
    rows,
    unmatched,
    warnings: buildWarnings(kind, rows, env, accountCounts),
    summary,
    canApply,
    blockers,
    payload: null,
  }
  if (canApply) plan.payload = buildApplyPayload(plan, fileName, { includeUnchanged })
  return plan
}

// Итог одной строкой для окна: «новых 3 · изменится 2 · без изменений 5 · ошибок 0 · похожих 1 · исключено 0».
export const summaryText = (s) => `новых ${s.new} · изменится ${s.update} · без изменений ${s.same} · ошибок ${s.error} · похожих ${s.similar} · исключено ${s.excluded}`

// Готовый вызов ref_exchange_apply: p_kind, p_file, p_rows по контракту этапов 1 и 2.
// rowNos[i] — номер строки Excel для p_rows[i] (сервер называет строку номером в p_rows, с 1: ref_exchange_row: <№>: …).
// Строки «без изменений» в p_rows не входят (includeUnchanged: true — войдут как update с пустыми values).
export function buildApplyPayload(plan, fileName = '', opts = {}) {
  const rows = []
  const rowNos = []
  for (const r of plan.rows) {
    if (r.status === 'new') rows.push({ op: 'insert', values: r.values })
    else if (r.status === 'update') rows.push({ op: 'update', id: r.id, values: r.values, expect: r.expect })
    else if (r.status === 'same' && opts.includeUnchanged) rows.push({ op: 'update', id: r.id, values: {}, expect: r.expect })
    else continue
    rowNos.push(r.rowNo)
  }
  const file = { name: String(fileName || 'файл').slice(0, 500), rows_total: plan.summary.total, excluded: plan.summary.excluded }
  return {
    kind: plan.kind,
    file,
    rows,
    rowNos,
    unchanged: plan.summary.same,
    rpcArgs: { p_kind: plan.kind, p_file: file, p_rows: rows },
  }
}

// Номер строки Excel по сообщению сервера «ref_exchange_row: <номер в p_rows>: …»; нет — null.
export function fileRowOfServerError(payload, message) {
  const m = /ref_exchange_row:\s*(\d+)/.exec(String(message || ''))
  return m ? (payload?.rowNos?.[Number(m[1]) - 1] ?? null) : null
}


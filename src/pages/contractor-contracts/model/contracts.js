// Правила раздела «Договоры»: состав ПДЦ, акты, заявки, итоги и НДС (§3–§4 плана). Чистые функции: без React и запросов.
import {
  DOC_TYPE, branchChain, buildDocIndex, currentTerms, flattenTree, isCompleted, isLive, liveExtraBranches, registryAmount,
} from '../../../utils/contractAmendments.js'
import { NO_DS_NUMBER } from '../../../utils/contractDocId.js'
import { amendmentLabel } from '../../../utils/dcRequestContracts.js'
import { fromQtyUnits, lineAmount, mulDiv, toKopecks, vatIn, vatOnTop } from './money.js'
import { nextPeriod, parseQty, shiftPeriod, todayIso } from './format.js'

// Статус портала → статус раздела. Остальные документы не показываются.
const STATUS = { awaiting_paper_sign: 'signing', paused: 'paused', completed: 'signed' }
const NO_OBJECT = 'Объект не указан'

const dsName = (number) => amendmentLabel({ contract_number: number })

// ── Договоры ────────────────────────────────────────────────────────────────

// Ставка и признак НДС документа по правилу функции базы psdc_document_vat: договор и доп. работы берут свои,
// ДС на изменение — своё, только если меняет это поле, иначе значение изменяемого документа. Так же наследуется валюта.
const TERMS = ['vat_rate', 'amount_includes_vat', 'currency']
function documentTerms(document, index) {
  let current = document
  const terms = {}
  const seen = new Set()
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    const own = current.record_type !== DOC_TYPE.CHANGE || !current.parent_contract_id
    const changed = current.changed_fields || []
    for (const field of TERMS) if (terms[field] === undefined && (own || changed.includes(field))) terms[field] = current[field] ?? null
    if (own) break
    current = index.byId.get(current.parent_contract_id)
  }
  const { vat_rate: rate, amount_includes_vat: included, currency } = terms
  return { vat: { vatRate: rate == null || rate === '' ? null : Number(rate), vatIncluded: included !== false }, currency }
}

// Часть ПДЦ из одной ветки: основной договор или ветка доп. работ.
function branchPart(base, index) {
  const chain = branchChain(base, index)
  let end = 1
  while (end < chain.length && isCompleted(chain[end])) end += 1
  const done = chain.slice(0, end)
  let at = done.length - 1
  while (at >= 0 && !done[at].psdc_applied_id) at -= 1
  const chosen = at >= 0 ? done[at] : null
  const extra = base.record_type === DOC_TYPE.EXTRA

  const name = extra ? `${dsName(base.contract_number)}, дополнительные работы` : 'Основной договор'
  const revised = chosen && chosen.id !== base.id
  const document = chosen || base
  const terms = documentTerms(document, index)
  const ref = {
    key: base.id,
    label: revised ? `${name}, ПДЦ в редакции ${dsName(chosen.contract_number)}` : name,
    documentId: document.id,
    psdcId: chosen ? chosen.psdc_applied_id : null,
    total: chosen ? toKopecks(chosen.psdc_total) : null,
    ...terms.vat,
    changeNumber: chosen?.record_type === DOC_TYPE.CHANGE ? chosen.contract_number || NO_DS_NUMBER : null,
  }
  const number = base.contract_number || ''
  // Без ПДЦ названа сама часть; с ПДЦ — ДС после выбранного документа, изменившие цену, НДС или валюту.
  const gaps = chosen
    ? done.slice(at + 1).flatMap((d) => {
      const changed = d.changed_fields || []
      const what = [changed.includes('contract_amount') && 'price', TERMS.some((field) => changed.includes(field)) && 'terms'].filter(Boolean)
      return what.length ? [{ number: d.contract_number || '', reason: `${what.join('-')}-changed` }] : []
    })
    : [{ number: extra ? number : null, reason: 'no-pdc' }]
  return { number, ref, gaps, currency: chosen ? terms.currency || 'RUB' : null }
}

export const gapName = (number) => (number == null ? 'основной договор' : dsName(number))
const GAP_WORDS = {
  'price-changed': 'изменило цену', 'terms-changed': 'изменило НДС или валюту', 'price-terms-changed': 'изменило цену, НДС или валюту',
}
/** Пропуск «ПДЦ неполная» словами — на экране и в выгрузках. */
export const gapText = ({ number, reason, currency }) => {
  if (reason === 'no-pdc') return `${gapName(number)} — ПДЦ не загружена`
  if (reason === 'other-currency') return `${gapName(number)} — ПДЦ в другой валюте (${currency}), в суммы не входит`
  return `${gapName(number)} ${GAP_WORDS[reason]}, ПДЦ ещё не обновлена`
}

function buildContract(root, index, engineers) {
  const { view } = currentTerms(root, index)
  const tree = flattenTree(root, index).map((node) => node.doc)
  const branches = [root, ...liveExtraBranches(root, index).filter(isCompleted)].map((base) => branchPart(base, index))
  // Суммы в разных валютах не складываются: валюта договора — первой части с ПДЦ (основная впереди), часть в другой
  // остаётся без своей ПДЦ и названа в «ПДЦ неполная».
  const currency = branches.find((b) => b.currency)?.currency
  for (const branch of branches) {
    if (!branch.currency || branch.currency === currency) continue
    branch.ref = { ...branch.ref, psdcId: null, total: null, otherCurrency: branch.currency }
    branch.gaps = [{ number: branch.number, reason: 'other-currency', currency: branch.currency }]
  }
  const refs = branches.map((b) => b.ref)
  const amount = registryAmount(root, index)
  return {
    id: root.id,
    number: root.contract_number || '',
    date: root.contract_date || '',
    status: STATUS[root.status],
    // Суммы ПДЦ — в валюте её документа; без ПДЦ — в действующей, вместе с суммой договора.
    currency: currency || view.currency || 'RUB',
    object: { id: root.object_id || null, name: root.objects?.name || NO_OBJECT, address: root.objects?.address || '' },
    subject: view.work_name || '',
    start: view.work_start_date || '',
    end: view.work_end_date || '',
    engineer: engineers.get(root.tender_id) || null,
    amount: amount == null ? null : toKopecks(amount),
    refs,
    pending: tree.filter((d) => STATUS[d.status] === 'signing' || STATUS[d.status] === 'paused')
      .map((d) => ({ number: d.contract_number || '', status: STATUS[d.status] })),
    // Нет ни одной ПДЦ — это не «ПДЦ неполная»: показывается сумма договора.
    gaps: refs.some((ref) => ref.psdcId) ? branches.flatMap((b) => b.gaps) : [],
    docs: [root, ...tree.filter((d) => STATUS[d.status])].map((d) => ({ id: d.id, number: d.contract_number || '' })),
  }
}

/**
 * Ответ loadContracts → видимые договоры, по порядку ID портала.
 *
 * Contract: id, number, date (пусто — ''), status: 'signing' | 'signed' | 'paused', currency,
 * object: { id (null — без объекта), name, address }, subject, start, end, engineer: { name, phone } | null,
 * amount (сумма договора в копейках, null — суммы нет),
 * refs: PartRef[] — основная часть и завершённые ветки доп. работ: { key (ID основания ветки), label, documentId,
 *   psdcId | null, total: копейки | null, vatRate, vatIncluded, changeNumber: № ДС на изменение, чья ПДЦ взята, | null,
 *   otherCurrency — только у части с ПДЦ в чужой валюте: psdcId и total у неё null },
 * pending: [{ number, status: 'signing' | 'paused' }] — ДС вне сумм,
 * gaps: [{ number: № ДС | null — основной договор, reason: 'no-pdc' | 'price-changed' | 'terms-changed' |
 *   'price-terms-changed' | 'other-currency', currency — у последней }] — непустой список значит «ПДЦ неполная»,
 * docs: [{ id, number }] — документы с файлами: первым сам договор, затем видимые ДС.
 */
export function buildContracts({ docs, engineers }) {
  const index = buildDocIndex(docs)
  return docs
    .filter((d) => d.record_type === DOC_TYPE.CONTRACT && STATUS[d.status] && isLive(d))
    .sort((a, b) => Number(a.display_id) - Number(b.display_id))
    .map((root) => buildContract(root, index, engineers))
}

// ── Итоги и НДС ─────────────────────────────────────────────────────────────

// null — «неизвестно», и такой остаётся вся сумма.
const add = (a, b) => (a == null || b == null ? null : a + b)

// Итоги сумм с одним режимом и ставкой. own — суммы так, как заданы цены (с НДС или без).
function groupTotals({ rate, included }, sums, number, currency) {
  const mode = included && rate !== 0 ? 'with' : 'without'
  const net = (value) => {
    if (value == null || mode === 'without' || value === 0) return value
    return rate == null ? null : value - vatIn(value, rate)
  }
  const { own, materials, works, done } = sums
  let vat = 0
  if (rate == null) vat = null
  else if (rate !== 0) vat = included ? vatIn(own, rate) : vatOnTop(own, rate)
  return {
    mode, rate, currency, own,
    net: mode === 'without' ? own : rate == null ? null : own - vat,
    vat,
    gross: mode === 'with' ? own : add(own, vat),
    materials, works, done,
    unknown: rate == null ? [number] : [],
    netMaterials: net(materials),
    netDone: net(done),
  }
}

/**
 * Сложение итогов (объект, реестр, справка КС-3). Правила смешанного НДС и валют — только здесь.
 *
 * Totals: mode: 'with' (цены с НДС) | 'without' | 'mixed', rate: общая ставка | null, currency,
 * own — сумма в режиме цен; net — без НДС, vat — НДС, gross — всего; materials, works — материалы и работы; done —
 * предъявлено. Всё в копейках, null — неизвестно; unknown — номера договоров без ставки НДС.
 * При разных режимах own = null, а materials, works и done приведены к «без НДС»: главная сумма — net.
 * Разные валюты не складываются: currency и все суммы — null. Пустой список — null.
 */
export function sumTotals(list) {
  const items = list.filter(Boolean)
  if (!items.length) return null
  const same = (key) => (items.every((t) => t[key] === items[0][key]) ? items[0][key] : undefined)
  const mode = same('mode') ?? 'mixed'
  const currency = same('currency') ?? null
  const total = (key) => (currency == null ? null : items.reduce((sum, t) => add(sum, t[key]), 0))
  const mixed = mode === 'mixed'
  const net = total('net')
  const materials = total(mixed ? 'netMaterials' : 'materials')
  return {
    mode,
    rate: same('rate') ?? null,
    currency,
    own: mixed ? null : total('own'),
    net,
    vat: total('vat'),
    gross: total('gross'),
    materials,
    works: mixed ? add(net, materials == null ? null : -materials) : total('works'),
    done: total(mixed ? 'netDone' : 'done'),
    unknown: [...new Set(items.flatMap((t) => t.unknown))],
    netMaterials: total('netMaterials'),
    netDone: total('netDone'),
  }
}

// Суммы с НДС-режимом каждой → итоги: НДС считается по сумме группы с одним режимом и ставкой, не построчно.
function totalsByVat(entries, number, currency) {
  const groups = new Map()
  for (const { vat, own, materials, works, done } of entries) {
    const key = `${vat.included}:${vat.rate}`
    const group = groups.get(key)
    if (!group) groups.set(key, { vat, sums: { own, materials, works, done } })
    else {
      const s = group.sums
      group.sums = { own: add(s.own, own), materials: add(s.materials, materials), works: add(s.works, works), done: add(s.done, done) }
    }
  }
  return sumTotals([...groups.values()].map((g) => groupTotals(g.vat, g.sums, number, currency)))
}

/** Стоимость материалов СУ-10 (ДМ): в materials итогов они не входят, а НДС и режим цен — по тем же правилам. */
export function dmTotalsOf(derived, rows) {
  return totalsByVat(rows.filter((row) => row.dm).map((row) => (
    { vat: derived.vatOf(row.partKey), own: row.matCost, materials: row.matCost, works: 0, done: 0 }
  )), derived.contract.number, derived.contract.currency)
}

/** Итоги строк одного договора (часть, раздел, отобранные): материалы без ДМ, работы, всего и предъявленное по ним. */
export function totalsOf(derived, rows) {
  const entries = rows.map((row) => ({
    vat: derived.vatOf(row.partKey), own: row.total, materials: row.dm ? 0 : row.matCost, works: row.workCost, done: derived.presentedAmount(row.id),
  }))
  if (!entries.length) entries.push({ vat: derived.vatOf(), own: 0, materials: 0, works: 0, done: 0 })
  return totalsByVat(entries, derived.contract.number, derived.contract.currency)
}

// ── Договор с актами и заявками ─────────────────────────────────────────────

const push = (map, key, value) => {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

// Число с 5 знаками (из снимка строки или разобранного ввода) → стотысячные: без разбора строки базы, в актах большого
// договора таких строк сотни тысяч.
const unitsOf = (volume) => Math.round(volume * 1e5)

// Введённое в черновик → стотысячные; пусто — 0, не число — NaN.
const typedUnits = (value) => (value ? unitsOf(parseQty(value)) : 0)

/**
 * Всё, что экраны знают о договоре. parts — части всех refs с psdcId в порядке refs (null — ещё не прочитаны),
 * drafts — { acts, requests } этого договора (можно не передавать).
 *
 * → Derived:
 *   parts — прочитанные части в порядке refs, пока не читали — пустой список (из них названия и порядок разделов);
 *   loaded — части прочитаны (или читать нечего); rows, byId, rowsBySection (строки самого раздела),
 *   subtreeRows (вместе с вложенными разделами); pdc: Totals | null — по refs, done внутри — предъявлено;
 *   done — то же число; finished — всё предъявлено; incomplete — «ПДЦ неполная»; draftAct;
 *   presented(rowId, before), ordered(rowId, skip), drafted(rowId) — количества числом;
 *   presentedUnits, orderedUnits — те же в стотысячных; presentedAmount(rowId, before) — копейки;
 *   actLines(act), requestLines(request) — строки документа (у предъявленного и отправленного — снимок);
 *   actTotals(act), requestTotals(request) — Totals; ks3(act) → { period, year, start }.
 * Строка акта: documentId, psdcRowId, logicalLineId, volume, number (№ позиции), name, unit, isCustomerMaterial, volumePdc,
 * unitPrice, vatRate, vatIncluded, amount, source. Строка заявки — те же поля, где volume — количество материала,
 * volumePdc — его количество по ПДЦ, unitPrice — цена единицы материала, и ещё material, maker.
 */
export function derive(contract, parts, drafts) {
  const acts = [...(drafts?.acts || [])].sort((a, b) => a.number - b.number)
  const requests = drafts?.requests || []
  const presentedActs = acts.filter((a) => a.state === 'presented')

  const rows = []
  const byId = new Map()
  const rowsBySection = new Map()
  const subtreeRows = new Map()
  const partByKey = new Map()
  for (const part of parts || []) {
    partByKey.set(part.ref.key, part)
    const parentOf = new Map(part.sections.map((s) => [s.id, s.parentId]))
    for (const row of part.rows) {
      rows.push(row)
      byId.set(row.id, row)
      push(rowsBySection, row.sectionId, row)
      for (let id = row.sectionId; id; id = parentOf.get(id)) push(subtreeRows, id, row)
    }
  }
  const refs = contract.refs.filter((ref) => ref.psdcId)
  const loaded = refs.every((ref) => partByKey.has(ref.key))
  // У прочитанной части режим НДС — из снимка ПСДЦ, у непрочитанной — из документов.
  const vatByKey = new Map(contract.refs.map((ref) => [ref.key, partByKey.get(ref.key)?.vat || { rate: ref.vatRate, included: ref.vatIncluded }]))
  // Без аргумента — режим первой части: им подписываются пустые итоги.
  const vatOf = (partKey) => vatByKey.get(partKey) || vatByKey.get((refs[0] || contract.refs[0]).key)

  const presentedByRow = new Map()
  const doneByDocument = new Map()
  for (const act of presentedActs) {
    for (const line of act.lines) {
      push(presentedByRow, line.psdcRowId, { number: act.number, units: unitsOf(line.volume), amount: line.amount })
      doneByDocument.set(line.documentId, (doneByDocument.get(line.documentId) || 0) + line.amount)
    }
  }
  const earlier = (rowId, before, key) => (presentedByRow.get(rowId) || []).reduce((sum, x) => (x.number < before ? sum + x[key] : sum), 0)
  const presentedUnits = (rowId, before = Infinity) => earlier(rowId, before, 'units')
  const presentedAmount = (rowId, before = Infinity) => earlier(rowId, before, 'amount')

  const orderedByRow = new Map()
  const draftedByRow = new Map()
  for (const request of requests) {
    if (request.state === 'sent') {
      for (const line of request.lines) push(orderedByRow, line.psdcRowId, { number: request.number, units: unitsOf(line.volume) })
    } else {
      for (const [rowId, value] of Object.entries(request.input || {})) {
        const units = typedUnits(value)
        if (units > 0) draftedByRow.set(rowId, (draftedByRow.get(rowId) || 0) + units)
      }
    }
  }
  // Заказано раньше: черновик видит все отправленные, отправленная заявка — только заявки до неё.
  const orderedUnits = (rowId, skip = null) => (orderedByRow.get(rowId) || []).reduce((sum, x) => (
    !skip || (x.number !== skip.number && (skip.state === 'draft' || x.number < skip.number)) ? sum + x.units : sum), 0)

  const lineOf = (row) => {
    const { rate, included } = vatOf(row.partKey)
    return {
      documentId: row.documentId, psdcRowId: row.id, logicalLineId: row.logicalLineId, number: row.code, name: row.name, unit: row.unit,
      isCustomerMaterial: row.dm, vatRate: rate, vatIncluded: included,
    }
  }
  const actLines = (act) => {
    if (act.state === 'presented') return act.lines
    const lines = []
    for (const row of rows) {
      const units = typedUnits(act.input?.[row.id])
      if (!(units > 0)) continue
      const total = presentedUnits(row.id, act.number) + units
      // Нарастающим итогом, а закрывающая объём строка забирает остаток стоимости позиции: сумма актов равна строке ПДЦ.
      const upTo = total === row.volumeUnits ? row.total : lineAmount(total, row.unitPrice)
      lines.push({
        ...lineOf(row), volume: fromQtyUnits(units), volumePdc: row.volume, unitPrice: row.unitPrice,
        amount: upTo - presentedAmount(row.id, act.number), source: act.sources?.[row.id] || 'manual',
      })
    }
    return lines
  }
  const requestLines = (request) => {
    if (request.state === 'sent') return request.lines
    const lines = []
    for (const row of rows) {
      const units = typedUnits(request.input?.[row.id])
      if (!(units > 0)) continue
      lines.push({
        ...lineOf(row), volume: fromQtyUnits(units), volumePdc: row.need, unitPrice: row.matUnitPrice, material: row.material, maker: row.maker,
        // Из точных чисел: цена единицы материала округлена и на всём количестве дала бы не ту сумму.
        amount: row.needUnits ? mulDiv(row.matCost, units, row.needUnits) : 0,
      })
    }
    return lines
  }
  const linesTotals = (lines, sums) => totalsByVat(
    lines.length
      ? lines.map((line) => ({ vat: { rate: line.vatRate, included: line.vatIncluded }, own: line.amount, ...sums(line.amount) }))
      : [{ vat: vatOf(), own: 0, ...sums(0) }],
    contract.number, contract.currency,
  )
  const actTotals = (act) => linesTotals(actLines(act), () => ({ materials: null, works: null, done: null }))
  const requestTotals = (request) => linesTotals(requestLines(request), (amount) => ({ materials: amount, works: 0, done: null }))

  const ks3 = (act) => {
    const period = actTotals(act)
    const prior = presentedActs.filter((a) => a.number < act.number)
    const year = act.periodFrom.slice(0, 4)
    return {
      period,
      year: sumTotals([...prior.filter((a) => a.periodFrom.slice(0, 4) === year).map(actTotals), period]),
      start: sumTotals([...prior.map(actTotals), period]),
    }
  }

  const pdc = refs.length ? totalsByVat(refs.map((ref) => {
    const part = partByKey.get(ref.key)
    let materials = null
    let works = null
    if (part) {
      materials = 0
      works = 0
      for (const row of part.rows) {
        if (!row.dm) materials += row.matCost
        works += row.workCost
      }
    }
    return { vat: vatOf(ref.key), own: part ? part.total : ref.total, materials, works, done: doneByDocument.get(ref.documentId) || 0 }
  }), contract.number, contract.currency) : null

  return {
    contract, parts: parts || [], loaded, rows, byId, rowsBySection, subtreeRows, pdc,
    done: pdc ? pdc.done : 0,
    // По объёмам, а не по деньгам: цены бывают отрицательными.
    finished: loaded && presentedActs.length > 0 && rows.every((r) => r.volumeUnits <= 0 || presentedUnits(r.id) >= r.volumeUnits),
    incomplete: contract.gaps.length > 0,
    draftAct: acts.find((a) => a.state === 'draft') || null,
    lastPeriod: presentedActs.at(-1)?.periodFrom.slice(0, 7) || null,
    vatOf, presentedUnits, presentedAmount, orderedUnits,
    presented: (rowId, before) => fromQtyUnits(presentedUnits(rowId, before)),
    ordered: (rowId, skip) => fromQtyUnits(orderedUnits(rowId, skip)),
    drafted: (rowId) => fromQtyUnits(draftedByRow.get(rowId) || 0),
    actLines, actTotals, requestLines, requestTotals, ks3,
  }
}

// ── Черновики ───────────────────────────────────────────────────────────────

// count — позиций с количеством; over — больше, чем осталось по ПДЦ; bad — не число.
function checkInput(derived, input, total, over) {
  const out = { count: 0, total, over: [], bad: [] }
  for (const row of derived.rows) {
    const units = typedUnits(input?.[row.id])
    if (Number.isNaN(units)) out.bad.push(row.id)
    else if (units) {
      out.count += 1
      if (over(row, units)) out.over.push(row.id)
    }
  }
  return out
}
export const checkAct = (derived, act) => checkInput(derived, act.input, derived.actTotals(act),
  (row, units) => derived.presentedUnits(row.id, act.number) + units > row.volumeUnits)
export const checkRequest = (derived, request) => checkInput(derived, request.input, derived.requestTotals(request),
  (row, units) => derived.orderedUnits(row.id, request) + units > row.needUnits)

// Почему нельзя начать новый акт или заявку; пусто — можно.
function commonBlock(contract, derived, what) {
  if (contract.status === 'signing') return `${what} — после подписания договора`
  if (!derived.pdc) return 'Нет ПДЦ договора'
  return derived.loaded ? '' : 'ПДЦ ещё не прочитана'
}
export function actBlock(contract, derived) {
  const block = commonBlock(contract, derived, 'Акты')
  if (block) return block
  if (derived.draftAct) return `Сначала предъявите или удалите черновик акта № ${derived.draftAct.number}`
  return derived.finished ? 'Работы по ПДЦ предъявлены полностью' : ''
}
export const requestBlock = (contract, derived) => commonBlock(contract, derived, 'Заявки')

export const WAYS = {
  rp: { short: 'По РП', title: 'Оплата по РП или средствами подрядчика', text: 'Счёт у поставщика запрашиваете вы и прикладываете его к заявке.' },
  su10: { short: 'Силами СУ-10', title: 'Силами ООО «СУ-10»', text: 'Закупает и оплачивает генподрядчик, счёт запрашивает его снабжение.' },
}

// Чего не хватает в сведениях заявки (без количества материалов).
export function requestMissing(request) {
  if (!request.way) return []
  const fields = request.fields || {}
  const filled = (key) => !!String(fields[key] ?? '').trim()
  return (request.way === 'rp'
    ? [[filled('supplier'), 'поставщик'], [filled('invoice'), '№ счёта'], [parseQty(fields.invoiceSum) > 0, 'сумма счёта'], [request.files?.length, 'файл счёта']]
    : [[filled('due'), 'срок поставки'], [filled('place'), 'место поставки']]).filter(([ok]) => !ok).map(([, label]) => label)
}

/**
 * Месяцы «ГГГГ-ММ», за которые можно составить акт: от следующего после последнего предъявленного или от начала работ
 * до текущего, последние 24; без начала работ — последние 12. Последний акт или начало работ уже в текущем месяце
 * или позже — текущий. Период самого акта в списке есть всегда.
 */
export function periodsFor(contract, derived, act, today = todayIso()) {
  const current = today.slice(0, 7)
  let from = shiftPeriod(current, -11)
  if (derived.lastPeriod) from = nextPeriod(derived.lastPeriod)
  else if (contract.start) from = contract.start.slice(0, 7)
  const out = []
  for (let period = from < current ? from : current; period <= current; period = nextPeriod(period)) out.push(period)
  const list = out.slice(-24)
  const own = act?.periodFrom?.slice(0, 7)
  return own && !list.includes(own) ? [...list, own].sort() : list
}

export const actTitle = (act) => `Акт № ${act.number}`
export const requestTitle = (request) => `Заявка № ${request.number}`
export const formName = (kind, act) => `${kind} № ${act.number}.xlsx`

// ── Сканы после правки ──────────────────────────────────────────────────────

// Тот же объём, записанный иначе («5» и «5,0», пусто и «0»), — не отличие. Совпавшие строки не разбираются: их тысячи.
const sameQty = (a, b) => a === b || Object.is(parseQty(a), parseQty(b))
const sameInput = (signed, now) => signed === now
  || (Object.keys(now).every((id) => sameQty(signed[id], now[id])) && Object.keys(signed).every((id) => id in now || sameQty(signed[id], now[id])))

/**
 * Чем черновик акта отличается от подписанного — по каждому скану, в порядке act.files: [{ volumes, period }]. Вернули подписанное —
 * отличия нет. Приложенные при одном состоянии держат одни и те же объёмы и сравниваются один раз. У предъявленного акта — то, что
 * было при предъявлении.
 */
export function scanMarks(act) {
  const same = new Map() // подписанные объёмы → совпадают ли с нынешними
  return act.files.map(({ signed, changed }) => {
    if (!signed) return changed
    if (!same.has(signed.input)) same.set(signed.input, sameInput(signed.input, act.input))
    return { volumes: !same.get(signed.input), period: signed.periodFrom !== act.periodFrom }
  })
}

/** Отметка словами — по отличиям из scanMarks; пусто — отличий нет. short — без «после подписания». */
export function signedChange(marks, short = false) {
  const volumes = marks.some((mark) => mark.volumes)
  const period = marks.some((mark) => mark.period)
  if (!volumes && !period) return ''
  let what = volumes ? 'объёмы изменены' : 'период изменён'
  if (volumes && period) what = 'объёмы и период изменены'
  return short ? what : `${what} после подписания`
}

// Стенд вкладки «ГПР» (до 11.12.2026 — «ГСР») карточки объекта (route=/general/objects/obj-gsr?tab=gpr, прежний ?tab=gsr; ?gsr=<режим>). Данные — только вымышленные, в памяти
// браузера (window.__fakeDb). Триггеры базы (миграция 20270315) повторены подделками: исходный график = сроки при вставке, «кто
// изменил», слепки «подрядчик» и «№ тендера», тендер — только этого объекта, глубина до 8 уровней и петли, удаление позиции вместе с
// подпозициями и подрядчиками (в истории — одна запись), история object_gsr_log «было / стало»; загрузка из Excel — object_gsr_import
// в window.__fakeRpc (только в пустой ГСР, одна запись истории). Правит только администратор: с asRole=<роль> или canEdit=0 любая запись
// в таблицы ГСР отвечает 42501, как база. Права и запись в настоящей базе проверяет tests/tender/object-gsr-db.test.mjs.
//   gsr=sample  — разделы, группы и подпозиции (3 уровня), группа со своими датами, сдвиг от исходного графика с подписью, веха,
//                 позиция без сроков; подрядчики: в срок, позже срока (+21 и +14), два на одной позиции, подрядчик названием (нет в
//                 реестре), тендер удалён (номер слепком); история — 3 записи;
//   gsr=empty   — ГСР не заполнен (админу — «Загрузить из Excel» и «Позиция»);
//   gsr=missing — таблиц ещё нет (база раньше миграции): PGRST205;
//   gsr=denied  — отказ 42501 (нет права «Объекты» по охвату объекта);
//   gsr=big     — как у владельца (ГПР «6.2», 15.12.2026): 17 строк верхнего уровня (14 разделов), 200 позиций до 3 уровней, веха и позиция без сроков
//                 в верхнем уровне, подрядчиков нет; у объекта застройщик и адрес (шапка в три строки);
//   gsrNoPos=1  — (вместе с режимом) база с 20270315, но без 20270321: выборка с pos_no / work_type — 42703, запись — PGRST204.
// window.__gsrColleague(itemId, patch) — правка коллеги прямо в «базе» (с записью в историю); window.__gsrDb — таблицы ГСР стенда.
const params = new URLSearchParams(window.location.search)
const mode = params.get('gsr')

const OBJECT = 'obj-gsr'
const ACTOR = 'Админ Стенда'
const isAdmin = () => !params.get('asRole') && params.get('canEdit') !== '0'

// Позиции: [ключ, родитель, шифр, наименование, начало, окончание, исходное начало, исходное окончание, подпись].
// Исходный график не указан — равен срокам (как при вставке в базе).
const ITEMS = [
  ['g1', null, '1', 'Подготовительные работы'],
  ['g1-1', 'g1', '1.1', 'Временные дороги и площадки', '2026-09-01', '2026-11-27'],
  ['g1-2', 'g1', '1.2', 'Временное ограждение площадки', '2026-09-07', '2026-10-30'],
  ['g2', null, '2', 'Подземная часть'],
  ['g2-1', 'g2', '2.1', 'Котлован'],
  ['g2-1-1', 'g2-1', '2.1.1', 'Шпунтовое ограждение', '2026-10-05', '2027-01-29'],
  ['g2-1-2', 'g2-1', '2.1.2', 'Разработка грунта', '2026-11-02', '2027-02-26'],
  ['g2-2', 'g2', '2.2', 'Фундаментная плита', '2027-02-01', '2027-04-30', '2027-02-01', '2027-04-09',
    'Окончание сдвинуто на +21 дн. дополнительным соглашением.'],
  ['g3', null, '3', 'Надземная часть'],
  ['g3-1', 'g3', '3.1', 'Каркас, этажи 1–10', '2027-04-05', '2027-08-27'],
  ['g3-2', 'g3', '3.2', 'Каркас, этажи 11–20', '2027-08-30', '2027-12-24'],
  ['g3-3', 'g3', '3.3', 'Кладка наружных стен', '2027-06-07', '2028-02-25'],
  ['g4', null, '4', 'Инженерные системы', '2027-05-03', '2028-10-27'],
  ['g4-1', 'g4', '4.1', 'Водопровод', '2027-05-03', '2028-10-13'],
  ['g4-2', 'g4', '4.2', 'Электроснабжение и освещение', '2027-06-01', '2028-10-27'],
  ['m1', null, '5', 'Ввод в эксплуатацию', null, '2028-12-22'],
  ['n1', null, '6', 'Благоустройство'],
]
// Подрядчики: [ключ, позиция, контрагент, название (слепок), тендер, «№ тендера», начало, окончание, примечание].
const CONTRACTORS = [
  ['k1', 'g1-1', 'gc-1', 'ООО «Альфа-Дорстрой»', 'gt-9401', '№ 9401', '2026-09-03', '2026-11-20'],
  ['k2', 'g2-1-1', 'gc-2', 'ООО «Бета-Шпунт»', 'gt-9402', '№ 9402', '2026-10-05', '2027-02-19'],
  ['k3', 'g2-1-2', 'gc-2', 'ООО «Бета-Шпунт»', 'gt-9402', '№ 9402', '2026-11-02', '2026-12-25', 'Первая захватка'],
  ['k4', 'g2-1-2', null, 'ИП Земляные работы', null, null, '2026-12-28', '2027-02-26', 'Подрядчика нет в реестре'],
  ['k5', 'g2-2', 'gc-3', 'АО «Гамма-Монолит»', 'gt-9403', '№ 9403', '2027-02-03', '2027-04-30'],
  ['k6', 'g3-1', 'gc-3', 'АО «Гамма-Монолит»', 'gt-9403', '№ 9403', '2027-04-05', '2027-09-10'],
  ['k7', 'g4-2', 'gc-5', 'ООО «Йота-Электро»', null, '№ 9399', '2027-06-01', '2028-11-10', 'Тендер удалён — номер сохранён'],
]

const ITEM_FIELDS = ['pos_no', 'work_type', 'code', 'name', 'caption', 'customer_start', 'customer_end', 'baseline_start', 'baseline_end', 'parent_id']
const CTR_FIELDS = ['counterparty_id', 'counterparty_name', 'tender_id', 'tender_label', 'start_date', 'end_date', 'note']
const fail = (code, message) => { throw Object.assign(new Error(message), { code }) }
const now = () => new Date().toISOString()
let importing = false

function db() {
  return window.__fakeDb
}
const items = () => db().object_gsr_items
const itemOf = (id) => items().find((i) => i.id === id) || null
const labelOf = (i) => (i ? [i.code, i.name].filter(Boolean).join(' ').slice(0, 300) : null)
const sameVal = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

function logPush(entry) {
  const log = db().object_gsr_log
  log.push({
    id: log.reduce((m, e) => Math.max(m, e.id), 0) + 1, object_id: OBJECT, item_id: null, item_label: null, contractor_id: null, contractor_label: null,
    changed_by_name: ACTOR, changed_at: now(), ...entry,
  })
  window.__fakeTouch?.('object_gsr_log')
}

function changesOf(fields, row, old) {
  const out = {}
  for (const k of fields) {
    if (!sameVal(old?.[k], row?.[k])) out[k] = { old: old?.[k] ?? null, new: row?.[k] ?? null }
  }
  return out
}

// ── Подделки триггеров «до записи» ───────────────────────────────────────────────────────────────────
function itemBefore(row, old) {
  if (old && row.object_id !== old.object_id) fail('42501', 'object_gsr_object_fixed: позицию не переносят на другой объект')
  if (row.parent_id) {
    const parent = itemOf(row.parent_id)
    if (!parent) fail('23503', 'object_gsr_parent_missing: группа не найдена')
    if (parent.object_id !== row.object_id) fail('42501', 'object_gsr_parent_object: группа — другого объекта')
    let depth = 1
    for (let p = parent; p; p = p.parent_id ? itemOf(p.parent_id) : null) {
      if (p.id === row.id) fail('22023', 'object_gsr_cycle: позицию нельзя вложить в её же подпозицию')
      depth += 1
      if (depth > 8) fail('22023', 'object_gsr_depth: не больше 8 уровней вложенности')
    }
    const height = (id) => items().filter((i) => i.parent_id === id).reduce((m, k) => Math.max(m, 1 + height(k.id)), 0)
    if (old && depth + height(row.id) > 8) fail('22023', 'object_gsr_depth: не больше 8 уровней вложенности')
  }
  if (row.customer_start && row.customer_end && row.customer_end < row.customer_start) fail('23514', 'new row violates check constraint "object_gsr_items_customer_check"')
  if (row.baseline_start && row.baseline_end && row.baseline_end < row.baseline_start) fail('23514', 'new row violates check constraint "object_gsr_items_baseline_check"')
  if (!String(row.name || '').trim()) fail('23514', 'new row violates check constraint "object_gsr_items_name_check"')
  row.baseline_start = row.baseline_start ?? row.customer_start ?? null
  row.baseline_end = row.baseline_end ?? row.customer_end ?? null
  if (!old) row.created_by_name = ACTOR
  else row.created_by_name = old.created_by_name
  row.updated_by_name = ACTOR
}

function contractorBefore(row, old) {
  const item = itemOf(row.item_id)
  if (!item) fail('23503', 'object_gsr_item_missing: позиция ГПР не найдена')
  if (old && row.item_id !== old.item_id) fail('42501', 'object_gsr_item_fixed: подрядчика не переносят на другую позицию')
  row.object_id = item.object_id
  if (row.tender_id) {
    const t = (db().tenders || []).find((x) => x.id === row.tender_id)
    if (!t || t.object_id !== item.object_id) fail('42501', 'object_gsr_tender_object: тендер — другого объекта')
    row.tender_label = `№ ${t.public_tender_number ?? '—'}`
  }
  if (row.counterparty_id) {
    const cp = (db().counterparties || []).find((c) => c.id === row.counterparty_id)
    row.counterparty_name = (cp?.name || '').trim() || row.counterparty_name
  }
  row.counterparty_name = String(row.counterparty_name || '').trim() || null
  row.tender_label = String(row.tender_label || '').trim() || null
  if (!row.counterparty_id && !row.counterparty_name && !row.tender_id && !row.tender_label) {
    fail('23514', 'new row violates check constraint "object_gsr_contractors_who_check"')
  }
  if (row.start_date && row.end_date && row.end_date < row.start_date) fail('23514', 'new row violates check constraint "object_gsr_contractors_dates_check"')
  if (!old) row.created_by_name = ACTOR
  else row.created_by_name = old.created_by_name
  row.updated_by_name = ACTOR
}

// ── Подделки триггеров «после записи»: история и удаление вместе с подпозициями ────────────────────────
function itemAfter(op, row, old) {
  if (importing) return
  if (op === 'delete') {
    // Подпозиции и подрядчики уходят вместе с позицией (ON DELETE CASCADE); в истории — только сама позиция.
    const gone = new Set([old.id])
    for (let grew = true; grew;) {
      grew = false
      for (const i of items()) if (i.parent_id && gone.has(i.parent_id) && !gone.has(i.id)) { gone.add(i.id); grew = true }
    }
    db().object_gsr_items = items().filter((i) => !gone.has(i.id))
    db().object_gsr_contractors = db().object_gsr_contractors.filter((c) => !gone.has(c.item_id))
    window.__fakeTouch?.('object_gsr_items')
    window.__fakeTouch?.('object_gsr_contractors')
    if (old.parent_id && !itemOf(old.parent_id)) return
  }
  const changes = changesOf(ITEM_FIELDS, row, old)
  if (!Object.keys(changes).length) return
  if (changes.parent_id) changes._parent = { old: labelOf(itemOf(old?.parent_id)), new: labelOf(itemOf(row?.parent_id)) }
  const any = row || old
  logPush({ item_id: any.id, item_label: labelOf(any), entity: 'item', action: op, changes })
}

function contractorAfter(op, row, old) {
  if (importing) return
  const any = row || old
  const item = itemOf(any.item_id)
  if (op === 'delete' && !item) return
  const changes = changesOf(CTR_FIELDS, row, old)
  if (!Object.keys(changes).length) return
  logPush({
    item_id: any.item_id, item_label: labelOf(item), contractor_id: any.id,
    contractor_label: [any.counterparty_name, any.tender_label].filter(Boolean).join(' · ').slice(0, 300) || null,
    entity: 'contractor', action: op, changes,
  })
}

// ── object_gsr_import: только администратор, только в пустой ГСР, всё или ничего ─────────────────────
function importRpc({ p_object: objectId, p_items: list, p_source: source }) {
  const err = (code, message) => ({ data: null, error: { code, message } })
  if (!isAdmin()) return err('42501', 'object_gsr_admin: ГПР меняет только администратор')
  if (!Array.isArray(list) || list.length < 1 || list.length > 2000) return err('22023', 'object_gsr_import_items: нужен список от 1 до 2000 позиций')
  if (items().some((i) => i.object_id === objectId)) return err('P0001', 'object_gsr_not_empty: ГПР объекта уже заполнен — загрузка только в пустой')
  const ids = new Map()
  const rows = []
  const parents = new Set()
  for (let n = 0; n < list.length; n++) {
    const v = list[n]
    const key = String(v?.key || '').trim()
    if (!key || ids.has(key)) return err('22023', `object_gsr_import_key: строка ${n + 1} — ключ пустой или повторяется`)
    const pk = String(v.parent_key || '').trim()
    if (pk && !ids.has(pk)) return err('22023', `object_gsr_import_parent: строка ${n + 1} — группа должна идти раньше подпозиции`)
    const id = `gi-imp-${n + 1}-${Date.now().toString(36)}`
    ids.set(key, id)
    if (pk) parents.add(ids.get(pk))
    rows.push({
      id, object_id: objectId, parent_id: pk ? ids.get(pk) : null, sort_order: n + 1, pos_no: v.pos_no || null, work_type: v.work_type || null,
      code: v.code || null, name: v.name || '', caption: null,
      customer_start: v.start || null, customer_end: v.end || null, baseline_start: v.start || null, baseline_end: v.end || null,
      created_by_name: ACTOR, updated_by_name: ACTOR, created_at: now(), updated_at: now(),
    })
  }
  importing = true
  try {
    items().push(...rows)
  } finally {
    importing = false
  }
  window.__fakeTouch?.('object_gsr_items')
  logPush({ entity: 'import', action: 'import', changes: { items: rows.length, groups: parents.size, source: source ? String(source).slice(0, 300) : null } })
  return { data: rows.length, error: null }
}

// gsr=big: разделы [название, начало, окончание, позиций]; позиции — равными долями срока раздела, каждая пятая — с двумя
// подпозициями. Первая строка — веха, четвёртая — позиция без сроков, пятая — позиция верхнего уровня (как в ГПР «6.2»).
const BIG_SECTIONS = [
  ['Подготовительный период', '2026-01-12', '2028-04-22', 6], ['Устройство котлована', '2026-01-05', '2027-03-09', 6],
  ['Устройство конструкций нулевого цикла', '2026-01-22', '2027-03-20', 4],
  ['Устройство монолитных ж/б конструкций надземной части', '2026-05-25', '2027-07-11', 11],
  ['Устройство наружных ограждающих конструкций', '2026-03-30', '2028-05-22', 30],
  ['Устройство кровли, включая устройство парапетов, установку ограждений', '2027-01-15', '2028-03-22', 4],
  ['Устройство внутренних стен и перегородок', '2026-12-18', '2028-02-12', 2], ['Внутренние отделочные работы', '2026-07-01', '2028-05-22', 26],
  ['Устройство металлоконструкций, включая лестницы и ограждения', '2027-11-01', '2028-05-22', 5],
  ['Внутренние инженерные системы', '2026-09-01', '2028-08-15', 24], ['Наружные сети', '2027-03-01', '2028-07-30', 8],
  ['Лифты', '2027-09-01', '2028-06-30', 3], ['Благоустройство', '2028-03-01', '2028-09-15', 6], ['Пусконаладочные работы', '2028-04-01', '2028-09-01', 4],
]
function bigItems() {
  const DAY = 86400000
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
  const out = [
    { id: 'gb-ms', parent_id: null, name: 'Передача строительной площадки', customer_start: '2026-01-12', customer_end: null },
  ]
  BIG_SECTIONS.forEach(([name, s, e, n], si) => {
    const sid = `gb-${si + 1}`
    out.push({ id: sid, parent_id: null, name, customer_start: null, customer_end: null })
    if (si === 1) {
      out.push({ id: 'gb-nodates', parent_id: null, name: 'Защита существующего газопровода от влияния строительства', customer_start: null, customer_end: null })
      out.push({ id: 'gb-leaf', parent_id: null, name: 'Обратная засыпка котлована', customer_start: '2026-04-24', customer_end: '2027-04-13' })
    }
    const a = Date.parse(s)
    const span = (Date.parse(e) - a) / n
    for (let k = 0; k < n; k++) {
      const ks = a + span * k
      const ke = Math.min(Date.parse(e), ks + span * 1.6)
      const id = `${sid}-${k + 1}`
      const sub = k % 5 === 4
      out.push({ id, parent_id: sid, name: `${name.split(',')[0]}: этап ${k + 1}`, customer_start: sub ? null : iso(ks), customer_end: sub ? null : iso(ke) })
      if (sub) {
        out.push({ id: `${id}-1`, parent_id: id, name: `Захватка 1, этап ${k + 1}`, customer_start: iso(ks), customer_end: iso(ks + (ke - ks) / 2) })
        out.push({ id: `${id}-2`, parent_id: id, name: `Захватка 2, этап ${k + 1}`, customer_start: iso(ks + (ke - ks) / 2 + DAY), customer_end: iso(ke) })
      }
    }
  })
  return out
}

function seed() {
  const d = db()
  d.objects = [...(d.objects || []).filter((o) => o.id !== OBJECT), {
    id: OBJECT, name: 'ЖК Пример, корпус 2', status: 'main_construction',
    ...(mode === 'big' ? { developer: 'ООО «Пример-Девелопмент»', address: 'г. Москва, ЗАО, муниципальный округ Пример, улица Примерная, земельный участок 1/2' } : {}),
  }]
  d.counterparties = [
    ...(d.counterparties || []).filter((c) => !String(c.id).startsWith('gc-')),
    ...[['gc-1', 'ООО «Альфа-Дорстрой»', '7702000001'], ['gc-2', 'ООО «Бета-Шпунт»', '7702000002'], ['gc-3', 'АО «Гамма-Монолит»', '7702000003'],
      ['gc-4', 'ООО «Дельта-Лифт»', '7702000004'], ['gc-5', 'ООО «Йота-Электро»', '7702000005']]
      .map(([id, name, inn]) => ({ id, name, inn, status: 'active', deleted_at: null })),
  ]
  const tender = (id, no, work, status = 'Завершен') => ({
    id, object_id: OBJECT, public_tender_number: no, parent_tender_id: null, work_description: work, status, deleted_at: null,
  })
  d.tenders = [
    ...(d.tenders || []).filter((t) => !String(t.id).startsWith('gt-')),
    tender('gt-9401', 9401, 'Временные дороги'),
    tender('gt-9402', 9402, 'Шпунтовое ограждение и котлован'),
    tender('gt-9403', 9403, 'Монолитные работы'),
    tender('gt-9404', 9404, 'Поставка и монтаж лифтов', 'Идет тендерная процедура'),
    { ...tender('gt-9405', 9405, 'Отменённый тендер'), deleted_at: '2026-11-01T10:00:00Z' },
    { ...tender('gt-other', 9500, 'Тендер другого объекта'), object_id: 'obj-other' },
  ]
  d.tender_winners = [
    ...(d.tender_winners || []).filter((w) => !String(w.id).startsWith('gw-')),
    { id: 'gw-1', tender_id: 'gt-9401', counterparty_id: 'gc-1' },
    { id: 'gw-2', tender_id: 'gt-9402', counterparty_id: 'gc-2' },
    { id: 'gw-3', tender_id: 'gt-9403', counterparty_id: 'gc-3' },
    { id: 'gw-4', tender_id: 'gt-9404', counterparty_id: 'gc-4' },
  ]
  d.object_gsr_items = []
  d.object_gsr_contractors = []
  d.object_gsr_log = []

  window.__fakeTriggers = { ...(window.__fakeTriggers || {}), object_gsr_items: itemBefore, object_gsr_contractors: contractorBefore }
  window.__fakeAfter = { ...(window.__fakeAfter || {}), object_gsr_items: itemAfter, object_gsr_contractors: contractorAfter }
  window.__fakeRpc = { ...(window.__fakeRpc || {}), object_gsr_import: importRpc }
  // Запись в таблицы ГСР — только администратор (правило базы is_admin()); история — только чтение.
  const prevHold = window.__fakeHold
  window.__fakeHold = (q) => {
    if (String(q.table).startsWith('object_gsr_') && q.op !== 'select' && (!isAdmin() || q.table === 'object_gsr_log')) {
      return { error: { code: '42501', message: `permission denied for table ${q.table}` } }
    }
    return prevHold ? prevHold(q) : {}
  }
  if (mode === 'missing' || mode === 'denied') {
    const error = mode === 'missing'
      ? (t) => ({ code: 'PGRST205', message: `Could not find the table 'public.${t}' in the schema cache` })
      : (t) => ({ code: '42501', message: `permission denied for table ${t}` })
    window.__fakeErrors = {
      ...(window.__fakeErrors || {}),
      object_gsr_items: error('object_gsr_items'), object_gsr_contractors: error('object_gsr_contractors'), object_gsr_log: error('object_gsr_log'),
    }
    return
  }
  if (params.get('gsrNoPos') === '1') {
    window.__fakeMissingColumns = { ...(window.__fakeMissingColumns || {}), object_gsr_items: ['pos_no', 'work_type'] }
    window.__fakeMissingWrites = [...(window.__fakeMissingWrites || []), 'object_gsr_items']
  }
  if (mode === 'empty') return

  const t0 = '2026-11-20T09:00:00Z'
  if (mode === 'big') {
    bigItems().forEach((it, n) => d.object_gsr_items.push({
      object_id: OBJECT, sort_order: n + 1, pos_no: String(n + 1), work_type: null, code: null, caption: null,
      baseline_start: it.customer_start, baseline_end: it.customer_end,
      created_by_name: 'Иванова Анна', updated_by_name: 'Иванова Анна', created_at: t0, updated_at: t0, ...it,
    }))
    return
  }
  ITEMS.forEach(([key, parent, code, name, s = null, e = null, bs, be, caption = null], n) => {
    d.object_gsr_items.push({
      id: `gi-${key}`, object_id: OBJECT, parent_id: parent ? `gi-${parent}` : null, sort_order: n + 1, pos_no: String(n + 1), work_type: null, code, name, caption,
      customer_start: s, customer_end: e, baseline_start: bs ?? s, baseline_end: be ?? e,
      created_by_name: 'Иванова Анна', updated_by_name: 'Иванова Анна', created_at: t0, updated_at: t0,
    })
    if (params.get('gsrNoPos') === '1') {
      delete d.object_gsr_items.at(-1).pos_no
      delete d.object_gsr_items.at(-1).work_type
    }
  })
  CONTRACTORS.forEach(([key, item, cp, name, tenderId, label, s, e, note = null], n) => {
    d.object_gsr_contractors.push({
      id: `gk-${key}`, item_id: `gi-${item}`, object_id: OBJECT, counterparty_id: cp, counterparty_name: name, tender_id: tenderId, tender_label: label,
      start_date: s, end_date: e, note, sort_order: n + 1, created_by_name: 'Иванова Анна', updated_by_name: 'Иванова Анна', created_at: t0, updated_at: t0,
    })
  })
  d.object_gsr_log.push(
    { id: 1, object_id: OBJECT, item_id: null, item_label: null, contractor_id: null, contractor_label: null, entity: 'import', action: 'import',
      changes: { items: ITEMS.length, groups: 5, source: 'ГСР пример.xlsx' }, changed_by_name: 'Иванова Анна', changed_at: '2026-11-20T09:00:00Z' },
    { id: 2, object_id: OBJECT, item_id: 'gi-g2-2', item_label: '2.2 Фундаментная плита', contractor_id: null, contractor_label: null, entity: 'item', action: 'update',
      changes: { customer_end: { old: '2027-04-09', new: '2027-04-30' }, caption: { old: null, new: 'Окончание сдвинуто на +21 дн. дополнительным соглашением.' } },
      changed_by_name: 'Иванова Анна', changed_at: '2026-11-25T14:30:00Z' },
    { id: 3, object_id: OBJECT, item_id: 'gi-g3-1', item_label: '3.1 Каркас, этажи 1–10', contractor_id: 'gk-k6', contractor_label: 'АО «Гамма-Монолит» · № 9403',
      entity: 'contractor', action: 'update', changes: { end_date: { old: '2027-08-27', new: '2027-09-10' } },
      changed_by_name: 'Петров Пётр', changed_at: '2026-12-01T10:15:00Z' },
  )
}

// Правка коллеги прямо в «базе»: триггеры и история — как у записи через страницу.
window.__gsrColleague = (itemId, patch) => {
  const row = itemOf(itemId)
  if (!row) return false
  const old = { ...row }
  const next = { ...row, ...patch, updated_at: now() }
  itemBefore(next, old)
  Object.assign(row, next)
  itemAfter('update', row, old)
  window.__fakeTouch?.('object_gsr_items')
  return true
}

if (mode !== null) {
  seed()
  window.__gsrDb = () => ({ items: db().object_gsr_items, contractors: db().object_gsr_contractors, log: db().object_gsr_log })
}

// Стенд вкладки «ГПР» карточки объекта (route=/general/objects/obj-gpr?tab=gpr, ?gpr=<режим>). Данные — только вымышленные, в памяти браузера:
// поддельная база window.__fakeDb (таблицы gpr_*, объект, документы карточки, файлы) и функция gpr_contract_states в window.__fakeRpc.
// Правил базы здесь нет: права и сохранение проверяет tests/db/object-gpr-db.test.mjs, стенд проверяет только экран.
//   gpr=sample  — одна действующая редакция: 31 строка с иерархией (в том числе 02.04 «Демонтаж ограждения котлована» до 15.04.2027,
//                 веха, строка с окончанием раньше начала, строка без дат), листы 139–143 в приложении к ДГП карточки (файл PDF, первая
//                 страница = лист 139, есть файл .md); договоры ДЕМО-01 (этап на 02.04 до 22.04.2027; договор в реестре), ДЕМО-02 (удалён
//                 из реестра) и ДЕМО-03 (перенесён на другой объект, этап на строку, которой в редакции нет);
//   gpr=empty   — графика ещё нет;
//   gpr=missing — таблиц ещё нет (прежний портал): запросы к gpr_* отвечают PGRST205;
//   gpr=history — две редакции: прежняя (основание «Первоначальное подписание», листы 139 и 140 файлами-картинками) и действующая
//                 (ДС № 1 от 10.02.2027: срок 02.04 изменён, листы строк остались у прежней редакции);
//   gpr=big     — 5000 строк (50 разделов по 99 работ; вымышленные), три договора с этапами: проверка окна видимых строк и скорости;
//   src=docx    — (к sample) документ с листами — файл Word, а не PDF; src=deleted — документ удалён из карточки (остался слепок подписи);
//   contracts=0 — (к sample, history) в графике нет договоров подряда.
// window.__gprFail = '<ключ>' — следующая запись отвечает этим отказом; window.__gprGatewayTimeout = true — запись выполнена, ответ 504 (результат неизвестен); = 'unwritten' — ответ 504, записи не было.
// У sample и history четвёртый договор — ДЕМО-04: основание — файл самого договора (owner_type = 'contract'), этапов нет.
// Другие параметры стенда: noEdit=objects — без права правки «Объектов», noView=contracts&noEdit=contracts — без права «Договоры»
// (файл договора не открывается), latency=0 — без задержки ответов, asRole=<роль> — не администратор.
// window.__gprColleague() — коллега загрузил новую редакцию (она становится действующей, прежняя — в историю).
import { MD_TEXT, PNG_BASE64, pdfText } from '../lib/gprFiles.mjs'
import { fingerprintOf, installGprRpc } from './gpr-rpc-fake.js'

const params = new URLSearchParams(window.location.search)
const mode = params.get('gpr')

const OBJECT = 'obj-gpr'
const REV1 = 'gr-1'
const REV2 = 'gr-2'
const hex = (c) => c.repeat(64)
const b64 = (text) => btoa(unescape(encodeURIComponent(text)))
const bytesOf = (text) => new TextEncoder().encode(text)
const PNG_BYTES = Uint8Array.from(atob(PNG_BASE64), (c) => c.charCodeAt(0))
const sha256 = async (bytes) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('')
const pdfUrl = (tag) => `data:application/pdf;base64,${b64(pdfText(tag))}`
const PNG = `data:image/png;base64,${PNG_BASE64}`
const MD = `data:text/markdown;base64,${b64(MD_TEXT)}`

// Строки графика: [ключ, родитель, код, наименование, начало, окончание]. Даты — как в документе (без исправлений).
const ROWS = [
  ['a3-1', null, '01', 'Подготовительные работы', '2026-12-01', '2027-03-31'],
  ['a3-2', 'a3-1', '01.01', 'Устройство временных дорог', '2026-12-01', '2027-01-15'],
  ['a3-3', 'a3-1', '01.02', 'Монтаж временного ограждения площадки', '2026-12-10', '2027-01-20'],
  ['a3-4', 'a3-1', '01.03', 'Разбивка осей здания', '2027-01-25', '2027-02-05'],
  ['a3-5', 'a3-1', '01.04', 'Подключение временных сетей', '2027-02-01', '2027-03-31'],
  ['a3-6', null, '02', 'Земляные работы и ограждение котлована', '2027-01-04', '2027-06-30'],
  ['a3-7', 'a3-6', '02.01', 'Разработка котлована', '2027-01-04', '2027-03-10'],
  ['a3-8', 'a3-6', '02.02', 'Устройство шпунтового ограждения', '2027-01-11', '2027-03-05'],
  ['a3-9', 'a3-6', '02.03', 'Водопонижение', '2027-01-18', '2027-04-30'],
  ['a3-10', 'a3-6', '02.04', 'Демонтаж ограждения котлована', '2027-01-04', '2027-04-15'],
  ['a3-11', 'a3-6', '02.05', 'Обратная засыпка пазух', '2027-04-16', '2027-06-30'],
  ['a3-12', null, '03', 'Фундаменты', '2027-03-01', '2027-08-31'],
  ['a3-13', 'a3-12', '03.01', 'Устройство бетонной подготовки', '2027-03-01', '2027-03-25'],
  ['a3-14', 'a3-12', '03.02', 'Фундаментная плита', '2027-03-26', '2027-06-10'],
  ['a3-15', 'a3-14', '03.02.01', 'Армирование плиты', '2027-03-26', '2027-05-05'],
  ['a3-16', 'a3-14', '03.02.02', 'Бетонирование плиты', '2027-05-06', '2027-06-10'],
  ['a3-17', 'a3-12', '03.03', 'Гидроизоляция фундаментов', '2027-06-11', '2027-07-20'],
  ['a3-18', 'a3-12', '03.04', 'Устройство дренажа', '2027-07-10', '2027-06-30'], // окончание раньше начала
  ['a3-19', null, '04', 'Надземная часть', '2027-06-01', '2028-04-30'],
  ['a3-20', 'a3-19', '04.01', 'Монолитный каркас, этажи 1–10', '2027-06-01', '2027-11-30'],
  ['a3-21', 'a3-19', '04.02', 'Монолитный каркас, этажи 11–20', '2027-12-01', '2028-03-31'],
  ['a3-22', 'a3-19', '04.03', 'Кладка наружных стен', '2027-10-01', '2028-06-15'], // позже окончания укрупнённой строки
  ['a3-23', null, '05', 'Фасад', '2028-01-10', '2028-09-30'],
  ['a3-24', 'a3-23', '05.01', 'Монтаж подсистемы', '2028-01-10', '2028-05-31'],
  ['a3-25', 'a3-23', '05.02', 'Остекление', '2028-04-01', '2028-09-30'],
  ['a3-26', null, '06', 'Инженерные системы', '2027-09-01', '2028-10-31'],
  ['a3-27', 'a3-26', '06.01', 'Монтаж систем ОВ', '2027-09-01', '2028-06-30'],
  ['a3-28', 'a3-26', '06.02', 'Монтаж систем ВК', '2027-10-01', '2028-07-31'],
  ['a3-29', 'a3-26', '06.03', 'Монтаж электроснабжения', '2027-11-01', '2028-10-31'],
  ['a3-30', null, '', 'Сдача корпуса в эксплуатацию', null, '2028-12-20'], // веха
  ['a3-31', null, '09.04.', 'Отделка квартир', null, null], // без дат
]
// 5000 строк: 50 разделов (корень + 99 работ). Названия и даты вымышлены; в каждой десятой работе — «котлован» (поиск находит 500 строк).
function bigRows() {
  const out = []
  const kinds = ['Монтаж', 'Устройство', 'Демонтаж', 'Разработка котлована под', 'Бетонирование', 'Армирование', 'Гидроизоляция', 'Отделка', 'Прокладка', 'Испытание']
  const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
  for (let sec = 1; sec <= 50; sec += 1) {
    const rootKey = `big-${out.length + 1}`
    const start = addDays('2026-12-01', (sec - 1) * 15)
    out.push([rootKey, null, `S${String(sec).padStart(2, '0')}`, `Раздел ${sec}. Строительные работы корпуса ${sec}`, start, addDays(start, 420)])
    for (let i = 1; i <= 99; i += 1) {
      const from = addDays(start, i * 3)
      out.push([`big-${out.length + 1}`, rootKey, `S${String(sec).padStart(2, '0')}.${String(i).padStart(2, '0')}`, `${kinds[i % 10]} элемента ${sec}-${i}`, from, addDays(from, 20 + (i % 7) * 10)])
    }
  }
  return out
}
const kindOf = (s, e) => (s && e ? (e < s ? 'conflict' : 'period') : (!s && !e ? 'undated' : 'milestone'))

// Строки редакции. sheetOf — лист строки по её номеру, sheetRev — редакция, чьи листы у строки; patch — {row_key: правки} (ДС).
function buildRows(revisionId, { sheetOf, sheetRev, patch = {}, changedRev = null, rows = ROWS }) {
  return rows.map(([key, parent, code, name, start, end], i) => {
    const sortNo = i + 1
    const p = patch[key] || {}
    const s = 'start' in p ? p.start : start
    const e = 'end' in p ? p.end : end
    return {
      id: `${revisionId}-r${sortNo}`, object_id: OBJECT, revision_id: revisionId, row_key: key, source_id: key, parent_key: parent, sort_no: sortNo,
      pos_no: String(sortNo), code, work_type: i % 2 ? 'Строительные' : 'Монтажные', name, start_date: s, end_date: e, kind: kindOf(s, e),
      sheet: sheetOf(sortNo), md_line: 4500 + sortNo * 3, md_text: `| ${sortNo} | ${code} | ${name} | ${s || ''} | ${e || ''} |`, name_clarified: false,
      sheet_revision_id: sheetRev, changed_revision_id: key in patch ? changedRev : null,
    }
  })
}

const revision = (extra) => ({
  object_id: OBJECT, status: 'active', title: 'Приложение № 3 к ДГП № ДГП-ДЕМО-1 от 01.09.2026', contract_no: 'ДГП-ДЕМО-1', contract_date: '2026-09-01',
  basis_label: 'Первоначальное подписание', basis_document_id: null, basis_number: null, basis_date: null, format: 'md', source_document_id: null,
  source_label: null, source_number: null, source_date: null, sheet_mode: 'document', first_page: null, fingerprint: hex('a'), source_fingerprint: hex('a'),
  row_count: ROWS.length, milestones: [
    { no: '3.2.1', label: 'Начало строительно-монтажных работ', date: '2026-12-01' },
    { no: '3.2.2', label: 'Завершение нулевого цикла', date: '2027-08-31' },
    { no: '3.2.3', label: 'Завершение каркаса', date: '2028-04-30' },
    { no: '3.2.4', label: 'Ввод объекта в эксплуатацию', date: '2028-12-20' },
  ],
  source_lines: { 314: 'п. 3.2.1. Начало работ — 01.12.2026.', 315: 'п. 3.2.2. Нулевой цикл — до 31.08.2027.', 4854: 'Примечание: сроки могут уточняться дополнительными соглашениями.' },
  changes: [], replaced_revision_id: null, created_by: 'user-1', created_by_name: 'Иванова Анна', created_at: '2026-12-01T09:00:00Z', ...extra,
})

const stage = (id, contractId, name, start, end, rowKey, sortNo) => ({ id, object_id: OBJECT, gpr_contract_id: contractId, name, start_date: start, end_date: end, row_key: rowKey, sort_no: sortNo })
const contract = (id, number, date, name, extra) => ({
  id, object_id: OBJECT, contract_id: `reg-${id}`, counterparty_id: `cpg-${id.slice(-1)}`, contract_number: number, contract_date: date, counterparty_name: name,
  basis_document_id: null, basis_s3_document_id: null, basis_label: null, basis_note: null, row_version: 1, created_by_name: 'Иванова Анна',
  created_at: '2026-12-02T09:00:00Z', updated_by_name: 'Иванова Анна', updated_at: '2026-12-02T09:00:00Z', ...extra,
})

async function seed() {
  const db = window.__fakeDb
  const empty = mode === 'empty'
  const history = mode === 'history'
  const src = params.get('src') || 'pdf'

  db.objects = [...(db.objects || []).filter((o) => o.id !== OBJECT), { id: OBJECT, name: 'ЖК Пример, корпус 1', status: 'main_construction' }]
  const fileRow = async (id, key, name, mime, bytes, extra = {}) => ({
    id, owner_type: 'object', owner_id: OBJECT, s3_key: key, file_name: name, mime_type: mime, size_bytes: bytes.length, sha256: await sha256(bytes), doc_category: null,
    created_at: '2026-12-01T08:00:00Z', ...extra,
  })
  const files = [
    await fileRow('f-dgp', `objects/${OBJECT}/dgp.pdf`, 'Договор генподряда.pdf', 'application/pdf', bytesOf(pdfText('dgp'))),
    src === 'docx'
      ? await fileRow('f-app', `objects/${OBJECT}/app.docx`, 'Приложение 3.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytesOf(pdfText('app-docx')))
      : await fileRow('f-app', `objects/${OBJECT}/app.pdf`, 'Приложение 3.pdf', 'application/pdf', bytesOf(pdfText('app'))),
    await fileRow('f-md', `objects/${OBJECT}/app.md`, 'Приложение 3.md', 'text/markdown', bytesOf(MD_TEXT), { doc_category: 'object_doc_md' }),
    await fileRow('f-ds1', `objects/${OBJECT}/ds1.pdf`, 'ДС 1.pdf', 'application/pdf', bytesOf(pdfText('ds1'))),
    await fileRow('f-sh139', `objects/${OBJECT}/sheet-139.png`, 'лист-139.png', 'image/png', PNG_BYTES, { doc_category: 'gpr_sheet' }),
    await fileRow('f-sh140', `objects/${OBJECT}/sheet-140.png`, 'лист-140.png', 'image/png', PNG_BYTES, { doc_category: 'gpr_sheet' }),
    await fileRow('f-ctr', 'contracts/reg-gc-4/dogovor-demo-04.pdf', 'Договор ДЕМО-04.pdf', 'application/pdf', bytesOf(pdfText('ctr')), { owner_type: 'contract', owner_id: 'reg-gc-4' }),
  ]
  db.s3_documents = [...(db.s3_documents || []), ...files]
  window.__fakeFiles = {
    ...(window.__fakeFiles || {}),
    [`objects/${OBJECT}/dgp.pdf`]: pdfUrl('dgp'), [`objects/${OBJECT}/app.pdf`]: pdfUrl('app'), [`objects/${OBJECT}/app.docx`]: pdfUrl('app-docx'), [`objects/${OBJECT}/app.md`]: MD,
    [`objects/${OBJECT}/ds1.pdf`]: pdfUrl('ds1'), [`objects/${OBJECT}/sheet-139.png`]: PNG, [`objects/${OBJECT}/sheet-140.png`]: PNG, 'contracts/reg-gc-4/dogovor-demo-04.pdf': pdfUrl('ctr'),
  }
  const fileOf = (id) => files.find((f) => f.id === id) || null
  const docRow = (id, extra) => {
    const signed = fileOf(extra.signed_s3_document_id)
    const md = fileOf(extra.md_s3_document_id)
    return {
      id, object_id: OBJECT, parent_document_id: null, document_type: 'attachment', name: id, document_number: null, document_date: null, notes: null,
      order_number: 0, created_at: '2026-10-01T09:00:00Z', signed, editable: null, md, signed_s3_document_id: null, editable_s3_document_id: null, md_s3_document_id: null, ...extra,
    }
  }
  const docs = [
    docRow('od-dgp', { document_type: 'general_contract', name: 'Договор генерального подряда', document_number: 'ДГП-ДЕМО-1', document_date: '2026-09-01', signed_s3_document_id: 'f-dgp' }),
    ...(src === 'deleted' || history ? [] : [docRow('od-app', {
      parent_document_id: 'od-dgp', name: 'Приложение № 3. График строительных работ', document_number: 'Прил. 3', signed_s3_document_id: 'f-app', md_s3_document_id: 'f-md',
    })]),
    docRow('od-ds1', { document_type: 'additional_agreement', name: 'ДС № 1', document_number: '1', document_date: '2027-02-10', signed_s3_document_id: 'f-ds1' }),
  ]
  db.object_documents = [...(db.object_documents || []).filter((d) => d.object_id !== OBJECT), ...docs]

  // Как в базе: у документа карточки выборка встраивает файлы по колонкам связи; удалили файл — связь обнуляется (ON DELETE SET NULL).
  const embed = (row) => {
    const f = (id) => window.__fakeDb.s3_documents.find((x) => x.id === id) || null
    row.signed = f(row.signed_s3_document_id)
    row.editable = f(row.editable_s3_document_id)
    row.md = f(row.md_s3_document_id)
  }
  window.__fakeTriggers = { ...(window.__fakeTriggers || {}), object_documents: embed }
  window.__fakeAfter = {
    ...(window.__fakeAfter || {}),
    s3_documents: (op, row, old) => {
      // Новый портал пишет sha256 загруженного файла (osp-api): стенд считает его по байтам, которые «хранилище» стенда получило.
      if (op === 'insert' && row?.s3_key && !row.sha256) {
        Promise.resolve().then(async () => {
          const url = window.__fakeFiles?.[row.s3_key]
          if (url) row.sha256 = await sha256(new Uint8Array(await (await fetch(url)).arrayBuffer()))
        }).catch(() => {})
      }
      if (op !== 'delete') return
      for (const d of window.__fakeDb.object_documents) {
        for (const col of ['signed_s3_document_id', 'editable_s3_document_id', 'md_s3_document_id']) if (d[col] === old.id) d[col] = null
        embed(d)
      }
    },
  }

  // Реестр договоров объекта и подрядчики (для редактора договора ГПР): подряда — ДЕМО-01…05, ДС, удалённый, чужого объекта.
  // Отпечаток каждой редакции — по её строкам (так же считает функция загрузки: повторная загрузка того же набора — «Изменений нет»).
  const fingerprints = () => {
    for (const r of db.gpr_revisions) {
      const fp = fingerprintOf(db.gpr_rows.filter((x) => x.revision_id === r.id).sort((a, b) => a.sort_no - b.sort_no))
      r.fingerprint = fp
      r.source_fingerprint = fp
    }
  }
  const registry = (id, number, cp, extra = {}) => ({
    id, object_id: OBJECT, record_type: 'dp', contract_number: number, contract_date: '2026-11-20', counterparty_id: cp, deleted_at: null, ...extra,
  })
  db.counterparties = [
    ...(db.counterparties || []).filter((c) => !String(c.id).startsWith('cpg-')),
    ...[['cpg-1', 'ООО «Демо-Монолит»'], ['cpg-2', 'АО «Демо-Фундамент»'], ['cpg-3', 'ООО «Демо-Фасад»'], ['cpg-4', 'ООО «Демо-Отделка»'], ['cpg-5', 'ООО «Демо-Кровля»']]
      .map(([id, name]) => ({ id, name, status: 'active', deleted_at: null })),
  ]
  db.contracts = [
    ...(db.contracts || []).filter((c) => !String(c.id).startsWith('reg-')),
    registry('reg-gc-1', 'ДЕМО-01', 'cpg-1'),
    registry('reg-gc-2', 'ДЕМО-02', 'cpg-2', { contract_date: '2026-12-01', deleted_at: '2026-12-05T10:00:00Z' }),
    registry('reg-gc-3', 'ДЕМО-03', 'cpg-3', { contract_date: '2026-12-03', object_id: 'obj-other' }),
    registry('reg-gc-4', 'ДЕМО-04', 'cpg-4', { contract_date: '2026-12-05' }),
    registry('reg-new-5', 'ДЕМО-05', 'cpg-5', { contract_date: '2026-12-06' }),
    registry('reg-ds-6', 'ДЕМО-05/ДС-1', 'cpg-5', { record_type: 'ds', contract_date: '2026-12-07' }),
    registry('reg-old-7', 'ДЕМО-06', 'cpg-5', { contract_date: '2026-12-02', deleted_at: '2026-12-08T10:00:00Z' }),
    registry('reg-other-8', 'ЧУЖОЙ-1', 'cpg-5', { object_id: 'obj-other' }),
  ]

  db.gpr_revisions = []
  db.gpr_revision_sheets = []
  db.gpr_rows = []
  db.gpr_contracts = []
  db.gpr_stages = []
  installGprRpc({ object: OBJECT, isAdmin: () => !params.get('asRole') && params.get('canEdit') !== '0' })
  if (mode === 'missing') {
    window.__fakeErrors = { ...(window.__fakeErrors || {}), gpr_revisions: { code: 'PGRST205', message: "Could not find the table 'public.gpr_revisions' in the schema cache" } }
  }
  if (empty || mode === 'missing') return

  let active
  if (mode === 'big') {
    const rows = bigRows()
    db.gpr_revisions.push(revision({ id: REV1, revision_no: 1, source_document_id: 'od-app', source_label: 'Приложение № 3, Прил. 3', sheet_mode: 'offset', first_page: 139, row_count: rows.length }))
    db.gpr_rows.push(...buildRows(REV1, { sheetOf: (n) => 139 + (n % 5), sheetRev: REV1, rows }))
    db.gpr_contracts.push(contract('gc-1', 'ДЕМО-01', '2026-11-20', 'ООО «Демо-Монолит»', { basis_document_id: 'od-dgp', basis_label: 'Договор генерального подряда' }))
    db.gpr_stages.push(
      stage('gs-1', 'gc-1', 'Первый этап', '2026-12-10', '2027-01-20', 'big-3', 1),
      stage('gs-2', 'gc-1', 'Второй этап', '2027-01-05', '2027-03-30', 'big-120', 2),
      stage('gs-3', 'gc-1', 'Третий этап', '2028-01-05', '2028-03-30', 'big-4000', 3),
    )
    return
  }
  if (history) {
    // Прежняя редакция: листы 139 и 140 — файлы объекта; сроки 02.04 были до 08.04.2027. Действующая: ДС № 1 перенёс окончание на 15.04.2027.
    const sheetOf = (n) => Math.min(140, 139 + Math.floor((n - 1) / 8))
    db.gpr_revisions.push(
      revision({ id: REV1, revision_no: 1, status: 'archived', format: 'prototype', fingerprint: hex('b'), source_fingerprint: hex('b'), created_at: '2026-12-01T09:00:00Z' }),
      revision({
        id: REV2, revision_no: 2, basis_label: 'ДС № 1 от 10.02.2027', basis_document_id: 'od-ds1', basis_number: '1', basis_date: '2027-02-10', replaced_revision_id: REV1,
        created_by_name: 'Петров Пётр', created_at: '2027-02-11T10:30:00Z', fingerprint: hex('c'), source_fingerprint: hex('c'),
        changes: [{ kind: 'dates', row_key: 'a3-10', pos_no: '10', code: '02.04', name: 'Демонтаж ограждения котлована', was: { start: '2027-01-04', end: '2027-04-08' }, now: { start: '2027-01-04', end: '2027-04-15' } }],
      }),
    )
    db.gpr_revision_sheets.push(
      { id: 'sh-139', object_id: OBJECT, revision_id: REV1, page: 139, s3_document_id: 'f-sh139', file_name: 'лист-139.png' },
      { id: 'sh-140', object_id: OBJECT, revision_id: REV1, page: 140, s3_document_id: 'f-sh140', file_name: 'лист-140.png' },
    )
    db.gpr_rows.push(
      ...buildRows(REV1, { sheetOf, sheetRev: REV1, patch: { 'a3-10': { end: '2027-04-08' } }, changedRev: null }).map((r) => ({ ...r, changed_revision_id: null })),
      ...buildRows(REV2, { sheetOf, sheetRev: REV1, patch: { 'a3-10': { end: '2027-04-15' } }, changedRev: REV2 }),
    )
    active = REV2
  } else {
    // Листы 139–143 — в приложении к ДГП карточки: файл начинается с листа 139 (лист 140 = страница 2).
    const sheetOf = (n) => 139 + Math.floor((n - 1) / 7)
    db.gpr_revisions.push(revision({
      id: REV1, revision_no: 1, source_document_id: src === 'deleted' ? null : 'od-app', source_label: 'Приложение № 3, Прил. 3', sheet_mode: 'offset', first_page: 139,
    }))
    db.gpr_rows.push(...buildRows(REV1, { sheetOf, sheetRev: REV1 }))
    active = REV1
  }

  window.__gprActive = active
  fingerprints()
  if (params.get('contracts') === '0') return
  db.gpr_contracts.push(
    contract('gc-1', 'ДЕМО-01', '2026-11-20', 'ООО «Демо-Монолит»', { basis_document_id: 'od-dgp', basis_label: 'Договор генерального подряда № ДГП-ДЕМО-1 от 01.09.2026' }),
    contract('gc-2', 'ДЕМО-02', '2026-12-01', 'АО «Демо-Фундамент»', { basis_label: 'Протокол согласования' }),
    contract('gc-3', 'ДЕМО-03', '2026-12-03', 'ООО «Демо-Фасад»', { basis_note: 'Договор перенесён' }),
    contract('gc-4', 'ДЕМО-04', '2026-12-05', 'ООО «Демо-Отделка»', { basis_s3_document_id: 'f-ctr', basis_label: 'Договор ДЕМО-04 (скан)' }),
  )
  db.gpr_stages.push(
    stage('gs-1', 'gc-1', 'Демонтаж ограждения (этап 1)', '2027-01-11', '2027-04-22', 'a3-10', 1),
    stage('gs-2', 'gc-1', 'Разработка грунта котлована', '2027-01-04', '2027-03-10', 'a3-7', 2),
    stage('gs-3', 'gc-2', 'Подготовка основания', '2027-02-24', '2027-03-25', 'a3-13', 1),
    stage('gs-4', 'gc-2', 'Армирование плиты', '2027-03-26', '2027-05-05', 'a3-15', 2),
    stage('gs-5', 'gc-2', 'Бетонирование плиты', '2027-05-06', '2027-06-20', 'a3-16', 3),
    stage('gs-6', 'gc-2', 'Дренаж', '2027-06-20', '2027-07-30', 'a3-18', 4),
    stage('gs-7', 'gc-3', 'Монтаж фасадной системы', '2028-02-01', '2028-06-30', 'a3-gone', 1),
  )
}

// Коллега загрузил новую редакцию: она действующая, прежняя уходит в историю (строки и этапы те же — этапы привязаны по row_key).
window.__gprColleague = () => {
  const db = window.__fakeDb
  const cur = db.gpr_revisions.find((r) => r.status === 'active')
  const id = `gr-${db.gpr_revisions.length + 1}`
  const no = Math.max(...db.gpr_revisions.map((r) => r.revision_no)) + 1
  cur.status = 'archived'
  db.gpr_revisions.push(revision({
    id, revision_no: no, basis_label: `ДС № ${no - 1} от 01.03.2027`, replaced_revision_id: cur.id, created_by_name: 'Сидорова Мария', created_at: '2027-03-01T08:00:00Z', fingerprint: hex('d'), source_fingerprint: hex('d'),
  }))
  db.gpr_rows.push(...db.gpr_rows.filter((r) => r.revision_id === cur.id).map((r) => ({ ...r, id: `${id}-${r.sort_no}`, revision_id: id })))
  window.__fakeTouch('gpr_revisions')
  window.__fakeTouch('gpr_rows')
  return id
}

if (mode !== null) await seed()

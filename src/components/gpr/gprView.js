// Вкладка «ГПР»: чистые помощники показа (без React и сети; проверяются tests/tender/gpr.test.mjs). Правила графика — gprModel.js,
// запросы — services/gpr.js. Здесь: страница PDF для листа, источник листов редакции, подписи изменений, состояния договоров.
import { KIND, formatDateRu, isIsoDate, rowKind, startOf, endOf } from './gprModel.js'

// ———— Права и кнопки правки ————

// Свойство editing вкладки (GprWorkspace → GprBoard): обработчики окон правки этапа 3в. Подпись кнопки — по плану; аргумент обработчика —
// то, что нужно окну: договор ГПР (c) или работа (info из analyzeRows: info.row, info.items). Без права «Объекты» editing равно null.
export const GPR_EDITING = {
  onAddGraph: { label: 'Добавить график ДГП', where: 'пустое состояние' },
  onAddContract: { label: 'Добавить договор подряда', where: 'шапка' },
  onReviseDates: { label: 'Изменить сроки по ДС', where: 'шапка' },
  onNewRevision: { label: 'Загрузить новую редакцию', where: 'шапка' },
  onChangeSheetSource: { label: 'Сменить документ листов', where: 'шапка' },
  onDeleteGraph: { label: 'Удалить график', where: 'шапка; только по условиям gpr_delete (canDeleteGraph)' },
  onEditContract: { label: 'Изменить', where: 'карточка договора; аргумент — договор ГПР' },
  onDeleteContract: { label: 'Удалить', where: 'карточка договора; аргумент — договор ГПР' },
  onAddStage: { label: 'Добавить этап подрядчика', where: 'окно работы; аргумент — работа (info)' },
}

// «Удалить график» (gpr_delete): сотрудник с правкой «Объектов» — только если редакция одна и договоров ГПР нет; иначе администратор.
export const canDeleteGraph = ({ revisionsCount, contractsCount, isAdmin }) => Boolean(isAdmin) || (revisionsCount <= 1 && contractsCount === 0)

// Файл-основание договора подряда (s3_documents, owner_type = 'contract') открывает только тот, кому сервер даёт право на файлы договоров
// (просмотр или правка «Договоров»). Остальные видят подпись основания без ссылки. Номер, дата и подрядчик видны всем (решение владельца).
export const canOpenContractFiles = ({ canView, canEdit }) => Boolean(canView('contracts') || canEdit('contracts'))

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

// ———— Листы ————

// Страница PDF для листа графика. sheet_mode редакции: 'document' — страницы как в документе (страница = лист); 'offset' — файл
// начинается со страницы first_page (страница = лист − first_page + 1). Результат: { page } или { page: null, problem }.
export function sheetPage(revision, sheet) {
  const n = Number(sheet)
  if (!Number.isInteger(n) || n < 1) return { page: null, problem: 'no_sheet' }
  if (revision?.sheet_mode === 'offset') {
    const first = Number(revision.first_page)
    if (!Number.isInteger(first) || first < 1) return { page: null, problem: 'no_first_page' }
    const page = n - first + 1
    return page >= 1 ? { page } : { page: null, problem: 'before_first_page', first }
  }
  return { page: n }
}

// Откуда берутся листы редакции: 'document' — документ карточки (source_document_id); 'sheets' — файлы gpr_revision_sheets; 'deleted' — документ
// удалён из карточки (остался слепок подписи); 'none' — источник не указан. sheets — листы этой редакции (loadSheets).
export function revisionSourceKind(revision, sheets) {
  if (!revision) return 'none'
  if (revision.source_document_id) return 'document'
  if (sheets?.length) return 'sheets'
  if (revision.source_label) return 'deleted'
  return 'none'
}

export const DELETED_DOC_TEXT = 'Документ удалён из карточки'
export const NOT_PDF_TEXT = 'Лист не открывается: файл не PDF'

// ———— Даты и подписи ————

export function formatDateTimeRu(iso) {
  const d = iso ? new Date(iso) : null
  if (!d || Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

// «04.01.2027 — 15.04.2027»; нет даты — «—».
export const datesText = (x) => `${formatDateRu(startOf(x)) || '—'} — ${formatDateRu(endOf(x)) || '—'}`

// Срок строки ДГП для окна: период, веха (одна дата) или «нет сроков».
export function rowDatesText(row) {
  const kind = rowKind(row)
  if (kind === KIND.MILESTONE) return `Веха: ${formatDateRu(startOf(row) || endOf(row))}`
  if (kind === KIND.UNDATED) return 'Сроков нет'
  return datesText(row)
}

// Почему строка «Требует уточнения».
export function clarifyReason(row) {
  const kind = rowKind(row)
  if (kind === KIND.CONFLICT) {
    return `Окончание (${formatDateRu(endOf(row))}) раньше начала (${formatDateRu(startOf(row))}). Даты оставлены как в документе: сверьте срок с подписанным листом.`
  }
  if (kind === KIND.UNDATED) return 'В документе у работы нет сроков. Уточните срок по подписанному листу.'
  return ''
}

// Отметка договора по состоянию в реестре (gpr_contract_states): missing и deleted — договора в реестре нет, moved — на другом объекте.
export function contractStateMark(state) {
  if (state === 'missing' || state === 'deleted') return { text: 'Договор удалён из реестра', tone: 'danger' }
  if (state === 'moved') return { text: 'Перенесён на другой объект', tone: 'warn' }
  return null
}

export function contractTitle(c) {
  const number = String(c?.number ?? c?.contract_number ?? '').trim()
  const date = c?.date ?? c?.contract_date
  return `Договор${number ? ` № ${number}` : ' без номера'}${isIsoDate(date) ? ` от ${formatDateRu(date)}` : ''}`
}

// Этапы по id: { row (строка ДГП или null), cmp (результат compareStage) } — из разбора вкладки (analyzeRows).
export function stageIndex(analysis) {
  const out = new Map()
  for (const info of analysis.byKey.values()) for (const { stage, cmp } of info.items) out.set(stage.id, { row: info.row, cmp })
  for (const { stage, cmp } of analysis.orphanStages) out.set(stage.id, { row: null, cmp })
  return out
}

// Подпись отклонения этапа: «Окончание позже на 7 дней» (обе — через « · »); у вехи и «Требует уточнения» — пояснение; иначе ''.
export function deviationLabel(cmp) {
  if (!cmp) return ''
  if (cmp.messages?.length) return cmp.messages.join(' · ')
  return cmp.note || ''
}

// ———— Перечень изменений редакции (gpr_revisions.changes) ————

const rowLabel = (ch) => [ch.pos_no ? `№ ${ch.pos_no}` : '', ch.code, ch.name].filter(Boolean).join(' · ') || ch.row_key || 'Строка'
const orDash = (v) => (v == null || v === '' ? '—' : String(v))

// { label, text } для одной записи перечня; kind — dates | name | fields | added | removed | source (gpr_import, gpr_revise, gpr_source_set).
export function describeChange(ch) {
  const label = rowLabel(ch)
  const was = ch.was || {}
  const now = ch.now || {}
  switch (ch.kind) {
    case 'dates':
      return { label, text: `Сроки: ${datesText(was)} → ${datesText(now)}` }
    case 'name':
      return ch.kept
        ? { label, text: `Наименование сохранено: «${orDash(was.name)}» (в файле: «${orDash(ch.file?.name)}»)` }
        : { label, text: `Наименование: «${orDash(was.name)}» → «${orDash(now.name)}»` }
    case 'fields':
      return { label, text: `№ п/п, код, вид работ: ${[was.pos_no, was.code, was.work_type].map(orDash).join(' / ')} → ${[now.pos_no, now.code, now.work_type].map(orDash).join(' / ')}` }
    case 'added':
      return { label, text: `Строка добавлена, срок ${datesText(now)}` }
    case 'removed':
      return { label, text: `Строка убрана, срок был ${datesText(was)}` }
    case 'source': {
      const who = [ch.by, formatDateTimeRu(ch.at)].filter(Boolean).join(', ')
      return { label: 'Источник листов', text: `Исправлен источник листов${who ? ` (${who})` : ''}` }
    }
    default:
      return { label, text: 'Изменение' }
  }
}

// ———— Файл выгрузки ————

// «ГПР — ЖК Пример — редакция 2 — 08.12.2026.xlsx»: без знаков, запрещённых в именах файлов Windows.
export function exportFileName(objectName, revisionNo, date = new Date()) {
  const name = String(objectName || 'объект').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'объект'
  return `ГПР — ${name} — редакция ${revisionNo} — ${date.toLocaleDateString('ru-RU')}.xlsx`
}

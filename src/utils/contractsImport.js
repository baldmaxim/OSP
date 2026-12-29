// Логика импорта документов (договоров и ДС) из Excel: парсинг, нормализация,
// валидация. Чистые функции без React — используются в ContractsImportModal.
// Импорт собирает тот же payload, что и ручная форма, и подчиняется тем же
// правилам иерархии (utils/contractAmendments.js) — двух реализаций нет.
import * as XLSX from 'xlsx'
import {
  DOC_TYPE,
  DOC_TYPE_LABEL,
  OVERRIDABLE_FIELDS,
  effectiveValues,
  planAmendment,
} from './contractAmendments'
import { docIdLabel, labelDocIds, resolveDocId } from './contractDocId'
import { LARIX_LINK_FIELD, LARIX_LINK_LABEL } from './contractLarix'
import { LAWYER_FIELD, matchLawyerByName } from './contractLawyer.js'
import { CONTRACT_KINDS, fullNumberKey } from './contractNumbering.js'
import { normMatchName } from './matchName'

// --- «История» загруженного документа ---
// Событие «Создание»: то же начало, что пишет ручная форма (ContractsPage: «Создан договор № …» /
// «Создано <вид ДС> № … к документу ID …»), и откуда документ взялся — файл и строка Excel. На базе Яндекса
// автора, роль и время ставит сервер (audit_log_stamp); имя и роль из браузера — для прежнего портала.
// До 19.11.2026 импорт событие не писал — у загруженных документов «История» была пустой (миграция 20270222).
export function importCreatedEvent({ contractId, payload, parentDisplayId = null, fileName = '', excelRow = null, author = {} }) {
  const number = payload?.contract_number ? ` № ${payload.contract_number}` : ' (без номера)'
  const isDs = Boolean(payload?.record_type) && payload.record_type !== DOC_TYPE.CONTRACT
  const head = isDs
    ? `Создано ${DOC_TYPE_LABEL[payload.record_type] || 'ДС'}${number}${parentDisplayId != null ? ` к документу ID ${parentDisplayId}` : ''}`
    : `Создан договор${number}`
  const file = String(fileName || '').trim()
  const where = [file ? `«${file}»` : '', excelRow != null ? `строка ${excelRow}` : ''].filter(Boolean).join(', ')
  return {
    contract_id: contractId,
    event_type: 'created',
    description: `${head}. Документ загружен импортом из Excel${where ? `: ${where}` : ''}.`,
    new_value: { source: 'import', file: file || null, row: excelRow ?? null },
    changed_by_role: author.role || null,
    changed_by_name: author.name || null,
  }
}

// Какая вставленная запись — из какой строки файла. Пакетная вставка возвращает записи в порядке строк: если весь
// ответ совпал со строками по порядку (вид, номер, сторона, объект) — пары по порядку. Иначе — только однозначные
// совпадения по тем же признакам; строка не нашлась однозначно — она не указывается (null), запись всё равно
// получает событие.
export function pairInserted(rows, inserted) {
  const key = (p) => [p?.record_type || '', p?.contract_number || '', p?.counterparty_id || '', p?.object_id || ''].join('|')
  const list = inserted || []
  if (list.length === rows.length && list.every((rec, i) => key(rows[i].result.payload) === key(rec))) {
    return list.map((rec, i) => ({ rec, row: rows[i] }))
  }
  const byKey = new Map()
  rows.forEach((r) => {
    const k = key(r.result.payload)
    byKey.set(k, [...(byKey.get(k) || []), r])
  })
  return list.map((rec) => {
    const found = byKey.get(key(rec)) || []
    return { rec, row: found.length === 1 ? found[0] : null }
  })
}

// --- Канонические колонки шаблона ---
// key — внутреннее имя, header — заголовок в Excel-шаблоне, aliases — прежние и
// допустимые написания заголовка (по ним колонка тоже узнаётся).
// Колонки сопоставляются по заголовкам, поэтому старые файлы (29 колонок, без
// ДГП и путей) грузятся как раньше: отсутствующие колонки просто пусты.
//
// Путь к Larix.CPM — это document_link (см. utils/contractLarix.js): раньше колонка
// называлась «Ссылка на документ». «CPM» в заголовке набирают и латиницей, и
// кириллицей — буквы выглядят одинаково, поэтому принимаются оба написания.
// Колонок «Внесён в Larix» и «№ в Larix» больше нет: состояние выводится из пути;
// в старых файлах они просто не читаются.
export const IMPORT_COLUMNS = [
  { key: 'record_type', header: 'Тип' },
  { key: 'parent_display_id', header: 'ID изменяемого документа' },
  { key: 'contract_number', header: '№ документа' },
  { key: 'contract_date', header: 'Дата документа' },
  { key: 'status', header: 'Статус' },
  { key: 'counterparty_name', header: 'Наименование контрагента' },
  { key: 'counterparty_inn', header: 'ИНН контрагента' },
  { key: 'gen_director_name', header: 'ФИО Ген.директора' },
  { key: 'phone', header: 'Телефон' },
  { key: 'email', header: 'Email' },
  { key: 'object_name', header: 'Объект работ' },
  { key: 'tender', header: 'Тендер (необязательно)' },
  { key: 'work_name', header: 'Наименование работ' },
  { key: 'lawyer', header: 'Ответственный юрист' },
  { key: 'handled_by_us', header: 'Ведёт наш отдел' },
  { key: 'contract_amount', header: 'Сумма по документу' },
  { key: 'gp_amount', header: 'Сумма генподряда (ДГП)' },
  { key: 'currency', header: 'Валюта' },
  { key: 'vat_rate', header: 'Ставка НДС' },
  { key: 'amount_includes_vat', header: 'Хранение суммы' },
  { key: 'bsm', header: 'БСМ' },
  { key: 'warranty_retention_percent', header: 'Гарантийное удержание' },
  { key: 'warranty_retention_period', header: 'Срок гарантийных удержаний' },
  { key: 'work_start_date', header: 'Начало работ' },
  { key: 'work_end_date', header: 'Окончание работ' },
  { key: 'accepted_date', header: 'Дата принятия в работу' },
  { key: 'signed_date', header: 'Дата подписания' },
  { key: 'warranty_period', header: 'Срок гарантии на работы' },
  { key: 'folder_path', header: 'Путь к папке' },
  { key: 'signal_link', header: 'Путь к Signal' },
  {
    key: LARIX_LINK_FIELD,
    header: LARIX_LINK_LABEL,
    aliases: ['Путь к Larix.СРМ', 'Путь к Larix', 'Ссылка на Larix', 'Ссылка на документ'],
  },
  { key: 'notes', header: 'Примечание' },
  { key: 'comments', header: 'Комментарии' },
  // Вид договора (миграция 20270431) — необязательная и только последней: файл без заголовков читается по порядку колонок.
  { key: 'contract_kind', header: 'Вид договора' },
]

// Колонки шаблона и отчёта: вида договора нет, пока его нет в базе.
export const importColumns = (kinds) => (kinds ? IMPORT_COLUMNS : IMPORT_COLUMNS.filter((c) => c.key !== 'contract_kind'))

export const TEMPLATE_HEADERS = IMPORT_COLUMNS.map((c) => c.header)

// --- Нормализация текста ---
function nfold(s) {
  // Нижний регистр, ё→е, схлопывание любых пробелов (в т.ч. неразрывных — их
  // покрывает \s в JS), обрезка краёв.
  return String(s == null ? '' : s)
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim()
}

// Нормализация заголовка: как nfold, но без пунктуации (№, точки, скобки и пр.).
function normHeader(s) {
  return nfold(s).replace(/[^a-zа-я0-9 ]/gi, ' ').replace(/\s+/g, ' ').trim()
}

// Нормализация имени для сопоставления — в matchName.js (общий код сайта и службы osp-api); здесь реэкспорт.
export { normMatchName }

// ИНН: оставляем только цифры (точный ключ).
export function normInn(s) {
  return String(s == null ? '' : s).replace(/\D/g, '')
}

// --- Сопоставление заголовков с колонками файла ---
// Возвращает { colIndexByKey, matched } — индекс колонки в ФАЙЛЕ по каждому key.
// Если заголовки узнаваемы (совпало большинство) — по заголовкам, иначе позиционно.
export function mapHeaderRow(headerRow = []) {
  const fileNorms = headerRow.map((h) => normHeader(h))
  const byHeader = {}
  let matched = 0
  IMPORT_COLUMNS.forEach((col) => {
    const targets = [col.header, ...(col.aliases || [])].map(normHeader)
    const j = fileNorms.findIndex((h) => h && targets.includes(h))
    if (j >= 0) {
      byHeader[col.key] = j
      matched++
    } else {
      byHeader[col.key] = null // колонки нет в файле — значение пустое
    }
  })
  // Если по заголовкам почти ничего не совпало — считаем, что порядок стандартный.
  if (matched < Math.ceil(IMPORT_COLUMNS.length * 0.5)) {
    const positional = {}
    IMPORT_COLUMNS.forEach((col, i) => { positional[col.key] = i })
    return { colIndexByKey: positional, matched, positional: true }
  }
  return { colIndexByKey: byHeader, matched, positional: false }
}

// --- Дата ---
function daysInMonth(y, m) {
  return [31, (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28,
    31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
}
function validYMD(y, m, d) {
  if (!(y >= 1900 && y <= 2100)) return false
  if (!(m >= 1 && m <= 12)) return false
  if (!(d >= 1 && d <= daysInMonth(y, m))) return false
  return true
}
function fmtYMD(y, m, d) {
  const p = (n) => String(n).padStart(2, '0')
  return `${y}-${p(m)}-${p(d)}`
}

// parseDate → { value:'YYYY-MM-DD' } | { empty:true } | { error:true }
export function parseDate(v) {
  if (v == null || v === '') return { empty: true }
  // Excel-serial (число): используем разбор SheetJS, учитывающий баг 1900.
  if (typeof v === 'number') {
    const dc = XLSX.SSF && XLSX.SSF.parse_date_code ? XLSX.SSF.parse_date_code(v) : null
    if (dc && dc.y && validYMD(dc.y, dc.m, dc.d)) return { value: fmtYMD(dc.y, dc.m, dc.d) }
    return { error: true }
  }
  if (v instanceof Date && !isNaN(v.getTime())) {
    return { value: fmtYMD(v.getFullYear(), v.getMonth() + 1, v.getDate()) }
  }
  const s = String(v).trim()
  if (!s) return { empty: true }
  // ДД<sep>ММ<sep>ГГГГ, где sep ∈ . - / и допускаются пробелы вокруг.
  let m = s.match(/^(\d{1,2})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{4})$/)
  if (m) {
    const d = +m[1], mo = +m[2], y = +m[3]
    return validYMD(y, mo, d) ? { value: fmtYMD(y, mo, d) } : { error: true }
  }
  // ГГГГ-ММ-ДД (ISO).
  m = s.match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})$/)
  if (m) {
    const y = +m[1], mo = +m[2], d = +m[3]
    return validYMD(y, mo, d) ? { value: fmtYMD(y, mo, d) } : { error: true }
  }
  return { error: true }
}

// --- Сумма ---
// Понимает Excel number и строки: "8 285 000,00", "8285000", "8 285 000.00".
export function parseAmount(v) {
  if (v == null || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null
  let s = String(v).replace(/[₽$€¥£]/g, '').replace(/\s/g, '')
  if (!s) return null
  const hasComma = s.includes(','), hasDot = s.includes('.')
  if (hasComma && hasDot) s = s.replace(/,/g, '')      // запятая — разделитель тысяч
  else if (hasComma) s = s.replace(',', '.')           // запятая — десятичный разделитель
  s = s.replace(/[^\d.-]/g, '')
  const n = parseFloat(s)
  return Number.isFinite(n) && n >= 0 ? n : null
}

// --- Валюта --- (не выдумываем новую из-за другого написания)
export function normalizeCurrency(v) {
  const s = nfold(v).replace(/\./g, '')
  if (!s) return 'RUB'
  if (['р', 'руб', 'рубли', 'рубль', '₽', 'rub'].includes(s) || s.startsWith('руб')) return 'RUB'
  if (['¥', 'cny', 'юань', 'юани'].includes(s)) return 'CNY'
  if (['$', 'usd', 'доллар', 'долларов'].includes(s)) return 'USD'
  if (['€', 'eur', 'евро'].includes(s)) return 'EUR'
  const up = String(v).trim().toUpperCase()
  if (['RUB', 'CNY', 'USD', 'EUR'].includes(up)) return up
  return 'RUB'
}

// --- НДС --- → { value:number|null } | { error:true }
const VAT_ALLOWED = [0, 5, 7, 10, 20, 22]
export function normalizeVat(v) {
  if (v == null || v === '') return { value: null }
  const s = nfold(v)
  if (s.includes('без')) return { value: null } // «Без НДС»
  const num = parseFloat(String(v).replace('%', '').replace(',', '.').replace(/\s/g, ''))
  if (Number.isFinite(num) && VAT_ALLOWED.includes(num)) return { value: num }
  return { error: true }
}

// --- Хранение суммы --- «С НДС» → true, «Без НДС» → false, пусто → true.
export function normalizeAmountIncludesVat(v) {
  const s = nfold(v)
  if (!s) return true
  if (s.includes('без')) return false
  return true
}

// --- Гарантийное удержание --- процент; пусто/«-»/«нет» → null.
export function normalizeRetention(v) {
  if (v == null) return null
  const s = nfold(v)
  if (s === '' || s === '-' || s === '—' || s === 'нет' || s === 'н/д') return null
  const num = parseFloat(String(v).replace('%', '').replace(',', '.').replace(/\s/g, ''))
  if (Number.isFinite(num) && num >= 0 && num <= 100) return num
  return null
}

// --- Тип документа --- → { value:'dp'|'ds_vor'|'ds_extra' } | { error:true }
//
// Три значения шаблона: «Договор», «ДС на изменение ВОР», «ДС на дополнительные
// работы». Распознаём и вольные формулировки из старых файлов, но подвид ДС
// обязан быть указан явно: молча считать «ДС» изменением ВОР нельзя — это
// разные ветки и разный расчёт суммы.
export function normalizeRecordType(v) {
  const n = nfold(v).replace(/\./g, '').replace(/-/g, ' ').replace(/\s+/g, ' ').trim()
  if (!n) return { error: true }

  const isDs = n.startsWith('дс') || n.includes('доп согл') || n.includes('допсогл') ||
    n.includes('дополнительное соглашение')
  if (isDs || n.includes('дополнительн')) {
    if (n.includes('вор') || n.includes('изменени')) return { value: DOC_TYPE.CHANGE }
    if (n.includes('дополнительн') && n.includes('работ')) return { value: DOC_TYPE.EXTRA }
    return { error: true, ambiguousDs: true }
  }

  const dpHit = n.startsWith('дп') || n.includes('подряд') || n.includes('основной договор') ||
    n.includes('осн договор') || n === 'договор'
  if (dpHit) return { value: DOC_TYPE.CONTRACT }
  return { error: true }
}

// --- Вид договора --- → { value:'podryad'|'sale'|'lease'|'service'|null } | { error:true }; пусто — не указан.
// Названия из интерфейса и «Договор подряда / реализации / аренды / услуг»; регистр и пробелы не важны.
const KIND_PHRASES = { podryad: 'подряда', sale: 'реализации', lease: 'аренды', service: 'услуг' }
const compact = (s) => nfold(s).replace(/ /g, '')
const KIND_BY_TEXT = new Map(CONTRACT_KINDS.flatMap((k) => [
  [compact(k.label), k.value],
  [compact(`Договор ${KIND_PHRASES[k.value]}`), k.value],
]))
export function normalizeContractKind(v) {
  const s = compact(v)
  if (!s) return { value: null }
  const value = KIND_BY_TEXT.get(s)
  return value ? { value } : { error: true }
}

// --- Статус --- → { value } | { error:true }; пусто → completed.
export function normalizeStatus(v) {
  const s = nfold(v)
  if (!s) return { value: 'completed' }
  if (s.includes('заявк') || s.includes('заключени')) return { value: 'new_request' }
  if (s.includes('приостанов')) return { value: 'paused' }
  // Проверяем до «заверш» и «в работ»: формулировка «ожидание подписания» может
  // соседствовать с ними в одной ячейке, а этот статус конкретнее.
  if (s.includes('подписан') && (s.includes('ожидан') || s.includes('бум'))) {
    return { value: 'awaiting_paper_sign' }
  }
  if (s.includes('заверш')) return { value: 'completed' }
  if (s.includes('в работ') || s === 'работа' || s.includes('в работе')) return { value: 'in_work' }
  return { error: true }
}

// --- Да / Нет --- → true | false | null (пусто)
export function parseYesNo(v) {
  if (v === true || v === false) return v
  const s = nfold(v).replace(/\./g, '')
  if (!s) return null
  if (['да', 'yes', 'y', '1', '+', 'true', 'истина', 'внесен', 'внесён', 'ведет', 'ведёт'].includes(s)) return true
  if (['нет', 'no', 'n', '0', '-', '—', 'false', 'ложь', 'не внесен', 'не внесён'].includes(s)) return false
  return undefined
}

// --- Ссылка на документ --- (http/https или произвольный текст-ссылка; не ограничиваем GDrive)
export function parseDocumentLink(v) {
  const s = v == null ? '' : String(v).trim()
  return s || null
}

function textOrNull(v) {
  const s = v == null ? '' : String(v).trim()
  return s || null
}

// Занятые номера договоров: ключ номера → чей он (ID договора или строка файла). Номер удалённого договора занят, только если он по
// схеме КОД-ДП-ГГ-NNN, — то же правило, что в базе (contracts_number_assign, миграция 20270431).
export function contractNumberOwners(docs) {
  const owners = new Map()
  for (const d of docs) {
    if ((d.record_type || DOC_TYPE.CONTRACT) !== DOC_TYPE.CONTRACT) continue
    const key = fullNumberKey(d.contract_number)
    if (!key || (d.deleted_at && !/^[^|]+\|\d{4}\|\d+$/.test(key))) continue
    if (!owners.has(key) || !d.deleted_at) owners.set(key, `у договора ID ${d.display_id}${d.deleted_at ? ' (в «Удалённых»)' : ''}`)
  }
  return owners
}

// --- Валидация одной строки ---
// raw — объект { key: rawCellValue }; ctx — индексы справочников.
// Возвращает { kind, payload, errors:[{key,message}], warnings:[{type,label}], reason }.
export function validateRow(raw, ctx) {
  const errors = []
  const warnings = []

  // 1) Тип документа
  const typeRes = normalizeRecordType(raw.record_type)
  if (typeRes.error) {
    errors.push({
      key: 'record_type',
      message: typeRes.ambiguousDs
        ? 'Тип: укажите «ДС на изменение ВОР» или «ДС на дополнительные работы»'
        : 'Тип: непонятное или пустое значение',
    })
  }
  const recordType = typeRes.value || null
  const isDs = recordType === DOC_TYPE.CHANGE || recordType === DOC_TYPE.EXTRA

  // 2) Изменяемый документ (для ДС обязателен, для договора запрещён)
  const parentRaw = String(raw.parent_display_id == null ? '' : raw.parent_display_id).trim()
  let parentDoc = null
  if (recordType === DOC_TYPE.CONTRACT && parentRaw) {
    errors.push({ key: 'parent_display_id', message: 'У договора не может быть изменяемого документа' })
  }
  if (isDs) {
    if (!parentRaw) {
      errors.push({ key: 'parent_display_id', message: 'Для ДС укажите ID изменяемого документа' })
    } else {
      const parentRes = ctx.docIndex ? resolveDocId(raw.parent_display_id, ctx.docIndex) : { doc: null, reason: `Документ ID ${parentRaw} не найден` }
      parentDoc = parentRes.doc
      if (!parentDoc) {
        errors.push({ key: 'parent_display_id', message: parentRes.reason })
      } else if (parentDoc.deleted_at) {
        errors.push({ key: 'parent_display_id', message: `Документ ID ${parentRaw} удалён` })
      } else {
        // Правила иерархии — те же, что в форме и в триггере БД.
        const plan = planAmendment(recordType, parentDoc, ctx.docIndex)
        if (!plan.ok) {
          errors.push({ key: 'parent_display_id', message: labelDocIds(plan.reason, ctx.docIndex) })
        } else if (plan.parent.id !== parentDoc.id) {
          errors.push({
            key: 'parent_display_id',
            message: `Ветка уже изменена: указывайте актуальный документ ID ${docIdLabel(plan.parent, ctx.docIndex)}`,
          })
        }
      }
    }
  }

  // 3) Контрагент (ровно один, не создаём).
  // Для ДС необязателен: контрагент наследуется от договора и переназначаться
  // не должен. Если он всё же указан и не совпадает — это ошибка, а не «тихое»
  // расхождение данных.
  //
  // ИНН главнее названия: найден один контрагент по ИНН — берём его, даже если
  // название в файле записано иначе (или совпадает с другой компанией).
  // Контрагенты из «Удалённых» к договору не привязываются.
  const inn = normInn(raw.counterparty_inn)
  const name = String(raw.counterparty_name == null ? '' : raw.counterparty_name).trim()
  const nameKey = normMatchName(name)
  let counterpartyId = null
  if (!inn && !name) {
    if (!isDs) {
      errors.push({ key: 'counterparty_name', message: 'Контрагент не указан' })
      errors.push({ key: 'counterparty_inn', message: 'ИНН не указан' })
    }
  } else {
    const byInn = inn ? (ctx.cpByInn.get(inn) || []) : []
    const byName = nameKey ? (ctx.cpByName.get(nameKey) || []) : []
    if (inn) {
      if (byInn.length === 1) {
        counterpartyId = byInn[0]
      } else if (byInn.length > 1) {
        // Несколько действующих с одним ИНН (филиалы, дубли) — уточняем названием.
        const both = byInn.filter((id) => byName.includes(id))
        if (both.length === 1) counterpartyId = both[0]
        else errors.push({ key: 'counterparty_inn', message: 'Найдено несколько контрагентов с таким ИНН' })
      } else if (ctx.cpDeletedByInn?.has(inn)) {
        errors.push({ key: 'counterparty_inn', message: 'Контрагент с таким ИНН находится в «Удалённых» — восстановите его или укажите другого' })
      } else {
        errors.push({ key: 'counterparty_inn', message: 'Контрагент по ИНН не найден' })
      }
    } else {
      // ИНН пуст — ищем по названию.
      if (byName.length === 1) {
        counterpartyId = byName[0]
      } else if (byName.length > 1) {
        errors.push({ key: 'counterparty_name', message: 'Найдено несколько контрагентов с таким названием — укажите ИНН' })
      } else if (ctx.cpDeletedByName?.has(nameKey)) {
        errors.push({ key: 'counterparty_name', message: 'Контрагент с таким названием находится в «Удалённых» — восстановите его или укажите другого' })
      } else {
        errors.push({ key: 'counterparty_name', message: 'Контрагент по названию не найден' })
      }
    }
  }

  // 4) Объект (только существующий; оба отдела — ОС и ГО).
  // Для ДС необязателен — наследуется от договора, как и контрагент.
  const objName = String(raw.object_name == null ? '' : raw.object_name).trim()
  let objectId = null
  if (!objName) {
    if (!isDs) errors.push({ key: 'object_name', message: 'Объект не указан' })
  } else {
    const byObj = ctx.objByName.get(normMatchName(objName)) || []
    if (byObj.length === 0) errors.push({ key: 'object_name', message: 'Объект не найден' })
    else if (byObj.length > 1) errors.push({ key: 'object_name', message: 'Найдено несколько объектов с таким названием' })
    else objectId = byObj[0]
  }

  // 4) Даты
  const dateFields = [
    ['contract_date', 'Дата договора'],
    ['work_start_date', 'Начало работ'],
    ['work_end_date', 'Окончание работ'],
    ['accepted_date', 'Дата принятия в работу'],
    ['signed_date', 'Дата подписания'],
  ]
  const dates = {}
  for (const [key, label] of dateFields) {
    const r = parseDate(raw[key])
    if (r.error) errors.push({ key, message: `${label}: неверная дата` })
    dates[key] = r.value || null
  }

  // 4б) Ответственный юрист — действующий юрист ОСП по ФИО (полностью или началом: «Фамилия Имя» ↔ «Фамилия Имя Отчество»);
  // другой сотрудник или заблокированная учётка — ошибка строки (решение пользователя 23.11.2026, миграция 20270226).
  const lawyerName = String(raw.lawyer == null ? '' : raw.lawyer).trim()
  let lawyerId = null
  if (lawyerName) {
    const found = matchLawyerByName(lawyerName, ctx.lawyers)
    if (found.error) errors.push({ key: 'lawyer', message: `Ответственный юрист: ${found.error.charAt(0).toLowerCase()}${found.error.slice(1)}` })
    else lawyerId = found.id
  }

  // 4в) «Ведёт наш отдел»
  const handledRes = parseYesNo(raw.handled_by_us)
  if (handledRes === undefined) errors.push({ key: 'handled_by_us', message: 'Ведёт наш отдел: укажите «Да» или «Нет»' })

  // 4г) Путь к Larix.CPM — только ссылка. По нему договор считается внесённым в
  // Larix, а в старых файлах в этой колонке («Ссылка на документ») встречался путь
  // к сетевой папке: такой договор числился бы внесённым.
  const larixLinkRaw = parseDocumentLink(raw[LARIX_LINK_FIELD])
  if (larixLinkRaw && !/^https?:\/\/\S+$/i.test(larixLinkRaw)) {
    errors.push({
      key: LARIX_LINK_FIELD,
      message: `${LARIX_LINK_LABEL}: нужна ссылка вида https://… (путь к папке — в колонку «Путь к папке»)`,
    })
  }

  // 5) Статус
  const statusRes = normalizeStatus(raw.status)
  if (statusRes.error) errors.push({ key: 'status', message: 'Статус: непонятное значение' })

  // 6) НДС
  const vatRes = normalizeVat(raw.vat_rate)
  if (vatRes.error) errors.push({ key: 'vat_rate', message: 'Ставка НДС: неизвестное значение' })

  // 7) Идентичность договора ДС не переписывает
  const rootDoc = parentDoc ? (ctx.docIndex?.byId.get(parentDoc.root_contract_id) || parentDoc) : null
  if (isDs && rootDoc) {
    if (counterpartyId && rootDoc.counterparty_id && counterpartyId !== rootDoc.counterparty_id) {
      errors.push({ key: 'counterparty_name', message: 'ДС не может переназначить контрагента договора' })
    }
    if (objectId && rootDoc.object_id && objectId !== rootDoc.object_id) {
      errors.push({ key: 'object_name', message: 'ДС не может переназначить объект договора' })
    }
  }

  // 7б) Вид договора (ctx.kinds — колонка есть в базе). У ДС своего вида нет: названный вид не записывается.
  const kindRes = ctx.kinds ? normalizeContractKind(raw.contract_kind) : { value: null }
  if (kindRes.error) {
    errors.push({ key: 'contract_kind', message: `Вид договора «${String(raw.contract_kind).trim()}» — укажите «Подряд», «Реализация», «Аренда» или «Услуги»` })
  }

  // 8) Номер документа
  const numberRaw = String(raw.contract_number == null ? '' : raw.contract_number).trim()
  if (isDs && rootDoc) {
    // Номер ДС уникален внутри дерева договора. Сравнение консервативное —
    // только trim: «1» и «01» остаются разными номерами.
    const dupKey = `${rootDoc.id}|${numberRaw}`
    if (numberRaw && ctx.amendmentNumbers?.has(dupKey)) {
      errors.push({ key: 'contract_number', message: `ДС с номером «${numberRaw}» уже есть у договора ID ${rootDoc.display_id}` })
    }
  } else if (ctx.numberOwners) {
    // Полный номер договора не повторяется (миграция 20270431): повтор базы или этого же файла — ошибка строки.
    const owner = ctx.numberOwners.get(fullNumberKey(numberRaw))
    if (owner) errors.push({ key: 'contract_number', message: `Номер «${numberRaw}» уже есть ${owner}` })
  } else {
    const numberExists = numberRaw && ctx.existingNumbers.has(numberRaw)
    if (numberExists) warnings.push({ type: 'dup_number', label: 'Договор с таким № уже существует' })
  }
  if (!numberRaw) warnings.push({ type: 'empty_number', label: 'Номер документа пустой' })
  if (!dates.contract_date && !errors.some((e) => e.key === 'contract_date')) {
    warnings.push({ type: 'empty_date', label: 'Дата документа пустая' })
  }

  // Классификация
  let kind
  if (errors.length > 0) kind = 'error'
  else if (warnings.length > 0) kind = 'warn'
  else kind = 'ready'

  let payload = null
  if (kind !== 'error') {
    payload = {
      record_type: recordType,
      parent_contract_id: parentDoc ? parentDoc.id : null,
      contract_number: numberRaw || null,
      // Импорт — исключение из нумерации: номер — из файла, пустой остаётся пустым (миграция 20270431; без неё колонки нет).
      ...(ctx.numberOwners && recordType === DOC_TYPE.CONTRACT ? { number_source: 'import' } : {}),
      // Пустой вид так и остаётся пустым («не указан»).
      ...(ctx.kinds && recordType === DOC_TYPE.CONTRACT ? { contract_kind: kindRes.value } : {}),
      contract_date: dates.contract_date,
      counterparty_id: isDs ? (rootDoc?.counterparty_id ?? null) : counterpartyId,
      object_id: isDs ? (rootDoc?.object_id ?? null) : objectId,
      tender_id: null,                 // при импорте не привязываем
      // Колонки юриста до миграции 20270226 нет: без юриста поле не отправляем.
      ...(lawyerId ? { [LAWYER_FIELD]: lawyerId } : {}),
      work_name: textOrNull(raw.work_name),
      contract_amount: parseAmount(raw.contract_amount),
      currency: normalizeCurrency(raw.currency),
      vat_rate: vatRes.value,
      amount_includes_vat: normalizeAmountIncludesVat(raw.amount_includes_vat),
      warranty_retention_percent: normalizeRetention(raw.warranty_retention_percent),
      warranty_retention_period: textOrNull(raw.warranty_retention_period),
      work_start_date: dates.work_start_date,
      work_end_date: dates.work_end_date,
      accepted_date: dates.accepted_date,
      signed_date: dates.signed_date,
      warranty_period: textOrNull(raw.warranty_period),
      // Путь к Larix.CPM; по его заполненности договор считается внесённым в Larix.
      [LARIX_LINK_FIELD]: larixLinkRaw,
      status: statusRes.value,
      notes: textOrNull(raw.notes),
      gen_director_name: textOrNull(raw.gen_director_name),
      phone: textOrNull(raw.phone),
      email: textOrNull(raw.email),
      bsm: textOrNull(raw.bsm),
      comments: textOrNull(raw.comments),
    }

    // Необязательные поля — только когда заполнены: так строка без них грузится
    // и в базу, где соответствующие миграции ещё не применены.
    const gpAmount = parseAmount(raw.gp_amount)
    if (gpAmount != null) payload.gp_amount = gpAmount
    if (handledRes === true) payload.handled_by_us = true
    const folderPath = textOrNull(raw.folder_path)
    if (folderPath) payload.folder_path = folderPath
    const signalLink = parseDocumentLink(raw.signal_link)
    if (signalLink) payload.signal_link = signalLink

    if (isDs && parentDoc) {
      applyAmendmentInheritance(payload, raw, parentDoc, ctx.docIndex)
    }
  }

  return { kind, payload, errors, warnings, reason: null }
}

// Наследование условий для ДС: пустые ячейки берём из АКТУАЛЬНОГО состояния
// изменяемой ветки, заполненные считаем изменением (changed_fields).
//
// Ключевая тонкость: пустая сумма изменяющего ДС наследует стоимость ветки, а не
// обнуляет её. Для ДС на дополнительные работы пустая сумма — это 0,00: новая
// ветка начинается с нуля, наследовать ей нечего.
function applyAmendmentInheritance(payload, raw, parentDoc, docIndex) {
  const inherited = docIndex ? effectiveValues(parentDoc, docIndex) : parentDoc
  const isChange = payload.record_type === DOC_TYPE.CHANGE

  // Что в строке файла реально заполнено — по сырым ячейкам, а не по payload:
  // после нормализации пустая ячейка и осмысленный ноль выглядят одинаково.
  const filled = (key) => {
    const v = raw[key]
    return v != null && String(v).trim() !== ''
  }

  const changed = []
  for (const field of OVERRIDABLE_FIELDS) {
    if (filled(field)) { changed.push(field); continue }
    if (isChange) payload[field] = inherited?.[field] ?? null
  }

  if (!isChange && payload.contract_amount == null) payload.contract_amount = 0

  // НДС наследуется даже у доп. работ: ставка задаётся договором.
  if (!filled('vat_rate')) payload.vat_rate = inherited?.vat_rate ?? null
  if (!filled('currency')) payload.currency = inherited?.currency ?? 'RUB'

  payload.changed_fields = changed
}

// Обмен справочников: строки справочника, прочитанные из базы, — в нормализованный вид для сравнения и в «expect» для записи.
// Нормализация та же, что у ячеек файла (normalize.js): сравнивается нормализованное с нормализованным.
import { moscowDay } from '../supplyRegistryImport.js'
import {
  emptyToNull, normMultiline, normText, roundScale,
} from './normalize.js'
import { schemaOf } from './schemas.js'

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

// День 'ГГГГ-ММ-ДД' из значения базы: date — как есть; метка времени — первые 10 знаков, а у представления СУ-10
// (rate_date = полночь дня расценки по Москве) — день по Москве.
export function dayOf(v, msk = false) {
  if (v == null || v === '') return null
  const s = String(v)
  if (DAY_RE.test(s)) return s
  if (msk) return moscowDay(s) || null
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s)
  return m ? m[1] : null
}

const scaleOf = (type) => Number(type.slice(1))

// Значение столбца базы → нормализованное (для сравнения и показа).
export function normalizeDb(type, v) {
  if (v === undefined || v === null) return type === 'bool' ? false : null
  switch (type) {
    case 'text': return emptyToNull(normText(v))
    case 'multiline': return emptyToNull(normMultiline(v))
    case 'uuid': return v === '' ? null : String(v).toLowerCase()
    case 'day': return dayOf(v)
    case 'msk-day': return dayOf(v, true)
    case 'bool': return !!v
    default: {
      if (v === '') return null
      const n = Number(v)
      return Number.isFinite(n) ? roundScale(n, scaleOf(type)) : null
    }
  }
}

// Значение «как прочитано», но с типом колонки: числа — числом, даты — днём, булево — булевым; текст не трогаем
// (сервер сравнивает его с тем, что лежит в базе, поэтому нормализовать нельзя).
function expectValue(type, v) {
  if (v === undefined || v === null) return type === 'bool' ? false : null
  switch (type) {
    case 'text':
    case 'multiline': return String(v)
    case 'uuid': return String(v).toLowerCase()
    case 'day': return dayOf(v)
    case 'msk-day': return dayOf(v, true)
    case 'bool': return !!v
    default: {
      const n = Number(v)
      return Number.isFinite(n) ? n : null
    }
  }
}

export const codeOf = (kind, raw) => {
  const v = kind === 'supply_rates' ? (raw?.reg_id ?? raw?.id) : raw?.id
  return v == null || v === '' ? null : String(v).toLowerCase()
}

// Строка принадлежит обмену. Представление supply_rates_registry отдаёт и цены тендеров, и цены из документов; обмен правит
// только загруженные из файла (source_type = 'supply_import'). Поля нет — строка не из представления, берём её.
export const isExchangeRow = (kind, raw) => kind !== 'supply_rates' || raw?.source_type === undefined || raw.source_type === 'supply_import'

// Строка справочника из базы → { code, db (нормализованные столбцы), deleted, hints, raw }; null — строка не принадлежит обмену
// (цены СУ-10 не из загрузки). hints — подписи, которые читают вместе со строкой (название объекта и описание тендера у цен
// СУ-10): запасной вариант, если объекта или тендера нет в справочниках ссылок.
export function readCurrent(kind, raw) {
  if (!isExchangeRow(kind, raw)) return null
  const schema = schemaOf(kind)
  const db = {}
  for (const col of schema.tracked) db[col] = normalizeDb(schema.dbTypes[col], raw?.[col])
  return {
    code: codeOf(kind, raw),
    db,
    deleted: kind === 'counterparties' && !!raw?.deleted_at,
    hints: { object_name: raw?.object_name ?? null, tender_desc: raw?.tender_desc ?? null },
    raw,
  }
}

// «expect» строки обновления — все отслеживаемые столбцы вида как прочитаны из базы (контракт этапов 1 и 2).
export function expectOf(kind, raw) {
  const schema = schemaOf(kind)
  const out = {}
  for (const col of schema.tracked) out[col] = expectValue(schema.dbTypes[col], raw?.[col])
  return out
}

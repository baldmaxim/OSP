// Итог завершённого тендера для подрядчика: разбор ответа функции bid_tender_result (src/services/contractorTenderResult.js) —
// чистые функции без сервера, их проверяет `node --test` (tests/tender/contractor-tender-model.test.mjs).

export const TENDER_RESULT_KINDS = ['win', 'second', 'summing', 'restart', 'closed']

// Функции нет: PostgREST и шлюз отвечают PGRST202 («Could not find the function»), база — 42883; шлюз прежнего портала — 404 с именем.
export function isMissingResultFn(err) {
  const code = String(err?.code || '')
  if (code === 'PGRST202' || code === '42883') return true
  return Number(err?.status) === 404 && /bid_tender_result/.test(String(err?.message || ''))
}

// Строка ответа (RETURNS TABLE: массив из 0–1 строки; на всякий случай и одна строка) → { kind, cheaperPct, scopeNote } | null.
// Неизвестный вид (функция новее экрана) — null: экран показывает «Тендер завершён», а не угадывает.
export function parseTenderResult(data) {
  const row = Array.isArray(data) ? data[0] : data
  if (!row || !TENDER_RESULT_KINDS.includes(row.kind)) return null
  const pct = row.cheaper_pct == null ? null : Number(row.cheaper_pct)
  return {
    kind: row.kind,
    cheaperPct: Number.isFinite(pct) ? pct : null,
    scopeNote: String(row.scope_note || '').trim(),
  }
}

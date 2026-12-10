// Запись вкладки «ВОР» тендера: загрузка ВОР из Excel и «Удалить ВОР» (миграция 20270317_tender_estimate_versions).
//
// Состав ВОР меняет одна функция базы tender_estimate_replace — одной транзакцией, с проверкой права правки «Тендеров» и версии,
// которую видел пользователь. На текущую версию есть КП — она остаётся прежней версией (КП целы), иначе её строки удаляются, как
// раньше. Прямую вставку и удаление строк ВОР база и шлюз отвергают.
// Функции на сервере ещё нет (миграция не применена, например на прежнем портале) — пишем по-старому: удалить строки этого ВОР и
// вставить новые порциями (КП на удалённые строки уходят каскадом — так было до версий). Где миграция применена, прежний путь
// закрыт сторожем базы — до него дело не доходит.
import { db } from '../api'
import { classifyEstimateError, estimateReplaceRows } from '../utils/tenderEstimateVersions'

const fail = (error) => {
  const c = classifyEstimateError(error)
  throw Object.assign(new Error(c?.message || error?.message || 'Не удалось сохранить ВОР'), { cause: error, kind: c?.kind || 'error' })
}

// Заменить состав ВОР. rows — строки разбора Excel (пустой список — удалить ВОР). expectedVersion — текущая версия этого ВОР
// из загруженных строк (null — ВОР ещё нет). Ответ функции: { version_id, seq, rows, previous_version_id, previous_seq,
// previous_kept, kp_counterparties }; по-старому — { legacy: true, rows }.
export async function replaceTenderEstimate({ tenderId, estimateName, rows, expectedVersion }) {
  const { data, error } = await db.rpc('tender_estimate_replace', {
    p_tender: tenderId,
    p_estimate_name: estimateName,
    p_rows: estimateReplaceRows(rows),
    p_expected_version: expectedVersion || null,
  })
  if (!error) return data
  if (classifyEstimateError(error)?.kind !== 'missing') fail(error)
  return legacyReplaceEstimate({ tenderId, estimateName, rows })
}

// Прежняя запись (до миграции 20270317): удалить строки ВОР и вставить новые порциями по 500.
export async function legacyReplaceEstimate({ tenderId, estimateName, rows }) {
  const { error: delErr } = await db.from('tender_estimate_items').delete().eq('tender_id', tenderId).eq('estimate_name', estimateName)
  if (delErr) fail(delErr)
  const payload = (rows || []).map((it) => ({ ...it, tender_id: tenderId, estimate_name: estimateName }))
  const CHUNK = 500
  for (let i = 0; i < payload.length; i += CHUNK) {
    const chunk = payload.slice(i, i + CHUNK)
    let { error } = await db.from('tender_estimate_items').insert(chunk)
    // Подстраховка: миграция outline_level ещё не применена — сохраняем без него.
    if (error && /outline_level/i.test(error.message || '')) {
      const stripped = chunk.map(({ outline_level, ...rest }) => rest) // eslint-disable-line no-unused-vars
      ;({ error } = await db.from('tender_estimate_items').insert(stripped))
    }
    // task 348: миграция original_row_number VARCHAR(20) → TEXT ещё не применена — обрезаем до 20 знаков.
    if (error && /character varying\(20\)|value too long/i.test(error.message || '')) {
      const truncated = chunk.map((it) => ({
        ...it,
        original_row_number: it.original_row_number ? String(it.original_row_number).slice(0, 20) : it.original_row_number,
      }))
      ;({ error } = await db.from('tender_estimate_items').insert(truncated))
    }
    if (error) fail(error)
  }
  return { legacy: true, rows: payload.length }
}

// Итог записи для человека: что стало с прежней версией.
export function replaceSummary(name, result) {
  if (!result) return ''
  if (result.legacy) return result.rows ? `ВОР «${name}» сохранён: ${result.rows} позиций` : `ВОР «${name}» удалён`
  const kept = result.previous_kept
    ? ` Версия ${result.previous_seq} сохранена: на неё есть КП (организаций: ${result.kp_counterparties}).`
    : ''
  if (!result.version_id) return `ВОР «${name}» удалён.${kept}`
  return `ВОР «${name}» сохранён: ${result.rows} позиций${result.seq > 1 ? `, версия ${result.seq}` : ''}.${kept}`
}

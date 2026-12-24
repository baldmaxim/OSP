// Цвет шапки компании в сводной матрице «Сводных КП»: таблица tender_proposal_marks (миграция 20270415, только база
// Яндекса). Один цвет на тендер и компанию, общий для сотрудников; «без цвета» — удаление строки. Читает просмотр
// «Тендеров», пишет правка «Тендеров». Таблицы нет (прежний портал, база раньше миграции) — { supported: false }:
// шапки без цвета, выбора нет.
import { db } from '../api'

const TABLE = 'tender_proposal_marks'
const isMissingTable = (error) => ['42P01', 'PGRST205'].includes(error?.code)

// → { supported, marks: Map(counterparty_id → { color, updated_at, updated_by_name }) }
export async function loadMarks(tenderId) {
  const { data, error } = await db
    .from(TABLE)
    .select('counterparty_id, color, updated_at, updated_by_name')
    .eq('tender_id', tenderId)
  if (error) {
    if (isMissingTable(error)) return { supported: false, marks: new Map() }
    throw error
  }
  const marks = new Map((data || []).map(({ counterparty_id: id, ...mark }) => [id, mark]))
  return { supported: true, marks }
}

// color — 'green' | 'yellow' | 'red' | null (без цвета). Автора и время ставит база, имя для подсказки — от клиента.
export async function setMark(tenderId, counterpartyId, color, userName) {
  const { error } = color
    ? await db.from(TABLE).upsert({
      tender_id: tenderId,
      counterparty_id: counterpartyId,
      color,
      updated_by_name: userName ? String(userName).slice(0, 200) : null,
    }, { onConflict: 'tender_id,counterparty_id' })
    : await db.from(TABLE).delete().eq('tender_id', tenderId).eq('counterparty_id', counterpartyId)
  if (error) {
    if (isMissingTable(error)) return { supported: false }
    throw error
  }
  return { supported: true }
}

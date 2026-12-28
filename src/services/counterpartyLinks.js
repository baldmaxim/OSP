// Что держится на карточке контрагента — перед её удалением. База при безвозвратном удалении очищает контрагента в договорах
// и заявках (ON DELETE SET NULL), а участие в тендерах и цены КП удаляет вместе с карточкой (CASCADE) — молча. После переноса
// в «Удалённые» договоры и заявки остаются за удалённой карточкой, и в выборе контрагента её уже нет.
import { db } from '../api'

const LINKED = [
  { table: 'contracts', label: 'договоры и ДС', alive: true },
  { table: 'doc_check_requests', label: 'заявки на проверку ДП/ДС', alive: true },
  { table: 'dc_requests', label: 'заявки на ДС', alive: true },
  { table: 'tender_counterparties', label: 'участие в тендерах' },
  { table: 'tender_counterparty_proposals', label: 'строки КП' },
]

// → [{ label, count }] — только то, что есть. withDeleted — считать и удалённые договоры и заявки: безвозвратное удаление
// карточки очистит контрагента и в них. Ошибка чтения любой таблицы — ошибка целиком: «связей нет» утверждать нельзя.
export async function loadCounterpartyLinks(counterpartyId, { withDeleted = false } = {}) {
  const counts = await Promise.all(LINKED.map(async ({ table, label, alive }) => {
    let query = db.from(table).select('id', { count: 'exact', head: true }).eq('counterparty_id', counterpartyId)
    if (alive && !withDeleted) query = query.is('deleted_at', null)
    const { count, error } = await query
    if (error) throw error
    return { label, count: count || 0 }
  }))
  return counts.filter((l) => l.count > 0)
}

export const linksText = (links) => links.map((l) => `• ${l.label}: ${l.count}`).join('\n')

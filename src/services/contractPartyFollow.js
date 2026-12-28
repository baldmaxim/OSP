// Сменили контрагента договора — с прежним остаются его ДС, «Заявки на ДС» и заявка на проверку, из которой он внесён: договор
// у одного подрядчика, документы по нему у другого. Форма договора спрашивает и меняет их вместе.
//
// Меняется только прежний основной контрагент договора: документ, где уже стоит кто-то третий, не трогаем.
// Права — в базе: у кого нет правки заявок, у того не сменятся заявки, — об этом скажет failed.
import { db } from '../api'
import { logContractEvent } from './contractFields'

const read = async (query) => {
  const { data, error } = await query
  if (error) throw error
  return data || []
}
// Раздел, который роли не виден, — не помеха смене в остальных.
const readOrNone = (query) => read(query).catch((err) => {
  console.warn('Связанные заявки договора не прочитаны:', err.message)
  return []
})

// → { amendments, dcRequests, checks } — документы договора, где стоит прежний контрагент before.
export async function findPartyFollowers(contractId, before) {
  const [docs, dcRequests] = await Promise.all([
    read(db.from('contracts').select('id, root_contract_id, display_id, counterparty_id, doc_check_request_id')
      .or(`id.eq.${contractId},root_contract_id.eq.${contractId}`).is('deleted_at', null)),
    readOrNone(db.from('dc_requests').select('id').eq('contract_id', contractId).eq('counterparty_id', before).is('deleted_at', null)),
  ])
  const checkIds = docs.map((d) => d.doc_check_request_id).filter(Boolean)
  const checks = checkIds.length === 0 ? [] : await readOrNone(db.from('doc_check_requests').select('id')
    .in('id', checkIds).eq('counterparty_id', before).is('deleted_at', null))
  return { amendments: docs.filter((d) => d.id !== contractId && d.counterparty_id === before), dcRequests, checks }
}

const KINDS = [['amendments', 'ДС'], ['dcRequests', 'заявки на ДС'], ['checks', 'заявки на проверку ДП/ДС']]
export const followersCount = (f) => KINDS.reduce((n, [kind]) => n + f[kind].length, 0)
export const followersText = (f) => KINDS.filter(([kind]) => f[kind].length > 0)
  .map(([kind, label]) => `• ${label}: ${f[kind].length}`).join('\n')

// Условие counterparty_id = before в каждой записи: документ, который за это время поправил коллега, останется как есть.
async function changeParty(table, id, before, after) {
  const rows = await read(db.from(table).update({ counterparty_id: after }).eq('id', id).eq('counterparty_id', before).select('id'))
  if (rows.length === 0) throw new Error('нет прав или документ уже изменён')
}

// Сторона ДС: строка прежнего контрагента заменяется новым на том же месте.
async function replacePartyRow(contractId, before, after) {
  const rows = await read(db.from('contract_counterparties').select('id, counterparty_id, sort_order').eq('contract_id', contractId))
  const old = rows.find((r) => r.counterparty_id === before)
  if (!rows.some((r) => r.counterparty_id === after)) {
    await read(db.from('contract_counterparties')
      .insert([{ contract_id: contractId, counterparty_id: after, sort_order: old?.sort_order ?? 0 }]).select('id'))
  }
  if (old) await read(db.from('contract_counterparties').delete().eq('id', old.id).select('id'))
}

// beforeName / afterName — для «Истории». → { failed: [текст] }: сбой одного документа не мешает остальным.
export async function movePartyFollowers(followers, { before, after, beforeName, afterName, actorName }) {
  const failed = []
  const attempt = async (label, action) => {
    try { await action() } catch (err) { failed.push(`${label}: ${err.message}`) }
  }
  const description = `Контрагент: ${beforeName || '—'} → ${afterName || '—'} (вслед за договором)`
  const event = { fieldName: 'counterparty_id', oldValue: before, newValue: after, description }
  for (const doc of followers.amendments) {
    await attempt(`ДС ID ${doc.display_id ?? doc.id}`, async () => {
      await changeParty('contracts', doc.id, before, after)
      await replacePartyRow(doc.id, before, after)
      await logContractEvent(doc.id, 'field_updated', event, actorName)
    })
  }
  for (const req of followers.dcRequests) {
    await attempt('Заявка на ДС', async () => {
      await changeParty('dc_requests', req.id, before, after)
      const { error } = await db.from('dc_request_audit_log').insert([{
        dc_request_id: req.id, event_type: 'field_updated', field_name: 'counterparty_id',
        old_value: before, new_value: after, description,
        changed_by_role: localStorage.getItem('userRole') || null, changed_by_name: actorName || null,
      }])
      if (error) console.warn('Ошибка записи истории заявки:', error.message)
    })
  }
  // «Историю» заявки на проверку пишет база.
  for (const req of followers.checks) {
    await attempt('Заявка на проверку', () => changeParty('doc_check_requests', req.id, before, after))
  }
  return { failed }
}

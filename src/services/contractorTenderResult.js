// Итог завершённого тендера для подрядчика (функция базы bid_tender_result, миграция 20270402, только база Яндекса).
//
// Функция сама проверяет право на итог: организация из сессии (подрядчик) или — у администратора в просмотре от имени подрядчика —
// организация выбранной учётки (p_account). Она отдаёт только огрублённую величину: без имени победителя, его суммы и чисел, по которым
// сумму можно восстановить, — целый процент и текст части работ.
//
// kind: 'win' — организация среди победителей (scopeNote — её часть работ, если победителей несколько); 'second' — не победитель
// (cheaperPct — на сколько процентов победитель дешевле, только при одном победителе и обеих суммах, иначе null); 'summing' — итоги
// подводятся; 'restart' — тендер перезапущен; 'closed' — тендер завершён, итога для этой организации нет (отказалась, заявка не принята,
// КП не было).
//
// Результат: { kind, cheaperPct, scopeNote } или null — итога нет: функция вернула пусто (тендер не завершён, организации нет доступа,
// учётка с регистрации), либо её в базе ещё нет (прежняя база, портал на Supabase, функция не в списке шлюза): тогда экран показывает
// завершённый тендер без итога, без ошибки. Прочие сбои (связь, права) — исключением: экран пишет их в консоль и тоже без итога.
import { db } from '../api'
import { isMissingResultFn, parseTenderResult } from '../utils/tenderResult'

// fetchTenderResult(tenderId, { accountId }): accountId — только в просмотре от имени подрядчика (администратор); у подрядчика пуст.
export async function fetchTenderResult(tenderId, { accountId = null } = {}) {
  if (!tenderId) return null
  const args = { p_tender: tenderId }
  if (accountId) args.p_account = accountId
  const { data, error } = await db.rpc('bid_tender_result', args)
  if (error) {
    if (isMissingResultFn(error)) return null
    throw error
  }
  return parseTenderResult(data)
}

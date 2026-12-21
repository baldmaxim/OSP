// Реестр кабинета подрядчика: какие строки функции кабинета (bid_contractor_tenders → вид страницы fromCabinetRow) показывать на
// вкладках «Открытые» и «Завершённые» и в каком порядке читать итоги завершённых. Чистые функции без
// React и сервера — их проверяет `node --test` (tests/tender/contractor-cabinet-list.test.mjs).
//
// Решение владельца 18.12.2026 (В6): «Открытые» — идёт приём КП, без тендеров, от которых организация отказалась (как всегда);
// «Завершённые» — статусы «Подведение итогов», «Завершен», «Перезапуск» и доступ организации (участник или заявка — в том числе
// отказавшиеся и с отклонённой заявкой). «Приостановка тендера» и «Подготовка ВОР» подрядчику не показываются нигде, ни по прямой
// ссылке. Подрядчику с регистрации на сайте завершённых не показывают (и функция кабинета отдаёт ему только идущие).

import { TENDER_PROCEDURE_STATUS, COMPLETED_MAIN_STATUS, RESTART_STATUS } from './tenderStatuses.js'

// Статусы строк вкладки «Завершённые».
export const SUMMING_STATUS = 'Подведение итогов'
export const HISTORY_STATUSES = [SUMMING_STATUS, COMPLETED_MAIN_STATUS, RESTART_STATUS]

// Идёт ли приём КП: признак функции кабинета (isOpen); без него (прежняя база, чтение таблиц) — по статусу тендера.
export const isCurrentTender = (t) => t?.isOpen ?? t?.status === TENDER_PROCEDURE_STATUS
// Организация отказалась от участия (отметка «Отказ» у участника).
export const isDeclined = (t) => t?.participationStatus === 'declined'
// Строка вкладки «Открытые»: идёт приём и организация не отказалась.
export const isOpenListTender = (t) => isCurrentTender(t) && !isDeclined(t)
// Строка вкладки «Завершённые»: приём закрыт, статус из списка истории и у организации есть доступ (участник или заявка, любая — отказавший
// участник и отклонённая заявка тоже).
export const isHistoryTender = (t) => !isCurrentTender(t) && HISTORY_STATUSES.includes(t?.status) && !!t?.access

// Делит строки кабинета на вкладки. selfRegistered — учётка с регистрации на сайте (или просмотр от её имени): завершённых нет.
// → { open, done, shown } — shown: всё, что кабинет вообще показывает (поиск тендера по адресу ?tender= идёт среди них).
export function splitCabinetTenders(rows, { selfRegistered = false } = {}) {
  const open = []
  const done = []
  for (const t of rows || []) {
    if (isOpenListTender(t)) open.push(t)
    else if (!selfRegistered && isHistoryTender(t)) done.push(t)
  }
  return { open, done, shown: [...open, ...done] }
}

// Порядок значений столбца «Ваше участие» у завершённых: победил, второе место, итоги подводятся, перезапуск, прочее; итог ещё читается — в конец.
const RESULT_RANK = { win: 0, second: 1, summing: 2, restart: 3, closed: 4 }
export const resultRank = (result) => (result === undefined ? 5 : (RESULT_RANK[result?.kind] ?? RESULT_RANK.closed))

// Сколько итогов читать одновременно: по строке на запрос, но не толпой (у шлюза предел одновременных запросов).
export const RESULT_CONCURRENCY = 4

// Очередь чтения итогов при смене видимых строк. queue — тендеры, итог которых ждёт в очереди; asked — тендеры, итог которых уже запрошен
// или ждёт в очереди; wanted — идентификаторы видимых строк. Ушедшие из видимых и ещё не начатые — из очереди и из asked (вернутся —
// прочитаются); идущие запросы в asked остаются (дочитаются и сохранятся); новые видимые, ещё не запрошенные, — в конец очереди.
// → { queue, asked } (новые значения, исходные не меняются).
export function reconcileResultQueue({ queue, asked }, wanted) {
  const wantedSet = new Set(wanted)
  const nextAsked = new Set(asked)
  const nextQueue = []
  for (const id of queue) {
    if (wantedSet.has(id)) nextQueue.push(id)
    else nextAsked.delete(id)
  }
  for (const id of wantedSet) {
    if (nextAsked.has(id)) continue
    nextAsked.add(id)
    nextQueue.push(id)
  }
  return { queue: nextQueue, asked: nextAsked }
}

// Чьи это итоги: организация, учётка просмотра (у подрядчика пуста) и версия списка реестра (растёт при каждом перечитывании). С новым
// значением прочитанные итоги и очередь сбрасываются.
export const resultScope = (counterpartyId, accountId, listVersion) => `${counterpartyId || ''}|${accountId || ''}|${listVersion || 0}`

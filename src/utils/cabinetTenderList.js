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

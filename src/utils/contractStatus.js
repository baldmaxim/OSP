// Статусы договора и ДС (contracts.status) — одна таблица на реестр и карточку договора: подпись, подпись для бейджа в
// таблице и CSS-класс. Раньше реестр (ContractsPage.jsx) и карточка (ContractDetailPage.jsx) держали по своей копии «в
// согласии»; теперь обе берут её отсюда.

// Task 174 + 190: статусы договоров
export const STATUS_OPTIONS = [
  { value: 'new_request', label: 'Новая заявка', className: 'status-new-request' },
  { value: 'in_work', label: 'В работе', className: 'status-in-work' },
  // Согласование закончено, ждём живые подписи на бумаге. Значение уложено в
  // VARCHAR(20) колонки contracts.status — миграция не нужна.
  // short — подпись для бейджа в таблице: полное название занимает три строки и
  // растягивает строку реестра. Полное остаётся в выпадающем списке и подсказке.
  { value: 'awaiting_paper_sign', label: 'Ожидание подписания в бум. виде', short: 'Ожидание подписания', className: 'status-awaiting-paper' },
  { value: 'paused', label: 'Приостановка', className: 'status-paused' },
  { value: 'completed', label: 'Завершено', className: 'status-completed' },
]

// Значение статуса → подпись.
export const STATUS_LABEL = Object.fromEntries(STATUS_OPTIONS.map(s => [s.value, s.label]))

// Значение статуса → CSS-класс. Классы пишутся через дефис, а значения — через подчёркивание, поэтому шаблон
// `status-${status}` промахивался мимо стилей для new_request и in_work: соответствие явное.
export const STATUS_CLASS = Object.fromEntries(STATUS_OPTIONS.map(s => [s.value, s.className]))

// Описание статуса по значению или undefined: неизвестное и пустое значение молча не подменяем «Новой заявкой» —
// как поступить, решает вызывающий (реестр пишет `|| 'new_request'`).
export const statusOption = (value) => STATUS_OPTIONS.find(s => s.value === value)

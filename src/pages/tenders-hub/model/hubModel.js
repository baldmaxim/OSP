// Модель хаба «Тендеры» (/tenders): разделы, правила их видимости по правам, чипы-счётчики и подсказки баннера.
// Чистые функции без React, JSX и CSS — модуль импортирует `node --test` (tests/tender/tenders-hub-model.test.mjs),
// поэтому в нём нет импортов с побочными эффектами. Сопоставление ключа иконки с компонентом — в ui/.
//
// Параметры во всех функциях:
//   allowed — направления тендеров, открытые роли (allowedTenderDepts: 'construction' | 'warranty' | 'joint' | 'other');
//   can     — canView роли (право на раздел по ключу);
//   counts  — ответ fetchTenderHubCounters без поля failed (число, либо null — счётчик не запрашивался по правам);
//   failed  — ключи счётчиков, чей запрос вернул ошибку (из ответа сервиса). Из одних counts ошибку не видно:
//             runCount отдаёт 0, поэтому failed передаётся явно.

// Права на раздел (хотфикс 17.12.2026): «ВОРы и РД» — ОС, совместные или право «ВОРы и РД»; «Тендеры на материалы» — ОС
// или право «Тендеры на материалы»; «Планы затрат» — только ОС; «Проверка КП» — любое направление.
// Чипы: подписи строчные; тон accent — «в работе», neutral — «не начаты», warn — требует внимания.
export const HUB_SECTIONS = [
  {
    to: '/vors',
    title: 'ВОРы и РД',
    icon: 'document',
    tone: 'sky',
    show: (allowed, can) => allowed.includes('construction') || allowed.includes('joint') || can('vors'),
    chips: [
      { key: 'vorInProgress', label: 'в работе', tone: 'accent' },
      { key: 'vorNotStarted', label: 'не начаты', tone: 'neutral' },
    ],
  },
  {
    to: '/tenders/materials',
    title: 'Тендеры на материалы',
    icon: 'package',
    tone: 'violet',
    show: (allowed, can) => allowed.includes('construction') || can('tenders_materials'),
    chips: [
      { key: 'materialsInProgress', label: 'в работе', tone: 'accent' },
      { key: 'materialsNotStarted', label: 'не начаты', tone: 'neutral' },
    ],
  },
  {
    to: '/cost-plans',
    title: 'Планы затрат',
    icon: 'calculator',
    tone: 'teal',
    show: (allowed) => allowed.includes('construction'),
    chips: [
      { key: 'costPlanInProgress', label: 'в работе', tone: 'accent' },
      { key: 'costPlanNotStarted', label: 'не начаты', tone: 'neutral' },
      { key: 'costPlanAwaitingKp', label: 'ожидают КП', tone: 'warn' },
    ],
  },
  {
    // task 431: очередь проверки КП аналитиком-экономистом.
    to: '/kp-review',
    title: 'Проверка КП',
    icon: 'shield-check',
    tone: 'amber',
    show: (allowed) => allowed.length > 0,
    chips: [{ key: 'kpPending', label: 'на проверке', tone: 'warn' }],
  },
]

// Тендеры «в работе» по направлениям (статус «Идет тендерная процедура»): название, ключ счётчика, направление.
// Баннер показывает общее число, подсказка — разбивку; называются и запрашиваются только разрешённые направления.
const IN_PROGRESS_BY_DEPT = [
  ['ОС', 'constructionInProgress', 'construction'],
  ['ГО', 'warrantyInProgress', 'warranty'],
  ['Совместные', 'jointInProgress', 'joint'],
  ['Прочее', 'otherInProgress', 'other'],
]

// Разделы, открытые роли, — в порядке списка.
export function visibleSections(allowed, can) {
  return HUB_SECTIONS.filter((section) => section.show(allowed, can))
}

// Чипы раздела. counts === null — счётчики ещё грузятся: все чипы раздела — заглушки (state 'loading').
// Ключ в failed — чип 'failed' («— подпись»). Счётчик, не запрошенный правами (null и не в failed), чипа не даёт.
// Результат: [{ key, label, tone, state: 'loading' | 'ready' | 'failed', value }]; value — число или null.
export function sectionChips(section, counts, failed = []) {
  return section.chips.flatMap(({ key, label, tone }) => {
    if (!counts) return [{ key, label, tone, state: 'loading', value: null }]
    if (failed.includes(key)) return [{ key, label, tone, state: 'failed', value: null }]
    const value = counts[key]
    if (value === null || value === undefined) return []
    return [{ key, label, tone, state: 'ready', value }]
  })
}

// Число «в работе» на баннере: ОС разрешена — тендеры ОС; иначе (например, только гарантийный отдел) — сумма разрешённых
// направлений. null — показывать нечего: нет направлений, нет счётчиков или хотя бы одно слагаемое не загрузилось
// (сумму с недостающим слагаемым не выдаём за число). 0 — настоящий ноль, баннер показывает его приглушённо.
export function bannerInWork(allowed, counts, failed = []) {
  if (!counts || allowed.length === 0) return null
  const keys = allowed.includes('construction')
    ? ['constructionInProgress']
    : IN_PROGRESS_BY_DEPT.filter(([, , dept]) => allowed.includes(dept)).map(([, key]) => key)
  if (keys.some((key) => failed.includes(key))) return null
  return keys.reduce((sum, key) => sum + (counts[key] ?? 0), 0)
}

// Подсказка ссылки баннера: при нескольких направлениях — куда делись остальные.
export function bannerLinkTitle(allowed) {
  return allowed.length > 1
    ? 'Реестр тендеров. Гарантийный отдел, совместные и прочие — переключателем в шапке реестра'
    : 'Реестр тендеров'
}

// Подсказка строки «N в работе»: статус и разбивка по разрешённым направлениям; направление, чей счётчик не загрузился, —
// «нет данных». Формат прежний: «В статусе «Идет тендерная процедура». По направлениям: ОС — 2, ГО — 4».
export function inWorkBreakdown(allowed, counts, failed = []) {
  const parts = IN_PROGRESS_BY_DEPT
    .filter(([, , dept]) => allowed.includes(dept))
    .map(([label, key]) => `${label} — ${failed.includes(key) ? 'нет данных' : (counts?.[key] ?? 0)}`)
  return `В статусе «Идет тендерная процедура». По направлениям: ${parts.join(', ')}`
}

// Нет ни одного направления и ни одного раздела — страница показывает только сообщение.
export function isHubEmpty(allowed, sections) {
  return allowed.length === 0 && sections.length === 0
}

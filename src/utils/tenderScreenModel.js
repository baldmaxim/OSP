// Модель экрана тендера (сотрудник и подрядчик): чистые функции, без обращений к серверу и к React.
// Её берёт TenderDetailPage и общие части src/components/tender-screen/*.jsx; тесты — tests/tender/tender-screen-model.test.mjs.
//
// Аудитория (audience) задаёт, чей это экран: 'staff' — сотрудник, 'contractor' — подрядчик (кабинет, две вкладки: «Тендерный
// пакет» и «Отправка КП»; ветка читает только поля, которые функция кабинета отдаёт подрядчику). Всё остальное — ошибка, а не
// молчаливая подмена: аудитория не угадывается по умолчанию.
import { TENDER_DEPARTMENTS, tenderObjectName } from './tenderDepartments.js'
import { isClosedMainStatus, shownMainTenderStatus } from './tenderStatuses.js'
import { vorStartDate } from './vorDates.js'

export const AUDIENCE_STAFF = 'staff'
export const AUDIENCE_CONTRACTOR = 'contractor'

// Отсчёт до окончания тендера показываем в пределах месяца: дальше он только шумит.
export const COUNTDOWN_MAX_DAYS = 30

const MATERIALS_COMPLETED = 'Завершён'
const MATERIALS_TYPE = 'materials'

// Вкладки экрана и их подвкладки. Первая подвкладка — умолчание.
export const STAFF_TABS = [
  {
    key: 'pkg',
    title: 'Тендерный пакет',
    subs: [
      { key: 'vor', label: 'ВОР' }, { key: 'rd', label: 'РД' },
      { key: 'tz', label: 'ТЗ' }, { key: 'graph', label: 'График' }, { key: 'bsm', label: 'БСМ' },
    ],
  },
  {
    key: 'anl',
    title: 'Анализ расценок и ПЗ',
    subs: [
      { key: 'pz', label: 'План затрат' }, { key: 'works', label: 'Работы' }, { key: 'mats', label: 'Материалы' },
      { key: 'docs', label: 'Прочие документы' },
    ],
  },
  { key: 'kp', title: 'Сводные КП', subs: [] },
  { key: 'part', title: 'Участники', subs: [] },
]

// ── Разделы документов тендера (tender_docs.section, миграция 20270314) ──────────────────────────────

// ТЗ, график и БСМ — подвкладки «Тендерного пакета», «Прочие документы» (analysis, миграция 20270412) — подвкладка «Анализа
// расценок и ПЗ»; карточки без раздела (section = null) — «Прочие документы тендера» во вкладке «Сводные КП» (2.3).
// sub — ключ подвкладки в адресе (?sub=graph), key — значение в базе (schedule), tab — вкладка этой подвкладки.
export const DOC_SECTIONS = [
  { key: 'tz', sub: 'tz', tab: 'pkg', label: 'ТЗ' },
  { key: 'schedule', sub: 'graph', tab: 'pkg', label: 'График' },
  { key: 'bsm', sub: 'bsm', tab: 'pkg', label: 'БСМ' },
  { key: 'analysis', sub: 'docs', tab: 'anl', label: 'Прочие документы' },
]

// Раздел документов по подвкладке: 'tz' | 'schedule' | 'bsm' | 'analysis'; у остальных подвкладок — undefined.
export function docSectionOfSub(sub) {
  return DOC_SECTIONS.find((s) => s.sub === sub)?.key
}

// Сколько карточек в каждом разделе по лёгкой выборке tender_docs (id, section, is_final). Итоговая карточка раздела не имеет
// (запрет в базе) и в «Прочих» считается, пока includeFinal (до «Завершен»: после него итоговый документ — отдельным блоком).
export function docSectionCounts(rows, { includeFinal = true } = {}) {
  const counts = { tz: 0, schedule: 0, bsm: 0, analysis: 0, other: 0 }
  for (const r of rows || []) {
    if (DOC_SECTIONS.some((s) => s.key === r?.section)) counts[r.section] += 1
    else if (includeFinal || !r?.is_final) counts.other += 1
  }
  return counts
}

// Вкладки экрана подрядчика (12.2026, решение владельца В6): две. «Тендерный пакет» — умолчание; «Отправка КП» доступна после заявки
// на участие или приглашения (disabled выставляет экран по доступу организации). Подвкладок нет (решение 24.12.2026 № 3): файлы
// пакета — свёрнутыми блоками внутри вкладки (PACKAGE_BLOCKS), у учётки с регистрации — без РД.
export const CONTRACTOR_TABS = [
  { key: 'package', title: 'Тендерный пакет', subs: [] },
  { key: 'offer', title: 'Отправка КП', subs: [] },
]
// Блоки «Тендерного пакета» подрядчика по порядку; ключ — имя блока в прежнем адресе (?sub=rd раскрывает свой блок).
export const PACKAGE_BLOCKS = ['vor', 'rd', 'docs']
// Параметр адреса вкладки экрана подрядчика: ?tab= занят «Моей компанией» кабинета (?tab=company).
export const CONTRACTOR_TAB_PARAM = 'view'

export function assertAudience(audience) {
  if (audience !== AUDIENCE_STAFF && audience !== AUDIENCE_CONTRACTOR) {
    throw new Error(`Экран тендера: неизвестная аудитория «${String(audience)}», поддерживаются «${AUDIENCE_STAFF}» и «${AUDIENCE_CONTRACTOR}»`)
  }
}

// ── Адрес: ?tab=…&sub=… ───────────────────────────────────────────────────────────────────────────────

function readParam(raw, name) {
  if (raw == null) return null
  if (typeof raw === 'string') return new URLSearchParams(raw).get(name)
  if (typeof raw.get === 'function') return raw.get(name)
  return raw[name] ?? null
}

// Вкладка и подвкладка из адреса. Неизвестное значение молча заменяется умолчанием: ссылка из старого письма или
// опечатка не должны ронять экран. raw — строка запроса, URLSearchParams или { tab, sub } (у экрана подрядчика — { view, sub }).
// Вкладка может быть недоступной (tabs[i].disabled — у сотрудника таких нет): ?tab= на недоступную или неизвестную вкладку
// даёт options.fallback, если он указан и доступен, иначе первую доступную. Подвкладка разбирается как обычно.
// options.param — имя параметра вкладки (умолчание «tab»; у экрана подрядчика «view»: ?tab= занят «Моей компанией»).
export function parseTabParam(raw, tabs = STAFF_TABS, { fallback = null, param = 'tab' } = {}) {
  const usable = tabs.filter((t) => !t.disabled)
  const requested = readParam(raw, param)
  const wanted = requested === 'package' && tabs === STAFF_TABS ? 'pkg' : requested
  // Все вкладки недоступны — экран всё равно должен на чём-то стоять: первая в списке.
  const tab = usable.length
    ? usable.find((t) => t.key === wanted)
      || (fallback != null ? usable.find((t) => t.key === fallback) : null)
      || usable[0]
    : tabs[0]
  const subs = tab.subs || []
  if (!subs.length) return { tab: tab.key, sub: null }
  const wantedSub = readParam(raw, 'sub')
  const sub = subs.find((s) => s.key === wantedSub) || subs[0]
  return { tab: tab.key, sub: sub.key }
}

export function defaultSub(tabKey, tabs = STAFF_TABS) {
  const tab = tabs.find((t) => t.key === tabKey)
  return tab?.subs?.[0]?.key || null
}

// ── Даты ──────────────────────────────────────────────────────────────────────────────────────────────

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})/

// «2026-12-10» (и «2026-12-10T…») → «10.12.2026»: у столбцов date часовой пояс не нужен, иначе дата сдвигается на сутки.
// Момент времени (created_at) показываем по местному времени, как раньше.
export function formatTenderDate(value) {
  if (!value) return ''
  const s = String(value)
  const m = DATE_ONLY.exec(s)
  if (m && s.length <= 10) return `${m[3]}.${m[2]}.${m[1]}`
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('ru-RU')
}

export function formatDateRange(start, end) {
  const a = formatTenderDate(start)
  const b = formatTenderDate(end)
  if (!a && !b) return ''
  if (a && b) return `${a} — ${b}`
  return a || b
}

// Календарная дата по Москве («2026-12-08»): отсчёт не должен зависеть от часового пояса браузера.
export function moscowDateKey(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now)
  const get = (type) => parts.find((p) => p.type === type)?.value
  return `${get('year')}-${get('month')}-${get('day')}`
}

function dayNumber(key) {
  const m = DATE_ONLY.exec(String(key || ''))
  if (!m) return null
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000)
}

// Сколько суток от today до date (оба — «ГГГГ-ММ-ДД»); null — если дата не разобралась.
export function daysBetween(todayKey, dateKey) {
  const a = dayNumber(todayKey)
  const b = dayNumber(dateKey)
  return a == null || b == null ? null : b - a
}

// Тендер закрыт: процедура закончена, сроки не горят («Завершен», «Перезапуск»; у тендера на материалы — «Завершён»).
function isClosedTender(tender) {
  return isClosedMainStatus(tender?.status) || tender?.status === MATERIALS_COMPLETED
}

// «сегодня» / «через N дн.» до окончания тендера. Ничего (null) — для прошедшей даты, дальше 30 дней, закрытого и удалённого
// тендера. now передаётся снаружи: функция чистая и проверяется на любой дате.
export function tenderEndCountdown(tender, now = new Date()) {
  if (!tender?.tender_end_date || tender.deleted_at || isClosedTender(tender)) return null
  const days = daysBetween(moscowDateKey(now), tender.tender_end_date)
  if (days == null || days < 0 || days > COUNTDOWN_MAX_DAYS) return null
  return days === 0
    ? { kind: 'today', days, text: 'сегодня' }
    : { kind: 'soon', days, text: `через ${days} дн.` }
}

// ── Склонение и сводки на карточках ───────────────────────────────────────────────────────────────────

export function pluralRu(n, one, few, many) {
  const m10 = Math.abs(n) % 10
  const m100 = Math.abs(n) % 100
  if (m10 === 1 && m100 !== 11) return one
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few
  return many
}

export const DECLINED_STATUS = 'declined'

// Отказ участника — его статус «Отказ» (declined).
export function participantStats(participants) {
  const list = participants || []
  return { total: list.length, declined: list.filter((p) => p?.status === DECLINED_STATUS).length }
}

const seg = (text, extra = {}) => ({ text, ...extra })
const plain = (parts) => parts.map((p) => p.text).join('')

// Сводки четырёх вкладок. Каждая — { text, parts }: text — одной строкой (подсказка, тесты), parts — куски для вёрстки
// (число жирным, отказы красным). Сводки считаются без обращений к серверу из того, что страница уже загрузила.
// docSections — { tz, schedule, bsm, … }: сколько карточек в разделе; слова «ТЗ», «График», «БСМ» — только при документах раздела и
// только у разделов пакета (tab 'pkg').
// Файл ВОР (вложение) и позиции ВОР (строки состава) — разные вещи: vorFilesCount — число файлов ВОР, estimateCount — позиций. Известны
// оба — «ВОР: файлов N · позиций M» (файл загружен, а позиций 0 — видно сразу, а не «ВОР 0 поз.»); число файлов ещё не прочитано
// (null) — «ВОР: позиций M», файлов не называем.
export function tabSummaries({
  estimateCount = 0, vorFilesCount = null, live = null, rdCount = 0, docSections = {}, costPlanText = '', kpCount = 0, hasSummaryLink = false, participants = [],
} = {}) {
  const vor = estimateCount == null ? 'ВОР: не подтверждено'
    : Number.isFinite(vorFilesCount) ? `ВОР: файлов ${vorFilesCount} · позиций ${estimateCount}`
      : `ВОР: позиций ${estimateCount}`
  const pkg = [seg(vor), seg(' · '), seg(`РД ${rdCount}`)]
  if (live?.live > 0) pkg.push(seg(' · '), seg(`живых ${live.live}`), seg(' · '), seg(`требуют внимания ${live.attention}`, { bad: live.attention > 0 }))
  for (const section of DOC_SECTIONS) {
    if (section.tab === 'pkg' && docSections[section.key] > 0) pkg.push(seg(' · '), seg(section.label))
  }
  const anl = [seg(`ПЗ: ${costPlanText || 'не начат'}`)]
  const kp = [seg(`КП ${kpCount}`), seg(' · '), seg(hasSummaryLink ? 'сводная есть' : 'сводной нет')]
  const { total, declined } = participantStats(participants)
  const part = total === 0
    ? [seg('нет участников')]
    : [
      seg(String(total), { strong: true }), seg(' всего · '),
      ...(declined
        ? [seg(String(declined), { strong: true, bad: true }), seg(` ${pluralRu(declined, 'отказ', 'отказа', 'отказов')}`)]
        : [seg('без отказов')]),
    ]
  const wrap = (parts) => ({ text: plain(parts), parts })
  return { pkg: wrap(pkg), anl: wrap(anl), kp: wrap(kp), part: wrap(part) }
}

// ── Состояния этапов (раньше — внутри страницы) ───────────────────────────────────────────────────────

export function vorPhaseText(tender) {
  const s = tender?.vor_status || 'not_started'
  if (s === 'not_required') return '— Не требуется'
  if (s === 'completed') return tender.vor_link ? '✓ Готово' : '⚠ Завершён без ссылки'
  if (s === 'in_progress') return 'В работе'
  return 'Не начат'
}

export function costPlanPhaseText(tender) {
  const s = tender?.cost_plan_status || 'not_started'
  if (s === 'not_required') return '— Не требуется'
  if (s === 'completed') return tender.cost_plan_link ? '✓ Готово' : '⚠ Завершён без ссылки'
  if (s === 'awaiting_kp') return 'Ожидание КП'
  if (s === 'in_progress') return 'В работе'
  return 'Не начат'
}

// «✓ Готово» → «готово», «Ожидание КП» → «ожидание КП»: для строки сводки на карточке.
export function phaseSummaryText(text) {
  const s = String(text || '').replace(/^[✓⚠—]\s*/u, '').trim()
  return s ? s[0].toLowerCase() + s.slice(1) : ''
}

// Ответственный за ВОРы и РД: СТО из реестра, иначе прежний контакт (то же, что services/stoEmployees.js, без обращения к базе).
export function vorResponsibleOf(tender) {
  if (tender?.vor_sto_user_id) return tender.vor_sto_name || 'Сотрудник СТО'
  return tender?.vor_responsible?.full_name || ''
}

// Цвет плашки статуса (классы Tenders.css/TenderDetail.css).
export function statusTone(status) {
  const classes = {
    'Заявка на тендер': 'status-not-started',
    'Подготовка ВОР': 'status-waiting-vor',
    'Идет тендерная процедура': 'status-in-progress',
    'Подведение итогов': 'status-summarizing',
    'Завершен': 'status-completed',
    'Приостановка тендера': 'status-suspended',
    'Перезапуск': 'status-restarted',
    'Не начат': 'status-not-started',
    'Ожидание ВОР': 'status-waiting-vor',
    'Принято в работу': 'status-completed',
  }
  return classes[status] || ''
}

// Победители: несколько через tender_winners, с откатом на одного (tenders.winner), если таблицы ещё нет.
export function tenderWinners(tender) {
  if (tender?.tender_winners && tender.tender_winners.length > 0) {
    return tender.tender_winners.map((w) => ({
      id: w.counterparty_id,
      name: w.counterparties?.name || '—',
      scope: w.scope_note || '',
      status: w.counterparties?.status || null,
    }))
  }
  return tender?.winner
    ? [{ id: tender.winner.id, name: tender.winner.name, scope: '', status: tender.winner.status || null }]
    : []
}

// Тендер на работы (не на материалы): в его пакете — общий «Шаблон договора подряда».
export function isWorksTender(tender) {
  return !!tender && (tender.tender_type === 'main' || !tender.tender_type)
}

export function isMainConstruction(tender) {
  return tender?.objects?.status === 'main_construction' && (tender.tender_type === 'main' || !tender.tender_type)
}

// Куда ведёт «Редактировать»: форма со всеми полями — в реестре. Основной тендер любого направления — в общем реестре
// (08.12.2026), без ?dept=: выбор направлений в реестре не меняется, форма берёт правила направления самого тендера.
export function editRegistryPath(tender) {
  const section = tender?.tender_type === MATERIALS_TYPE ? 'materials' : 'construction'
  return `/tenders/${section}?edit=${tender.id}`
}

// Ссылка на карту — только http(s): остальное в адрес страницы подставлять нельзя.
export function safeHttpUrl(value) {
  const s = String(value || '').trim()
  return /^https?:\/\/\S+$/i.test(s) ? s : ''
}

// Ссылка на сводную КП из поля окошка (2.3): пустое поле стирает ссылку (value: null); адрес без схемы получает https://
// (как в «Документах тендера»); принимается только http(s) без пробелов и обратных косых, с настоящим адресом сервера — доменом
// с точкой (в том числе кириллическим), IP (v4 или v6) или localhost: одно слово («нет», «abc») ссылкой не считается. То, что
// сохранено, экран потом показывает ссылкой (safeHttpUrl). Прежние значения реестра (путь `\\сервер\папка`, текст) здесь не
// проверяются: их показывают текстом, а при правке из окошка требуется корректная ссылка или пустое поле.
const LINK_ERROR = 'Укажите корректную ссылку, например https://disk.example.com/kp'

export function parseSummaryLinkInput(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return { value: null }
  const hasScheme = /^https?:\/\//i.test(text)
  // Без https?:// начало вида «схема:» — не адрес: http:/x.com, ftp://…, mailto:…, javascript:…, C:\…; исключение — порт
  // («example.com:8080/kp», «localhost:3000»).
  if (!hasScheme && /^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^:/?#]*:\d+(?:[/?#]|$)/.test(text)) return { value: null, error: LINK_ERROR }
  const value = hasScheme ? text : `https://${text}`
  if (/[\s\\]/.test(value)) return { value: null, error: LINK_ERROR }
  let url
  try { url = new URL(value) } catch { return { value: null, error: LINK_ERROR } }
  // Учётная запись в адресе (mailto:a@b.c после «https://») — не ссылка на документ.
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return { value: null, error: LINK_ERROR }
  const host = url.hostname
  const isAddress = host.startsWith('[') || host === 'localhost' || /^[^.\s]+(\.[^.\s]+)+\.?$/.test(host)
  return isAddress ? { value } : { value: null, error: LINK_ERROR }
}

// ── Путь ──────────────────────────────────────────────────────────────────────────────────────────────

// «Тендеры / Основное строительство / № 200»; у тендера на материалы — «Тендеры на материалы»; без номера — «Тендер».
export function tenderCrumbs(tender) {
  const crumbs = [{ key: 'root', label: 'Тендеры', to: '/tenders' }]
  if (tender?.tender_type === MATERIALS_TYPE) {
    crumbs.push({ key: 'dept', label: 'Тендеры на материалы', to: '/tenders/materials' })
  } else {
    const dept = TENDER_DEPARTMENTS.find((d) => d.key === (tender?.department || 'construction')) || TENDER_DEPARTMENTS[0]
    crumbs.push({ key: 'dept', label: dept.label, to: `/tenders/${dept.key}` })
  }
  crumbs.push({
    key: 'current',
    label: tender?.public_tender_number != null ? `№ ${tender.public_tender_number}` : 'Тендер',
    current: true,
  })
  return crumbs
}

// ── Архив: прежние блоки шапки ────────────────────────────────────────────────────────────────────────

// Строки архива 2.1 («Тендерный пакет», «ВОРы и РД») и 2.2 («Тендер на материалы»). Строка есть только при данных:
// без данных нет строки, а без строк нет и кнопки «Архив». docs.action — что открывает «Документы (N)» (решает страница).
// Исключение — «Тендерный пакет» у того, кто правит тендер (canEditPackage, неудалённый тендер): строка есть всегда, чтобы
// загрузить первые файлы пакета из карточки (их видит подрядчик); без права и у удалённого тендера — только при данных. Общий шаблон
// договора подряда (тендер на работы) строку тоже открывает: сотруднику он виден в окне пакета.
export function archiveRows(tender, { packageDocCount = 0, vorRdDocCount = 0, canEditPackage = false, hasContractTemplate = false } = {}) {
  const pkg = []
  const anl = []
  if (!tender) return { pkg, anl }

  // hasContractTemplate — в пакете тендера на работы есть общий шаблон договора: окно открыто и тому, кто не правит; N не меняется.
  const template = hasContractTemplate && isWorksTender(tender) && !tender.deleted_at
  if (tender.tender_package_link || packageDocCount > 0 || (canEditPackage && !tender.deleted_at) || template) {
    pkg.push({
      key: 'package',
      title: 'Тендерный пакет',
      status: '',
      term: '',
      who: '',
      link: tender.tender_package_link ? { href: tender.tender_package_link, label: 'Открыть документ' } : null,
      docs: { count: packageDocCount, action: 'package', label: 'Документы тендерного пакета' },
    })
  }

  const vorWho = vorResponsibleOf(tender)
  const hasVor = (tender.vor_status && tender.vor_status !== 'not_started') || tender.vor_end_date || vorWho
    || tender.vor_link || vorRdDocCount > 0 || vorRdDocCount===null
  if (hasVor) {
    pkg.push({
      key: 'vorrd',
      title: 'ВОРы и РД',
      status: vorPhaseText(tender),
      term: tender.vor_end_date ? formatDateRange(vorStartDate(tender), tender.vor_end_date) : '',
      who: vorWho,
      link: tender.vor_link ? { href: tender.vor_link, label: 'Открыть документ' } : null,
      docs: { count: vorRdDocCount, action: 'vorrd', label: 'Документы ВОР и РД' },
    })
  }

  const mt = tender.materials_tender
  if (mt) {
    anl.push({
      key: 'materials',
      title: 'Тендер на материалы',
      status: mt.status || 'Не начат',
      term: mt.materials_proposal_deadline ? `срок КП ${formatTenderDate(mt.materials_proposal_deadline)}` : '',
      who: mt.responsible_contact?.full_name || '',
      link: mt.materials_proposal_link ? { href: mt.materials_proposal_link, label: 'Открыть КП', external: true } : null,
      docs: null,
    })
  }
  return { pkg, anl }
}

// ── Весь вид ──────────────────────────────────────────────────────────────────────────────────────────

// План затрат (вкладка 2.2): статус, срок, ответственный, документ. empty — в тендере ничего не заполнено.
export function costPlanView(tender) {
  const statusKey = tender?.cost_plan_status || 'not_started'
  const term = formatDateRange(tender?.cost_plan_start_date, tender?.cost_plan_end_date)
  const who = tender?.cost_plan_responsible?.full_name || ''
  const link = tender?.cost_plan_link || ''
  const tone = { not_required: 'phase-done', awaiting_kp: 'phase-awaiting', in_progress: 'phase-progress' }[statusKey]
    || (statusKey === 'completed' ? (link ? 'phase-done' : 'phase-warn') : 'phase-pending')
  return {
    statusKey,
    tone,
    statusText: costPlanPhaseText(tender),
    term,
    who,
    link,
    empty: statusKey === 'not_started' && !term && !who && !link,
  }
}

// Почта ответственного по тендеру в шапке — пока одна общая для всех тендеров и ответственных (решение владельца 2026-12-10:
// «на данном этапе везде хардкодом»). Своё поле почты у контакта — позже; тогда заменить здесь, разметка не меняется.
export const TENDER_RESPONSIBLE_EMAIL = 'tender.osp@su10.ru'

// Ответственный по тендеру. У тендера на материалы — сотрудник снабжения из реестра (materials_resp_name), пока он не
// назначен — прежний контакт; телефон есть только у контакта. Почта — только при назначенном ответственном.
export function tenderResponsible(tender) {
  const fromSupply = tender?.tender_type === MATERIALS_TYPE && tender.materials_resp_name
  const name = fromSupply || tender?.responsible_contact?.full_name || ''
  const contact = fromSupply ? null : tender?.responsible_contact
  const phone = contact?.phone || ''
  return {
    name,
    position: contact?.position || '',
    phone,
    tel: phone ? phone.replace(/[^\d+]/g, '') : '',
    email: name ? TENDER_RESPONSIBLE_EMAIL : '',
  }
}

// ── Экран подрядчика ──────────────────────────────────────────────────────────────────────────────────

// Ссылка «Открыть в Яндекс.Картах» у адреса подрядчика: поля с готовой ссылкой функция кабинета не отдаёт (объект — только имя и
// адрес), поэтому ссылка — поиск по адресу. Без адреса ссылки нет.
export function contractorMapLink(address) {
  const text = String(address || '').trim()
  return text ? `https://yandex.ru/maps/?text=${encodeURIComponent(text)}` : ''
}

// Вид экрана подрядчика из тендера кабинета (ContractorCabinetPage: fromCabinetRow — id, public_tender_number, work_description,
// objects { name, address }, start_date, end_date, tender_end_date, responsible_name, responsible_phone, isOpen). Только то, что функция
// кабинета отдаёт подрядчику (bid_contractor_tenders): без «Создан», статуса тендера, примечания, плана затрат, архива, победителей,
// пути «Редактировать» и почты ответственного. Статус участия и итог — не здесь, их рисует экран (плашка в шапке).
// opts: now (для отсчёта), backTo (куда ведёт «Тендеры» в пути; умолчание — реестр кабинета).
function toContractorTenderView(tender, opts) {
  const address = String(tender.objects?.address || '').trim()
  const phone = String(tender.responsible_phone || '').trim()
  // Отсчёт — только пока идёт приём КП: у «Подведения итогов» срок мог не наступить, но приём закрыт.
  const open = tender.isOpen ?? tender.status === 'Идет тендерная процедура'
  return {
    audience: AUDIENCE_CONTRACTOR,
    id: tender.id,
    crumbs: [
      { key: 'root', label: 'Тендеры', to: opts.backTo || '/contractor' },
      { key: 'current', label: tender.public_tender_number != null ? `№ ${tender.public_tender_number}` : 'Тендер', current: true },
    ],
    title: tenderObjectName(tender, 'Объект не указан'),
    createdAt: '',
    status: { text: '', tone: '' },
    address,
    mapLink: contractorMapLink(address),
    facts: {
      works: tender.work_description || '',
      start: formatTenderDate(tender.start_date),
      end: formatTenderDate(tender.end_date),
      tenderEnd: formatTenderDate(tender.tender_end_date),
      countdown: open ? tenderEndCountdown({ tender_end_date: tender.tender_end_date, status: '' }, opts.now || new Date()) : null,
      responsible: {
        name: String(tender.responsible_name || '').trim(),
        position: '',
        phone,
        tel: phone ? phone.replace(/[^\d+]/g, '') : '',
        email: '',
      },
      winners: [],
    },
  }
}

// Вид экрана из строки тендера: всё, что рисуют общие части, — готовыми значениями.
// opts: audience (обязателен), now (для отсчёта), packageDocCount / vorRdDocCount / canEditPackage / hasContractTemplate (для архива, только staff),
// backTo (только contractor).
export function toTenderView(tender, opts = {}) {
  assertAudience(opts.audience)
  if (!tender) throw new Error('Экран тендера: нет данных тендера')
  if (opts.audience === AUDIENCE_CONTRACTOR) return toContractorTenderView(tender, opts)
  const shownStatus = tender.tender_type === MATERIALS_TYPE
    ? tender.status
    : shownMainTenderStatus(tender.status, tender.department)
  return {
    audience: opts.audience,
    id: tender.id,
    crumbs: tenderCrumbs(tender),
    title: tenderObjectName(tender, 'Тендер'),
    createdAt: tender.created_at ? formatTenderDate(tender.created_at) : '',
    status: { text: shownStatus || '', tone: statusTone(shownStatus) },
    address: tender.objects?.address || '',
    mapLink: safeHttpUrl(tender.objects?.map_link),
    deleted: !!tender.deleted_at,
    editPath: editRegistryPath(tender),
    isMainConstruction: isMainConstruction(tender),
    facts: {
      works: tender.work_description || '',
      start: formatTenderDate(tender.start_date),
      end: formatTenderDate(tender.end_date),
      tenderEnd: formatTenderDate(tender.tender_end_date),
      countdown: tenderEndCountdown(tender, opts.now || new Date()),
      responsible: tenderResponsible(tender),
      winners: tenderWinners(tender),
    },
    costPlan: costPlanView(tender),
    archive: archiveRows(tender, opts),
  }
}

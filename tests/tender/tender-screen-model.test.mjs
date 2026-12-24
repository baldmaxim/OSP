// Модель экрана тендера (сотрудник и подрядчик): путь, отсчёт до окончания тендера, сводки на карточках, вкладка в адресе, строки
// архива, вид подрядчика — чистые функции без браузера. Граница общих частей экрана — статический тест в конце файла.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  toTenderView, tabSummaries, parseTabParam, defaultSub, tenderEndCountdown, tenderCrumbs, archiveRows, costPlanView,
  moscowDateKey, daysBetween, participantStats, pluralRu, formatTenderDate, tenderWinners, tenderResponsible, TENDER_RESPONSIBLE_EMAIL, safeHttpUrl,
  editRegistryPath, phaseSummaryText, STAFF_TABS, DOC_SECTIONS, docSectionOfSub, docSectionCounts, parseSummaryLinkInput,
  CONTRACTOR_TABS, CONTRACTOR_TAB_PARAM, contractorMapLink,
} from '../../src/utils/tenderScreenModel.js'

const REPO = path.resolve(import.meta.dirname, '..', '..')
const NOW = new Date('2026-12-08T09:00:00Z') // 12:00 по Москве

const tender = (extra = {}) => ({
  id: 't-1', tender_type: 'main', department: 'construction', public_tender_number: 200, status: 'Идет тендерная процедура',
  work_description: 'Устройство вентилируемого фасада', object_id: 'o-1',
  objects: { name: 'ЖК «Северный квартал»', status: 'main_construction', address: 'г. Алматы, ул. Сейфуллина, 512', map_link: 'https://yandex.ru/maps/?pt=1,2' },
  start_date: '2026-01-10', end_date: '2026-12-20', tender_end_date: '2026-12-10', created_at: '2026-08-01T10:00:00+03:00',
  responsible_contact: { full_name: 'Архипов Антон Михайлович', position: 'Инженер ОСП', phone: '+7 (701) 000-00-01' },
  tender_winners: [], deleted_at: null, ...extra,
})

describe('Путь экрана тендера', () => {
  it('основное строительство: Тендеры / направление / № N, последний элемент — текущая страница', () => {
    assert.deepEqual(tenderCrumbs(tender()), [
      { key: 'root', label: 'Тендеры', to: '/tenders' },
      { key: 'dept', label: 'Основное строительство', to: '/tenders/construction' },
      { key: 'current', label: '№ 200', current: true },
    ])
  })

  it('каждое направление ведёт в свой реестр; пустое направление — основное строительство', () => {
    const dept = (department) => tenderCrumbs(tender({ department }))[1]
    assert.deepEqual(dept('warranty'), { key: 'dept', label: 'Гарантийный отдел', to: '/tenders/warranty' })
    assert.deepEqual(dept('joint'), { key: 'dept', label: 'Совместные тендеры', to: '/tenders/joint' })
    assert.deepEqual(dept('other'), { key: 'dept', label: 'Тендеры (прочее)', to: '/tenders/other' })
    assert.deepEqual(dept(undefined), { key: 'dept', label: 'Основное строительство', to: '/tenders/construction' })
  })

  it('тендер на материалы — в «Тендеры на материалы», какое бы направление ни стояло у основного', () => {
    const crumbs = tenderCrumbs(tender({ tender_type: 'materials', department: 'warranty' }))
    assert.deepEqual(crumbs[1], { key: 'dept', label: 'Тендеры на материалы', to: '/tenders/materials' })
  })

  it('без номера последний элемент — «Тендер»', () => {
    assert.equal(tenderCrumbs(tender({ public_tender_number: null })).at(-1).label, 'Тендер')
    assert.equal(tenderCrumbs(tender({ public_tender_number: 0 })).at(-1).label, '№ 0')
  })

  it('«Редактировать» ведёт в форму реестра своего раздела', () => {
    assert.equal(editRegistryPath(tender()), '/tenders/construction?edit=t-1')
    assert.equal(editRegistryPath(tender({ department: 'joint' })), '/tenders/construction?edit=t-1')
    assert.equal(editRegistryPath(tender({ tender_type: 'materials' })), '/tenders/materials?edit=t-1')
  })
})

describe('Отсчёт до окончания тендера', () => {
  const left = (extra, now = NOW) => tenderEndCountdown(tender(extra), now)

  it('«сегодня» при совпадении дат', () => {
    assert.deepEqual(left({ tender_end_date: '2026-12-08' }), { kind: 'today', days: 0, text: 'сегодня' })
  })

  it('«через N дн.»', () => {
    assert.deepEqual(left({ tender_end_date: '2026-12-09' }), { kind: 'soon', days: 1, text: 'через 1 дн.' })
    assert.deepEqual(left({ tender_end_date: '2026-12-10' }), { kind: 'soon', days: 2, text: 'через 2 дн.' })
  })

  it('граница — 30 суток включительно, 31-е — ничего', () => {
    assert.equal(left({ tender_end_date: '2027-01-07' }).text, 'через 30 дн.')
    assert.equal(left({ tender_end_date: '2027-01-08' }), null)
  })

  it('прошедшая дата — ничего', () => {
    assert.equal(left({ tender_end_date: '2026-12-07' }), null)
    assert.equal(left({ tender_end_date: '2026-01-01' }), null)
  })

  it('«Завершен», «Перезапуск», «Завершён» у материалов и удалённый тендер — ничего', () => {
    assert.equal(left({ status: 'Завершен' }), null)
    assert.equal(left({ status: 'Перезапуск' }), null)
    assert.equal(left({ tender_type: 'materials', status: 'Завершён' }), null)
    assert.equal(left({ deleted_at: '2026-12-01T00:00:00Z' }), null)
  })

  it('без даты окончания — ничего', () => {
    assert.equal(left({ tender_end_date: null }), null)
    assert.equal(left({ tender_end_date: '' }), null)
  })

  it('день считается по Москве, а не по UTC и не по поясу браузера', () => {
    // 21:30 UTC 7 декабря — в Москве уже 8-е, 00:30: срок «8 декабря» — сегодня.
    const lateEvening = new Date('2026-12-07T21:30:00Z')
    assert.equal(moscowDateKey(lateEvening), '2026-12-08')
    assert.equal(left({ tender_end_date: '2026-12-08' }, lateEvening).text, 'сегодня')
    // 20:59 UTC — ещё 7-е 23:59 по Москве: до 8-го остаётся день.
    const beforeMidnight = new Date('2026-12-07T20:59:00Z')
    assert.equal(moscowDateKey(beforeMidnight), '2026-12-07')
    assert.equal(left({ tender_end_date: '2026-12-08' }, beforeMidnight).text, 'через 1 дн.')
  })

  it('переход через месяц и год считается календарно', () => {
    assert.equal(daysBetween('2026-12-30', '2027-01-02'), 3)
    assert.equal(daysBetween('2026-02-27', '2026-03-01'), 2)
    assert.equal(daysBetween('мусор', '2026-03-01'), null)
  })
})

describe('Сводки на карточках', () => {
  const base = { estimateCount: 90, rdCount: 2, costPlanText: 'ожидание КП', kpCount: 6, hasSummaryLink: false }

  it('«отказ / отказа / отказов»', () => {
    const part = (declined, total = 10) => tabSummaries({
      ...base, participants: Array.from({ length: total }, (_, i) => ({ status: i < declined ? 'declined' : 'proposal_provided' })),
    }).part.text
    assert.equal(part(1), '10 всего · 1 отказ')
    assert.equal(part(2), '10 всего · 2 отказа')
    assert.equal(part(4), '10 всего · 4 отказа')
    assert.equal(part(5), '10 всего · 5 отказов')
    assert.equal(part(11, 20), '20 всего · 11 отказов')
    assert.equal(part(21, 30), '30 всего · 21 отказ')
  })

  it('«без отказов» и «нет участников»', () => {
    assert.equal(tabSummaries({ ...base, participants: [{ status: 'request_sent' }] }).part.text, '1 всего · без отказов')
    assert.equal(tabSummaries({ ...base, participants: [] }).part.text, 'нет участников')
    assert.equal(tabSummaries({ ...base }).part.text, 'нет участников')
  })

  it('число и отказы выделяются кусками для вёрстки', () => {
    const { parts } = tabSummaries({ ...base, participants: [{ status: 'declined' }, { status: 'request_sent' }] }).part
    assert.deepEqual(parts.filter((p) => p.strong).map((p) => p.text), ['2', '1'])
    assert.deepEqual(parts.filter((p) => p.bad).map((p) => p.text), ['1'])
  })

  it('пакет: ВОР и РД; анализ: статус ПЗ; КП: число и сводная', () => {
    const s = tabSummaries({ ...base, vorFilesCount: 1, participants: [] })
    assert.equal(s.pkg.text, 'ВОР: файлов 1 · позиций 90 · РД 2')
    assert.equal(s.anl.text, 'ПЗ: ожидание КП')
    assert.equal(s.kp.text, 'КП 6 · сводной нет')
    assert.equal(tabSummaries({ ...base, hasSummaryLink: true }).kp.text, 'КП 6 · сводная есть')
    assert.equal(tabSummaries({ vorFilesCount: 0 }).pkg.text, 'ВОР: файлов 0 · позиций 0 · РД 0')
  })

  it('пакет: файл ВОР загружен, позиций нет — «файлов N · позиций 0», а не «ВОР 0 поз.»', () => {
    const pkg = (extra) => tabSummaries({ ...base, ...extra }).pkg
    assert.equal(pkg({ estimateCount: 0, vorFilesCount: 3 }).text, 'ВОР: файлов 3 · позиций 0 · РД 2')
    assert.equal(pkg({ estimateCount: 0, vorFilesCount: 0 }).text, 'ВОР: файлов 0 · позиций 0 · РД 2')
    assert.equal(pkg({ estimateCount: 12, vorFilesCount: 2 }).text, 'ВОР: файлов 2 · позиций 12 · РД 2')
    // Число файлов ещё не прочитано — файлов не называем и «0 файлов» не утверждаем.
    assert.equal(pkg({ vorFilesCount: null }).text, 'ВОР: позиций 90 · РД 2')
    assert.equal(pkg({ vorFilesCount: undefined }).text, 'ВОР: позиций 90 · РД 2')
    // Состав не подтверждён — позиций не знаем: файлы в сводку не подмешиваем.
    assert.equal(pkg({ estimateCount: null, vorFilesCount: 3 }).text, 'ВОР: не подтверждено · РД 2')
    assert.ok(!/ВОР \d+ поз\./.test(pkg({ estimateCount: 0, vorFilesCount: 1 }).text))
  })

  it('пакет: слова «ТЗ», «График», «БСМ» — только при документах раздела, в этом порядке', () => {
    const pkg = (docSections) => tabSummaries({ ...base, vorFilesCount: 1, docSections }).pkg.text
    assert.equal(pkg({ tz: 1, schedule: 1, bsm: 0 }), 'ВОР: файлов 1 · позиций 90 · РД 2 · ТЗ · График')
    assert.equal(pkg({ tz: 0, schedule: 3, bsm: 2 }), 'ВОР: файлов 1 · позиций 90 · РД 2 · График · БСМ')
    assert.equal(pkg({ tz: 1, schedule: 1, bsm: 1 }), 'ВОР: файлов 1 · позиций 90 · РД 2 · ТЗ · График · БСМ')
    assert.equal(pkg({}), 'ВОР: файлов 1 · позиций 90 · РД 2', 'без разделов — слов нет (в том числе без столбца раздела в базе)')
    assert.equal(pkg({ tz: 0, schedule: 0, bsm: 0 }), 'ВОР: файлов 1 · позиций 90 · РД 2')
    assert.equal(pkg(undefined), 'ВОР: файлов 1 · позиций 90 · РД 2')
    assert.equal(pkg({ tz: 1, analysis: 3 }), 'ВОР: файлов 1 · позиций 90 · РД 2 · ТЗ', '«Прочие документы» анализа — не в сводке пакета')
  })

  it('статус ПЗ в сводке — без значков и со строчной буквы', () => {
    assert.equal(phaseSummaryText('✓ Готово'), 'готово')
    assert.equal(phaseSummaryText('⚠ Завершён без ссылки'), 'завершён без ссылки')
    assert.equal(phaseSummaryText('— Не требуется'), 'не требуется')
    assert.equal(phaseSummaryText('Ожидание КП'), 'ожидание КП')
    assert.equal(phaseSummaryText(''), '')
  })

  it('отказ — статус участника declined', () => {
    assert.deepEqual(participantStats([{ status: 'declined' }, { status: 'accepted_for_work' }, {}]), { total: 3, declined: 1 })
    assert.deepEqual(participantStats(null), { total: 0, declined: 0 })
    assert.equal(pluralRu(1, 'а', 'б', 'в'), 'а')
    assert.equal(pluralRu(12, 'а', 'б', 'в'), 'в')
  })
})

describe('Вкладка и подвкладка в адресе', () => {
  it('умолчание — «Тендерный пакет» / ВОР', () => {
    assert.deepEqual(parseTabParam(''), { tab: 'pkg', sub: 'vor' })
    assert.deepEqual(parseTabParam(new URLSearchParams()), { tab: 'pkg', sub: 'vor' })
    assert.deepEqual(parseTabParam(null), { tab: 'pkg', sub: 'vor' })
  })

  it('известные значения разбираются из строки, URLSearchParams и объекта', () => {
    assert.deepEqual(parseTabParam('?tab=anl&sub=mats'), { tab: 'anl', sub: 'mats' })
    assert.deepEqual(parseTabParam('?tab=anl&sub=works'), { tab: 'anl', sub: 'works' }, '«Работы» — подвкладка «Анализа расценок и ПЗ»')
    assert.deepEqual(parseTabParam(new URLSearchParams('tab=pkg&sub=rd')), { tab: 'pkg', sub: 'rd' })
    assert.deepEqual(parseTabParam({ tab: 'kp' }), { tab: 'kp', sub: null })
    assert.deepEqual(parseTabParam('tab=part'), { tab: 'part', sub: null })
  })

  it('неизвестное значение молча приводится к умолчанию', () => {
    assert.deepEqual(parseTabParam('?tab=мусор'), { tab: 'pkg', sub: 'vor' })
    assert.deepEqual(parseTabParam('?tab=<script>&sub=x'), { tab: 'pkg', sub: 'vor' })
    assert.deepEqual(parseTabParam('?tab=anl&sub=мусор'), { tab: 'anl', sub: 'pz' })
    assert.deepEqual(parseTabParam('?tab=pkg&sub=works'), { tab: 'pkg', sub: 'vor' }, '«Работы» — подвкладка «Анализа», у пакета её нет')
    assert.deepEqual(parseTabParam('?sub=rd'), { tab: 'pkg', sub: 'rd' }, 'без tab — умолчание, а sub применяется к ней')
  })

  it('у вкладок без подвкладок sub — null, чужой sub не принимается', () => {
    assert.deepEqual(parseTabParam('?tab=kp&sub=vor'), { tab: 'kp', sub: null })
    assert.deepEqual(parseTabParam('?tab=part&sub=rd'), { tab: 'part', sub: null })
  })

  it('умолчания подвкладок и перечень вкладок', () => {
    assert.equal(defaultSub('pkg'), 'vor')
    assert.equal(defaultSub('anl'), 'pz')
    assert.equal(defaultSub('kp'), null)
    assert.equal(defaultSub('нет'), null)
    assert.deepEqual(STAFF_TABS.map((t) => t.key), ['pkg', 'anl', 'kp', 'part'])
    assert.deepEqual(STAFF_TABS[0].subs.map((s) => s.key), ['vor', 'rd', 'tz', 'graph', 'bsm'])
    assert.deepEqual(STAFF_TABS[0].subs.map((s) => s.label), ['ВОР', 'РД', 'ТЗ', 'График', 'БСМ'])
    assert.deepEqual(STAFF_TABS[1].subs.map((s) => s.key), ['pz', 'works', 'mats', 'docs'])
    assert.deepEqual(STAFF_TABS[1].subs.map((s) => s.label), ['План затрат', 'Работы', 'Материалы', 'Прочие документы'])
    const subKeys = STAFF_TABS.flatMap((t) => t.subs.map((s) => s.key))
    assert.equal(new Set(subKeys).size, subKeys.length, 'ключи подвкладок всех вкладок различны')
  })

  it('ТЗ, график и БСМ — в адресе: sub=tz | graph | bsm', () => {
    assert.deepEqual(parseTabParam('?tab=pkg&sub=tz'), { tab: 'pkg', sub: 'tz' })
    assert.deepEqual(parseTabParam('?tab=pkg&sub=graph'), { tab: 'pkg', sub: 'graph' })
    assert.deepEqual(parseTabParam('?tab=pkg&sub=bsm'), { tab: 'pkg', sub: 'bsm' })
    assert.deepEqual(parseTabParam('?tab=pkg&sub=schedule'), { tab: 'pkg', sub: 'vor' }, 'значение раздела в базе (schedule) в адресе не годится')
    assert.deepEqual(parseTabParam('?tab=anl&sub=tz'), { tab: 'anl', sub: 'pz' })
  })
})

describe('Разделы документов тендера', () => {
  it('подвкладка → раздел в базе: график — schedule; у остальных подвкладок раздела нет', () => {
    assert.deepEqual(DOC_SECTIONS.map((s) => [s.sub, s.key, s.tab]),
      [['tz', 'tz', 'pkg'], ['graph', 'schedule', 'pkg'], ['bsm', 'bsm', 'pkg'], ['docs', 'analysis', 'anl']])
    assert.equal(docSectionOfSub('docs'), 'analysis')
    assert.equal(docSectionOfSub('mats'), undefined)
    assert.equal(docSectionOfSub('tz'), 'tz')
    assert.equal(docSectionOfSub('graph'), 'schedule')
    assert.equal(docSectionOfSub('bsm'), 'bsm')
    assert.equal(docSectionOfSub('vor'), undefined)
    assert.equal(docSectionOfSub('rd'), undefined)
    assert.equal(docSectionOfSub(null), undefined)
  })

  it('счётчики по лёгкой выборке: разделы и «Прочие»; итоговая — в «Прочих» до «Завершен», после — нет', () => {
    const rows = [
      { id: 1, section: 'tz', is_final: false }, { id: 2, section: 'tz', is_final: false }, { id: 3, section: 'schedule', is_final: false },
      { id: 4, section: null, is_final: false }, { id: 5, section: null, is_final: true },
    ]
    assert.deepEqual(docSectionCounts(rows), { tz: 2, schedule: 1, bsm: 0, analysis: 0, other: 2 })
    assert.deepEqual(docSectionCounts(rows, { includeFinal: false }), { tz: 2, schedule: 1, bsm: 0, analysis: 0, other: 1 })
    assert.deepEqual(docSectionCounts([]), { tz: 0, schedule: 0, bsm: 0, analysis: 0, other: 0 })
    assert.deepEqual(docSectionCounts(null), { tz: 0, schedule: 0, bsm: 0, analysis: 0, other: 0 })
  })

  it('карточки «Прочие документы» анализа — в analysis, а не в «Прочих документах тендера»', () => {
    const rows = [{ id: 1, section: 'analysis', is_final: false }, { id: 2, section: 'analysis', is_final: false }, { id: 3, section: null, is_final: false }]
    assert.deepEqual(docSectionCounts(rows), { tz: 0, schedule: 0, bsm: 0, analysis: 2, other: 1 })
  })

  it('без столбца раздела (откат на id, is_final) все карточки — «Прочие»', () => {
    const rows = [{ id: 1, is_final: false }, { id: 2, is_final: false }, { id: 3, is_final: true }]
    assert.deepEqual(docSectionCounts(rows), { tz: 0, schedule: 0, bsm: 0, analysis: 0, other: 3 })
    assert.deepEqual(docSectionCounts(rows, { includeFinal: false }), { tz: 0, schedule: 0, bsm: 0, analysis: 0, other: 2 })
  })
})

describe('Недоступные вкладки в адресе', () => {
  const tabs = [
    { key: 'pkg', title: 'Пакет', subs: [{ key: 'rd', label: 'РД' }, { key: 'tz', label: 'ТЗ' }] },
    { key: 'bid', title: 'Предложение', subs: [], disabled: true, disabledReason: 'Откроется после заявки' },
    { key: 'kp', title: 'Анкета', subs: [], disabled: true },
    { key: 'part', title: 'Участие' },
  ]

  it('?tab= на недоступную вкладку — fallback, если он доступен, иначе первая доступная', () => {
    assert.deepEqual(parseTabParam('?tab=bid', tabs, { fallback: 'part' }), { tab: 'part', sub: null })
    assert.deepEqual(parseTabParam('?tab=kp', tabs, { fallback: 'part' }), { tab: 'part', sub: null })
    assert.deepEqual(parseTabParam('?tab=bid', tabs), { tab: 'pkg', sub: 'rd' })
    assert.deepEqual(parseTabParam('?tab=bid', tabs, { fallback: 'kp' }), { tab: 'pkg', sub: 'rd' }, 'недоступный fallback не годится')
    assert.deepEqual(parseTabParam('?tab=bid', tabs, { fallback: 'нет' }), { tab: 'pkg', sub: 'rd' }, 'неизвестный fallback не годится')
  })

  it('неизвестная вкладка и пустой адрес — тоже fallback или первая доступная', () => {
    assert.deepEqual(parseTabParam('?tab=мусор', tabs, { fallback: 'part' }), { tab: 'part', sub: null })
    assert.deepEqual(parseTabParam('', tabs, { fallback: 'part' }), { tab: 'part', sub: null })
    assert.deepEqual(parseTabParam('', tabs), { tab: 'pkg', sub: 'rd' })
    const firstOff = [{ ...tabs[0], disabled: true }, ...tabs.slice(1)]
    assert.deepEqual(parseTabParam('', firstOff), { tab: 'part', sub: null }, 'первая доступная, а не первая в списке')
  })

  it('доступная вкладка открывается как есть; sub разбирается по правилам плана', () => {
    assert.deepEqual(parseTabParam('?tab=pkg&sub=tz', tabs, { fallback: 'part' }), { tab: 'pkg', sub: 'tz' })
    assert.deepEqual(parseTabParam('?tab=pkg&sub=мусор', tabs, { fallback: 'part' }), { tab: 'pkg', sub: 'rd' })
    assert.deepEqual(parseTabParam('?tab=part&sub=tz', tabs), { tab: 'part', sub: null })
    assert.deepEqual(parseTabParam('?tab=bid&sub=мусор', tabs, { fallback: 'pkg' }), { tab: 'pkg', sub: 'rd' })
  })

  it('все вкладки недоступны — первая в списке (экран не остаётся без вкладки)', () => {
    const off = tabs.map((t) => ({ ...t, disabled: true }))
    assert.deepEqual(parseTabParam('?tab=part', off), { tab: 'pkg', sub: 'rd' })
  })

  it('у сотрудника disabled нет: разбор прежний, fallback ничего не меняет для известных вкладок', () => {
    assert.deepEqual(parseTabParam('?tab=part', STAFF_TABS, { fallback: 'kp' }), { tab: 'part', sub: null })
    assert.deepEqual(parseTabParam('?tab=мусор', STAFF_TABS), { tab: 'pkg', sub: 'vor' })
    assert.ok(STAFF_TABS.every((t) => !('disabled' in t)))
  })
})

describe('Строки архива', () => {
  it('без данных нет ни одной строки', () => {
    assert.deepEqual(archiveRows(tender({ vor_status: 'not_started' })), { pkg: [], anl: [] })
    assert.deepEqual(archiveRows(tender({ vor_status: null })), { pkg: [], anl: [] })
    assert.deepEqual(archiveRows(null), { pkg: [], anl: [] })
  })

  it('«Тендерный пакет» — при ссылке или файлах пакета', () => {
    const withLink = archiveRows(tender({ tender_package_link: 'https://example.invalid/pkg' })).pkg
    assert.equal(withLink.length, 1)
    assert.equal(withLink[0].title, 'Тендерный пакет')
    assert.deepEqual(withLink[0].link, { href: 'https://example.invalid/pkg', label: 'Открыть документ' })
    const withFiles = archiveRows(tender(), { packageDocCount: 2 }).pkg
    assert.equal(withFiles.length, 1)
    assert.equal(withFiles[0].link, null)
    assert.deepEqual(withFiles[0].docs, { count: 2, action: 'package', label: 'Документы тендерного пакета' })
  })

  it('«Тендерный пакет» у редактора — всегда (загрузить первые файлы из карточки); без права и у удалённого тендера — только при данных', () => {
    const bare = (extra) => tender({ vor_status: 'not_started', ...extra })
    // Редактор без данных: строка есть, «Документы (0)» ведёт в окно пакета.
    const editor = archiveRows(bare(), { canEditPackage: true }).pkg
    assert.equal(editor.length, 1)
    assert.equal(editor[0].key, 'package')
    assert.equal(editor[0].link, null)
    assert.deepEqual(editor[0].docs, { count: 0, action: 'package', label: 'Документы тендерного пакета' })
    // Без права и без данных — строки нет.
    assert.deepEqual(archiveRows(bare(), { canEditPackage: false }).pkg, [])
    assert.deepEqual(archiveRows(bare()).pkg, [])
    // Удалённый тендер — как без права: только при данных.
    assert.deepEqual(archiveRows(bare({ deleted_at: '2026-11-01T00:00:00Z' }), { canEditPackage: true }).pkg, [])
    assert.equal(archiveRows(bare({ deleted_at: '2026-11-01T00:00:00Z', tender_package_link: 'https://example.invalid/p' }), { canEditPackage: true }).pkg.length, 1)
    // С данными у редактора строка одна, а не две.
    assert.equal(archiveRows(bare({ tender_package_link: 'https://example.invalid/p' }), { canEditPackage: true, packageDocCount: 2 }).pkg.length, 1)
    // Строку «ВОРы и РД» право на пакет не создаёт.
    assert.deepEqual(archiveRows(bare(), { canEditPackage: true }).pkg.map((r) => r.key), ['package'])
    // Через toTenderView: те же правила.
    assert.equal(toTenderView(bare(), { audience: 'staff', canEditPackage: true }).archive.pkg.length, 1)
    assert.equal(toTenderView(bare(), { audience: 'staff' }).archive.pkg.length, 0)
  })

  it('«ВОРы и РД» — при любом из: статус, срок, ответственный, ссылка, файлы', () => {
    const rows = (extra, counts) => archiveRows(tender({ vor_status: 'not_started', ...extra }), counts).pkg
    assert.equal(rows({}).length, 0)
    assert.equal(rows({ vor_status: 'in_progress' }).length, 1)
    assert.equal(rows({ vor_status: 'not_required' }).length, 1)
    assert.equal(rows({ vor_end_date: '2026-08-25' }).length, 1)
    assert.equal(rows({ vor_sto_user_id: 'u-1', vor_sto_name: 'Сметова Е. А.' })[0].who, 'Сметова Е. А.')
    assert.equal(rows({ vor_responsible: { full_name: 'Сметов С. С.' } })[0].who, 'Сметов С. С.')
    assert.equal(rows({ vor_link: 'https://example.invalid/vor' }).length, 1)
    assert.equal(rows({}, { vorRdDocCount: 3 }).length, 1)
  })

  it('строка «ВОРы и РД»: статус, срок от создания тендера, ссылка, «Документы (N)»', () => {
    const [row] = archiveRows(tender({
      vor_status: 'completed', vor_link: 'https://example.invalid/vor', vor_end_date: '2026-08-25', created_at: '2026-08-01T12:00:00Z',
    }), { vorRdDocCount: 4 }).pkg
    assert.equal(row.status, '✓ Готово')
    assert.equal(row.term, '01.08.2026 — 25.08.2026')
    assert.equal(row.link.href, 'https://example.invalid/vor')
    assert.deepEqual(row.docs, { count: 4, action: 'vorrd', label: 'Документы ВОР и РД' })
  })

  it('не основное строительство: сроки ВОР тоже уходят в строку «ВОРы и РД»', () => {
    const [row] = archiveRows(tender({
      department: 'warranty', objects: { name: 'Объект', status: 'warranty_service' }, vor_status: 'in_progress',
      vor_end_date: '2026-09-01', vor_responsible: { full_name: 'Сметов С. С.' },
    })).pkg
    assert.equal(row.title, 'ВОРы и РД')
    assert.equal(row.who, 'Сметов С. С.')
    assert.match(row.term, /— 01\.09\.2026$/)
  })

  it('«Тендер на материалы» — архив вкладки анализа, только если он создан', () => {
    assert.deepEqual(archiveRows(tender({ materials_tender: null })).anl, [])
    const [row] = archiveRows(tender({
      materials_tender: {
        id: 'm-1', status: 'В работе', materials_proposal_deadline: '2026-10-30', materials_proposal_link: 'https://example.invalid/kp',
        responsible_contact: { full_name: 'Снабженцев С. С.' },
      },
    })).anl
    assert.equal(row.title, 'Тендер на материалы')
    assert.equal(row.status, 'В работе')
    assert.equal(row.term, 'срок КП 30.10.2026')
    assert.equal(row.who, 'Снабженцев С. С.')
    assert.deepEqual(row.link, { href: 'https://example.invalid/kp', label: 'Открыть КП', external: true })
    assert.equal(archiveRows(tender({ materials_tender: { id: 'm-2' } })).anl[0].status, 'Не начат')
  })
})

describe('Вид тендера', () => {
  it('аудитория не «staff» и не «contractor» — ошибка, а не молчаливая подмена', () => {
    assert.throws(() => toTenderView(tender(), { audience: 'moderator' }), /неизвестная аудитория «moderator»/)
    assert.throws(() => toTenderView(tender(), { audience: 'contractor ' }), /неизвестная аудитория/)
    assert.throws(() => toTenderView(tender(), { audience: undefined }), /неизвестная аудитория/)
    assert.throws(() => toTenderView(tender()), /неизвестная аудитория/)
    assert.throws(() => toTenderView(tender(), { audience: '' }), /неизвестная аудитория/)
    assert.throws(() => toTenderView(null, { audience: 'staff' }), /нет данных тендера/)
    assert.throws(() => toTenderView(null, { audience: 'contractor' }), /нет данных тендера/)
  })

  it('заголовок, статус, адрес, ссылка на карту, даты и ответственный', () => {
    const v = toTenderView(tender(), { audience: 'staff', now: NOW })
    assert.equal(v.title, 'ЖК «Северный квартал»')
    assert.equal(v.createdAt, '01.08.2026')
    assert.deepEqual(v.status, { text: 'Идет тендерная процедура', tone: 'status-in-progress' })
    assert.equal(v.address, 'г. Алматы, ул. Сейфуллина, 512')
    assert.equal(v.mapLink, 'https://yandex.ru/maps/?pt=1,2')
    assert.deepEqual([v.facts.start, v.facts.end, v.facts.tenderEnd], ['10.01.2026', '20.12.2026', '10.12.2026'])
    assert.equal(v.facts.countdown.text, 'через 2 дн.')
    assert.deepEqual(v.facts.responsible, { name: 'Архипов Антон Михайлович', position: 'Инженер ОСП', phone: '+7 (701) 000-00-01', tel: '+77010000001', email: 'tender.osp@su10.ru' })
    assert.equal(v.facts.works, 'Устройство вентилируемого фасада')
    assert.equal(v.editPath, '/tenders/construction?edit=t-1')
    assert.equal(v.isMainConstruction, true)
  })

  it('«Заявка на тендер» у основного строительства показывается как «Подготовка ВОР», у остальных направлений — как есть', () => {
    assert.equal(toTenderView(tender({ status: 'Заявка на тендер' }), { audience: 'staff' }).status.text, 'Подготовка ВОР')
    assert.equal(toTenderView(tender({ status: 'Заявка на тендер', department: 'warranty' }), { audience: 'staff' }).status.text, 'Заявка на тендер')
    assert.equal(toTenderView(tender({ tender_type: 'materials', status: 'В работе' }), { audience: 'staff' }).status.text, 'В работе')
  })

  it('ссылка на карту — только http(s); без неё значка нет', () => {
    assert.equal(toTenderView(tender({ objects: { name: 'О', address: 'А', map_link: 'javascript:alert(1)' } }), { audience: 'staff' }).mapLink, '')
    assert.equal(toTenderView(tender({ objects: { name: 'О', address: 'А', map_link: null } }), { audience: 'staff' }).mapLink, '')
    assert.equal(safeHttpUrl(' https://yandex.ru/maps '), 'https://yandex.ru/maps')
    assert.equal(safeHttpUrl('//evil.invalid'), '')
    assert.equal(safeHttpUrl(null), '')
  })

  it('«прочее» без объекта: название — вписанное вручную, адреса нет', () => {
    const v = toTenderView(tender({ department: 'other', object_id: null, objects: null, custom_object_name: 'Офис компании' }), { audience: 'staff' })
    assert.equal(v.title, 'Офис компании')
    assert.equal(v.address, '')
    assert.equal(v.mapLink, '')
    assert.equal(toTenderView(tender({ objects: null, custom_object_name: null }), { audience: 'staff' }).title, 'Тендер')
  })

  it('даты-столбцы не сдвигаются часовым поясом', () => {
    assert.equal(formatTenderDate('2026-12-31'), '31.12.2026')
    assert.equal(formatTenderDate('2026-01-01'), '01.01.2026')
    assert.equal(formatTenderDate(null), '')
    assert.equal(formatTenderDate('мусор'), '')
  })

  it('ответственный тендера на материалы — из снабжения, без телефона; почта общая — только при ответственном; пустые значения — пустые строки', () => {
    const r = tenderResponsible(tender({ tender_type: 'materials', materials_resp_name: 'Снабженцев С. С.' }))
    assert.deepEqual(r, { name: 'Снабженцев С. С.', position: '', phone: '', tel: '', email: TENDER_RESPONSIBLE_EMAIL })
    assert.equal(TENDER_RESPONSIBLE_EMAIL, 'tender.osp@su10.ru')
    assert.equal(tenderResponsible(tender({ materials_resp_name: 'Снабженцев С. С.' })).name, 'Архипов Антон Михайлович', 'у основного тендера — прежний контакт')
    assert.deepEqual(tenderResponsible(tender({ responsible_contact: null })), { name: '', position: '', phone: '', tel: '', email: '' }, 'без ответственного почты нет')
  })

  it('победители: несколько через tender_winners, откат на одного', () => {
    assert.deepEqual(tenderWinners(tender()), [])
    assert.deepEqual(tenderWinners(tender({
      tender_winners: [
        { counterparty_id: 'c-1', scope_note: 'Корпус 1', counterparties: { name: 'Подрядчик 01', status: 'active' } },
        { counterparty_id: 'c-2', scope_note: '', counterparties: { name: 'Подрядчик 02', status: 'blacklist' } },
      ],
    })), [
      { id: 'c-1', name: 'Подрядчик 01', scope: 'Корпус 1', status: 'active' },
      { id: 'c-2', name: 'Подрядчик 02', scope: '', status: 'blacklist' },
    ])
    assert.deepEqual(tenderWinners(tender({ winner: { id: 'c-3', name: 'Одиночный', status: 'active' } })), [
      { id: 'c-3', name: 'Одиночный', scope: '', status: 'active' },
    ])
  })

  it('план затрат: пустой, с данными, статусы', () => {
    assert.equal(costPlanView(tender()).empty, true)
    assert.equal(costPlanView(tender({ cost_plan_status: 'in_progress' })).empty, false)
    const v = costPlanView(tender({
      cost_plan_status: 'awaiting_kp', cost_plan_start_date: '2026-09-01', cost_plan_end_date: '2026-10-25', cost_plan_responsible: { full_name: 'Экономова И. П.' },
    }))
    assert.deepEqual([v.statusText, v.term, v.who, v.link], ['Ожидание КП', '01.09.2026 — 25.10.2026', 'Экономова И. П.', ''])
    assert.equal(costPlanView(tender({ cost_plan_status: 'completed' })).statusText, '⚠ Завершён без ссылки')
    assert.equal(costPlanView(tender({ cost_plan_status: 'completed', cost_plan_link: 'https://example.invalid/pz' })).statusText, '✓ Готово')
  })
})

// Общие части экрана подрядчик возьмёт потом: серверу и разделам сотрудника они не принадлежат. Проверка идёт по всей цепочке
// локальных импортов: файл читается целиком (многострочные import { … } from, динамические import('…'), side-effect import '…',
// export … from, require), комментарии не считаются, каждый локальный импорт (./, ../) обходится рекурсивно.
// Тендер так, как его отдаёт кабинет подрядчика (fromCabinetRow): только поля функции bid_contractor_tenders.
const cabinetTender = (extra = {}) => ({
  id: 'ct-1', public_tender_number: 451, work_description: 'Устройство вентилируемого фасада', status: 'Идет тендерная процедура', isOpen: true,
  objects: { name: 'ЖК «Северный квартал»', address: 'г. Москва, ул. Лесная, вл. 12' }, start_date: '2027-01-10', end_date: '2027-06-20',
  tender_end_date: '2026-12-10', responsible_name: 'Иванов Иван Иванович', responsible_phone: '+7 (900) 000-00-01', access: 'invited', ...extra,
})

describe('Вид тендера для подрядчика (аудитория contractor)', () => {
  it('две вкладки: «Тендерный пакет» (подвкладки ВОР, РД, Документы) и «Отправка КП»; вкладка — в параметре view, не tab', () => {
    assert.deepEqual(CONTRACTOR_TABS.map((t) => [t.key, t.title]), [['package', 'Тендерный пакет'], ['offer', 'Отправка КП']])
    assert.deepEqual(CONTRACTOR_TABS[0].subs.map((s) => s.key), ['vor', 'rd', 'docs'])
    assert.deepEqual(CONTRACTOR_TABS[1].subs, [])
    assert.equal(CONTRACTOR_TAB_PARAM, 'view')
  })

  it('вид: путь, заголовок, адрес, сроки и ответственный — из тендера кабинета; служебного нет', () => {
    const v = toTenderView(cabinetTender(), { audience: 'contractor', now: NOW })
    assert.equal(v.audience, 'contractor')
    assert.deepEqual(v.crumbs, [{ key: 'root', label: 'Тендеры', to: '/contractor' }, { key: 'current', label: '№ 451', current: true }])
    assert.equal(v.title, 'ЖК «Северный квартал»')
    assert.equal(v.address, 'г. Москва, ул. Лесная, вл. 12')
    assert.equal(v.mapLink, 'https://yandex.ru/maps/?text=%D0%B3.%20%D0%9C%D0%BE%D1%81%D0%BA%D0%B2%D0%B0%2C%20%D1%83%D0%BB.%20%D0%9B%D0%B5%D1%81%D0%BD%D0%B0%D1%8F%2C%20%D0%B2%D0%BB.%2012')
    assert.deepEqual([v.facts.works, v.facts.start, v.facts.end, v.facts.tenderEnd], ['Устройство вентилируемого фасада', '10.01.2027', '20.06.2027', '10.12.2026'])
    assert.equal(v.facts.countdown.text, 'через 2 дн.')
    assert.deepEqual(v.facts.responsible, { name: 'Иванов Иван Иванович', position: '', phone: '+7 (900) 000-00-01', tel: '+79000000001', email: '' })
    assert.deepEqual(v.facts.winners, [])
    // Служебные поля сотрудника в вид подрядчика не попадают: ни «Создан», ни статус тендера, ни «Редактировать», ни архив, ни план затрат.
    assert.equal(v.createdAt, '')
    assert.deepEqual(v.status, { text: '', tone: '' })
    for (const key of ['editPath', 'archive', 'costPlan', 'isMainConstruction', 'deleted']) assert.equal(key in v, false, key)
  })

  it('путь «Тендеры» ведёт, куда скажет страница (backTo); без номера — «Тендер»; без объекта — «Объект не указан»', () => {
    assert.equal(toTenderView(cabinetTender(), { audience: 'contractor', backTo: '/contractor?x=1' }).crumbs[0].to, '/contractor?x=1')
    const bare = toTenderView(cabinetTender({ public_tender_number: null, objects: {}, responsible_name: '', responsible_phone: null, work_description: null }), { audience: 'contractor' })
    assert.equal(bare.crumbs.at(-1).label, 'Тендер')
    assert.equal(bare.title, 'Объект не указан')
    assert.equal(bare.address, '')
    assert.equal(bare.mapLink, '')
    assert.deepEqual(bare.facts.responsible, { name: '', position: '', phone: '', tel: '', email: '' })
    assert.equal(bare.facts.works, '')
  })

  it('отсчёт «через N дн.» — только пока идёт приём КП: у «Подведения итогов» срок мог не наступить, но приём закрыт', () => {
    assert.equal(toTenderView(cabinetTender(), { audience: 'contractor', now: NOW }).facts.countdown.text, 'через 2 дн.')
    assert.equal(toTenderView(cabinetTender({ isOpen: false, status: 'Подведение итогов' }), { audience: 'contractor', now: NOW }).facts.countdown, null)
    // Без признака приёма (прежняя база) — по статусу тендера.
    assert.equal(toTenderView(cabinetTender({ isOpen: undefined }), { audience: 'contractor', now: NOW }).facts.countdown.text, 'через 2 дн.')
    assert.equal(toTenderView(cabinetTender({ isOpen: undefined, status: 'Завершен' }), { audience: 'contractor', now: NOW }).facts.countdown, null)
    assert.equal(toTenderView(cabinetTender({ tender_end_date: '2026-12-01' }), { audience: 'contractor', now: NOW }).facts.countdown, null)
  })

  it('ссылка на карту — поиск по адресу; без адреса её нет', () => {
    assert.equal(contractorMapLink(''), '')
    assert.equal(contractorMapLink('  '), '')
    assert.equal(contractorMapLink('Химки, ул. Совхозная'), 'https://yandex.ru/maps/?text=%D0%A5%D0%B8%D0%BC%D0%BA%D0%B8%2C%20%D1%83%D0%BB.%20%D0%A1%D0%BE%D0%B2%D1%85%D0%BE%D0%B7%D0%BD%D0%B0%D1%8F')
  })

  it('вкладка в адресе — ?view=, ?tab= (у кабинета это «Моя компания») на неё не влияет', () => {
    const only = (disabled) => [{ key: 'package', subs: CONTRACTOR_TABS[0].subs }, { key: 'offer', subs: [], disabled }]
    const opt = { param: 'view', fallback: 'package' }
    assert.deepEqual(parseTabParam('?view=offer', only(false), opt), { tab: 'offer', sub: null })
    assert.deepEqual(parseTabParam('?view=package&sub=rd', only(false), opt), { tab: 'package', sub: 'rd' })
    assert.deepEqual(parseTabParam('', only(false), opt), { tab: 'package', sub: 'vor' }, 'по умолчанию — «Тендерный пакет»')
    assert.deepEqual(parseTabParam('?view=мусор', only(false), opt), { tab: 'package', sub: 'vor' })
    assert.deepEqual(parseTabParam('?view=package&sub=мусор', only(false), opt), { tab: 'package', sub: 'vor' })
    assert.deepEqual(parseTabParam('?tab=offer', only(false), opt), { tab: 'package', sub: 'vor' }, '?tab= экран подрядчика не читает')
    assert.deepEqual(parseTabParam('?tab=company&view=offer', only(false), opt), { tab: 'offer', sub: null })
    // Недоступная «Отправка КП» (нет заявки, заявка отклонена): прямая ссылка ведёт в пакет.
    assert.deepEqual(parseTabParam('?view=offer', only(true), opt), { tab: 'package', sub: 'vor' })
    assert.deepEqual(parseTabParam('?view=offer&sub=docs', only(true), opt), { tab: 'package', sub: 'docs' })
    // Без параметра param — по-прежнему tab (сотрудник).
    assert.deepEqual(parseTabParam('?tab=part'), { tab: 'part', sub: null })
    assert.deepEqual(parseTabParam('?view=part'), { tab: 'pkg', sub: 'vor' })
  })
})

describe('Граница общих частей экрана тендера', () => {
  const dir = path.join(REPO, 'src', 'components', 'tender-screen')
  // Запрещено на любой глубине цепочки: сервер (src/api), сервисы, разделы сотрудника, роль и клиент Supabase.
  const FORBIDDEN_PATH = [/^\/src\/api(\/|\.|$)/, /^\/src\/services\//, /^\/src\/components\/tender-screen\/staff\//, /^\/src\/contexts\/RoleContext/]
  const FORBIDDEN_SPEC = /(^|\/)@supabase\/|^@supabase\//
  const CODE_EXT = /\.(jsx?|mjs|cjs)$/

  const stripComments = (src) => src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
  const specsOf = (src) => {
    const code = stripComments(src)
    const out = []
    for (const re of [/\bfrom\s*['"]([^'"]+)['"]/g, /\bimport\s*\(?\s*['"]([^'"]+)['"]/g, /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g]) {
      for (const m of code.matchAll(re)) out.push(m[1])
    }
    return [...new Set(out)]
  }
  const resolveFile = (base) => [base, ...['.js', '.jsx', '.mjs'].map((e) => base + e), path.join(base, 'index.js'), path.join(base, 'index.jsx')]
    .find((c) => fs.existsSync(c) && fs.statSync(c).isFile()) || null

  // → список нарушений вида «A.jsx → ../shared.js → ../api».
  const violations = (entry, root, chain = [], seen = new Set()) => {
    if (seen.has(entry)) return []
    seen.add(entry)
    const found = []
    const rel = (f) => path.relative(root, f).split(path.sep).join('/')
    for (const spec of specsOf(fs.readFileSync(entry, 'utf8'))) {
      const here = [...chain, rel(entry)]
      if (FORBIDDEN_SPEC.test(spec)) { found.push(`${here.join(' → ')} → ${spec}`); continue }
      if (!spec.startsWith('.')) continue
      const base = path.resolve(path.dirname(entry), spec)
      const asPath = `/${rel(base)}`
      if (FORBIDDEN_PATH.some((re) => re.test(asPath))) { found.push(`${here.join(' → ')} → ${spec}`); continue }
      const file = resolveFile(base)
      if (file && CODE_EXT.test(file)) found.push(...violations(file, root, here, seen))
    }
    return found
  }

  it('общие файлы src/components/tender-screen/*.jsx|js не тянут src/api, services, staff/, роль и Supabase — ни прямо, ни через цепочку импортов', () => {
    const files = fs.readdirSync(dir).filter((n) => /\.(jsx|js)$/.test(n))
    assert.ok(files.length >= 9, `общих файлов экрана: ${files.length}`)
    for (const name of files) assert.deepEqual(violations(path.join(dir, name), REPO), [], name)
  })

  it('модель не тянет src/api, services, staff/, роль, Supabase и React — ни прямо, ни через цепочку', () => {
    const model = path.join(REPO, 'src', 'utils', 'tenderScreenModel.js')
    assert.deepEqual(violations(model, REPO), [])
    assert.deepEqual(specsOf(fs.readFileSync(model, 'utf8')).filter((spec) => /^react/.test(spec)), [])
  })

  it('все ожидаемые части на месте', () => {
    for (const name of ['TenderScreen.jsx', 'TenderCrumbs.jsx', 'TenderHead.jsx', 'TenderFacts.jsx', 'TenderTabCards.jsx', 'TenderSubTabs.jsx',
      'TenderArchive.jsx', 'TenderPopover.jsx', 'useTenderTabParam.js', 'TenderScreen.css', 'staff/TenderHistoryDialog.jsx']) {
      assert.ok(fs.existsSync(path.join(dir, name)), `нет ${name}`)
    }
  })

  // Проверка самой проверки: известно плохие образцы во временном дереве.
  it('самопроверка: многострочный, динамический, side-effect, транзитивный, Supabase, staff и RoleContext находятся; комментарии и чистый файл — нет', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tender-screen-boundary-'))
    try {
      const write = (rel, text) => {
        const f = path.join(root, rel)
        fs.mkdirSync(path.dirname(f), { recursive: true })
        fs.writeFileSync(f, text)
        return f
      }
      const ts = 'src/components/tender-screen'
      write('src/api/index.js', 'export const db = {}\n')
      write('src/services/s3.js', 'export const uploadFile = () => {}\n')
      write(`${ts}/staff/Foo.jsx`, 'export default () => null\n')
      write('src/contexts/RoleContext.jsx', 'export const useRole = () => ({})\n')
      write('src/utils/clean.js', "import './x.css'\nexport const ok = 1\n")
      write('src/utils/x.css', '.x {}\n')
      write('src/components/viaApi.js', "import { db } from '../api'\nexport default db\n")
      write('src/components/deep.js', "import viaApi from './viaApi'\nexport default viaApi\n")
      const bad = {
        multiline: write(`${ts}/Multi.jsx`, "import {\n  db,\n  other,\n} from '../../api'\nexport default db\n"),
        dynamic: write(`${ts}/Dyn.jsx`, "export const load = () => import('../../services/s3')\n"),
        sideEffect: write(`${ts}/Side.jsx`, "import '../../api'\n"),
        exportFrom: write(`${ts}/Reexp.jsx`, "export { db } from '../../api/index.js'\n"),
        transitive: write(`${ts}/Trans.jsx`, "import deep from '../deep'\nexport default deep\n"),
        supabase: write(`${ts}/Supa.jsx`, "import { createClient } from '@supabase/supabase-js'\n"),
        staff: write(`${ts}/Staff.jsx`, "import Foo from './staff/Foo'\n"),
        role: write(`${ts}/Role.jsx`, "import { useRole } from '../../contexts/RoleContext'\n"),
        require: write(`${ts}/Req.jsx`, "const s = require('../../services/s3')\n"),
      }
      for (const [kind, file] of Object.entries(bad)) assert.ok(violations(file, root).length > 0, `не найден образец: ${kind}`)
      assert.match(violations(bad.transitive, root)[0], /Trans\.jsx → src\/components\/deep\.js → src\/components\/viaApi\.js → \.\.\/api/)
      const good = write(`${ts}/Good.jsx`, [
        "// import { db } from '../../api'   — комментарий",
        "/* import x from '../../services/s3' */",
        "import clean from '../../utils/clean'",
        "import './Good.css'",
        "export default clean",
      ].join('\n'))
      write(`${ts}/Good.css`, '.g {}\n')
      assert.deepEqual(violations(good, root), [])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('Ссылка на сводную КП из окошка (2.3)', () => {
  it('пустое поле стирает ссылку; пробелы по краям срезаются; адрес без схемы получает https://', () => {
    assert.deepEqual(parseSummaryLinkInput(''), { value: null })
    assert.deepEqual(parseSummaryLinkInput('   '), { value: null })
    assert.deepEqual(parseSummaryLinkInput(null), { value: null })
    assert.deepEqual(parseSummaryLinkInput(undefined), { value: null })
    assert.deepEqual(parseSummaryLinkInput('  https://disk.example.com/kp  '), { value: 'https://disk.example.com/kp' })
    assert.deepEqual(parseSummaryLinkInput('HTTP://disk.example.com/kp'), { value: 'HTTP://disk.example.com/kp' })
    assert.deepEqual(parseSummaryLinkInput('disk.example.com/kp?id=1&x=2#a'), { value: 'https://disk.example.com/kp?id=1&x=2#a' })
  })

  it('принимает только http(s) без пробелов и обратных косых: путь, текст, чужие схемы — ошибка', () => {
    for (const bad of ['не ссылка', '\\\\server\\folder\\kp.xlsx', 'C:\\kp\\summary.xlsx', 'javascript:alert(1)', 'ftp://host/kp', 'file:///etc/passwd', 'https://', 'http://', 'https://a b.example.com', 'data:text/html,<b>x</b>', 'mailto:a@b.c',
      // Одно слово без точки и кривая схема (раунд 1 судейства (д)).
      'нет', 'abc', 'https://abc', 'https://нет', 'http:/x.com', 'https:/x.com', 'http:x.com', 'HTTP:/x.com', 'hhtp://x.com']) {
      const r = parseSummaryLinkInput(bad)
      assert.ok(r.error, `должна быть ошибка: ${bad}`)
      assert.match(r.error, /Укажите корректную ссылку/)
      assert.equal(r.value, null)
    }
  })

  it('принятое значение экран потом показывает ссылкой (safeHttpUrl его принимает)', () => {
    for (const ok of ['https://disk.example.com/kp', 'disk.yandex.ru/d/abc123', 'http://10.0.0.5:8080/kp.xlsx', 'https://example.invalid/путь/файл.xlsx',
      // Кириллический домен, порт, %, #, ?, IPv6, localhost, SharePoint с «/:x:/» в пути.
      'https://пример.рф/путь', 'пример.рф/путь?x=1#a', 'example.com:8080/kp', 'https://example.com:8443/a%20b?x=1#h', 'https://[::1]:8080/x',
      'https://[2001:db8::1]/kp', 'localhost', 'localhost:3000/kp', 'http://localhost/kp', 'https://contoso.sharepoint.com/:x:/s/team/EabC-d?e=abc123']) {
      const r = parseSummaryLinkInput(ok)
      assert.equal(r.error, undefined, ok)
      assert.equal(safeHttpUrl(r.value), r.value, ok)
    }
  })
})

describe('Скрепка вместо эмодзи 📎 на экране тендера (З-4)', () => {
  const listFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? listFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]))
  it('в TenderFinalDocBlock, TenderDocumentsTab и src/components/tender-screen/** эмодзи 📎 нет; значок — PaperclipIcon', () => {
    const files = [
      path.join(REPO, 'src/components/TenderFinalDocBlock.jsx'),
      path.join(REPO, 'src/components/TenderDocumentsTab.jsx'),
      ...listFiles(path.join(REPO, 'src/components/tender-screen')).filter((f) => /\.(jsx?|css)$/.test(f)),
    ]
    assert.ok(files.length > 10, 'список файлов экрана собран')
    for (const file of files) assert.equal(fs.readFileSync(file, 'utf8').includes('\u{1F4CE}'), false, `📎 в ${path.relative(REPO, file)}`)
    for (const name of ['TenderFinalDocBlock', 'TenderDocumentsTab']) {
      const src = fs.readFileSync(path.join(REPO, `src/components/${name}.jsx`), 'utf8')
      assert.match(src, /import PaperclipIcon from '\.\/icons\/PaperclipIcon'/, name)
      assert.match(src, /<PaperclipIcon /, name)
    }
    // 🔗 остаются: в TenderFinalDocBlock ссылки итогового документа по-прежнему с этим значком (как в прототипе r2).
    assert.ok(fs.readFileSync(path.join(REPO, 'src/components/TenderFinalDocBlock.jsx'), 'utf8').includes('\u{1F517}'))
  })
})

// Модель хаба «Тендеры» (src/pages/tenders-hub/model/hubModel.js): правила видимости разделов, чипы-счётчики, число и
// подсказки баннера. Без браузера: модуль — чистые функции, его импортирует node --test.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  HUB_SECTIONS,
  bannerInWork,
  bannerLinkTitle,
  inWorkBreakdown,
  isHubEmpty,
  sectionChips,
  visibleSections,
} from '../../src/pages/tenders-hub/model/hubModel.js'
import { allowedTenderDepts } from '../../src/utils/tenderDeptSelection.js'
import { DEPARTMENT_KEYS } from '../../src/utils/tenderMove.js'

const ALL = [...DEPARTMENT_KEYS]
// canView роли: просмотр только перечисленных разделов (и «tenders_dept_*» — её направления).
const viewer = (...sections) => (section) => sections.includes(section)
const titles = (sections) => sections.map((s) => s.title)
const section = (to) => HUB_SECTIONS.find((s) => s.to === to)
// Полный ответ сервиса администратора: все ключи — числа.
const counts = (over = {}) => ({
  constructionInProgress: 5,
  warrantyInProgress: 4,
  jointInProgress: 3,
  otherInProgress: 2,
  kpPending: 6,
  vorNotStarted: 4,
  vorInProgress: 5,
  costPlanNotStarted: 9,
  costPlanInProgress: 8,
  costPlanAwaitingKp: 32,
  materialsNotStarted: 28,
  materialsInProgress: 0,
  ...over,
})

describe('Хаб «Тендеры»: состав и порядок разделов', () => {
  it('четыре раздела в порядке макета, с переходами, значками и тонами плиток', () => {
    assert.deepEqual(HUB_SECTIONS.map((s) => [s.to, s.title, s.icon, s.tone]), [
      ['/vors', 'ВОРы и РД', 'document', 'sky'],
      ['/tenders/materials', 'Тендеры на материалы', 'package', 'violet'],
      ['/cost-plans', 'Планы затрат', 'calculator', 'teal'],
      ['/kp-review', 'Проверка КП', 'shield-check', 'amber'],
    ])
  })

  it('чипы: ключи сервиса, строчные подписи и тона (в работе — accent, не начаты — neutral, ожидают КП и на проверке — warn)', () => {
    const chips = (to) => section(to).chips.map((c) => [c.key, c.label, c.tone])
    assert.deepEqual(chips('/vors'), [['vorInProgress', 'в работе', 'accent'], ['vorNotStarted', 'не начаты', 'neutral']])
    assert.deepEqual(chips('/tenders/materials'), [['materialsInProgress', 'в работе', 'accent'], ['materialsNotStarted', 'не начаты', 'neutral']])
    assert.deepEqual(chips('/cost-plans'), [
      ['costPlanInProgress', 'в работе', 'accent'],
      ['costPlanNotStarted', 'не начаты', 'neutral'],
      ['costPlanAwaitingKp', 'ожидают КП', 'warn'],
    ])
    assert.deepEqual(chips('/kp-review'), [['kpPending', 'на проверке', 'warn']])
  })
})

describe('Хаб «Тендеры»: видимость разделов по правам (правила прежние)', () => {
  it('администратор (все направления и права): все четыре раздела', () => {
    assert.deepEqual(titles(visibleSections(ALL, () => true)), ['ВОРы и РД', 'Тендеры на материалы', 'Планы затрат', 'Проверка КП'])
  })

  it('только ГО: одна «Проверка КП» — ВОРов, материалов и планов затрат нет', () => {
    const can = viewer('tenders_dept_warranty')
    assert.deepEqual(allowedTenderDepts(can), ['warranty'])
    assert.deepEqual(titles(visibleSections(['warranty'], can)), ['Проверка КП'])
  })

  it('ГО + «ВОРы и РД» + «Тендеры на материалы»: эти разделы есть, планов затрат (ОС) нет', () => {
    const can = viewer('tenders_dept_warranty', 'vors', 'tenders_materials')
    assert.deepEqual(titles(visibleSections(['warranty'], can)), ['ВОРы и РД', 'Тендеры на материалы', 'Проверка КП'])
  })

  it('только совместные: «ВОРы и РД» и «Проверка КП»; материалов и планов затрат нет', () => {
    assert.deepEqual(titles(visibleSections(['joint'], viewer('tenders_dept_joint'))), ['ВОРы и РД', 'Проверка КП'])
  })

  it('только прочие: только «Проверка КП»', () => {
    assert.deepEqual(titles(visibleSections(['other'], viewer('tenders_dept_other'))), ['Проверка КП'])
  })

  it('только ОС: все четыре раздела', () => {
    assert.deepEqual(titles(visibleSections(['construction'], viewer('tenders_dept_construction'))),
      ['ВОРы и РД', 'Тендеры на материалы', 'Планы затрат', 'Проверка КП'])
  })

  it('ни одного направления: без особых прав разделов нет и хаб пуст; отдельные права открывают свои разделы', () => {
    const none = viewer('tenders')
    assert.deepEqual(visibleSections([], none), [])
    assert.equal(isHubEmpty([], visibleSections([], none)), true)
    const vorsOnly = visibleSections([], viewer('vors'))
    assert.deepEqual(titles(vorsOnly), ['ВОРы и РД'])
    assert.equal(isHubEmpty([], vorsOnly), false, 'есть раздел — сообщение «не открыто» не показывается')
    assert.equal(isHubEmpty(['warranty'], []), false, 'есть направление — не пусто')
  })
})

describe('Хаб «Тендеры»: чипы раздела', () => {
  it('готово: порядок и тона раздела, значения из counts; ноль остаётся числом (приглушает сам чип)', () => {
    const chips = sectionChips(section('/cost-plans'), counts(), [])
    assert.deepEqual(chips, [
      { key: 'costPlanInProgress', label: 'в работе', tone: 'accent', state: 'ready', value: 8 },
      { key: 'costPlanNotStarted', label: 'не начаты', tone: 'neutral', state: 'ready', value: 9 },
      { key: 'costPlanAwaitingKp', label: 'ожидают КП', tone: 'warn', state: 'ready', value: 32 },
    ])
    const zero = sectionChips(section('/tenders/materials'), counts(), [])
    assert.deepEqual(zero.map((c) => [c.key, c.state, c.value]), [['materialsInProgress', 'ready', 0], ['materialsNotStarted', 'ready', 28]])
  })

  it('counts === null — счётчики грузятся: все чипы раздела в состоянии loading, без чисел', () => {
    const chips = sectionChips(section('/cost-plans'), null, [])
    assert.deepEqual(chips.map((c) => [c.key, c.state, c.value]), [
      ['costPlanInProgress', 'loading', null],
      ['costPlanNotStarted', 'loading', null],
      ['costPlanAwaitingKp', 'loading', null],
    ])
  })

  it('ключ в failed — чип failed без числа, остальные чипы раздела с числами', () => {
    const chips = sectionChips(section('/vors'), counts({ vorNotStarted: 0 }), ['vorNotStarted'])
    assert.deepEqual(chips.map((c) => [c.key, c.state, c.value]), [['vorInProgress', 'ready', 5], ['vorNotStarted', 'failed', null]])
    const only = sectionChips(section('/kp-review'), counts({ kpPending: 0 }), ['kpPending'])
    assert.deepEqual(only.map((c) => [c.state, c.value]), [['failed', null]])
  })

  it('счётчик, не запрошенный по правам (null и не в failed), чипа не даёт; упавший с null — даёт failed', () => {
    const noCounters = counts({ vorInProgress: null, vorNotStarted: null })
    assert.deepEqual(sectionChips(section('/vors'), noCounters, []), [])
    assert.deepEqual(sectionChips(section('/vors'), noCounters, ['vorInProgress']).map((c) => [c.key, c.state]), [['vorInProgress', 'failed']])
    // Роль без ОС: счётчики планов затрат не запрашивались — чипов нет.
    const goOnly = { constructionInProgress: null, warrantyInProgress: 4, jointInProgress: null, otherInProgress: null, kpPending: 1,
      vorNotStarted: null, vorInProgress: null, costPlanNotStarted: null, costPlanInProgress: null, costPlanAwaitingKp: null,
      materialsNotStarted: null, materialsInProgress: null }
    assert.deepEqual(sectionChips(section('/cost-plans'), goOnly, []), [])
    assert.deepEqual(sectionChips(section('/kp-review'), goOnly, []).map((c) => [c.key, c.value]), [['kpPending', 1]])
  })

  it('failed по умолчанию — пустой массив', () => {
    assert.equal(sectionChips(section('/kp-review'), counts()).length, 1)
  })
})

describe('Хаб «Тендеры»: число «в работе» на баннере', () => {
  it('ОС разрешена — тендеры ОС (чужие направления в число не входят)', () => {
    assert.equal(bannerInWork(ALL, counts(), []), 5)
    assert.equal(bannerInWork(['construction', 'warranty'], counts(), []), 5)
  })

  it('без ОС — сумма разрешённых направлений', () => {
    assert.equal(bannerInWork(['warranty'], counts(), []), 4)
    assert.equal(bannerInWork(['warranty', 'joint'], counts(), []), 7)
    assert.equal(bannerInWork(['warranty', 'joint', 'other'], counts(), []), 9)
  })

  it('слагаемое не запрошено (null) считается нулём; ошибка любого слагаемого — null, а не неполная сумма', () => {
    assert.equal(bannerInWork(['joint', 'other'], counts({ otherInProgress: null }), []), 3)
    assert.equal(bannerInWork(['warranty', 'joint'], counts(), ['jointInProgress']), null)
    assert.equal(bannerInWork(['construction'], counts(), ['constructionInProgress']), null)
    // Упавшее направление, которое роли не разрешено, на число не влияет.
    assert.equal(bannerInWork(['warranty'], counts(), ['jointInProgress']), 4)
    assert.equal(bannerInWork(['construction'], counts(), ['warrantyInProgress']), 5)
  })

  it('ноль — настоящий ноль (0), нет направлений или нет счётчиков — null', () => {
    assert.equal(bannerInWork(['construction'], counts({ constructionInProgress: 0 }), []), 0)
    assert.equal(bannerInWork(['warranty', 'joint'], counts({ warrantyInProgress: 0, jointInProgress: 0 }), []), 0)
    assert.equal(bannerInWork([], counts(), []), null)
    assert.equal(bannerInWork(['construction'], null, []), null)
  })
})

describe('Хаб «Тендеры»: подсказки баннера', () => {
  it('ссылка: при нескольких направлениях — «…переключателем в шапке реестра», при одном — короткая', () => {
    assert.equal(bannerLinkTitle(['warranty']), 'Реестр тендеров')
    assert.equal(bannerLinkTitle(['construction']), 'Реестр тендеров')
    assert.equal(bannerLinkTitle(ALL), 'Реестр тендеров. Гарантийный отдел, совместные и прочие — переключателем в шапке реестра')
    assert.match(bannerLinkTitle(['warranty', 'other']), /переключателем в шапке реестра/)
  })

  it('«в работе»: прежний формат со статусом и разбивкой; только разрешённые направления; упавшие — «нет данных»', () => {
    assert.equal(inWorkBreakdown(ALL, counts(), []),
      'В статусе «Идет тендерная процедура». По направлениям: ОС — 5, ГО — 4, Совместные — 3, Прочее — 2')
    const go = inWorkBreakdown(['warranty'], counts(), [])
    assert.equal(go, 'В статусе «Идет тендерная процедура». По направлениям: ГО — 4')
    assert.doesNotMatch(go, /ОС|Совместные|Прочее/, 'чужие направления не называются')
    assert.equal(inWorkBreakdown(ALL, counts(), ['warrantyInProgress', 'otherInProgress']),
      'В статусе «Идет тендерная процедура». По направлениям: ОС — 5, ГО — нет данных, Совместные — 3, Прочее — нет данных')
    assert.equal(inWorkBreakdown(['joint', 'other'], counts({ otherInProgress: null }), []),
      'В статусе «Идет тендерная процедура». По направлениям: Совместные — 3, Прочее — 0')
  })
})

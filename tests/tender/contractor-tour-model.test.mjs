// Подсказки экрана тендера подрядчика (src/pages/contractor-tender/model/contractorTour.js): тексты шагов, когда показывать самим и
// отметка «показано» в браузере. Показ на странице — contractor-tour-ui.test.mjs.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { canAutoShowTour, markTourSeen, offerTourSteps, packageTourSteps, tourKey, tourSeen } from '../../src/pages/contractor-tender/model/contractorTour.js'

const TENDER = { isOpen: true, access: 'invited', participationStatus: 'request_sent', responsible_name: 'Иванов Иван Иванович', responsible_phone: '+7 (900) 000-00-01' }
const byKey = (steps) => Object.fromEntries(steps.map((step) => [step.key, step]))
const keys = (steps) => steps.map((step) => step.key)

describe('Подсказки экрана тендера: шаги и правила', () => {
  it('Т-М1: шаги пакета — тексты по непустым блокам, без телефона инженера «Срок», завершённый и отказ — без обещаний', () => {
    const steps = packageTourSteps(TENDER, { blocks: ['vor', 'rd', 'docs'] })
    assert.deepEqual(keys(steps), ['facts', 'zip', 'blocks', 'offer'])
    const full = byKey(steps)
    assert.equal(full.facts.title, 'Срок и контакт')
    assert.equal(full.facts.text, 'До этой даты принимаем КП. Вопросы по тендеру — ответственному инженеру по телефону.')
    assert.equal(full.blocks.text, 'ВОР — что расценить, рабочая документация — чертежи, документы — техзадание и шаблон договора.')
    assert.equal(full.offer.title, 'Дальше — «Отправка КП»')

    const text = (blocks) => byKey(packageTourSteps(TENDER, { blocks })).blocks.text
    assert.equal(text(['vor', 'docs']), 'ВОР — что расценить, документы — техзадание и шаблон договора.', 'о пустом блоке не рассказываем')
    assert.equal(text(['rd']), 'Рабочая документация — чертежи.')

    for (const person of [{ responsible_phone: '' }, { responsible_name: null }]) {
      const facts = byKey(packageTourSteps({ ...TENDER, ...person }, { blocks: ['vor'] })).facts
      assert.deepEqual([facts.title, facts.text], ['Срок', 'До этой даты принимаем КП.'])
    }

    const closed = byKey(packageTourSteps({ ...TENDER, isOpen: false }, { blocks: ['vor'] }))
    assert.match(closed.facts.text, /^Приём КП завершён\./)
    assert.deepEqual([closed.offer.title, closed.offer.text], ['Рядом — «Отправка КП»', 'Здесь ваша расценка. Сейчас она открыта только для чтения.'])
    const declined = byKey(packageTourSteps({ ...TENDER, participationStatus: 'declined' }, { blocks: ['vor'] }))
    assert.equal(declined.offer.title, 'Рядом — «Отправка КП»')
  })

  it('Т-М2: шаги КП — пять по порядку, на телефоне у первого другой текст, а место то же; в селекторах нет :has()', () => {
    const wide = offerTourSteps()
    const phone = offerTourSteps({ phone: true })
    assert.deepEqual(keys(wide), ['path', 'kinds', 'price', 'file', 'confirm'])
    assert.deepEqual(keys(phone), keys(wide))
    assert.equal(wide[0].text, 'Здесь видно, что уже сделано и что осталось.')
    assert.equal(phone[0].text, 'Здесь текущий шаг. Нажмите — откроется весь порядок отправки.')
    assert.equal(phone[0].target, wide[0].target, 'поворот телефона посреди показа: селектор выбран при открытии')
    // :has() в querySelectorAll старше Chrome 105, Safari 15.4, Firefox 121 — исключение: вместо экрана ошибка страницы.
    for (const step of [...wide, ...phone, ...packageTourSteps(TENDER, { blocks: ['vor'] })]) assert.ok(!step.target.includes(':has('), `${step.key}: ${step.target}`)
  })

  it('Т-М3: сами показываем только участнику идущего тендера и не в просмотре', () => {
    assert.equal(canAutoShowTour(TENDER), true)
    assert.equal(canAutoShowTour(TENDER, { previewing: true }), false, 'просмотр от имени подрядчика')
    assert.equal(canAutoShowTour({ ...TENDER, isOpen: false }), false, 'приём завершён')
    assert.equal(canAutoShowTour({ ...TENDER, participationStatus: 'declined' }), false, 'отказ от участия')
    assert.equal(canAutoShowTour({ ...TENDER, access: null }), false, 'заявки нет')
    assert.equal(canAutoShowTour({ ...TENDER, access: 'rejected' }), false, 'заявка отклонена')
  })

  it('Т-М4: хранилище бросает исключение — считаем показанным, запись не удалась', () => {
    const broken = { getItem: () => { throw new Error('SecurityError') }, setItem: () => { throw new Error('QuotaExceededError') } }
    assert.equal(tourSeen(broken, 'package'), true)
    assert.equal(markTourSeen(broken, 'package'), false)
    // Доступ к самому window.localStorage может не дать ничего.
    assert.equal(tourSeen(undefined, 'offer'), true)

    const saved = new Map()
    const storage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) }
    assert.equal(tourSeen(storage, 'offer'), false)
    assert.equal(markTourSeen(storage, 'offer'), true)
    assert.deepEqual([tourSeen(storage, 'offer'), tourSeen(storage, 'package')], [true, false], 'отметка своя у каждой вкладки')
    assert.deepEqual([...saved.keys()], [tourKey('offer')])
    assert.equal(tourKey('offer'), 'osp:contractor-tour:offer')
  })
})

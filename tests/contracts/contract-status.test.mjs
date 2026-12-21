// Статусы договора и ДС (src/utils/contractStatus.js): одна таблица на реестр и карточку договора. Раньше у карточки была
// своя копия «в согласии» с реестром — здесь проверяем состав, порядок и то, что обе подписи и классы берутся из одной таблицы.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { STATUS_CLASS, STATUS_LABEL, STATUS_OPTIONS, statusOption } from '../../src/utils/contractStatus.js'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8')

describe('статусы договора: состав и порядок', () => {
  it('пять статусов в порядке выпадающего списка реестра', () => {
    assert.deepEqual(STATUS_OPTIONS.map((s) => s.value), ['new_request', 'in_work', 'awaiting_paper_sign', 'paused', 'completed'])
  })

  it('подписи — как в реестре и карточке', () => {
    assert.deepEqual(STATUS_LABEL, {
      new_request: 'Новая заявка',
      in_work: 'В работе',
      awaiting_paper_sign: 'Ожидание подписания в бум. виде',
      paused: 'Приостановка',
      completed: 'Завершено',
    })
  })

  it('CSS-классы пишутся через дефис, а не склейкой значения', () => {
    assert.deepEqual(STATUS_CLASS, {
      new_request: 'status-new-request',
      in_work: 'status-in-work',
      awaiting_paper_sign: 'status-awaiting-paper',
      paused: 'status-paused',
      completed: 'status-completed',
    })
    assert.notEqual(STATUS_CLASS.new_request, `status-${'new_request'}`, 'шаблон status-${value} мимо стилей')
  })

  it('короткая подпись для бейджа в таблице — только у «Ожидания подписания»', () => {
    const withShort = STATUS_OPTIONS.filter((s) => s.short)
    assert.deepEqual(withShort.map((s) => s.value), ['awaiting_paper_sign'])
    assert.equal(withShort[0].short, 'Ожидание подписания')
    assert.ok(withShort[0].label.length > withShort[0].short.length, 'полная подпись остаётся в списке и подсказке')
  })

  it('у каждого статуса есть значение, подпись и класс', () => {
    for (const s of STATUS_OPTIONS) {
      assert.ok(s.value && s.label && s.className, s.value)
      assert.equal(STATUS_LABEL[s.value], s.label)
      assert.equal(STATUS_CLASS[s.value], s.className)
    }
  })
})

describe('statusOption', () => {
  it('известное значение — описание статуса', () => {
    assert.equal(statusOption('in_work').label, 'В работе')
    assert.equal(statusOption('awaiting_paper_sign').short, 'Ожидание подписания')
  })

  it('неизвестное и пустое значение — undefined, «Новой заявкой» не подменяется', () => {
    assert.equal(statusOption('нет такого'), undefined)
    assert.equal(statusOption(''), undefined)
    assert.equal(statusOption(null), undefined)
    assert.equal(statusOption(undefined), undefined)
  })
})

describe('реестр и карточка берут таблицу отсюда', () => {
  it('своих копий статусов в страницах нет', () => {
    for (const file of ['ContractsPage.jsx', 'ContractDetailPage.jsx']) {
      const src = read('src', 'pages', file)
      assert.match(src, /from '\.\.\/utils\/contractStatus'/, file)
      assert.doesNotMatch(src, /const STATUS_OPTIONS\b|const STATUS_LABEL\b|const STATUS_CLASS\b/, `${file}: копия таблицы`)
    }
  })
})

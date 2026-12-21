// Варианты поля «Ответственный» в приложениях к договору (src/utils/appendixResponsible.js): правила перенесены из реестра
// договоров в карточку договора без изменений.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { appendixResponsibleOptions, dedupContacts, normalizeName, optionsWithCurrent } from '../../src/utils/appendixResponsible.js'

describe('Ответственный в приложениях: список сотрудников', () => {
  it('normalizeName: пробелы по краям и внутри сжимаются, пусто — пустая строка', () => {
    assert.equal(normalizeName('  Архипов   Антон  Михайлович '), 'Архипов Антон Михайлович')
    assert.equal(normalizeName(null), '')
    assert.equal(normalizeName(undefined), '')
  })

  it('одно ФИО — одна запись (без учёта регистра и лишних пробелов), первая запись побеждает, порядок — по алфавиту', () => {
    const list = dedupContacts([
      { id: 'b', full_name: 'Крюкова Юлия Денисовна' },
      { id: 'a', full_name: 'Архипов Антон Михайлович' },
      { id: 'c', full_name: '  архипов  антон михайлович ' },
      { id: 'd', full_name: '' },
      { id: 'e', full_name: null },
    ])
    assert.deepEqual(list, [
      { id: 'a', name: 'Архипов Антон Михайлович' },
      { id: 'b', name: 'Крюкова Юлия Денисовна' },
    ])
  })

  it('пусто и неверный ввод — пустой список', () => {
    assert.deepEqual(dedupContacts([]), [])
    assert.deepEqual(dedupContacts(null), [])
  })

  it('варианты выпадающего списка: «Не назначен» первым, значение — ФИО', () => {
    const opts = appendixResponsibleOptions([{ id: 'a', full_name: 'Архипов Антон Михайлович' }])
    assert.deepEqual(opts, [
      { value: '', label: 'Не назначен' },
      { value: 'Архипов Антон Михайлович', label: 'Архипов Антон Михайлович' },
    ])
  })

  it('ФИО вне справочника — отдельным вариантом «(вне реестра)»; пустое и известное — без добавления', () => {
    const base = appendixResponsibleOptions([{ id: 'a', full_name: 'Архипов Антон Михайлович' }])
    assert.equal(optionsWithCurrent(base, '').length, 2)
    assert.equal(optionsWithCurrent(base, 'Архипов Антон Михайлович').length, 2)
    const extra = optionsWithCurrent(base, 'Сидоров С. С.')
    assert.deepEqual(extra.at(-1), { value: 'Сидоров С. С.', label: 'Сидоров С. С. (вне реестра)' })
    assert.equal(extra.length, 3)
  })
})

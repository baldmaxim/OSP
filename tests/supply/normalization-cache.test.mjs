// Длинные строки внешних книг не меняют правила ключей и не требуют
// бессрочного удержания в кэше. Чистая проверка без PostgreSQL.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { normName, normNameUncached } from '../../src/utils/supplyRateHelpers.js'
import { normUnit } from '../../src/utils/supplySimilarity.js'

describe('Ограниченный кэш нормализации ВОР', () => {
  it('uncached и обычный ключ совпадают, длинные ключи не обрезаются', () => {
    for (const value of [null,'', 'Труба медная Ø12,7', 'A500С   12.7', '😀Ёлка', 'е\u0308', 'Наименование '.repeat(3000)]) {
      assert.equal(normName(value),normNameUncached(value))
    }
    const long='А'.repeat(3000)+'12,7'
    assert.equal(normName(long),'a'.repeat(3000)+'12.7')
    for(let i=0;i<1200;i++) {
      const name=long+i
      assert.equal(normName(name),normNameUncached(name))
    }
    assert.equal(normName('Труба медная Ø12,7'),'tpyбameдhaя12.7')
  })
  it('длинная единица не усекается и не портит короткие алиасы при повторных чтениях', () => {
    const long='м'.repeat(700)+'²'
    for(let i=0;i<2200;i++) assert.equal(normUnit(long+i),'м'.repeat(700)+'2'+i)
    assert.equal(normUnit('м²'),'м2')
    assert.equal(normUnit(''),'')
    assert.equal(normUnit(null),'')
    assert.equal(normUnit('КВ М'),'м2')
    assert.equal(normUnit(long),'м'.repeat(700)+'2')
  })
})

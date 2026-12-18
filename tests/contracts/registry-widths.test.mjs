// Ширины столбцов реестра договоров: четыре набора (полный, узкий, компактный, узкий + компактный) в обоих CSS — ContractRegistry.css и
// плотном ContractRegistryPolish.css. В каждом наборе объявленные доли столбцов дают ровно 100 % и совпадают с таблицей в
// docs/UI_GUIDELINES.md. Рендер в браузере этого не проверяет: у таблицы `table-layout: fixed; width: 100%` браузер растягивает любые
// доли до 100 %, а выигрывает только плотный файл. Браузерная проверка долей — tests/tender/contracts-compact.test.mjs.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const FILES = ['src/components/ContractRegistry.css', 'src/components/ContractRegistryPolish.css']

// Объявленные набором столбцы, %. Столбцы, которых в наборе нет (они не рендерятся), не объявлены.
const WANT = {
  '': { num: 3, object: 9, ds: 15, counterparty: 12, work: 18, amount: 10, status: 9, lawyer: 9, accepted: 7, actions: 8 },
  '.is-narrow': { object: 11, ds: 16, counterparty: 13, work: 21, amount: 11, status: 10, lawyer: 9, actions: 9 },
  '.is-compact': { num: 3, object: 11, ds: 20, counterparty: 19, work: 28, amount: 11, actions: 8 },
  '.is-narrow.is-compact': { object: 12, ds: 20, counterparty: 20, work: 28, amount: 11, actions: 9 },
}

// Правила `.contracts-table-compact[.is-narrow][.is-compact] col.cg-<имя> { width: N%; }` — только с таким началом строки: плотные
// переопределения с :not(...) и другими префиксами сюда не попадают (их быть не должно — это проверяет второй тест).
function declared(css) {
  const sets = {}
  for (const m of css.matchAll(/^\.contracts-table-compact((?:\.is-narrow)?(?:\.is-compact)?) col\.cg-([a-z]+) \{ width: ([\d.]+)%; \}/gm)) {
    ;(sets[m[1]] ||= {})[m[2]] = Number(m[3])
  }
  return sets
}

describe('ширины столбцов реестра договоров', () => {
  for (const file of FILES) {
    it(`${file}: четыре набора, доли совпадают с таблицей, сумма каждого — 100 %`, () => {
      const sets = declared(fs.readFileSync(path.join(ROOT, file), 'utf8'))
      assert.deepEqual(Object.keys(sets).sort(), Object.keys(WANT).sort(), 'наборы')
      for (const [key, want] of Object.entries(WANT)) {
        const name = key || 'полный'
        assert.deepEqual(sets[key], want, `${file}: набор «${name}»`)
        const sum = Object.values(sets[key]).reduce((n, v) => n + v, 0)
        assert.ok(Math.abs(sum - 100) < 1e-9, `${file}: набор «${name}» — сумма ${sum} %`)
      }
    })
  }

  it('других правил ширины у <col> реестра нет: ни плотных переопределений, ни столбца «Изменяемый документ» (cg-parent)', () => {
    for (const file of FILES) {
      const css = fs.readFileSync(path.join(ROOT, file), 'utf8')
      const all = css.split('\n').filter((l) => /col\.cg-/.test(l) && /width\s*:/.test(l))
      const known = all.filter((l) => /^\.contracts-table-compact(?:\.is-narrow)?(?:\.is-compact)? col\.cg-[a-z]+ \{ width: [\d.]+%; \}/.test(l))
      assert.deepEqual(all.filter((l) => !known.includes(l)), [], `${file}: правила ширины вне четырёх наборов`)
      assert.ok(!/cg-parent/.test(css), `${file}: cg-parent`)
    }
  })
})

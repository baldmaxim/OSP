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
// Наборы объявляют два файла: базовый и плотный (он выигрывает). Остальные CSS страницы объявлять ширины <col> не должны вовсе.
const FILES = ['src/components/ContractRegistry.css', 'src/components/ContractRegistryPolish.css']
// Все CSS, которые подключает страница реестра (по импортам ContractsPage.jsx): правило ширины в любом из них браузер применит к <col>
// реестра — последним подключается ContractRegistryExpanded.css, за ним рабочий слой workUi.css.
const PAGE_CSS = [...fs.readFileSync(path.join(ROOT, 'src/pages/ContractsPage.jsx'), 'utf8').matchAll(/^import '(\.\.\/[^']+\.css)'/gm)]
  .map((m) => path.posix.join('src/pages', m[1]))

// Объявленные набором столбцы, %. Столбцы, которых в наборе нет (они не рендерятся), не объявлены.
const WANT = {
  '': { num: 3, object: 9, ds: 15, counterparty: 12, work: 18, amount: 10, status: 9, lawyer: 9, accepted: 7, actions: 8 },
  '.is-narrow': { object: 11, ds: 16, counterparty: 13, work: 21, amount: 11, status: 10, lawyer: 9, actions: 9 },
  '.is-compact': { num: 3, object: 11, ds: 20, counterparty: 19, work: 28, amount: 11, actions: 8 },
  '.is-narrow.is-compact': { object: 12, ds: 20, counterparty: 20, work: 28, amount: 11, actions: 9 },
}

// CSS разбирается по блокам правил (`селекторы { тело }`), а не построчно: селектор и `width:` на разных строках, список селекторов в
// несколько строк и правила внутри @media тоже видны. Комментарии вырезаются. Тело — только простые объявления: у вложенных блоков
// (@media, @container) внешний заголовок в разбор не попадает, а внутренние правила — попадают.
function rules(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: m[1].split(',').map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean),
    body: m[2].replace(/\s+/g, ' ').trim(),
  }))
}
// Правило ширины <col> реестра: в каком-то селекторе есть класс столбца `.cg-…` (с `col` или без него: браузер применит и `.cg-work`), в теле —
// `width:` (в том числе min-/max-).
const colWidthRules = (css) => rules(css).filter((r) => r.selectors.some((x) => /\.cg-[a-z]/.test(x)) && /width\s*:/.test(r.body))
// Допустимое правило: ровно один селектор `.contracts-table-compact[.is-narrow][.is-compact] col.cg-<имя>` и тело `width: N%;`.
const KNOWN = /^\.contracts-table-compact((?:\.is-narrow)?(?:\.is-compact)?) col\.cg-([a-z]+)$/
const isKnown = (r) => r.selectors.length === 1 && KNOWN.test(r.selectors[0]) && /^width: [\d.]+%;?$/.test(r.body)

// Объявленные наборы: набор → { столбец: доля }. Только допустимые правила; плотные переопределения с :not(...) и другими префиксами
// сюда не попадают (их быть не должно — это проверяет второй тест).
function declared(css) {
  const sets = {}
  for (const r of colWidthRules(css).filter(isKnown)) {
    const [, set, col] = r.selectors[0].match(KNOWN)
    ;(sets[set] ||= {})[col] = Number(r.body.match(/[\d.]+/)[0])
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

  it('страница подключает ожидаемые CSS: оба файла наборов и ContractRegistryExpanded.css (он — последним из файлов реестра)', () => {
    for (const file of [...FILES, 'src/components/ContractRegistryExpanded.css', 'src/styles/workUi.css']) assert.ok(PAGE_CSS.includes(file), `${file} не найден среди импортов: ${PAGE_CSS.join(', ')}`)
    assert.ok(PAGE_CSS.indexOf('src/components/ContractRegistryExpanded.css') > PAGE_CSS.indexOf('src/components/ContractRegistryPolish.css'))
    for (const f of PAGE_CSS) assert.ok(fs.existsSync(path.join(ROOT, f)), `${f}: файла нет`)
  })

  it('других правил ширины столбцов реестра нет ни в одном CSS страницы: ни плотных переопределений, ни списков селекторов, ни `.cg-…` без `col`, ни столбца «Изменяемый документ» (cg-parent)', () => {
    for (const file of PAGE_CSS) {
      const css = fs.readFileSync(path.join(ROOT, file), 'utf8')
      // Допустимое правило — только в двух файлах наборов; в остальных CSS страницы ширин столбцов нет вовсе.
      const allowed = (r) => FILES.includes(file) && isKnown(r)
      const stray = colWidthRules(css).filter((r) => !allowed(r)).map((r) => `${r.selectors.join(', ')} { ${r.body} }`)
      assert.deepEqual(stray, [], `${file}: правила ширины вне четырёх наборов`)
      assert.ok(!/cg-parent/.test(css), `${file}: cg-parent`)
    }
  })

  it('разбор видит и многострочные правила: неверная ширина в них не проходит ни как набор, ни как «чужое» правило', () => {
    // Мутации реального файла: то же правило, но селектор и ширина — на разных строках, неверное число; список селекторов; @media.
    const css = fs.readFileSync(path.join(ROOT, FILES[1]), 'utf8')
    const wrong = css.replace(/^\.contracts-table-compact\.is-narrow col\.cg-work \{ width: 21%; \}/m, '.contracts-table-compact.is-narrow\n  col.cg-work {\n  width: 22%;\n}')
    assert.notEqual(wrong, css, 'мутация применилась')
    assert.equal(declared(wrong)['.is-narrow'].work, 22, 'многострочное правило разобрано, неверная ширина видна набору')
    assert.notDeepEqual(declared(wrong)['.is-narrow'], WANT['.is-narrow'])

    const list = `${css}\n.contracts-table-compact col.cg-work,\n.contracts-table-compact col.cg-ds {\n  width: 40%;\n}\n`
    assert.equal(colWidthRules(list).filter((r) => !isKnown(r)).length, 1, 'список селекторов на нескольких строках — «чужое» правило')

    const media = `${css}\n@media (max-width: 900px) {\n  .contracts-table-compact col.cg-work\n  { width: 5%; }\n}\n`
    assert.equal(colWidthRules(media).filter((r) => !isKnown(r)).length, 0, 'правило в @media с допустимым селектором — тоже правило набора')
    assert.equal(declared(media)[''].work, 5, '…и оно перекрывает объявленную долю — набор краснеет')

    const minWidth = `${css}\n.contracts-table-compact.is-compact col.cg-work {\n  min-width: 10%;\n}\n`
    assert.equal(colWidthRules(minWidth).filter((r) => !isKnown(r)).length, 1, 'min-width у <col> — тоже «чужое» правило')

    // Браузер применит и класс столбца без `col`: плотное переопределение с префиксом страницы, правило в файле, где наборов нет.
    const noCol = `${css}\n.contracts-page-v2 .contracts-table-compact .cg-work { width: 40%; }\n`
    assert.equal(colWidthRules(noCol).filter((r) => !isKnown(r)).length, 1, '`.cg-work` без `col` — «чужое» правило')
    const inExpanded = fs.readFileSync(path.join(ROOT, 'src/components/ContractRegistryExpanded.css'), 'utf8')
      + '\n.contracts-table-compact col.cg-work { width: 20%; }\n.contracts-table .cg-ds { width: 25%; }\n'
    // В файле без наборов нет допустимых правил: оба — «чужие» (допустимость решает не форма правила, а файл).
    assert.equal(colWidthRules(inExpanded).length, 2, 'правила ширины в ContractRegistryExpanded.css видны разбору')
  })
})

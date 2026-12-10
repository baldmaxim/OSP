// Вкладка «ГПР» карточки объекта, этап 3а: чистая модель графика (src/components/gpr/gprModel.js) и разбор источников
// (gprImport.js) — без браузера и базы, на ВЫМЫШЛЕННЫХ образцах той же формы, что у приложения к ДГП (настоящие данные пилота
// в репозиторий не кладём; их проверяет локальный тест .local/gpr-source/gpr-pilot-local.test.mjs).
// Что проверяется: вид строки и «Требует уточнения», сравнение этапа со строкой ДГП («Окончание позже на 7 дней», склонение),
// дерево, поиск и фильтры, шкала; разбор MD (родители по частям кода, листы по разрывам строк, контрольные сроки), HTML и JSON
// прототипа, Excel по шаблону (паспорт, чужой объект, круговая выгрузка); сопоставление строк новой редакции matchRevision и
// сборка p_map.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as XLSX from 'xlsx'
import * as M from '../../src/components/gpr/gprModel.js'
import * as I from '../../src/components/gpr/gprImport.js'

// ———— Вымышленный образец приложения ————
// [№ п/п, вид работ, код, наименование, начало, окончание, жирное, номер родителя (индекс в списке) или null, лист по разрывам]
// Родитель указан вручную — им проверяется правило «по частям кода», а не наоборот.
const SPEC = [
  ['1.1', '', '', 'Передача строительной площадки', '08.07.2026', '', true, null, 0],
  ['1', '', '01', 'Подготовительный период', '08.07.2026', '29.03.2027', true, null, 0],
  ['2', '01.01', '01.01', 'Организация строительной площадки', '08.07.2026', '28.05.2027', false, 1, 0],
  ['3', '', '05', 'Фасадные работы', '01.02.2027', '30.09.2027', true, null, 0],
  ['4', '', '05-1', 'Монтаж каркаса', '01.02.2027', '15.03.2027', false, 3, 0],
  ['5', '', '05-10', 'Монтаж утеплителя', '16.03.2027', '30.04.2027', false, 3, 0],
  ['6', '', '05-10.1', 'Монтаж утеплителя первого слоя', '16.03.2027', '31.03.2027', false, 5, 0],
  // разрыв листа
  ['7', '', '06.02-14', 'Монтаж облицовки на 9-м этаже', '28.09.2027', '09.09.2027', false, null, 1],
  ['8', '', '06.02-15', 'Монтаж облицовки на 10-м этаже', '01.09.2027', '15.09.2027', false, null, 1],
  ['9', '', '09', 'Отделочные работы', '01.03.2027', '30.11.2027', true, null, 1],
  ['', '', '09.04.', 'Отделка квартир', '', '', false, 9, 1],
  ['10', '', '09.04-00', 'Подготовка основания', '01.03.2027', '30.03.2027', false, 10, 1],
  ['11', '', '09.04.03', 'Окраска стен', '01.04.2027', '30.04.2027', false, 10, 1],
  // разрыв листа
  ['12', '', '09.01.01', 'Отделка помещений 1-го этажа', '01.06.2027', '30.06.2027', false, 9, 2],
  ['13', '', '09.01.01', 'Отделка общественных пространств', '01.06.2027', '15.07.2027', false, 9, 2],
  ['14', '', '06.02-44', 'Монтаж окон на 3-м этаже', '01.07.2027', '10.07.2027', false, null, 2],
  ['15', '', '06.02-44', 'Монтаж дверей на 3-м этаже', '11.07.2027', '20.07.2027', false, null, 2],
  ['16', '', '06.03.01.01-1', 'Монтаж витражей 1 этажа', '03.02.2028', '01.12.2027', false, null, 2],
  ['17', '', '06.03.01.02', 'Монтаж витражей 2 этажа', '03.02.2028', '01.12.2027', false, null, 2],
  ['18', '17', '17', 'Комплексный акт приёмки объекта', '30.09.2028', '', false, null, 2],
]
const CLARIFY_IDX = [7, 10, 17, 18] // 3 «конфликта» и строка без дат
const TABLE_FIRST_LINE = 60
const PAGE_GAP = 7

const isoOf = (ru) => (ru ? M.parseRuDate(ru) : null)

// Номера строк MD: подряд, а на разрыве листа — отступ PAGE_GAP строк (метка страницы + повторная шапка таблицы).
function specLines(spec = SPEC) {
  const lines = []
  let n = TABLE_FIRST_LINE
  spec.forEach((s, i) => {
    if (i > 0 && s[8] !== spec[i - 1][8]) n += PAGE_GAP
    lines.push(n)
    n += 1
  })
  return lines
}

const mdRow = (s, i) => {
  const name = s[6] ? `**${s[3]}**` : s[3]
  const dates = s[6] && s[5] ? [`**${s[4]}**`, `**${s[5]}**`] : s[6] ? [`**${s[4]}**`, s[5]] : [s[4], s[5]]
  // у чётных строк седьмой (пустой) столбец есть, у нечётных — нет: разбор берёт последние три ячейки
  const mid = i % 2 === 0 ? ' |  ' : ''
  return `| ${s[0]} | ${s[1]} | ${s[2]}${mid} | ${name} | ${dates[0]} | ${dates[1]} |`
}

const HEAD_ROW = '| № п/п | вид работ | код |  | наименование | начало | окончание |'

// Весь MD документа: шапка договора, контрольные сроки, пункты 3.x, заголовок графика, таблица с разрывами листов, примечание.
function buildMd({ spec = SPEC, pageMarks = true, header = true, head = HEAD_ROW } = {}) {
  const lines = new Array(TABLE_FIRST_LINE - 1).fill('')
  if (header) {
    lines[1] = '| приложение | **7** | График строительных работ |'
    lines[4] = '#### ДОГОВОР ПОДРЯДА № ТГ-100200'
    lines[8] = '12 марта 2026 г.'
    lines[10] = '| 3.1.1. | Дата начала Проектных работ | 12.03.2026 |'
    lines[11] = 'Какая-то другая строка договора, её брать не нужно'
    lines[14] = '| 3.2.1. | Дата начала Строительных работ | 12.03.2026 |'
    lines[15] = '| 3.2.2. | Получение заключения о соответствии | 28.05.2028 |'
    lines[16] = '| 3.2.3. | Ввод объекта в эксплуатацию | 30.06.2028 |'
    lines[17] = '| 3.2.4. | **Окончание Строительных работ** | 30.09.2028 |'
    lines[19] = '3.3. Промежуточные сроки выполнения Работ указаны в Графике строительных работ.'
    lines[22] = '3.8. В случае наличия оснований Работы могут быть пересмотрены дополнительным соглашением.'
    lines[25] = 'Стороны: ООО «Тест», в лице директора И. И. Иванова'
    lines[47] = '##### График строительных работ'
    lines[49] = head
    lines[50] = '| --- | --- | --- | --- | --- | --- | --- |'
    lines[51] = '| 1 | 2 | 3 | 4 | 5 | 6 | 7 |'
  } else {
    lines[47] = '##### График строительных работ'
  }
  const at = specLines(spec)
  let last = 0
  spec.forEach((s, i) => {
    while (lines.length < at[i] - 1) lines.push('')
    if (pageMarks && i > 0 && at[i] - at[i - 1] > 1) {
      lines[at[i - 1]] = `Страница ${s[8] + 20}`
      lines[at[i] - 3] = head
      lines[at[i] - 2] = '| --- | --- | --- | --- | --- | --- | --- |'
    }
    lines[at[i] - 1] = mdRow(s, i)
    last = at[i]
  })
  while (lines.length < last + 1) lines.push('')
  lines.push('Заказчик обязуется в срок до 30.09.2026 г. обеспечить выполнение работ по разработке котлована.')
  lines.push('')
  lines.push('##### Следующий раздел')
  lines.push('| 20 | 21 | 22 | Чужая таблица | 01.01.2030 | 02.01.2030 |')
  return lines.join('\n')
}

// Прототип: baseline-data той же формы, что в HTML пилота. kind в строках намеренно неверный — разбор его не берёт.
function buildBaseline({ spec = SPEC } = {}) {
  const at = specLines(spec)
  return {
    projectId: 'test-1',
    project: 'Тестовый квартал Ромашка',
    contractNo: 'ТГ-100200',
    revision: 'Первоначальное подписание от 12.03.2026',
    version: 'x',
    sourceFile: 'тест.md',
    sourceLines: {
      5: '#### ДОГОВОР ПОДРЯДА № ТГ-100200',
      9: '12 марта 2026 г.',
      11: '| 3.1.1. | Дата начала Проектных работ | 12.03.2026 |',
      15: '| 3.2.1. | Дата начала Строительных работ | 12.03.2026 |',
      16: '| 3.2.2. | Получение заключения о соответствии | 28.05.2028 |',
      26: 'Стороны: ООО «Тест», в лице директора И. И. Иванова',
      48: '##### График строительных работ',
      [at[at.length - 1] + 2]: 'Заказчик обязуется в срок до 30.09.2026 г. обеспечить выполнение работ.',
    },
    works: spec.map((s, i) => ({
      id: `a3-${at[i]}`,
      no: s[0],
      code: s[2],
      workType: s[1],
      name: s[3],
      start: isoOf(s[4]),
      end: isoOf(s[5]),
      kind: 'period',
      page: 21 + s[8],
      line: at[i],
      parentId: s[7] == null ? null : `a3-${at[s[7]]}`,
      mdSource: mdRow(s, i),
      ...(i === 3 ? { originalClarification: true } : {}),
    })),
  }
}

const b64 = (text) => Buffer.from(text, 'latin1').toString('base64')
const PAGES = { 21: b64('%PDF-1.4 sheet 21'), 22: b64('%PDF-1.4 sheet 22'), 23: b64('%PDF-1.4 sheet 23') }

function buildHtml(baseline = buildBaseline(), pages = PAGES) {
  return `<!DOCTYPE html><html><head><title>t</title></head><body>
<script type="application/json" id="baseline-data">
${JSON.stringify(baseline)}
</script>
<script type="application/json" id="original-pages">
${JSON.stringify(pages)}
</script>
<script>var x = "id=\\"baseline-data\\""</script></body></html>`
}

// Строки действующей редакции, как их отдаёт база.
const dbRowsOf = (rows) => rows.map((r) => ({ ...r, row_key: r.source_id, parent_key: r.parent_source_id }))

const book = (sheets) => {
  const wb = XLSX.utils.book_new()
  for (const [name, aoa] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name)
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
}
const serial = (iso) => M.isoToDay(iso) + 25569

// ———— Вид строки, сравнение, дерево ————

describe('Вид строки и «Требует уточнения»', () => {
  it('conflict / undated / milestone / period по датам', () => {
    assert.equal(M.rowKind({ start: '2027-01-02', end: '2027-01-01' }), 'conflict')
    assert.equal(M.rowKind({ start: null, end: null }), 'undated')
    assert.equal(M.rowKind({}), 'undated')
    assert.equal(M.rowKind({ start: '2027-01-02', end: null }), 'milestone')
    assert.equal(M.rowKind({ start: null, end: '2027-01-02' }), 'milestone')
    assert.equal(M.rowKind({ start: '2027-01-02', end: '2027-01-02' }), 'period')
    assert.equal(M.rowKind({ start_date: '2027-01-01', end_date: '2027-01-31' }), 'period')
    assert.equal(M.needsClarification({ start: '2027-01-02', end: '2027-01-01' }), true)
    assert.equal(M.needsClarification({ start: null, end: null }), true)
    assert.equal(M.needsClarification({ start: '2027-01-02', end: null }), false)
  })

  it('в образце ровно 4 строки «Требует уточнения»: три «конфликта» и строка без дат', () => {
    const parsed = I.parsePrototypeJson(buildBaseline())
    assert.equal(parsed.ok, true, JSON.stringify(parsed.errors))
    const clarify = parsed.rows.map((r, i) => (M.needsClarification(r) ? i : -1)).filter((i) => i >= 0)
    assert.deepEqual(clarify, CLARIFY_IDX)
    const s = I.summarizeParsed(parsed)
    assert.deepEqual([s.total, s.milestones, s.conflicts, s.undated, s.clarify], [20, 2, 3, 1, 4])
    assert.equal(M.analyzeRows(parsed.rows, []).counts.clarify, 4)
  })

  it('исходные даты не исправляются: у «конфликта» остаётся окончание раньше начала', () => {
    const row = I.parsePrototypeJson(buildBaseline()).rows[7]
    assert.deepEqual([row.start, row.end], ['2027-09-28', '2027-09-09'])
  })

  it('одинаковые коды у разных работ остаются разными строками', () => {
    const rows = I.parsePrototypeJson(buildBaseline()).rows
    const dup = rows.filter((r) => r.code === '06.02-44')
    assert.equal(dup.length, 2)
    assert.notEqual(dup[0].source_id, dup[1].source_id)
    assert.equal(M.analyzeRows(rows, []).counts.rows, 20)
  })
})

describe('Сравнение срока этапа со строкой ДГП', () => {
  const row = { row_key: 'k', start: '2027-01-04', end: '2027-04-15' }

  it('окончание позже на 7 дней', () => {
    const cmp = M.compareStage(row, { start: '2027-01-10', end: '2027-04-22' })
    assert.equal(cmp.status, 'deviation')
    assert.equal(cmp.deviates, true)
    assert.deepEqual(cmp.messages, ['Окончание позже на 7 дней'])
    assert.equal(cmp.endLaterDays, 7)
    assert.equal(cmp.startEarlierDays, 0)
  })

  it('ранний старт и оба отклонения; работа внутри срока и поздний старт отклонением не считаются', () => {
    assert.deepEqual(M.compareStage(row, { start: '2026-12-20', end: '2027-04-01' }).messages, ['Начало раньше на 15 дней'])
    assert.deepEqual(M.compareStage(row, { start: '2026-12-31', end: '2027-04-16' }).messages, ['Начало раньше на 4 дня', 'Окончание позже на 1 день'])
    for (const stage of [{ start: '2027-01-04', end: '2027-04-15' }, { start: '2027-02-01', end: '2027-03-01' }, { start: '2027-03-01', end: '2027-04-10' }]) {
      const cmp = M.compareStage(row, stage)
      assert.equal(cmp.status, 'ok')
      assert.deepEqual(cmp.messages, [])
      assert.equal(cmp.deviates, false)
    }
  })

  it('склонение «день / дня / дней»', () => {
    const cases = { 1: 'день', 2: 'дня', 3: 'дня', 4: 'дня', 5: 'дней', 7: 'дней', 11: 'дней', 12: 'дней', 13: 'дней', 14: 'дней', 20: 'дней', 21: 'день', 22: 'дня', 25: 'дней', 31: 'день', 101: 'день', 111: 'дней', 112: 'дней', 114: 'дней', 121: 'день', 122: 'дня' }
    for (const [n, word] of Object.entries(cases)) {
      assert.equal(M.pluralDays(Number(n)), word, String(n))
      assert.equal(M.daysPhrase(Number(n)), `${n} ${word}`)
      const cmp = M.compareStage({ start: '2027-01-01', end: '2027-01-31' }, { start: '2027-01-01', end: M.addDays('2027-01-31', Number(n)) })
      assert.deepEqual(cmp.messages, [`Окончание позже на ${n} ${word}`])
    }
  })

  it('календарные дни через границу месяца, високосный февраль и год', () => {
    assert.equal(M.daysBetween('2028-02-28', '2028-03-01'), 2)
    assert.equal(M.daysBetween('2027-02-28', '2027-03-01'), 1)
    assert.equal(M.daysBetween('2026-12-31', '2027-01-01'), 1)
    assert.equal(M.addDays('2028-02-28', 1), '2028-02-29')
    assert.equal(M.parseRuDate('31.04.2027'), null)
    assert.equal(M.parseRuDate('29.02.2028'), '2028-02-29')
    assert.equal(M.parseRuDate('**08.07.2026**'), '2026-07-08')
    assert.equal(M.parseRuDate('8.7.2026 г.'), '2026-07-08')
    assert.equal(M.formatDateRu('2027-04-15'), '15.04.2027')
  })

  it('вехи, «Требует уточнения» и неполные сроки отклонений не дают', () => {
    const stage = { start: '2027-01-01', end: '2027-12-31' }
    for (const r of [{ start: '2027-01-04', end: null }, { start: '2027-09-28', end: '2027-09-09' }, { start: null, end: null }]) {
      const cmp = M.compareStage(r, stage)
      assert.equal(cmp.status, 'uncertain')
      assert.equal(cmp.deviates, false)
      assert.deepEqual(cmp.messages, [])
      assert.equal(cmp.note, 'Срок ДГП требует уточнения')
    }
    for (const bad of [{ start: '2027-01-01', end: null }, { start: null, end: null }, { start: '2027-05-01', end: '2027-04-01' }]) {
      const cmp = M.compareStage(row, bad)
      assert.equal(cmp.status, 'incomplete')
      assert.deepEqual(cmp.messages, [])
      assert.equal(cmp.deviates, false)
    }
  })

  it('строки нет в действующей редакции — «Строка ДГП отсутствует в действующей редакции»', () => {
    const cmp = M.compareStage(null, { start: '2027-01-01', end: '2027-02-01' })
    assert.equal(cmp.status, 'missing_row')
    assert.equal(cmp.note, 'Строка ДГП отсутствует в действующей редакции')
    assert.deepEqual(cmp.messages, [])
  })

  it('срок выходит за даты укрупнённой строки — для любой строки, чьи даты шире родителя', () => {
    const rows = I.parsePrototypeJson(buildBaseline()).rows
    const a = M.analyzeRows(rows, [])
    const flagged = [...a.byKey.values()].filter((i) => i.parentOverflow).map((i) => i.row.pos_no)
    assert.ok(flagged.includes('2'), 'работа 01.01 заканчивается позже подготовительного периода')
    assert.equal(a.byKey.get(rows[2].source_id).parentOverflow.message, 'Срок выходит за даты укрупнённой строки')
    assert.equal(a.byKey.get(rows[2].source_id).parentOverflow.endAfterDays, 60)
    assert.ok(!flagged.includes('4'))
    assert.equal(M.parentOverflow({ start: '2027-01-01', end: '2027-01-10' }, { start: '2026-12-01', end: '2027-02-01' }), null)
    assert.deepEqual(M.parentOverflow({ start: '2026-11-25', end: '2027-01-10' }, { start: '2026-12-01', end: '2027-02-01' }).startBeforeDays, 6)
    // родитель-веха и «конфликт» расчёта не дают
    assert.equal(M.parentOverflow({ start: '2027-01-01', end: '2027-01-10' }, { start: '2027-01-05', end: null }), null)
    assert.equal(M.parentOverflow({ start: '2027-05-01', end: '2027-01-10' }, { start: '2026-12-01', end: '2027-02-01' }), null)
  })
})

describe('Дерево, поиск, фильтры, «раскрыть/свернуть все»', () => {
  const rows = I.parsePrototypeJson(buildBaseline()).rows
  const idOf = (i) => rows[i].source_id
  const contracts = [
    {
      id: 'c1', number: 'ДП-77/2026', counterparty: 'ООО «Ёлка-Строй»',
      stages: [
        { id: 's1', name: 'Каркас', start: '2027-02-05', end: '2027-03-25', row_key: idOf(4), sort_no: 1 }, // 05-1 до 15.03.2027: окончание позже на 10 дней
        { id: 's2', name: 'Остекление', start: '2027-09-01', end: '2027-09-10', row_key: idOf(7), sort_no: 2 }, // конфликт: расчёта нет
        { id: 's3', name: 'Потерянный этап', start: '2027-01-01', end: '2027-01-31', row_key: 'r9-99', sort_no: 3 },
      ],
    },
    { id: 'c2', number: 'ДП-80/2026', counterparty: 'ООО «Берёза»', stages: [{ id: 's4', name: 'Окраска', start: '2027-04-01', end: '2027-04-30', row_key: idOf(12) }] },
  ]
  const analysis = M.analyzeRows(rows, contracts)

  it('дерево: корни, глубина, порядок, раскрыть/свернуть все', () => {
    const tree = analysis.tree
    assert.deepEqual(tree.roots.map((n) => n.row.pos_no), ['1.1', '1', '3', '7', '8', '9', '14', '15', '16', '17', '18'])
    assert.equal(tree.nodes.get(idOf(6)).depth, 2)
    assert.deepEqual(M.ancestorKeys(tree, idOf(6)), [idOf(5), idOf(3)])
    const collapsed = M.flattenTree(tree, { expanded: M.collapseAllKeys() })
    assert.deepEqual(collapsed.map((x) => x.row.pos_no), ['1.1', '1', '3', '7', '8', '9', '14', '15', '16', '17', '18'])
    assert.equal(collapsed.find((x) => x.row.pos_no === '3').hasChildren, true)
    assert.equal(collapsed.find((x) => x.row.pos_no === '3').expanded, false)
    const all = M.flattenTree(tree, { expanded: M.expandAllKeys(tree) })
    assert.equal(all.length, 20)
    assert.deepEqual(all.slice(3, 8).map((x) => x.row.pos_no), ['3', '4', '5', '6', '7'])
    assert.equal(M.flattenTree(tree, { expanded: null }).length, 20)
    const one = M.flattenTree(tree, { expanded: new Set([idOf(3)]) })
    assert.deepEqual(one.filter((x) => x.depth > 0).map((x) => x.row.pos_no), ['4', '5']) // «6» под свёрнутой «5» не виден
    assert.equal(M.expandedToDepth(tree, 1).has(idOf(3)), true)
    assert.equal(M.expandedToDepth(tree, 1).has(idOf(5)), false)
  })

  it('дерево устойчиво к сироте и циклу родителей', () => {
    const t = M.buildTree([
      { row_key: 'a', parent_key: 'zzz', sort_no: 1 }, { row_key: 'b', parent_key: 'c', sort_no: 2 }, { row_key: 'c', parent_key: 'b', sort_no: 3 }, { row_key: 'd', parent_key: 'd', sort_no: 4 },
    ])
    assert.equal(t.order.length, 4)
    assert.ok(t.roots.length >= 3)
  })

  it('сравнение по этапам: 10 дней позже у 05-1, «требует уточнения» у «конфликта», потерянный этап', () => {
    assert.deepEqual(analysis.byKey.get(idOf(4)).items[0].cmp.messages, ['Окончание позже на 10 дней'])
    assert.equal(analysis.byKey.get(idOf(7)).items[0].cmp.note, 'Срок ДГП требует уточнения')
    assert.equal(analysis.orphanStages.length, 1)
    assert.equal(analysis.orphanStages[0].cmp.note, 'Строка ДГП отсутствует в действующей редакции')
    assert.equal(analysis.counts.deviatingStages, 1)
    assert.equal(analysis.counts.withContracts, 3)
  })

  it('поиск по коду, наименованию, договору и подрядчику; ё = е; регистр не важен', () => {
    const find = (query, filter = 'all') => [...M.applyFilter(analysis, { query, filter }).matches]
    assert.deepEqual(find('05-10.1'), [idOf(6)])
    assert.deepEqual(find('ФАСАДНЫЕ'), [idOf(3)])
    assert.deepEqual(find('приемки'), [idOf(19)])
    assert.deepEqual(find('приёмки'), [idOf(19)])
    assert.deepEqual(find('дп-77'), [idOf(4), idOf(7)])
    assert.deepEqual(find('ёлка-строй'), [idOf(4), idOf(7)])
    assert.deepEqual(find('ЕЛКА-СТРОЙ'), [idOf(4), idOf(7)])
    assert.deepEqual(find('берёза'), [idOf(12)])
    assert.deepEqual(find('монтаж окон'), [idOf(15)])
    assert.deepEqual(find('окон монтаж'), [idOf(15)])
    assert.deepEqual(find('нет такого'), [])
    assert.equal(M.applyFilter(analysis, {}).active, false)
    assert.equal(M.applyFilter(analysis, {}).visible, null)
  })

  it('найденная строка сохраняет предков в дереве', () => {
    const f = M.applyFilter(analysis, { query: '05-10.1' })
    assert.deepEqual([...f.visible].sort(), [idOf(3), idOf(5), idOf(6)].sort())
    assert.deepEqual([...f.expand].sort(), [idOf(3), idOf(5)].sort())
    const flat = M.flattenTree(analysis.tree, { expanded: f.expand, visible: f.visible })
    assert.deepEqual(flat.map((x) => x.row.pos_no), ['3', '5', '6'])
    assert.deepEqual(flat.map((x) => x.depth), [0, 1, 2])
  })

  it('фильтры: с договорами, с выходом за сроки, требует уточнения; сочетание с поиском', () => {
    const keys = (filter, query = '') => [...M.applyFilter(analysis, { filter, query }).matches].sort()
    assert.deepEqual(keys('contracts'), [idOf(4), idOf(7), idOf(12)].sort())
    assert.deepEqual(keys('deviations'), [idOf(4)])
    assert.deepEqual(keys('clarify'), CLARIFY_IDX.map(idOf).sort())
    assert.deepEqual(keys('contracts', 'берёза'), [idOf(12)])
    assert.deepEqual(keys('deviations', 'берёза'), [])
    assert.deepEqual(M.GPR_FILTERS.map((f) => f.label), ['Все работы', 'С договорами подряда', 'С выходом за сроки', 'Требует уточнения'])
  })

  it('этап без строки ДГП виден в фильтре «Требует уточнения» и находится поиском по договору', () => {
    assert.equal(M.applyFilter(analysis, { filter: 'clarify' }).orphanStages.length, 1)
    assert.equal(M.applyFilter(analysis, { filter: 'deviations' }).orphanStages.length, 0)
    assert.equal(M.applyFilter(analysis, { query: 'дп-77' }).orphanStages.length, 1)
    assert.equal(M.applyFilter(analysis, { query: 'берёза' }).orphanStages.length, 0)
  })
})

describe('Шкала', () => {
  const rows = [{ start: '2026-07-08', end: '2027-02-10' }, { start: '2027-01-04', end: null }]
  const contracts = [{ stages: [{ start: '2027-02-01', end: '2027-05-20' }] }]

  it('кварталы и месяцы покрывают диапазон дат строк и этапов без разрывов; доли в сумме дают 1', () => {
    const s = M.buildScale(rows, contracts)
    assert.equal(s.start, '2026-07-01')
    assert.equal(s.end, '2027-06-30')
    assert.deepEqual(s.quarters.map((q) => q.label), ['3 кв. 2026', '4 кв. 2026', '1 кв. 2027', '2 кв. 2027'])
    assert.equal(s.months.length, 12)
    assert.deepEqual(s.months.slice(0, 3).map((m) => m.label), ['июл', 'авг', 'сен'])
    for (const list of [s.quarters, s.months]) {
      assert.ok(Math.abs(list.reduce((sum, x) => sum + x.width, 0) - 1) < 1e-9)
      list.forEach((x, i) => { if (i) assert.ok(Math.abs(x.left - (list[i - 1].left + list[i - 1].width)) < 1e-9) })
    }
    assert.equal(s.quarters[0].left, 0)
    assert.equal(M.buildScale([{ start: null, end: null }], []), null)
  })

  it('положение полосы по датам: окончание входит в полосу, веха — точка, вне шкалы — обрезается', () => {
    const s = M.buildScale([{ start: '2027-01-01', end: '2027-03-31' }], [])
    assert.equal(s.totalDays, 90)
    const full = M.barRect(s, '2027-01-01', '2027-03-31')
    assert.deepEqual([full.left, full.width, full.point], [0, 1, false])
    const day = M.barRect(s, '2027-01-10', '2027-01-10')
    assert.ok(Math.abs(day.left - 9 / 90) < 1e-12)
    assert.ok(Math.abs(day.width - 1 / 90) < 1e-12)
    const ms = M.barRect(s, '2027-02-01', null)
    assert.equal(ms.point, true)
    assert.ok(Math.abs(ms.left - 31 / 90) < 1e-12)
    const cut = M.barRect(s, '2026-12-01', '2027-01-10')
    assert.equal(cut.left, 0)
    assert.ok(Math.abs(cut.width - 10 / 90) < 1e-12)
    assert.equal(M.barRect(s, '2027-05-01', '2027-05-10'), null)
    assert.equal(M.barRect(s, '2027-03-10', '2027-03-01'), null)
    assert.equal(M.barRect(s, null, null), null)
    assert.equal(M.barRect(null, '2027-01-01', '2027-01-02'), null)
  })

  it('полосы выхода за сроки: часть этапа до начала строки и после её окончания', () => {
    const s = M.buildScale([{ start: '2027-01-01', end: '2027-06-30' }], [])
    const row = { start: '2027-02-01', end: '2027-04-15' }
    const bars = M.deviationBars(s, row, { start: '2027-01-20', end: '2027-04-22' })
    assert.ok(Math.abs(bars.early.width - 12 / s.totalDays) < 1e-12) // 20.01..31.01
    assert.ok(Math.abs(bars.late.width - 7 / s.totalDays) < 1e-12) // 16.04..22.04
    assert.deepEqual(M.deviationBars(s, row, { start: '2027-02-10', end: '2027-03-01' }), { early: null, late: null })
  })
})

// ———— Разбор источников ————

describe('Разбор MD документа карточки', () => {
  const md = I.parseGprMarkdown(buildMd(), { firstSheet: 21 })
  const at = specLines()

  it('таблица после заголовка «График строительных работ»: все строки, чужая таблица и шапки не попадают', () => {
    assert.deepEqual(md.errors, [])
    assert.equal(md.ok, true)
    assert.equal(md.rows.length, SPEC.length)
    assert.deepEqual(md.rows.map((r) => r.name), SPEC.map((s) => s[3]))
    assert.ok(md.rows.every((r) => !r.name.includes('*')))
  })

  it('форма строки — ровно поля контракта; source_id = a3-<строка MD>; md_line и md_text', () => {
    md.rows.forEach((r, i) => {
      assert.deepEqual(Object.keys(r).sort(), ['code', 'end', 'md_line', 'md_text', 'name', 'name_clarified', 'parent_source_id', 'pos_no', 'sheet', 'sort_no', 'source_id', 'start', 'work_type'])
      assert.equal(r.source_id, `a3-${at[i]}`)
      assert.equal(r.md_line, at[i])
      assert.equal(r.sort_no, i + 1)
      assert.equal(r.md_text, mdRow(SPEC[i], i))
      assert.equal(r.name_clarified, false)
      assert.equal(r.pos_no, SPEC[i][0])
      assert.equal(r.code, SPEC[i][2])
      assert.equal(r.work_type, SPEC[i][1])
      assert.equal(r.start, isoOf(SPEC[i][4]))
      assert.equal(r.end, isoOf(SPEC[i][5]))
    })
  })

  it('родитель — ближайшая строка выше, чей код начало кода по частям: 05-10 → 05, а не 05-1', () => {
    md.rows.forEach((r, i) => {
      const want = SPEC[i][7] == null ? null : `a3-${at[SPEC[i][7]]}`
      assert.equal(r.parent_source_id, want, `${SPEC[i][2] || SPEC[i][0]} «${SPEC[i][3]}»`)
    })
    assert.equal(md.rows[5].parent_source_id, md.rows[3].source_id)
    assert.notEqual(md.rows[5].parent_source_id, md.rows[4].source_id)
    // 09.04-00 и 09.04.03 — дети «09.04.» (код с точкой в конце), «09.04.» — ребёнок «09»; одинаковые коды друг другу не родители
    assert.equal(md.rows[11].parent_source_id, md.rows[10].source_id)
    assert.equal(md.rows[12].parent_source_id, md.rows[10].source_id)
    assert.equal(md.rows[14].parent_source_id, md.rows[9].source_id)
    // строки без кода и коды без родителя в файле — корни
    assert.equal(md.rows[0].parent_source_id, null)
    assert.equal(md.rows[19].parent_source_id, null)
  })

  it('листы: новый лист — на разрыве номеров строк MD между соседними строками таблицы', () => {
    assert.equal(md.sheet_groups, 3)
    assert.deepEqual(md.rows.map((r) => r.sheet), SPEC.map((s) => 21 + s[8]))
    assert.deepEqual(md.sheet_numbers, [21, 22, 23])
    // внутри листа разность номеров строк 1, между листами — больше 1
    md.rows.forEach((r, i) => {
      if (!i) return
      assert.equal(r.md_line - md.rows[i - 1].md_line > 1, r.sheet !== md.rows[i - 1].sheet)
    })
    // метки страниц не нужны: те же листы при пустых строках между листами; другой первый лист сдвигает счёт
    assert.deepEqual(I.parseGprMarkdown(buildMd({ pageMarks: false }), { firstSheet: 21 }).rows.map((r) => r.sheet), md.rows.map((r) => r.sheet))
    assert.deepEqual(I.parseGprMarkdown(buildMd(), { firstSheet: 51 }).sheet_numbers, [51, 52, 53])
    assert.deepEqual(I.parseGprMarkdown(buildMd(), { firstSheet: '30' }).sheet_numbers, [30, 31, 32]) // из поля ввода приходит строка
    const none = I.parseGprMarkdown(buildMd())
    assert.ok(none.rows.every((r) => r.sheet === null))
    assert.equal(none.sheet_groups, 3)
    assert.equal(none.ok, true)
    assert.equal(none.warnings.length, 1)
  })

  it('номер и дата ДГП из шапки, контрольные сроки 3.2.N, строки договора-основания', () => {
    assert.equal(md.meta.contract_no, 'ТГ-100200')
    assert.equal(md.meta.contract_date, '2026-03-12')
    assert.deepEqual(md.milestones, [
      { no: '3.2.1', label: 'Дата начала Строительных работ', date: '2026-03-12' },
      { no: '3.2.2', label: 'Получение заключения о соответствии', date: '2028-05-28' },
      { no: '3.2.3', label: 'Ввод объекта в эксплуатацию', date: '2028-06-30' },
      { no: '3.2.4', label: 'Окончание Строительных работ', date: '2028-09-30' },
    ])
    assert.deepEqual(Object.keys(md.source_lines).map(Number), [5, 9, 11, 15, 16, 17, 18, 20, 23, 48, at[at.length - 1] + 2])
    assert.equal(md.source_lines[23], '3.8. В случае наличия оснований Работы могут быть пересмотрены дополнительным соглашением.')
    assert.ok(!Object.values(md.source_lines).some((t) => t.includes('Иванова') || t.includes('другая строка')))
  })

  it('ошибки разбора — с номером строки MD', () => {
    const bad = buildMd().split('\n')
    bad[at[2] - 1] = bad[at[2] - 1].replace('08.07.2026', '31.02.2026')
    bad[at[9] - 1] = '| 9 |  | 09 |  |  | 01.03.2027 | 30.11.2027 |'
    const r = I.parseGprMarkdown(bad.join('\n'), { firstSheet: 21 })
    assert.equal(r.ok, false)
    const lines = r.errors.map((e) => e.line)
    assert.ok(lines.includes(at[2]), JSON.stringify(r.errors))
    assert.match(r.errors.find((e) => e.line === at[2]).message, /31\.02\.2026/)
    assert.match(r.errors.find((e) => e.line === at[9]).message, /Пустое наименование/)
  })

  it('нет заголовка графика и нет строк после него — понятная ошибка', () => {
    const noHeading = I.parseGprMarkdown('| 1 |  | 01 |  | Работа | 01.01.2027 | 02.01.2027 |')
    assert.equal(noHeading.ok, false)
    assert.match(noHeading.errors[0].message, /График строительных работ/)
    const empty = I.parseGprMarkdown('##### График строительных работ\n\nпусто')
    assert.equal(empty.ok, false)
    assert.equal(empty.rows.length, 0)
  })

  it('строка без пробелов вокруг «|», экранированная «\\|» и CRLF', () => {
    const text = ['##### График строительных работ', '|1||01||**Работа \\| с чертой**|01.01.2027|02.01.2027|'].join('\r\n')
    const r = I.parseGprMarkdown(text, { firstSheet: 1 })
    assert.deepEqual(r.errors, [])
    assert.equal(r.rows[0].name, 'Работа | с чертой')
    assert.equal(r.rows[0].md_line, 2)
    assert.equal(r.rows[0].source_id, 'a3-2')
  })
})

describe('Разбор HTML и JSON прототипа', () => {
  const html = buildHtml()
  const parsed = I.parsePrototypeHtml(html)
  const at = specLines()

  it('строки приводятся к форме контракта; вид строки считается по датам, а не берётся из файла', () => {
    assert.deepEqual(parsed.errors, [])
    assert.equal(parsed.rows.length, SPEC.length)
    const r = parsed.rows[3]
    assert.deepEqual(r, {
      source_id: `a3-${at[3]}`, parent_source_id: null, sort_no: 4, pos_no: '3', code: '05', work_type: '', name: 'Фасадные работы',
      start: '2027-02-01', end: '2027-09-30', sheet: 21, md_line: at[3], md_text: mdRow(SPEC[3], 3), name_clarified: true,
    })
    assert.equal(parsed.rows[4].parent_source_id, `a3-${at[3]}`)
    assert.equal(parsed.rows.filter((x) => x.name_clarified).length, 1)
    assert.equal(parsed.rows.filter(M.needsClarification).length, 4)
    assert.equal(M.rowKind(parsed.rows[0]), 'milestone')
  })

  it('метаданные, контрольные сроки и строки договора из sourceLines', () => {
    assert.equal(parsed.meta.project, 'Тестовый квартал Ромашка')
    assert.equal(parsed.meta.contract_no, 'ТГ-100200')
    assert.equal(parsed.meta.contract_date, '2026-03-12')
    assert.equal(parsed.meta.revision_label, 'Первоначальное подписание от 12.03.2026')
    assert.deepEqual(parsed.milestones.map((m) => [m.no, m.date]), [['3.2.1', '2026-03-12'], ['3.2.2', '2028-05-28']])
    assert.deepEqual(Object.keys(parsed.source_lines).map(Number), [5, 9, 11, 15, 16, 48, at[at.length - 1] + 2])
  })

  it('листы original-pages: номер, имя файла, MIME и байты; читаются листы всех строк', () => {
    assert.deepEqual(parsed.sheets.map((s) => s.page), [21, 22, 23])
    assert.deepEqual(parsed.sheets.map((s) => s.mime), ['application/pdf', 'application/pdf', 'application/pdf'])
    assert.equal(parsed.sheets[1].filename, 'ГПР, лист 22.pdf')
    assert.ok(parsed.sheets[1].data instanceof Uint8Array)
    assert.equal(Buffer.from(parsed.sheets[1].data).toString('latin1'), '%PDF-1.4 sheet 22')
    assert.deepEqual(parsed.sheet_numbers, [21, 22, 23])
    assert.deepEqual(I.summarizeParsed(parsed).sheetFiles, [21, 22, 23])
    assert.equal(parsed.warnings.length, 0)
    const lack = I.parsePrototypeHtml(buildHtml(buildBaseline(), { 21: PAGES[21] }))
    assert.match(lack.warnings[0].message, /22, 23/)
  })

  it('JSON-файл — объект baseline-data: тот же набор строк, листов нет', () => {
    const fromJson = I.parsePrototypeJson(JSON.stringify(buildBaseline()))
    assert.equal(fromJson.ok, true)
    assert.equal(M.canonicalRows(fromJson.rows), M.canonicalRows(parsed.rows))
    assert.deepEqual(fromJson.sheets, [])
    assert.equal(M.canonicalRows(I.parsePrototypeHtml(html).rows), M.canonicalRows(parsed.rows))
  })

  it('MD того же приложения даёт те же строки, родителей, листы и даты, что прототип', () => {
    const fromMd = I.parseGprMarkdown(buildMd(), { firstSheet: 21 })
    assert.equal(M.canonicalRows(fromMd.rows), M.canonicalRows(parsed.rows))
    fromMd.rows.forEach((r, i) => {
      assert.equal(r.source_id, parsed.rows[i].source_id)
      assert.equal(r.parent_source_id, parsed.rows[i].parent_source_id)
      assert.equal(r.sheet, parsed.rows[i].sheet)
      assert.equal(r.md_line, parsed.rows[i].md_line)
    })
  })

  it('битые данные: нет блока, не JSON, нет works, неизвестный родитель — с понятным текстом и номером строки', () => {
    assert.match(I.parsePrototypeHtml('<html></html>').errors[0].message, /baseline-data/)
    assert.match(I.parsePrototypeHtml('<script id="baseline-data">{нет</script>').errors[0].message, /JSON/)
    assert.equal(I.parsePrototypeJson('{"a":1}').ok, false)
    assert.equal(I.parsePrototypeJson('не json').ok, false)
    const b = buildBaseline()
    b.works[5].parentId = 'a3-нет'
    const r = I.parsePrototypeJson(b)
    assert.equal(r.ok, false)
    assert.equal(r.errors[0].line, 6)
    assert.match(r.errors[0].message, /a3-нет/)
    const dup = buildBaseline()
    dup.works[2].id = dup.works[1].id
    assert.equal(I.parsePrototypeJson(dup).ok, false)
    const cyc = buildBaseline()
    cyc.works[1].parentId = cyc.works[2].id
    assert.match(I.parsePrototypeJson(cyc).errors.map((e) => e.message).join(' '), /цикл/)
  })

  it('p_rows — ровно поля контракта; p_source — по контракту этапов 2 и 3а', () => {
    assert.deepEqual(Object.keys(I.toRowsPayload(parsed)[0]), ['source_id', 'parent_source_id', 'sort_no', 'pos_no', 'code', 'work_type', 'name', 'start', 'end', 'sheet', 'md_line', 'md_text', 'name_clarified'])
    const src = I.buildSourcePayload(parsed, { sheetMode: 'offset', firstPage: 21, sheets: [{ page: 21, s3_document_id: 'x' }] })
    assert.deepEqual(Object.keys(src), ['title', 'contract_no', 'contract_date', 'basis_label', 'format', 'source_document_id', 'sheet_mode', 'first_page', 'sheets', 'milestones', 'source_lines', 'passport'])
    assert.equal(src.title, 'График строительных работ к ДГП № ТГ-100200 от 12.03.2026')
    assert.equal(src.format, 'prototype')
    assert.equal(src.passport, null)
    assert.equal(I.buildSourcePayload(parsed, { contractNo: 'Н-1' }).contract_no, 'Н-1')
  })

  it('тип источника по имени файла', () => {
    assert.equal(I.detectGprSource('график.MD'), 'md')
    assert.equal(I.detectGprSource('p.html'), 'prototype-html')
    assert.equal(I.detectGprSource('b.json'), 'prototype-json')
    assert.equal(I.detectGprSource('g.xlsx'), 'xlsx')
    assert.equal(I.detectGprSource('g.pdf'), null)
  })
})

describe('Excel по шаблону', () => {
  const rows = dbRowsOf(I.parsePrototypeJson(buildBaseline()).rows)
  const passport = { object_id: 'obj-1', object_name: 'Тестовый квартал Ромашка', contract_no: 'ТГ-100200', revision_id: 'rev-1', revision_no: '1', fingerprint: 'abc123' }

  it('круговая выгрузка и чтение: тот же набор, даты, листы, родители, паспорт; столбец текста MD скрыт', () => {
    const bytes = I.exportGprExcel({ rows, passport })
    assert.ok(bytes instanceof Uint8Array)
    const wb = XLSX.read(bytes, { type: 'array', cellStyles: true, cellNF: true })
    assert.deepEqual(wb.SheetNames, ['График', 'Паспорт'])
    assert.equal(wb.Sheets['График']['!cols'][10].hidden, true)
    assert.ok(!wb.Sheets['График']['!cols'][5].hidden)
    const back = I.parseGprExcel(bytes, { objectId: 'obj-1' })
    assert.deepEqual(back.errors, [])
    assert.equal(back.format, 'xlsx')
    assert.equal(M.canonicalRows(back.rows), M.canonicalRows(rows))
    back.rows.forEach((r, i) => {
      assert.equal(r.source_id, rows[i].source_id)
      assert.equal(r.parent_source_id, rows[i].parent_source_id)
      assert.deepEqual([r.start, r.end, r.sheet, r.md_line, r.md_text], [rows[i].start, rows[i].end, rows[i].sheet, rows[i].md_line, rows[i].md_text])
      assert.equal(r.sort_no, i + 1)
    })
    assert.deepEqual(back.passport, passport)
    assert.equal(back.meta.contract_no, 'ТГ-100200')
    assert.equal(Object.keys(back.file_keys).length, 20)
  })

  it('даты в выгрузке — настоящие даты Excel с форматом «дд.мм.гггг» и не зависят от часового пояса', () => {
    const ws = XLSX.read(I.exportGprExcel({ rows, passport }), { type: 'array', cellNF: true }).Sheets['График']
    const cell = ws[XLSX.utils.encode_cell({ r: 2, c: 6 })]
    assert.equal(cell.t, 'n')
    assert.equal(cell.v, serial('2026-07-08'))
    assert.equal(cell.z, 'dd\\.mm\\.yyyy')
    assert.equal(XLSX.SSF.format(cell.z, cell.v), '08.07.2026')
    assert.equal(ws[XLSX.utils.encode_cell({ r: 1, c: 7 })], undefined) // у вехи окончания нет
  })

  it('паспорт другого объекта — отказ разбора с понятным текстом', () => {
    const bytes = I.exportGprExcel({ rows, passport })
    const r = I.parseGprExcel(bytes, { objectId: 'obj-2' })
    assert.equal(r.ok, false)
    assert.equal(r.rows.length, 0)
    assert.match(r.errors[0].message, /другого объекта «Тестовый квартал Ромашка»/)
    // без objectId файл сверить не с чем — отказ, а не молчаливый пропуск
    const none = I.parseGprExcel(bytes)
    assert.equal(none.ok, false)
    assert.match(none.errors[0].message, /Не указан объект/)
    assert.equal(none.rows.length, 0)
  })

  it('паспорт без ID объекта — отказ', () => {
    const bytes = book({
      График: [['ID строки', 'Наименование', 'Начало', 'Окончание'], ['a', 'Работа', '01.01.2027', '02.01.2027']],
      Паспорт: [['Поле', 'Значение'], ['ID редакции', 'rev-1'], ['Отпечаток выгрузки', 'fp']],
    })
    const r = I.parseGprExcel(bytes, { objectId: 'obj-1' })
    assert.equal(r.ok, false)
    assert.match(r.errors[0].message, /нет ID объекта/)
  })

  it('файл без паспорта: даты — и Excel, и текст «ДД.ММ.ГГГГ»; пустой ID → сгенерированный source_id', () => {
    const head = ['ID строки', 'Родитель', '№ п/п', 'Код', 'Вид работ', 'Наименование', 'Начало', 'Окончание', 'Лист', 'Строка MD']
    const bytes = book({
      График: [
        head,
        ['x1', '', '1', '01', '', 'Подготовка', serial('2027-01-04'), '15.04.2027', 5, 100],
        ['', 'x1', '2', '01.01', '01.01', 'Монтаж', '2027-02-01', '01.03.2027', '', ''],
        [],
        ['x3', '', '', '09.04.', '', 'Отделка квартир', '', '', '', ''],
      ],
    })
    const r = I.parseGprExcel(bytes, { objectId: 'o' })
    assert.deepEqual(r.errors, [])
    assert.equal(r.passport, null)
    assert.equal(r.meta.contract_no, null)
    assert.deepEqual(r.rows.map((x) => [x.start, x.end]), [['2027-01-04', '2027-04-15'], ['2027-02-01', '2027-03-01'], [null, null]])
    assert.equal(r.rows[0].sheet, 5)
    assert.equal(r.rows[0].md_line, 100)
    assert.equal(r.rows[1].source_id, 'xl-3')
    assert.ok(!/^r\d+-/.test(r.rows[1].source_id))
    assert.equal(r.rows[1].parent_source_id, 'x1')
    assert.deepEqual(r.rows.map((x) => x.sort_no), [1, 2, 3])
    assert.equal(r.rows[2].pos_no, '')
    assert.equal(I.summarizeParsed(r).clarify, 1)
    assert.deepEqual(r.file_keys, { x1: 'x1', x3: 'x3' })
  })

  it('ID вида r<число>-… (ключи портала) не становятся source_id, но остаются в file_keys для ступени 0', () => {
    const head = ['ID строки', 'Родитель', 'Наименование', 'Начало', 'Окончание']
    const r = I.parseGprExcel(book({ График: [head, ['r2-1', '', 'Раздел', '01.01.2027', '31.12.2027'], ['r2-2', 'r2-1', 'Работа', '01.02.2027', '01.03.2027']] }), { objectId: 'o' })
    assert.deepEqual(r.errors, [])
    assert.deepEqual(r.rows.map((x) => x.source_id), ['xl-2', 'xl-3'])
    assert.equal(r.rows[1].parent_source_id, 'xl-2')
    assert.deepEqual(r.file_keys, { 'xl-2': 'r2-1', 'xl-3': 'r2-2' })
  })

  it('ошибки — с номером строки Excel: дата, родитель, повтор ID, пустое наименование, заголовки', () => {
    const head = ['ID строки', 'Родитель', '№ п/п', 'Код', 'Вид работ', 'Наименование', 'Начало', 'Окончание', 'Лист', 'Строка MD']
    const r = I.parseGprExcel(book({
      График: [
        head,
        ['a', '', '1', '01', '', 'Работа А', '32.13.2027', '01.02.2027', '', ''],
        ['b', 'нет', '2', '02', '', 'Работа Б', '01.01.2027', '01.02.2027', '', ''],
        ['a', '', '3', '03', '', 'Работа В', '01.01.2027', '01.02.2027', 'x', ''],
        ['d', '', '4', '04', '', '', '01.01.2027', '01.02.2027', '', ''],
      ],
    }), { objectId: 'o' })
    assert.equal(r.ok, false)
    const by = (line) => r.errors.filter((e) => e.line === line).map((e) => e.message).join(' | ')
    assert.match(by(2), /32\.13\.2027/)
    assert.match(by(3), /нет/)
    assert.match(by(4), /Повторяющийся/)
    assert.match(by(4), /Лист/)
    assert.match(by(5), /Пустое наименование/)
    const opts = { objectId: 'o' }
    const noHead = I.parseGprExcel(book({ График: [['что-то', 'другое'], ['1', '2']] }), opts)
    assert.match(noHead.errors[0].message, /заголовки/)
    assert.match(I.parseGprExcel(new Uint8Array([1, 2, 3]), opts).errors[0].message, /Excel/)
    assert.match(I.parseGprExcel(book({ Лист1: [['a']], Лист2: [['b']] }), opts).errors[0].message, /«График»/)
  })

  it('заголовок не в первой строке и единственный лист с другим именем читаются', () => {
    const r = I.parseGprExcel(book({ Sheet1: [['Приложение к ДГП'], [], ['Наименование', 'Начало', 'Окончание'], ['Работа', '01.01.2027', '02.01.2027']] }), { objectId: 'o' })
    assert.deepEqual(r.errors, [])
    assert.equal(r.rows[0].name, 'Работа')
    assert.equal(r.rows[0].source_id, 'xl-4')
  })
})

describe('Сводка и сверка «Это график другого объекта?»', () => {
  const parsed = I.parsePrototypeHtml(buildHtml())

  it('сводка перед загрузкой: строк, вех, «Требует уточнения», листы, номер ДГП', () => {
    const s = I.summarizeParsed(parsed)
    assert.deepEqual([s.total, s.milestones, s.clarify, s.sheets, s.contractNo], [20, 2, 4, [21, 22, 23], 'ТГ-100200'])
    assert.equal(s.clarifyRows.length, 4)
  })

  it('совпали номер ДГП и название — подтверждение не нужно', () => {
    const r = I.checkAgainstObject(parsed, { objectName: 'тестовый  квартал «Ромашка»', contractNumbers: ['ТГ 100200'] })
    assert.deepEqual(r, { needsConfirm: false, reject: false, reasons: [] })
  })

  it('номер ДГП не совпал ни с одним документом карточки — нужно подтверждение', () => {
    const r = I.checkAgainstObject(parsed, { objectName: 'Тестовый квартал Ромашка', contractNumbers: ['ТГ-1', 'ПД-2'] })
    assert.equal(r.needsConfirm, true)
    assert.equal(r.reasons.length, 1)
    assert.match(r.reasons[0], /ТГ-100200/)
  })

  it('название проекта не совпало с карточкой — нужно подтверждение; обе причины сразу', () => {
    const one = I.checkAgainstObject(parsed, { objectName: 'Другой объект', contractNumbers: ['ТГ-100200'] })
    assert.equal(one.needsConfirm, true)
    assert.match(one.reasons[0], /Ромашка/)
    assert.equal(I.checkAgainstObject(parsed, { objectName: 'Другой объект', contractNumbers: ['Х-1'] }).reasons.length, 2)
  })

  it('номер из окна загрузки заменяет номер файла; в карточке нет ДГП — сравнивать не с чем', () => {
    assert.equal(I.checkAgainstObject(parsed, { objectName: 'Тестовый квартал Ромашка', contractNumbers: ['Н-5'], contractNo: 'Н-5' }).needsConfirm, false)
    assert.equal(I.checkAgainstObject(parsed, { objectName: 'Тестовый квартал Ромашка', contractNumbers: [] }).needsConfirm, false)
  })

  it('паспорт Excel с id этого объекта доказывает объект; MD без названия проекта проверяется только по номеру', () => {
    const xl = I.parseGprExcel(I.exportGprExcel({ rows: dbRowsOf(parsed.rows), passport: { object_id: 'obj-1', object_name: 'Старое имя', contract_no: 'Ч-1', revision_id: 'r', fingerprint: 'f' } }), { objectId: 'obj-1' })
    assert.equal(I.checkAgainstObject(xl, { objectId: 'obj-1', objectName: 'Новое имя', contractNumbers: ['Х-9'] }).needsConfirm, false)
    const md = I.parseGprMarkdown(buildMd(), { firstSheet: 21 })
    assert.equal(I.checkAgainstObject(md, { objectName: 'Что угодно', contractNumbers: ['ТГ-100200'] }).needsConfirm, false)
    assert.equal(I.checkAgainstObject(md, { objectName: 'Что угодно', contractNumbers: ['ТГ-1'] }).needsConfirm, true)
  })
})

// ———— Сопоставление строк новой редакции ————

const P = (key, pos, code, name, extra = {}) => ({ row_key: key, pos_no: pos, code, name, start: '2027-01-01', end: '2027-02-01', ...extra })
const N = (id, pos, code, name, extra = {}) => ({ source_id: id, pos_no: pos, code, name, start: '2027-01-01', end: '2027-02-01', ...extra })
const pairMap = (m) => Object.fromEntries(m.pairs.map((p) => [p.source_id, p.row_key]))

describe('matchRevision: ступень 1 — код + наименование', () => {
  it('вставка строки в начало MD: все source_id сдвинулись — ни один ключ не уходит на другую работу', () => {
    const prev = dbRowsOf(I.parseGprMarkdown(buildMd(), { firstSheet: 21 }).rows)
    const shifted = I.parseGprMarkdown(`Вставленная строка\n${buildMd()}`, { firstSheet: 21 })
    assert.equal(shifted.rows[0].source_id, `a3-${TABLE_FIRST_LINE + 1}`)
    const m = M.matchRevision(prev, shifted.rows, { format: 'md' })
    assert.equal(m.counts.matched, SPEC.length)
    assert.equal(m.counts.step1, SPEC.length)
    assert.equal(m.counts.added + m.counts.removed, 0)
    for (const p of m.pairs) assert.equal(Number(p.source_id.slice(3)), Number(p.row_key.slice(3)) + 1, `${p.row_key} → ${p.source_id}`)
  })

  it('нормализация: регистр, ё/е, звёздочки, знаки препинания, пробелы', () => {
    const m = M.matchRevision(
      [P('k1', '1', '05-1', 'Монтаж  каркаса (Ёлка)')],
      [N('n1', '9', '05-1 ', '**монтаж каркаса, елка**')],
    )
    assert.equal(m.counts.step1, 1)
    assert.equal(pairMap(m).n1, 'k1')
    assert.equal(M.normalizeName('Монтаж  каркаса (Ёлка)'), 'монтаж каркаса елка')
    assert.equal(M.normalizeCode('09.04.'), '09.04')
  })

  it('повторяющиеся коды у разных работ: каждая пара по наименованию, порядок строк не важен', () => {
    const prev = [P('k1', '1', '06.02-44', 'Монтаж окон на 3-м этаже'), P('k2', '2', '06.02-44', 'Монтаж дверей на 3-м этаже')]
    const next = [N('n1', '1', '06.02-44', 'Монтаж дверей на 3-м этаже'), N('n2', '2', '06.02-44', 'Монтаж окон на 3-м этаже')]
    assert.deepEqual(pairMap(M.matchRevision(prev, next)), { n1: 'k2', n2: 'k1' })
  })

  it('точно одинаковые код и наименование у двух строк — пары нет (не единственная); строки в added/removed', () => {
    const prev = [P('k1', '1', 'X', 'Одинаковая работа'), P('k2', '2', 'X', 'Одинаковая работа')]
    const next = [N('n1', '1', 'X', 'Одинаковая работа'), N('n2', '2', 'X', 'Одинаковая работа')]
    const m = M.matchRevision(prev, next)
    assert.deepEqual(m.pairs, [])
    assert.equal(m.counts.added, 2)
    assert.equal(m.counts.removed, 2)
    // одна из двух пар исчезла из файла: оставшаяся единственная с новой стороны, но не с прежней — пары нет
    assert.deepEqual(M.matchRevision(prev, [next[0]]).pairs, [])
  })

  it('соседние строки с одним кодом (09.01.01, № 152 и № 153) и удаление строки над ними — № п/п и номера строк сдвинулись, этапы на своих работах', () => {
    const prev = [
      P('k150', '150', '09.01', 'Отделка по дизайн-проекту'),
      P('k151', '151', '09.01.00', 'Работа над ними, которую удалят'),
      P('k152', '152', '09.01.01', 'Отделка помещений 1-го этажа'),
      P('k153', '153', '09.01.01', 'Отделка общественных пространств'),
    ]
    const next = [
      N('n150', '150', '09.01', 'Отделка по дизайн-проекту'),
      N('n151', '151', '09.01.01', 'Отделка помещений 1-го этажа'), // № п/п 152 перешёл бы к другой работе
      N('n152', '152', '09.01.01', 'Отделка общественных пространств'),
    ]
    const stages = [{ row_key: 'k152', name: 'Этап 1' }, { row_key: 'k153', name: 'Этап 2' }]
    const m = M.matchRevision(prev, next, { stages })
    assert.deepEqual(pairMap(m), { n150: 'k150', n151: 'k152', n152: 'k153' })
    assert.deepEqual(m.removed.map((r) => r.row_key), ['k151'])
    assert.deepEqual(m.orphans, [])
    assert.deepEqual(M.buildPMap(m).map, { n150: 'k150', n151: 'k152', n152: 'k153' })
  })
})

describe('matchRevision: ступень 2 — опечатки распознавания', () => {
  it('опечатка в наименовании при том же коде — пара ступени 2', () => {
    const m = M.matchRevision([P('k1', '1', '06.02-2', 'Монтаж кронштейнов')], [N('n1', '1', '06.02-2', 'Монтаж крошштейнов')])
    assert.equal(m.counts.step1, 0)
    assert.equal(m.counts.step2, 1)
    assert.ok(m.pairs[0].similarity >= 0.9 && m.pairs[0].similarity < 1)
    assert.equal(m.step2[0].prevName, 'Монтаж кронштейнов')
    assert.equal(m.step2[0].newName, 'Монтаж крошштейнов')
  })

  it('две похожие строки с обеих сторон — пары нет; без кода поиска нет', () => {
    const prev = [P('k1', '1', 'C-1', 'Монтаж кронштейнов')]
    const two = [N('n1', '1', 'C-1', 'Монтаж крошштейнов'), N('n2', '2', 'C-1', 'Монтаж кронштеинов')]
    assert.deepEqual(M.matchRevision(prev, two).pairs, [])
    const twoPrev = [P('k1', '1', 'C-1', 'Монтаж кронштейнов'), P('k2', '2', 'C-1', 'Монтаж кронштейнон')]
    assert.deepEqual(M.matchRevision(twoPrev, [N('n1', '1', 'C-1', 'Монтаж кронштейнох')]).pairs, [])
    assert.deepEqual(M.matchRevision([P('k1', '1', '', 'Монтаж кронштейнов')], [N('n1', '1', '', 'Монтаж крошштейнов')]).pairs, [])
    assert.deepEqual(M.matchRevision(prev, [N('n1', '1', 'C-2', 'Монтаж крошштейнов')]).pairs, [])
  })

  it('«39-м» и «49-м этаже» не склеиваются: числа в наименовании совпадают только точно', () => {
    const a = 'Монтаж облицовки на 39-м этаже (жилая часть)'
    const b = 'Монтаж облицовки на 49-м этаже (жилая часть)'
    assert.ok(M.similarity(M.normalizeName(a), M.normalizeName(b)) > 0.9)
    const m = M.matchRevision([P('k1', '1', '06.02-30', a)], [N('n1', '1', '06.02-30', b)])
    assert.deepEqual(m.pairs, [])
    assert.deepEqual(M.nameNumbers('Облицовка на 39-м этаже, 1,5 м'), ['39', '1', '5'])
  })

  it('пары ступени 2 с этапами требуют подтверждения «было → станет»; без этапов подтверждения нет', () => {
    const prev = [P('k1', '1', 'C-1', 'Монтаж кронштейнов'), P('k2', '2', 'C-2', 'Монтаж утеплителя')]
    const next = [N('n1', '1', 'C-1', 'Монтаж крошштейнов'), N('n2', '2', 'C-2', 'Монтаж утеплитель')]
    const m = M.matchRevision(prev, next, { stages: [{ row_key: 'k1' }, { row_key: 'k1' }] })
    assert.equal(m.counts.step2, 2)
    assert.deepEqual(m.confirm.map((c) => [c.row_key, c.source_id, c.prevName, c.newName, c.stages.length]), [['k1', 'n1', 'Монтаж кронштейнов', 'Монтаж крошштейнов', 2]])
    assert.equal(m.step2.find((p) => p.row_key === 'k2').needsConfirm, false)

    const pending = M.buildPMap(m)
    assert.equal(pending.ready, false)
    assert.deepEqual(pending.pending.confirm, ['k1'])
    assert.deepEqual(pending.map, { n2: 'k2' })

    const ok = M.buildPMap(m, { confirmed: ['k1'] })
    assert.equal(ok.ready, true)
    assert.deepEqual(ok.map, { n1: 'k1', n2: 'k2' })
  })
})

describe('matchRevision: ступень 0 — ID строк Excel из портала', () => {
  const prev = [P('k1', '1', 'A', 'Работа один'), P('k2', '2', 'B', 'Работа два')]
  const next = [N('x1', '1', 'A-новый', 'Совсем другое наименование'), N('x2', '2', 'B', 'Работа два'), N('x3', '3', 'Z', 'Новая')]
  const fileKeys = { x1: 'k1', x2: 'k2', x3: 'нет-в-редакции' }
  const base = { format: 'xlsx', fileKeys, passport: { object_id: 'o1', revision_id: 'rev9', fingerprint: 'fp' }, objectId: 'o1', activeRevisionId: 'rev9', activeFingerprint: 'fp' }

  it('паспорт совпал (объект, действующая редакция, отпечаток) — пары по ID, даже если код и наименование изменены; ключ не из редакции не берётся', () => {
    const m = M.matchRevision(prev, next, base)
    assert.equal(m.passportStatus, 'ok')
    assert.equal(m.counts.step0, 2)
    assert.deepEqual(pairMap(m), { x1: 'k1', x2: 'k2' })
    assert.deepEqual(m.added.map((r) => r.source_id), ['x3'])
  })

  it('паспорт не совпал по редакции, отпечатку или объекту — ступень 0 не применяется, остаются ступени 1–2', () => {
    for (const [patch, problem] of [[{ activeRevisionId: 'rev10' }, 'редакция'], [{ activeFingerprint: 'другой' }, 'отпечаток'], [{ objectId: 'o2' }, 'объект'], [{ activeFingerprint: null }, 'отпечаток']]) {
      const m = M.matchRevision(prev, next, { ...base, ...patch })
      assert.equal(m.passportStatus, 'mismatch')
      assert.ok(m.passportProblems.includes(problem), problem)
      assert.equal(m.counts.step0, 0)
      assert.deepEqual(pairMap(m), { x2: 'k2' })
    }
  })

  it('файл без паспорта и MD/HTML: ключи файла не используются никогда', () => {
    assert.equal(M.matchRevision(prev, next, { ...base, passport: null }).counts.step0, 0)
    assert.equal(M.matchRevision(prev, next, { ...base, passport: null }).passportStatus, 'none')
    for (const format of ['md', 'prototype']) {
      const m = M.matchRevision(prev, next, { ...base, format })
      assert.equal(m.counts.step0, 0)
      assert.equal(m.passportStatus, 'none')
    }
  })
})

describe('matchRevision: несопоставленные строки с этапами и p_map', () => {
  const prev = [P('k1', '1', 'C-1', 'Работа про кабель', { start: '2027-01-01', end: '2027-02-01' }), P('k2', '2', 'C-2', 'Работа про трубы'), P('k3', '3', 'C-3', 'Работа про краску')]
  const next = [N('n1', '1', 'C-1', 'Совсем иное наименование про кабель длинное'), N('n2', '2', 'C-2', 'Работа про трубы'), N('n9', '9', 'C-9', 'Новая работа')]
  const stages = [{ row_key: 'k1', name: 'Этап А' }, { row_key: 'k3', name: 'Этап Б' }, { row_key: 'k2', name: 'Этап В' }]
  const m = M.matchRevision(prev, next, { stages })

  it('счётчики, новые и пропавшие строки, список строк с этапами для ручного выбора', () => {
    assert.deepEqual(m.counts, { prevTotal: 3, newTotal: 3, step0: 0, step1: 1, step2: 0, matched: 1, added: 2, removed: 2 })
    assert.deepEqual(m.added.map((r) => r.source_id), ['n1', 'n9'])
    assert.deepEqual(m.removed.map((r) => r.row_key), ['k1', 'k3'])
    assert.deepEqual(m.orphans.map((o) => [o.row_key, o.stages.length]), [['k1', 1], ['k3', 1]])
    assert.deepEqual(m.orphans[0].suggestions.map((r) => r.source_id), ['n1']) // тот же код
    assert.deepEqual(m.orphans[1].suggestions, [])
  })

  it('без решений по этапам загрузка не готова; ручная пара и «Строка пропала» закрывают вопрос', () => {
    const none = M.buildPMap(m)
    assert.equal(none.ready, false)
    assert.deepEqual(none.pending.orphans, ['k1', 'k3'])
    const done = M.buildPMap(m, { manual: { k1: 'n1', k3: null } })
    assert.equal(done.ready, true)
    assert.deepEqual(done.errors, [])
    assert.deepEqual(done.map, { n2: 'k2', n1: 'k1' })
  })

  it('каждый прежний ключ и каждая строка файла — один раз; неизвестные ключи — ошибка', () => {
    const dup = M.buildPMap(m, { manual: { k1: 'n9', k3: 'n9' } })
    assert.equal(dup.ready, false)
    assert.equal(dup.errors.length, 1)
    assert.match(dup.errors[0], /n9/)
    assert.deepEqual(Object.values(dup.map).sort(), ['k1', 'k2'])
    const onMatched = M.buildPMap(m, { manual: { k1: 'n2', k3: null } })
    assert.match(onMatched.errors[0], /n2/)
    assert.equal(M.buildPMap(m, { manual: { zz: 'n9', k1: null, k3: null } }).ready, false)
    assert.match(M.buildPMap(m, { manual: { k1: 'нет', k3: null } }).errors[0], /нет/)
    const values = Object.values(M.buildPMap(m, { manual: { k1: 'n1', k3: 'n9' } }).map)
    assert.equal(new Set(values).size, values.length)
  })

  it('ручной выбор отменяет пару ступени 2 и освобождает новую строку', () => {
    const p2 = [P('k1', '1', 'C-1', 'Монтаж кронштейнов')]
    const n2 = [N('n1', '1', 'C-1', 'Монтаж крошштейнов'), N('n2', '2', 'C-5', 'Совсем другая')]
    const mm = M.matchRevision(p2, n2, { stages: [{ row_key: 'k1' }] })
    assert.deepEqual(mm.confirm.map((c) => c.row_key), ['k1'])
    const rejected = M.buildPMap(mm, { manual: { k1: null } })
    assert.equal(rejected.ready, true)
    assert.deepEqual(rejected.map, {})
    assert.deepEqual(M.buildPMap(mm, { manual: { k1: 'n2' } }).map, { n2: 'k1' })
  })
})

// ———— Разбор по судейству, раунд 1 ————

// Детерминированный генератор для крупных наборов (без Math.random: тест должен повторяться).
const seeded = (seed) => () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff }

describe('Excel: повтор ID строки, в том числе ключа портала r<N>-…', () => {
  const head = ['ID строки', 'Родитель', '№ п/п', 'Код', 'Вид работ', 'Наименование', 'Начало', 'Окончание']

  it('повтор ключа портала r2-5 — ошибка с номером строки Excel (раньше обе копии молча получали свои xl-<строка>)', () => {
    const r = I.parseGprExcel(book({
      График: [
        head,
        ['r2-5', '', '1', 'A', '', 'Работа А', '01.01.2027', '02.01.2027'],
        ['r2-6', '', '2', 'B', '', 'Работа Б', '01.01.2027', '02.01.2027'],
        ['r2-5', '', '3', 'C', '', 'Работа В', '01.01.2027', '02.01.2027'],
        ['', 'r2-5', '4', 'D', '', 'Дочерняя', '01.01.2027', '02.01.2027'],
      ],
    }), { objectId: 'o' })
    assert.equal(r.ok, false)
    assert.equal(r.errors.length, 1)
    assert.equal(r.errors[0].line, 4)
    assert.match(r.errors[0].message, /Повторяющийся ID строки «r2-5».*первый раз — в строке 2/)
    // ссылка на родителя по повторённому ID идёт к первой копии и не маскирует ошибку
    assert.equal(r.rows[3].parent_source_id, r.rows[0].source_id)
    assert.ok(!r.file_keys[r.rows[2].source_id], 'вторая копия не попадает в file_keys')
  })

  it('повтор обычного ID — одна ошибка (не две) с номерами строк', () => {
    const r = I.parseGprExcel(book({
      График: [head, ['a', '', '1', '', '', 'Работа А', '01.01.2027', '02.01.2027'], ['a', '', '2', '', '', 'Работа Б', '01.01.2027', '02.01.2027']],
    }), { objectId: 'o' })
    assert.equal(r.ok, false)
    assert.deepEqual(r.errors.map((e) => e.line), [3])
  })

  it('ступень 0: ключ файла, на который указывают две строки, не берёт ни одна из них', () => {
    const prev = [P('k1', '1', 'A', 'Работа один'), P('k2', '2', 'B', 'Работа два')]
    const next = [N('x1', '1', 'A', 'Работа один изменена'), N('x2', '2', 'A', 'Другое наименование'), N('x3', '3', 'B', 'Работа два')]
    const base = { format: 'xlsx', passport: { object_id: 'o1', revision_id: 'rev9', fingerprint: 'fp' }, objectId: 'o1', activeRevisionId: 'rev9', activeFingerprint: 'fp' }
    const dup = M.matchRevision(prev, next, { ...base, fileKeys: { x1: 'k1', x2: 'k1', x3: 'k2' } })
    assert.equal(dup.passportStatus, 'ok')
    assert.equal(dup.counts.step0, 1)
    assert.deepEqual(pairMap(dup), { x3: 'k2' })
    assert.deepEqual(dup.added.map((r) => r.source_id), ['x1', 'x2'])
    // без повтора обе пары по ID на месте
    assert.equal(M.matchRevision(prev, next, { ...base, fileKeys: { x1: 'k1', x3: 'k2' } }).counts.step0, 2)
  })
})

describe('MD: строка таблицы графика не выпадает молча', () => {
  const at = specLines()
  const clean = I.parseGprMarkdown(buildMd(), { firstSheet: 21 })

  // Заменяет строку MD с номером line; остальные номера строк не меняются.
  const withLine = (line, text) => {
    const lines = buildMd().split('\n')
    lines[line - 1] = text
    return lines.join('\n')
  }

  it('«2а» в № п/п и строка из 5 ячеек — ошибки с номером строки MD; листы остальных строк не сдвигаются', () => {
    const bad = buildMd().split('\n')
    bad[at[3] - 1] = '| 2а |  | 05 |  | Фасадные работы | 01.02.2027 | 30.09.2027 |' // № п/п не вида 12 или 1.1, 7 ячеек
    bad[at[5] - 1] = '| 5 |  | 05-10 | Монтаж утеплителя | 16.03.2027 |' // 5 ячеек
    bad[at[8] - 1] = '| 8 |  | 06.02-15 | Монтаж облицовки | 01.09.2027 | 15.09.2027 | лишнее | ещё | ещё | ещё | ещё | ещё | ещё |' // 13 ячеек
    const r = I.parseGprMarkdown(bad.join('\n'), { firstSheet: 21 })
    assert.equal(r.ok, false)
    assert.deepEqual(r.errors.map((e) => e.line), [at[3], at[5], at[8]])
    assert.match(r.errors[0].message, /№ п\/п «2а»/)
    assert.match(r.errors[1].message, /найдено 5/)
    assert.match(r.errors[2].message, /найдено 13/)
    // остальные строки на своих листах: отвергнутая строка новый лист не начинает
    const dropped = new Set([at[3], at[5], at[8]])
    const want = new Map(clean.rows.map((x) => [x.md_line, x.sheet]))
    for (const x of r.rows) assert.equal(x.sheet, want.get(x.md_line), `строка MD ${x.md_line}`)
    assert.deepEqual(r.rows.map((x) => x.md_line), clean.rows.map((x) => x.md_line).filter((l) => !dropped.has(l)))
    assert.deepEqual(r.sheet_numbers, [21, 22, 23])
    assert.equal(r.sheet_groups, 3)
  })

  it('плохая строка последней на листе или первой на следующем не меняет листов других строк', () => {
    for (const idx of [6, 7, 12, 13]) { // границы листов: 6/7 и 12/13
      const r = I.parseGprMarkdown(withLine(at[idx], '| 2а |  | 05 |  | Монтаж | 01.02.2027 | 02.02.2027 |'), { firstSheet: 21 })
      assert.equal(r.ok, false, `строка ${idx}`)
      assert.deepEqual(r.errors.map((e) => e.line), [at[idx]])
      for (const x of r.rows) assert.equal(x.sheet, clean.rows.find((c) => c.md_line === x.md_line).sheet, `строка ${idx}: ${x.md_line}`)
    }
  })

  it('число ячеек вне 6…12 у строки с обычным № п/п — ошибка, а не пропуск', () => {
    const r = I.parseGprMarkdown(withLine(at[4], '| 4 | | 05-1 | Монтаж каркаса | 01.02.2027 |'), { firstSheet: 21 })
    assert.equal(r.ok, false)
    assert.equal(r.errors[0].line, at[4])
    assert.equal(r.rows.length, SPEC.length - 1)
  })

  it('разделитель, строка нумерации столбцов и пустая строка таблицы посреди листа — не ошибки и лист не начинают', () => {
    const lines = buildMd().split('\n')
    lines[at[3] - 1] = '| --- | :---: | --- | --- | --- | --- | --- |'
    lines[at[4] - 1] = '|  |  |  |  |  |  |  |'
    lines[at[5] - 1] = '| 1 | 2 | 3 | 4 | 5 | 6 | 7 |'
    const r = I.parseGprMarkdown(lines.join('\n'), { firstSheet: 21 })
    assert.deepEqual(r.errors, [])
    assert.equal(r.rows.length, SPEC.length - 3)
    for (const x of r.rows) assert.equal(x.sheet, clean.rows.find((c) => c.md_line === x.md_line).sheet)
  })

  it('повторная шапка таблицы графика внутри листа — не строка работы и не ошибка', () => {
    const r = I.parseGprMarkdown(withLine(at[3], HEAD_ROW), { firstSheet: 21 })
    assert.deepEqual(r.errors, [])
    assert.equal(r.rows.length, SPEC.length - 1)
    // шапка с другой подписью (П5) шапкой не считается: это строка таблицы, похожая на работу, — ошибка с номером строки, а не пропуск
    const other = I.parseGprMarkdown(withLine(at[3], '|  | вид работ | код |  | наименование | начало | окончание |'), { firstSheet: 21 })
    assert.deepEqual(other.errors.map((e) => e.line), [at[3], at[3]])
    assert.equal(other.rows.length, SPEC.length)
  })

  it('лист начинает разрыв со строкой не из таблицы (пустая, метка страницы) либо повторной шапкой, а не пропуск номеров строк', () => {
    // пустая строка внутри листа между двумя строками таблицы начинает новый лист
    const lines = buildMd().split('\n')
    lines.splice(at[2], 0, '')
    const r = I.parseGprMarkdown(lines.join('\n'), { firstSheet: 21 })
    assert.equal(r.sheet_groups, 4)
    assert.equal(r.rows[3].sheet, 22)
    // между листами только таблица: повторная шапка и разделитель без пустых строк — всё равно новый лист
    const only = buildMd().split('\n')
    for (let n = at[6] + 1; n < at[7]; n += 1) only[n - 1] = ''
    only[at[6]] = HEAD_ROW
    only[at[6] + 1] = '| --- | --- | --- | --- | --- | --- | --- |'
    const r2 = I.parseGprMarkdown(only.join('\n'), { firstSheet: 21 })
    assert.equal(r2.sheet_groups, 3)
    // а разделители и строки нумерации одни разрыва не дают
    const sep = buildMd().split('\n')
    for (let n = at[6] + 1; n < at[7]; n += 1) sep[n - 1] = '| --- | --- | --- | --- | --- | --- | --- |'
    assert.equal(I.parseGprMarkdown(sep.join('\n'), { firstSheet: 21 }).sheet_groups, 2)
  })

  it('строка таблицы без крайних «|» (OCR потерял черту) тоже строка таблицы', () => {
    const r = I.parseGprMarkdown(withLine(at[4], '4 |  | 05-1 | Монтаж каркаса | 01.02.2027 | 15.03.2027'), { firstSheet: 21 })
    assert.deepEqual(r.errors, [])
    assert.equal(r.rows.length, SPEC.length)
    assert.equal(r.rows[4].name, 'Монтаж каркаса')
  })
})

describe('Пределы gpr_import при разборе', () => {
  const L = M.GPR_LIMITS

  it('пределы экспортированы рядом с GPR_MAX_ROWS и совпадают с базой', () => {
    assert.equal(M.GPR_MAX_ROWS, 5000)
    assert.deepEqual(
      [L.sourceId, L.name, L.code, L.posNo, L.workType, L.mdText, L.sheet, L.mdLine, L.sortNo, L.depth, L.dateMin, L.dateMax],
      [100, 1000, 100, 50, 300, 4000, 100000, 100000000, 1000000, 50, '2000-01-01', '2100-12-31'],
    )
    assert.deepEqual([L.milestones, L.milestoneNo, L.milestoneLabel, L.sourceLines, L.sourceLineKey, L.sourceLineText, L.contractNo], [50, 20, 1000, 300, 20, 4000, 100])
  })

  // Прототип с одной испорченной строкой: ошибка должна быть именно у неё, с её порядковым номером.
  const broken = (idx, patch) => {
    const b = buildBaseline()
    Object.assign(b.works[idx], patch)
    return I.parsePrototypeJson(b)
  }
  const long = (n) => 'я'.repeat(n)

  it('длины полей: наименование, код, № п/п, вид работ, текст строки MD, ID — граница проходит, на единицу больше — ошибка со строкой', () => {
    for (const [patch, field, max] of [
      [(n) => ({ name: long(n) }), 'Наименование', L.name],
      [(n) => ({ code: long(n) }), 'Код', L.code],
      [(n) => ({ no: long(n) }), '№ п/п', L.posNo],
      [(n) => ({ workType: long(n) }), 'Вид работ', L.workType],
      [(n) => ({ mdSource: long(n) }), 'Текст строки MD', L.mdText],
    ]) {
      assert.deepEqual(broken(4, patch(max)).errors, [], `${field}: ровно ${max}`)
      const r = broken(4, patch(max + 1))
      assert.equal(r.ok, false, field)
      assert.deepEqual(r.errors.map((e) => e.line), [5], field)
      assert.match(r.errors[0].message, new RegExp(`«${field.replace(/[№/]/g, '.')}».*длиннее ${max}`))
    }
    const base = buildBaseline()
    const id = `a${'1'.repeat(L.sourceId - 1)}`
    base.works[4].id = id
    base.works[5].parentId = id
    assert.deepEqual(I.parsePrototypeJson(base).errors, [])
    base.works[4].id = `${id}1`
    base.works[5].parentId = `${id}1`
    const r = I.parsePrototypeJson(base)
    assert.ok(r.errors.every((e) => e.line === 5 || e.line === 6))
    assert.ok(r.errors.some((e) => /ID строки.*длиннее 100/.test(e.message)))
  })

  it('длина считается в символах, а не в единицах UTF-16', () => {
    const emoji = '😀'.repeat(L.code)
    assert.equal(emoji.length, L.code * 2)
    assert.deepEqual(broken(4, { code: emoji }).errors, [])
    assert.equal(broken(4, { code: `${emoji}😀` }).ok, false)
  })

  it('ID без пробелов; лист, строка MD и порядок — целые в пределах', () => {
    assert.match(broken(3, { id: 'a3 77', parentId: null }).errors.map((e) => e.message).join(' '), /не должен содержать пробелов/)
    for (const [patch, label] of [[{ page: 0 }, 'Лист'], [{ page: L.sheet + 1 }, 'Лист'], [{ line: 0 }, 'Строка MD'], [{ line: L.mdLine + 1 }, 'Строка MD']]) {
      const r = broken(4, patch)
      assert.equal(r.ok, false, JSON.stringify(patch))
      assert.deepEqual(r.errors.map((e) => e.line), [5])
      assert.match(r.errors[0].message, new RegExp(`«${label}»`))
    }
    assert.deepEqual(broken(4, { page: L.sheet, line: L.mdLine }).errors, [])
  })

  it('даты вне 2000…2100 отклоняются с номером строки, граничные принимаются', () => {
    for (const bad of ['1999-12-31', '2101-01-01']) {
      const r = broken(4, { start: bad, end: null })
      assert.equal(r.ok, false, bad)
      assert.deepEqual(r.errors.map((e) => e.line), [5])
      assert.match(r.errors[0].message, /2000…2100/)
    }
    assert.deepEqual(broken(4, { start: '2000-01-01', end: '2100-12-31' }).errors, [])
  })

  it('вложенность глубже 50 уровней — ошибка; ровно 50 — можно', () => {
    const chain = (depth) => {
      const b = buildBaseline()
      b.works = Array.from({ length: depth }, (_, i) => ({ id: `n${i}`, no: String(i), code: '', workType: '', name: `Уровень ${i}`, start: '2027-01-01', end: '2027-02-01', page: 1, line: 100 + i, parentId: i ? `n${i - 1}` : null, mdSource: '| |' }))
      return I.parsePrototypeJson(b)
    }
    assert.deepEqual(chain(L.depth).errors, [])
    const r = chain(L.depth + 1)
    assert.equal(r.ok, false)
    assert.match(r.errors[0].message, /глубже 50/)
  })

  it('те же пределы действуют для MD (строка MD) и Excel (строка Excel)', () => {
    const at = specLines()
    const lines = buildMd().split('\n')
    lines[at[4] - 1] = `| 4 |  | 05-1 | ${long(L.name + 1)} | 01.02.2027 | 15.03.2027 |`
    const md = I.parseGprMarkdown(lines.join('\n'), { firstSheet: 21 })
    assert.equal(md.ok, false)
    assert.deepEqual(md.errors.map((e) => e.line), [at[4]])
    const head = ['ID строки', 'Наименование', 'Начало', 'Окончание']
    const xl = I.parseGprExcel(book({ График: [head, ['a b', 'Работа', '01.01.2027', '02.01.2027'], ['c', long(L.name + 1), '01.01.2027', '02.01.2027'], ['d', 'Работа', '01.01.1999', '02.01.2027']] }), { objectId: 'o' })
    assert.deepEqual(xl.errors.map((e) => e.line), [2, 3, 4])
  })
})

describe('Паспорт другого объекта отклоняется всегда', () => {
  const rows = dbRowsOf(I.parsePrototypeJson(buildBaseline()).rows)
  const passport = { object_id: 'obj-1', object_name: 'Тестовый квартал Ромашка', contract_no: 'ТГ-100200', revision_id: 'rev-1', revision_no: '1', fingerprint: 'abc' }
  const bytes = I.exportGprExcel({ rows, passport })

  it('checkAgainstObject: паспорт чужого объекта — жёсткий отказ reject, а не подтверждение', () => {
    const parsed = I.parseGprExcel(bytes, { objectId: 'obj-1' })
    const mine = I.checkAgainstObject(parsed, { objectId: 'obj-1', objectName: 'Не то имя', contractNumbers: ['Х-1'] })
    assert.deepEqual(mine, { needsConfirm: false, reject: false, reasons: [] })
    const foreign = I.checkAgainstObject(parsed, { objectId: 'obj-2', objectName: 'Тестовый квартал Ромашка', contractNumbers: ['ТГ-100200'] })
    assert.equal(foreign.reject, true)
    assert.equal(foreign.needsConfirm, false)
    assert.match(foreign.reasons[0], /другого объекта «Тестовый квартал Ромашка»/)
    // объект карточки не указан — сверить паспорт не с чем
    assert.equal(I.checkAgainstObject(parsed, { objectName: 'Тестовый квартал Ромашка' }).reject, true)
  })

  it('у файлов без паспорта reject не бывает: сверка по номеру и названию, как раньше', () => {
    const md = I.parseGprMarkdown(buildMd(), { firstSheet: 21 })
    const r = I.checkAgainstObject(md, { objectId: 'obj-2', contractNumbers: ['ТГ-1'] })
    assert.equal(r.reject, false)
    assert.equal(r.needsConfirm, true)
  })
})

describe('Мелкие исправления разбора и выгрузки', () => {
  it('строка baseline-data не объект — ошибка с номером, а не исключение', () => {
    for (const works of [[null], [1], ['x'], [[]], [{ id: 'a', name: 'Работа' }, null]]) {
      const r = I.parsePrototypeJson(JSON.stringify({ works }))
      assert.equal(r.ok, false, JSON.stringify(works))
      assert.equal(r.errors[0].line, works.findIndex((w) => !w || typeof w !== 'object' || Array.isArray(w)) + 1)
      assert.match(r.errors[0].message, /не является объектом/)
      assert.deepEqual(r.rows, [])
    }
    assert.doesNotThrow(() => I.parsePrototypeHtml('<script id="baseline-data">{"works":[null]}</script>'))
  })

  it('выгрузка сортирует строки по sort_no: порядок на входе на файл не влияет', () => {
    const rows = dbRowsOf(I.parsePrototypeJson(buildBaseline()).rows)
    const shuffled = [...rows].reverse()
    const passport = { object_id: 'o', revision_id: 'r', fingerprint: 'f' }
    const back = I.parseGprExcel(I.exportGprExcel({ rows: shuffled, passport }), { objectId: 'o' })
    assert.deepEqual(back.errors, [])
    assert.deepEqual(back.rows.map((r) => r.source_id), rows.map((r) => r.source_id))
    assert.equal(M.canonicalRows(back.rows), M.canonicalRows(rows))
    assert.equal(rows.length, 20)
  })

  it('книга с системой дат 1904: серийные даты читаются со сдвигом 1462 дня', () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['ID строки', 'Наименование', 'Начало', 'Окончание'],
      ['a', 'Работа', M.isoToDay('2027-01-04') + 25569 - 1462, M.isoToDay('2027-04-15') + 25569 - 1462],
    ]), 'График')
    wb.Workbook = { WBProps: { date1904: true } }
    const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
    const r = I.parseGprExcel(bytes, { objectId: 'o' })
    assert.deepEqual(r.errors, [])
    assert.deepEqual([r.rows[0].start, r.rows[0].end], ['2027-01-04', '2027-04-15'])
    // та же книга без признака 1904 читается по обычной системе
    const plain = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(plain, XLSX.utils.aoa_to_sheet([
      ['ID строки', 'Наименование', 'Начало', 'Окончание'], ['a', 'Работа', M.isoToDay('2027-01-04') + 25569, M.isoToDay('2027-04-15') + 25569],
    ]), 'График')
    const r2 = I.parseGprExcel(new Uint8Array(XLSX.write(plain, { type: 'array', bookType: 'xlsx' })), { objectId: 'o' })
    assert.deepEqual([r2.rows[0].start, r2.rows[0].end], ['2027-01-04', '2027-04-15'])
  })
})

describe('matchRevision: ступень 2 на крупных группах', () => {
  const letters = 'абвгдежзиклмнопрстуфхцчшэюя'
  const makeBase = (codes, per) => {
    const rnd = seeded(7)
    const word = () => Array.from({ length: 8 }, () => letters[Math.floor(rnd() * letters.length)]).join('')
    const vocab = [0, 1, 2].map(() => Array.from({ length: 10 }, word))
    const out = []
    for (let c = 0; c < codes; c++) {
      for (let i = 0; i < per; i++) out.push({ code: `K-${c}`, name: `${vocab[0][i % 10]} ${vocab[1][Math.floor(i / 10) % 10]} ${vocab[2][Math.floor(i / 100) % 10]}` })
    }
    return out
  }
  // В наименовании файла опечатка во втором слове: ступени 1 нечего сопоставлять, вся работа — на ступени 2.
  const withTypo = (name) => `${name.slice(0, 9)}я${name.slice(10)}`

  it('5 кодов × 1000 строк: все 5000 пар ступени 2 находятся быстро (раньше — минуты)', () => {
    const base = makeBase(5, 1000)
    const prev = base.map((r, i) => P(`k${i}`, String(i), r.code, r.name))
    const next = base.map((r, i) => N(`n${i}`, String(i), r.code, withTypo(r.name)))
    const t = Date.now()
    const m = M.matchRevision(prev, next, { stages: [] })
    const ms = Date.now() - t
    assert.equal(m.counts.step1, 0)
    assert.equal(m.counts.step2, 5000)
    assert.equal(m.counts.added + m.counts.removed, 0)
    assert.equal(m.step2Skipped, 0)
    m.pairs.forEach((p) => assert.equal(p.row_key, `k${p.source_id.slice(1)}`))
    assert.ok(ms < 3000, `ступень 2 заняла ${ms} мс`)
  })

  it('50 кодов × 100 и 700 кодов × 7 строк тоже сопоставляются целиком', () => {
    for (const [codes, per] of [[50, 100], [700, 7]]) {
      const base = makeBase(codes, per)
      const m = M.matchRevision(base.map((r, i) => P(`k${i}`, '', r.code, r.name)), base.map((r, i) => N(`n${i}`, '', r.code, withTypo(r.name))))
      assert.equal(m.counts.step2, codes * per)
    }
  })

  it('результат совпадает с полным перебором: кандидаты считаются с обеих сторон, строка с тремя кандидатами гасит чужие пары', () => {
    // n1 похожа на k1, k2 и k3 (по три правки); n2 — только на k3. По полному перебору пары нет ни у кого: у k3 два кандидата.
    // Усечение подсчёта, при котором n1 перестаёт считаться у k3, дало бы ложную пару n2 — k3.
    const base = 'абвгдежзиклмнопрстуфхцчшэюяабвгдежзиклмноп'.slice(0, 40)
    const sub = (str, at) => at.reduce((a, i) => `${a.slice(0, i)}ъ${a.slice(i + 1)}`, str)
    const k3 = sub(base, [20, 21, 22])
    const prev = [P('k1', '1', 'C', sub(base, [0, 1, 2])), P('k2', '2', 'C', sub(base, [10, 11, 12])), P('k3', '3', 'C', k3), P('k4', '4', 'C', 'Окраска стен огнезащитным составом')]
    const next = [N('n1', '1', 'C', base), N('n2', '2', 'C', sub(k3, [30])), N('n4', '4', 'C', 'Окраска стен огнезащитным составов')]
    const m = M.matchRevision(prev, next)
    assert.deepEqual(pairMap(m), { n4: 'k4' })
    assert.deepEqual(m.added.map((r) => r.source_id), ['n1', 'n2'])
    // без третьего кандидата пара появляется: n1 — только k1
    const m2 = M.matchRevision(prev.filter((r) => r.row_key !== 'k2' && r.row_key !== 'k3'), next.filter((r) => r.source_id !== 'n2'))
    assert.deepEqual(pairMap(m2), { n1: 'k1', n4: 'k4' })
  })

  // Длинные случайные наименования без пар: раньше 1000 × 1000 при ~311 символах считались 8,6 с, 2000 × 2000 — 27,7 с.
  const longNames = (groups, per, len, seed = 11) => {
    const rnd = seeded(seed)
    const str = (n) => Array.from({ length: n }, () => letters[Math.floor(rnd() * letters.length)]).join('')
    const prev = []
    const next = []
    for (let g = 0; g < groups; g++) {
      for (let i = 0; i < per; i++) {
        const name = str(len)
        prev.push(P(`k${g}-${i}`, '', `G${g}`, name))
        next.push(N(`n${g}-${i}`, '', `G${g}`, name))
      }
    }
    return { prev, next }
  }

  it('группа длинных наименований дороже бюджета не сопоставляется и не тормозит: строки идут в «новые» и «пропавшие»', () => {
    const { prev, next } = longNames(1, 1000, 311)
    const typo = next.map((r) => ({ ...r, name: `${r.name.slice(0, 20)}${r.name[20] === 'я' ? 'а' : 'я'}${r.name.slice(21)}` }))
    const t = Date.now()
    const m = M.matchRevision(prev, typo)
    const ms = Date.now() - t
    assert.equal(m.counts.step2, 0)
    assert.equal(m.step2Skipped, 2000)
    assert.equal(m.counts.added, 1000)
    assert.equal(m.counts.removed, 1000)
    assert.ok(ms < 3000, `${ms} мс`)
    // 2000 × 2000 — то же
    const big = longNames(1, 2000, 311, 5)
    const t2 = Date.now()
    assert.equal(M.matchRevision(big.prev, big.next.map((r) => ({ ...r, name: `${r.name}я` }))).step2Skipped, 4000)
    assert.ok(Date.now() - t2 < 3000)
  })

  it('группа ниже бюджета с теми же длинными наименованиями сопоставляется целиком', () => {
    const { prev, next } = longNames(1, 100, 311)
    const typo = next.map((r) => ({ ...r, name: `${r.name.slice(0, 20)}${r.name[20] === 'я' ? 'а' : 'я'}${r.name.slice(21)}` }))
    const m = M.matchRevision(prev, typo)
    assert.equal(m.counts.step2, 100)
    assert.equal(m.step2Skipped, 0)
  })

  it('общий бюджет: после исчерпания не берутся оставшиеся группы (дешёвые идут первыми)', () => {
    const { prev, next } = longNames(7, 270, 150)
    const typo = next.map((r) => ({ ...r, name: `${r.name.slice(0, 20)}${r.name[20] === 'я' ? 'а' : 'я'}${r.name.slice(21)}` }))
    const t = Date.now()
    const m = M.matchRevision(prev, typo)
    assert.equal(m.counts.step2, 6 * 270)
    assert.equal(m.step2Skipped, 2 * 270)
    assert.ok(Date.now() - t < 5000)
    assert.equal(M.STEP2_MAX_GROUP_COST, 200000000)
    assert.equal(M.STEP2_MAX_COST, 1000000000)
  })
})

// ———— Разбор по судейству, раунд 2 ————

const rowKindOf = (parsed, mdLine) => M.rowKind(parsed.rows.find((x) => x.md_line === mdLine))

describe('MD: соседние таблицы, колонтитулы и шапки не роняют разбор (случаи A–G)', () => {
  const at = specLines()
  const last = at[at.length - 1]
  const clean = I.parseGprMarkdown(buildMd(), { firstSheet: 21 })
  const insertAfter = (line, ...extra) => {
    const lines = buildMd().split('\n')
    lines.splice(line, 0, ...extra)
    return lines.join('\n')
  }
  const sameSheets = (r) => {
    for (const x of r.rows) assert.equal(x.sheet, clean.rows.find((c) => c.md_line === x.md_line).sheet, `строка MD ${x.md_line}`)
  }

  it('A: таблица подписей после графика — предупреждения с номерами строк, ok', () => {
    const r = I.parseGprMarkdown(insertAfter(last, '| Заказчик: | Подрядчик: |', '| ____ | ____ |'), { firstSheet: 21 })
    assert.deepEqual(r.errors, [])
    assert.equal(r.ok, true)
    assert.equal(r.rows.length, SPEC.length)
    assert.deepEqual(r.warnings.map((w) => w.line), [last + 1, last + 2])
    assert.match(r.warnings[0].message, /ячеек: 2/)
  })

  it('B: колонтитул листа между листами — разрыв, листы не сдвигаются', () => {
    const lines = buildMd().split('\n')
    lines[at[6] + 2] = '| Заказчик ____ | Подрядчик ____ |' // строки между 7-й и 8-й строкой графика (разрыв листа)
    lines[at[6] + 3] = '| Приложение № 3 к договору |'
    const r = I.parseGprMarkdown(lines.join('\n'), { firstSheet: 21 })
    assert.deepEqual(r.errors, [])
    assert.equal(r.sheet_groups, 3)
    sameSheets(r)
    assert.equal(r.rows.length, SPEC.length)
    assert.equal(r.warnings.length, 2)
    // внутри листа строка таблицы (колонтитул) лист не начинает (П2), а абзац без «|» — начинает
    const inside = I.parseGprMarkdown(insertAfter(at[1], '| Приложение № 3 к договору |'), { firstSheet: 21 })
    assert.deepEqual(inside.errors, [])
    assert.equal(inside.rows[2].sheet, 21)
    assert.deepEqual(inside.skipped_lines.map((x) => x.line), [at[1] + 1])
    const paragraph = I.parseGprMarkdown(insertAfter(at[1], 'Приложение № 3 к договору'), { firstSheet: 21 })
    assert.equal(paragraph.rows[2].sheet, 22)
  })

  it('C: двухстрочная шапка — абзац, шапка («№», «Начало работ», «Окончание работ») и продолжение шапки до и после неё', () => {
    const head = '| № | Вид работ | Код | | Наименование | Начало работ | Окончание работ |'
    const cont = '| № | вид | код | | наименование | | |'
    const base = (opts = {}) => buildMd({ head, ...opts }).split('\n')
    const lines = base()
    lines[48] = 'Срок выполнения'
    lines[50] = '| | | | | | | |'
    lines[51] = cont // после шапки (через служебную строку)
    const r = I.parseGprMarkdown(lines.join('\n'), { firstSheet: 21 })
    assert.deepEqual(r.errors, [])
    assert.deepEqual(r.warnings, [])
    assert.equal(r.rows.length, SPEC.length)
    sameSheets(r)
    // между листами: продолжение перед повторной шапкой и после неё (на месте разделителя)
    for (const [index, text] of [[at[7] - 4, cont], [at[7] - 2, cont]]) {
      const gap = base()
      gap[index] = text
      const g = I.parseGprMarkdown(gap.join('\n'), { firstSheet: 21 })
      assert.deepEqual(g.errors, [], text)
      assert.deepEqual(g.warnings, [])
      assert.equal(g.rows.length, SPEC.length)
      sameSheets(g)
    }
    // та же строка вдали от шапки (между строками работ) — обычная строка (П3: от 5 ячеек с наименованием это работа), а «№» не
    // № п/п: ошибка с номером строки, а не молчаливое «продолжение шапки»; листы остальных строк на месте
    const far = base()
    far[at[4] - 1] = cont
    const f = I.parseGprMarkdown(far.join('\n'), { firstSheet: 21 })
    assert.deepEqual(f.errors.map((e) => e.line), [at[4]])
    assert.equal(f.rows.length, SPEC.length - 1)
    sameSheets(f)
  })

  it('D: «График строительных работ» в перечне приложений без «#» — разбирается первая зона со строками', () => {
    const filler = Array.from({ length: 50 }, (_, i) => `Текст раздела, строка ${i + 1}`)
    const md = [
      '# Приложения', 'График строительных работ', '| Приложение | Название |', '| --- | --- |', '| 3 | График |', ...filler,
      '##### График строительных работ', '| № п/п | вид работ | код | | наименование | начало | окончание |', '| --- | --- | --- | --- | --- | --- | --- |',
      '| 1 |  | 01 |  | Работа А | 01.01.2027 | 02.01.2027 |', '| 2 |  | 02 |  | Работа Б | 03.01.2027 | 04.01.2027 |',
    ].join('\n')
    const r = I.parseGprMarkdown(md, { firstSheet: 1 })
    assert.deepEqual(r.errors, [])
    assert.equal(r.ok, true)
    assert.deepEqual(r.rows.map((x) => x.name), ['Работа А', 'Работа Б'])
    // и когда в первой зоне есть «похожая на работу» строка с ошибкой, а настоящий график ниже, — ошибки только настоящей зоны
    const withBad = md.replace('| 3 | График |', '| 3 |  | 03 |  | График | 31.02.2026 | 01.03.2026 |')
    const r2 = I.parseGprMarkdown(withBad, { firstSheet: 1 })
    assert.deepEqual(r2.errors, [])
    assert.equal(r2.rows.length, 2)
    // строк нет нигде — ошибки первой зоны, в которой они есть
    const none = I.parseGprMarkdown(['График строительных работ', '| 2а |  | 03 |  | График | 01.03.2026 | 02.03.2026 |', ...filler, '##### График строительных работ', 'пусто'].join('\n'))
    assert.equal(none.ok, false)
    assert.equal(none.rows.length, 0)
    assert.match(none.errors[0].message, /№ п\/п «2а»/)
    // нет нигде и ошибок нет — общее сообщение
    assert.match(I.parseGprMarkdown('##### График строительных работ\n\nпусто').errors[0].message, /нет строк таблицы/)
  })

  it('E: абзац с «|» в тексте — не таблица, без ошибок и разбора', () => {
    const r = I.parseGprMarkdown(insertAfter(at[2], 'Примечание: сроки | указаны | в днях | от начала работ | по договору'), { firstSheet: 21 })
    assert.deepEqual(r.errors, [])
    assert.equal(r.rows.length, SPEC.length)
  })

  it('F: шапка «Дата начала» / «Дата окончания» распознаётся, как в первой версии', () => {
    const r = I.parseGprMarkdown(buildMd({ head: '| № п/п | вид работ | код | | наименование | Дата начала | Дата окончания |' }), { firstSheet: 21 })
    assert.deepEqual(r.errors, [])
    assert.equal(r.rows.length, SPEC.length)
    assert.deepEqual(r.warnings, [])
    sameSheets(r)
    // шапка с первой ячейкой «№» (не вида 12)
    const r2 = I.parseGprMarkdown(buildMd({ head: '| № | вид | код | | наименование | Начало | Окончание |' }), { firstSheet: 21 })
    assert.deepEqual(r2.errors, [])
    sameSheets(r2)
  })

  it('G: строка «Итого» с датами — предупреждение, в график не входит, ok', () => {
    for (const total of ['|  |  |  |  | Итого | 08.07.2026 | 30.09.2028 |', '| 21 |  |  | **Всего:** | 08.07.2026 | 30.09.2028 |']) {
      const r = I.parseGprMarkdown(insertAfter(last, total), { firstSheet: 21 })
      assert.deepEqual(r.errors, [], total)
      assert.equal(r.ok, true)
      assert.equal(r.rows.length, SPEC.length)
      assert.equal(r.warnings.length, 1)
      assert.equal(r.warnings[0].line, last + 1)
      assert.match(r.warnings[0].message, /Итого/)
    }
    // работа с названием на «Итого…» без границы слова не отбрасывается
    const r = I.parseGprMarkdown(insertAfter(last, '| 21 |  |  | Итоговая приёмка | 08.07.2026 | 30.09.2028 |'), { firstSheet: 21 })
    assert.equal(r.rows.length, SPEC.length + 1)
  })

  it('строка работы без № п/п и без дат, но с кодом («Требует уточнения»), остаётся строкой графика', () => {
    assert.equal(clean.rows[10].code, '09.04.')
    assert.equal(clean.rows[10].start, null)
    assert.equal(clean.rows[10].pos_no, '')
  })

  it('находка раунда 1 остаётся закрытой: «2а» с датами и пятиячеечная строка с № п/п — ошибки, листы не сдвигаются', () => {
    const bad = buildMd().split('\n')
    bad[at[3] - 1] = '| 2а |  | 05 |  | Фасадные работы | 01.02.2027 | 30.09.2027 |'
    bad[at[5] - 1] = '| 5 |  | 05-10 | Монтаж утеплителя | 16.03.2027 |'
    const r = I.parseGprMarkdown(bad.join('\n'), { firstSheet: 21 })
    assert.equal(r.ok, false)
    assert.deepEqual(r.errors.map((e) => e.line), [at[3], at[5]])
    sameSheets(r)
    // дата-форма без календарной даты тоже строка работы с ошибкой даты, а не «продолжение шапки»
    const bad2 = buildMd().split('\n')
    bad2[at[3] - 1] = '|  |  | 05 |  | Фасадные работы | 31.02.2027 |  |'
    const r2 = I.parseGprMarkdown(bad2.join('\n'), { firstSheet: 21 })
    assert.deepEqual(r2.errors.map((e) => e.line), [at[3]])
  })
})

describe('Пределы gpr_norm_source и сверка с текстом миграции', () => {
  const L = M.GPR_LIMITS

  it('основание редакции прототипа длиннее 500 символов обрезается с предупреждением', () => {
    const b = buildBaseline()
    b.revision = `Первоначальное подписание ${'я'.repeat(600)}`
    const r = I.parsePrototypeJson(b)
    assert.equal(r.ok, true)
    assert.equal(Array.from(r.meta.revision_label).length, L.basisLabel)
    assert.ok(r.warnings.some((w) => /Основание редакции обрезан/.test(w.message)))
  })

  it('дата ДГП вне 2000…2100 не используется: предупреждение, окно подставит свою', () => {
    const md = buildMd().replace('12 марта 2026 г.', '12 марта 2126 г.')
    const r = I.parseGprMarkdown(md, { firstSheet: 21 })
    assert.equal(r.ok, true)
    assert.equal(r.meta.contract_date, null)
    assert.ok(r.warnings.some((w) => /Дата ДГП 12\.03\.2126/.test(w.message)))
    assert.equal(I.parseGprMarkdown(buildMd(), { firstSheet: 21 }).meta.contract_date, '2026-03-12')
    const b = buildBaseline()
    b.sourceLines['9'] = '12 марта 1999 г.'
    b.revision = 'Основание'
    const p = I.parsePrototypeJson(b)
    assert.equal(p.meta.contract_date, null)
  })

  it('идентификатор строки вида r<число>-… занят порталом — ошибка (для первой редакции база откажет)', () => {
    const b = buildBaseline()
    b.works[5].id = 'r1-5'
    for (const w of b.works) if (w.parentId === `a3-${specLines()[5]}`) w.parentId = 'r1-5'
    const r = I.parsePrototypeJson(b)
    assert.equal(r.ok, false)
    assert.deepEqual(r.errors.map((e) => e.line), [6])
    assert.match(r.errors[0].message, /занят порталом/)
    // из Excel такие ключи заменяются сгенерированными и ошибкой не бывают
    const xl = I.parseGprExcel(book({ График: [['ID строки', 'Наименование', 'Начало', 'Окончание'], ['r1-5', 'Работа', '01.01.2027', '02.01.2027']] }), { objectId: 'o' })
    assert.equal(xl.ok, true)
  })

  it('p_source: заголовок и основание обрезаются до 500 символов, номер ДГП — до 100', () => {
    const parsed = I.parsePrototypeJson(buildBaseline())
    const src = I.buildSourcePayload(parsed, { title: 'я'.repeat(700), basisLabel: 'ю'.repeat(700), contractNo: 'н'.repeat(150) })
    assert.deepEqual([src.title.length, src.basis_label.length, src.contract_no.length], [L.title, L.basisLabel, L.contractNo])
  })

  const MIGRATION = process.env.GPR_MIGRATION || fileURLToPath(new URL('../../migration/yandex/20270313_object_gpr.sql', import.meta.url))
  const sql = fs.existsSync(MIGRATION) ? fs.readFileSync(MIGRATION, 'utf8') : null

  it('GPR_LIMITS совпадают с числами в тексте миграции gpr_import (gpr_text, gpr_int, диапазоны, глубина)', {
    skip: sql ? false : 'нет migration/yandex/20270313_object_gpr.sql в этой ветке (его добавляет этап базы): сверка заработает после слияния веток; путь можно задать в GPR_MIGRATION',
  }, () => {
    const take = (re, what) => {
      const m = re.exec(sql)
      assert.ok(m, `в миграции не найдено: ${what} — формат проверки изменился, обновите сверку`)
      return m.slice(1).map((x) => (/^\d+$/.test(x) ? Number(x) : x))
    }
    const text = (arg, field) => take(new RegExp(`gpr_text\\(${arg} -> '${field}', (\\d+)`), `gpr_text ${field}`)[0]
    const checks = {
      sourceId: text('p_row', 'source_id'),
      name: text('p_row', 'name'),
      code: text('p_row', 'code'),
      posNo: text('p_row', 'pos_no'),
      workType: text('p_row', 'work_type'),
      mdText: text('p_row', 'md_text'),
      title: text('p_source', 'title'),
      contractNo: text('p_source', 'contract_no'),
      basisLabel: text('p_source', 'basis_label'),
      milestoneNo: take(/gpr_text\(e\.value -> 'no', (\d+), 'milestones\.no'/, 'milestones.no')[0],
      milestoneLabel: take(/gpr_text\(e\.value -> 'label', (\d+), 'milestones\.label'/, 'milestones.label')[0],
      sheet: take(/gpr_int\(p_row -> 'sheet', 1, (\d+)/, 'sheet')[0],
      mdLine: take(/gpr_int\(p_row -> 'md_line', 1, (\d+)/, 'md_line')[0],
      sortNo: take(/gpr_int\(p_row -> 'sort_no', 1, (\d+)/, 'sort_no')[0],
      depth: take(/t\.depth < (\d+)/, 'глубина')[0],
      milestones: take(/jsonb_array_length\(p_source -> 'milestones'\) > (\d+)/, 'число контрольных сроков')[0],
      sourceLines: take(/jsonb_object_keys\(p_source -> 'source_lines'\)\) > (\d+)/, 'число строк договора')[0],
      sourceLineKey: take(/char_length\(e\.key\) NOT BETWEEN 1 AND (\d+)/, 'ключ строки договора')[0],
      sourceLineText: take(/char_length\(e\.value #>> '\{\}'\) > (\d+)/, 'текст строки договора')[0],
    }
    for (const [key, value] of Object.entries(checks)) assert.equal(L[key], value, `GPR_LIMITS.${key}`)
    assert.equal(text('p_row', 'parent_source_id'), L.sourceId)
    assert.equal(take(/jsonb_array_length\(p_rows\) NOT BETWEEN 1 AND (\d+)/, 'число строк')[0], M.GPR_MAX_ROWS)
    const [from, to] = take(/v < DATE '(\d{4}-\d{2}-\d{2})' OR v > DATE '(\d{4}-\d{2}-\d{2})'/, 'годы дат')
    assert.deepEqual([from, to], [L.dateMin, L.dateMax])
    // ключи вида r<число>- первой редакции база отклоняет
    assert.match(sql, /x\.sid ~ '\^r\[0-9\]\+-'/)
  })
})

describe('Переводы строк и пробелы в текстовых полях', () => {
  it('прототип: «\\r\\n», «\\r», табуляции и двойные пробелы схлопываются в один пробел; повторная выгрузка даёт тот же набор', () => {
    const b = buildBaseline()
    b.works[4].name = 'А\r\nБ'
    b.works[5].name = 'x\ry'
    b.works[6].name = '  двойной   пробел\t'
    b.works[6].code = ' 05-10.1\n'
    b.works[6].no = ' 6 '
    const first = I.parsePrototypeJson(b)
    assert.deepEqual(first.errors, [])
    assert.deepEqual(first.rows.slice(4, 7).map((r) => r.name), ['А Б', 'x y', 'двойной пробел'])
    assert.equal(first.rows[6].code, '05-10.1')
    assert.equal(first.rows[6].pos_no, '6')
    const passport = { object_id: 'o', revision_id: 'r', fingerprint: 'f' }
    const back = I.parseGprExcel(I.exportGprExcel({ rows: dbRowsOf(first.rows), passport }), { objectId: 'o' })
    assert.deepEqual(back.errors, [])
    assert.equal(M.canonicalRows(back.rows), M.canonicalRows(first.rows))
    assert.deepEqual(back.rows.map((r) => r.name), first.rows.map((r) => r.name))
  })

  it('Excel: перевод строки, «_x000D_» и неразрывный пробел в ячейке не попадают в p_rows', () => {
    const head = ['ID строки', '№ п/п', 'Код', 'Вид работ', 'Наименование', 'Начало', 'Окончание']
    const bytes = book({
      График: [
        head,
        ['a', '1', 'К\n1', 'вид\tработ', 'А\r\nБ', '01.01.2027', '02.01.2027'],
        ['b', '2', '', '', 'x_x000D_y', '01.01.2027', '02.01.2027'],
        ['c', '3', '', '', 'неразрывный\u00A0пробел  и   двойной', '01.01.2027', '02.01.2027'],
      ],
    })
    const r = I.parseGprExcel(bytes, { objectId: 'o' })
    assert.deepEqual(r.errors, [])
    assert.deepEqual(r.rows.map((x) => x.name), ['А Б', 'x y', 'неразрывный пробел и двойной'])
    assert.equal(r.rows[0].code, 'К 1')
    assert.equal(r.rows[0].work_type, 'вид работ')
    const again = I.parseGprExcel(I.exportGprExcel({ rows: dbRowsOf(r.rows), passport: { object_id: 'o', revision_id: 'r', fingerprint: 'f' } }), { objectId: 'o' })
    assert.equal(M.canonicalRows(again.rows), M.canonicalRows(r.rows))
  })

  it('MD: наименование с лишними пробелами и тегом <br> — один пробел', () => {
    const r = I.parseGprMarkdown(['##### График строительных работ', '| 1 |  | 01 |  | **Работа**<br>  вторая   часть | 01.01.2027 | 02.01.2027 |'].join('\n'))
    assert.equal(r.rows[0].name, 'Работа вторая часть')
  })
})

// ———— Разбор по судейству, раунд 3: принципы П1–П7 строк MD ————

describe('MD: ни одна строка таблицы не пропадает молча и не начинает лист (П1–П7)', () => {
  const at = specLines()
  const last = at[at.length - 1]
  const clean = I.parseGprMarkdown(buildMd(), { firstSheet: 21 })
  const withLines = (patch) => {
    const lines = buildMd().split('\n')
    for (const [line, text] of Object.entries(patch)) lines[Number(line) - 1] = text
    return lines.join('\n')
  }
  // Листы строк, которых изменения не касались, остаются такими же, как в чистом разборе.
  const sheetsUnchanged = (r, touched) => {
    for (const x of r.rows) {
      if (touched.includes(x.md_line)) continue
      assert.equal(x.sheet, clean.rows.find((c) => c.md_line === x.md_line).sheet, `строка MD ${x.md_line}`)
    }
  }
  const where = (r, line) => ({
    row: r.rows.some((x) => x.md_line === line),
    error: r.errors.some((e) => e.line === line),
    skipped: r.skipped_lines.some((x) => x.line === line),
  })

  it('П1: каждая строка таблицы — служебная, работа, ошибка или пропуск с причиной; пропуски есть в warnings и skipped_lines', () => {
    const patch = {
      [at[1]]: '|  |  |  |  | **Отделочные работы** |  |  |', // раздел без № / кода / дат
      [at[2]]: '| | ОВ | ОВ | | Вентиляция | | |', // код без цифр
      [at[3]]: '| — |  |  |  | Работа с прочерками | — | — |',
      [at[4]]: '| 12 |  |  |  | Всего этажей: монтаж | 01.01.2027 | 02.01.2027 |',
      [at[5]]: '| 9 | 01.09 Работа склеена | 01.01.2027 | 01.02.2027 |', // склеенные ячейки
      [at[6]]: '| Итого |  |  |  |  | 08.07.2026 | 30.09.2028 |',
      [at[8]]: '| Подпись: ____ |',
      [at[9]]: '| 1 | 2 | 3 | Работа 01.01.2027 |', // № п/п в четырёх ячейках
      [at[10]]: '|  |  |  |  | Начало и окончание работ по этапу |  |  |',
      [at[11]]: '|  |  |  |  |  |  |  |', // пустая строка таблицы — без следа
      [at[12]]: '| а | б | в | г | д |', // пять ячеек без № п/п и дат
      [at[13]]: '| Иванов |  |  |  | Петров |', // пять ячеек без наименования
    }
    const r = I.parseGprMarkdown(withLines(patch), { firstSheet: 21 })
    const expected = {
      [at[1]]: 'row', [at[2]]: 'row', [at[3]]: 'row', [at[4]]: 'row', [at[5]]: 'error', [at[6]]: 'skipped', [at[8]]: 'skipped',
      [at[9]]: 'error', [at[10]]: 'row', [at[11]]: 'nothing', [at[12]]: 'error', [at[13]]: 'skipped',
    }
    for (const [line, kind] of Object.entries(expected)) {
      const w = where(r, Number(line))
      const got = Object.entries(w).filter(([, v]) => v).map(([k]) => k)
      assert.deepEqual(got, kind === 'nothing' ? [] : [kind], `строка MD ${line}: ${JSON.stringify(patch[line])}`)
    }
    assert.equal(r.ok, false) // ошибки есть
    assert.deepEqual(r.skipped_lines.map((x) => x.line), [at[6], at[8], at[13]])
    for (const x of r.skipped_lines) {
      assert.ok(x.reason.length > 5)
      assert.ok(r.warnings.some((w) => w.line === x.line && w.message.includes(x.reason)), `предупреждение о строке ${x.line}`)
    }
    assert.match(r.skipped_lines[0].reason, /Итого/)
    assert.match(r.skipped_lines[1].reason, /ячеек: 1/)
    // ни одна из подменённых строк не сдвинула листы остальных
    sheetsUnchanged(r, Object.keys(patch).map(Number))
    // каждая разобранная из подменённых строк осталась на своём листе, а не на следующем
    for (const line of [at[1], at[2], at[3], at[4]]) assert.equal(r.rows.find((x) => x.md_line === line).sheet, 21)
    assert.equal(r.rows.find((x) => x.md_line === at[10]).sheet, 22)
  })

  it('П3, A2: раздел без № п/п, кода и дат — строка работы «Требует уточнения»; листы следующих строк не сдвигаются', () => {
    const r = I.parseGprMarkdown(withLines({ [at[9]]: '|  |  |  |  | **Отделочные работы** |  |  |' }), { firstSheet: 21 })
    assert.deepEqual(r.errors, [])
    assert.deepEqual(r.skipped_lines, [])
    const row = r.rows.find((x) => x.md_line === at[9])
    assert.equal(row.name, 'Отделочные работы')
    assert.equal(M.rowKind(row), 'undated')
    assert.equal(row.sheet, 22)
    sheetsUnchanged(r, [at[9]])
    assert.equal(r.rows.length, SPEC.length)
  })

  it('П3, A3 и прочерки: код без цифр и «—» вместо пустых № п/п и дат — работа', () => {
    const r = I.parseGprMarkdown(withLines({ [at[2]]: '| | ОВ | ОВ | | Вентиляция | | |', [at[3]]: '| — |  |  |  | Работа | — | — |', [at[4]]: '| 5 | — | — | — | Другая работа | — | 01.02.2027 |' }), { firstSheet: 21 })
    assert.deepEqual(r.errors, [])
    const byLine = (l) => r.rows.find((x) => x.md_line === l)
    assert.deepEqual([byLine(at[2]).code, byLine(at[2]).work_type, byLine(at[2]).name], ['ОВ', 'ОВ', 'Вентиляция'])
    assert.deepEqual([byLine(at[3]).pos_no, byLine(at[3]).start, byLine(at[3]).end], ['', null, null])
    assert.equal(M.rowKind(byLine(at[3])), 'undated')
    assert.deepEqual([byLine(at[4]).code, byLine(at[4]).work_type, byLine(at[4]).start, byLine(at[4]).end], ['', '', null, '2027-02-01'])
    sheetsUnchanged(r, [at[2], at[3], at[4]])
  })

  it('П4, A1 и A6: склеенные ячейки и № п/п в четырёх ячейках — ошибки с номерами строк, листы не сдвигаются', () => {
    const r = I.parseGprMarkdown(withLines({
      [at[3]]: '| 9 | 01.09 Работа склеена | 01.01.2027 | 01.02.2027 |',
      [at[7]]: '| 1 | 2 | 3 | Работа 01.01.2027 |',
    }), { firstSheet: 21 })
    assert.deepEqual(r.errors.map((e) => e.line), [at[3], at[7]])
    assert.match(r.errors[0].message, /найдено 4/)
    sheetsUnchanged(r, [at[3], at[7]])
    assert.equal(r.rows.find((x) => x.md_line === at[8]).sheet, 22)
  })

  it('П5, A8: строка «Начало и окончание работ…» после первой шапки — работа, а не шапка; лист не начинает', () => {
    const r = I.parseGprMarkdown(withLines({ [at[4]]: '|  |  |  |  | Начало и окончание работ по этапу |  |  |' }), { firstSheet: 21 })
    assert.deepEqual(r.errors, [])
    const row = r.rows.find((x) => x.md_line === at[4])
    assert.equal(row.name, 'Начало и окончание работ по этапу')
    assert.equal(row.sheet, 21)
    sheetsUnchanged(r, [at[4]])
    assert.equal(r.sheet_groups, 3)
  })

  it('П6, G и A5: «Итого / Всего» (целиком или «… по …») — предупреждение, не работа и не ошибка; «Всего этажей: монтаж» — работа', () => {
    const totals = ['| Итого |  |  |  |  | 08.07.2026 | 30.09.2028 |', '|  |  |  |  | **Итого:** | 08.07.2026 | 30.09.2028 |', '| 21 |  |  |  | Всего | 08.07.2026 | 30.09.2028 |',
      '|  |  |  |  | Итого по этажам | 08.07.2026 | 30.09.2028 |', '| Всего по разделу: |  |  |  |  |  |  |']
    for (const total of totals) {
      const r = I.parseGprMarkdown(withLines({ [at[3]]: total }), { firstSheet: 21 })
      assert.deepEqual(r.errors, [], total)
      assert.equal(r.ok, true)
      assert.deepEqual(r.skipped_lines.map((x) => x.line), [at[3]], total)
      assert.equal(r.rows.length, SPEC.length - 1)
      sheetsUnchanged(r, [at[3]])
    }
    for (const work of ['| 12 |  |  |  | Всего этажей: монтаж | 01.01.2027 | 02.01.2027 |', '| 13 |  |  |  | Итоговая приёмка | 01.01.2027 | 02.01.2027 |', '|  |  |  |  | Всего по плану работ выполнено | 01.01.2027 | 02.01.2027 |']) {
      const r = I.parseGprMarkdown(withLines({ [at[3]]: work }), { firstSheet: 21 })
      const expectSkip = work.includes('Всего по плану')
      assert.equal(r.skipped_lines.length, expectSkip ? 1 : 0, work) // «Всего по …» — итог по определению П6
      assert.equal(r.rows.length, expectSkip ? SPEC.length - 1 : SPEC.length)
    }
  })

  it('П2: строка таблицы — разобранная, ошибочная, пропущенная, короткая, «Итого» — лист не начинает; абзац без «|» и пустая строка — начинают', () => {
    const noisy = [
      '| Подпись: ____ |',
      '| 1 | 2 | 3 | Работа 01.01.2027 |',
      '| Итого |  |  |  |  | 08.07.2026 | 30.09.2028 |',
      '|  |  |  |  |  |  |  |',
      '| Иванов |  |  |  | Петров |',
      '| — | — |',
    ]
    for (const [line, kind] of [[at[1], 'таблица'], [at[3], 'таблица']]) {
      const lines = buildMd().split('\n')
      lines.splice(line, 0, ...noisy)
      const r = I.parseGprMarkdown(lines.join('\n'), { firstSheet: 21 })
      assert.equal(r.sheet_groups, 3, kind)
      assert.deepEqual(r.rows.map((x) => x.sheet), clean.rows.map((x) => x.sheet), `после строки ${line}`)
    }
    for (const separator of ['', 'Страница', '##### График строительных работ']) {
      const lines = buildMd().split('\n')
      lines.splice(at[1], 0, separator)
      const r = I.parseGprMarkdown(lines.join('\n'), { firstSheet: 21 })
      assert.equal(r.sheet_groups, 4, JSON.stringify(separator))
      assert.equal(r.rows[2].sheet, 22)
    }
  })

  it('П5: повторная шапка с подписью первой шапки начинает лист, а шапка другого раздела — нет', () => {
    const lines = buildMd().split('\n')
    lines.splice(at[1], 0, HEAD_ROW)
    assert.equal(I.parseGprMarkdown(lines.join('\n'), { firstSheet: 21 }).sheet_groups, 4)
    const other = buildMd().split('\n')
    other.splice(at[1], 0, '| № | Этап | Раздел | Ответственный | Наименование | Дата начала | Дата окончания |')
    const r = I.parseGprMarkdown(other.join('\n'), { firstSheet: 21 })
    assert.equal(r.sheet_groups, 3) // не шапка, лист не начинает
    assert.deepEqual(r.errors.map((e) => e.line), [at[1] + 1]) // и не молчит: «№» вместо № п/п в строке работы
  })

  it('П7: чужой заголовок «#…» закрывает зону, если сразу за ним нет шапки с подписью первой шапки', () => {
    const tail = [
      'Примечание.', '', '# Приложение № 4. График проектных работ', '',
      '| № | Этап | Раздел | Ответственный | Наименование | Дата начала | Дата окончания |',
      '| 1 | Этап 1 |  |  | Проектирование | 01.01.2026 | 01.03.2026 |',
      '| 2 | Этап 2 |  |  | Экспертиза | 02.03.2026 | 01.05.2026 |',
    ]
    const lines = buildMd().split('\n')
    lines.splice(last, 0, ...tail)
    const r = I.parseGprMarkdown(lines.join('\n'), { firstSheet: 21 })
    assert.deepEqual(r.errors, [])
    assert.equal(r.ok, true)
    assert.equal(r.rows.length, SPEC.length)
    assert.ok(!r.rows.some((x) => /Проектирование|Экспертиза/.test(x.name)))
    assert.deepEqual(r.skipped_lines, [])
    // шапка с той же подписью сразу за чужим заголовком — это продолжение графика на следующей странице: строки входят, лист новый
    const same = buildMd().split('\n')
    same.splice(last, 0, '# Приложение № 3 (продолжение)', '', HEAD_ROW, '| 40 |  | 40 |  | Продолжение графика | 01.01.2029 | 01.02.2029 |')
    const s2 = I.parseGprMarkdown(same.join('\n'), { firstSheet: 21 })
    assert.deepEqual(s2.errors, [])
    assert.equal(s2.rows.length, SPEC.length + 1)
    assert.equal(s2.rows[SPEC.length].sheet, 24)
    // и через заголовок «График строительных работ» между ними
    const via = buildMd().split('\n')
    via.splice(last, 0, '# Приложение № 3 (продолжение)', '', '##### График строительных работ', HEAD_ROW, '| 40 |  | 40 |  | Продолжение графика | 01.01.2029 | 01.02.2029 |')
    assert.equal(I.parseGprMarkdown(via.join('\n'), { firstSheet: 21 }).rows.length, SPEC.length + 1)
    // абзац между чужим заголовком и шапкой — зона закрыта
    const para = buildMd().split('\n')
    para.splice(last, 0, '# Приложение № 4', 'Абзац.', HEAD_ROW, '| 40 |  | 40 |  | Чужая работа | 01.01.2029 | 01.02.2029 |')
    assert.equal(I.parseGprMarkdown(para.join('\n'), { firstSheet: 21 }).rows.length, SPEC.length)
  })

  it('на чистом разборе пропусков нет, пилотная форма (skipped_lines) пуста у всех источников', () => {
    assert.deepEqual(clean.skipped_lines, [])
    assert.deepEqual(I.parsePrototypeJson(buildBaseline()).skipped_lines, [])
    assert.deepEqual(I.parseGprExcel(book({ График: [['Наименование', 'Начало', 'Окончание'], ['Работа', '01.01.2027', '02.01.2027']] }), { objectId: 'o' }).skipped_lines, [])
  })
})

describe('Ступень 2: детерминизм и признак сохранения прежнего наименования', () => {
  const letters = 'абвгдежзиклмнопрстуфхцчшэюя'

  it('при превышении общего бюджета набор групп не зависит от порядка строк файла (равная стоимость — по ключу группы)', () => {
    const rnd = seeded(3)
    const str = (n) => Array.from({ length: n }, () => letters[Math.floor(rnd() * letters.length)]).join('')
    const prev = []
    const next = []
    for (let g = 0; g < 6; g++) {
      for (let i = 0; i < 650; i++) {
        const name = str(64)
        prev.push(P(`k${g}-${i}`, '', `G${g}`, name))
        next.push(N(`n${g}-${i}`, '', `G${g}`, `${name.slice(0, 20)}${name[20] === 'я' ? 'а' : 'я'}${name.slice(21)}`))
      }
    }
    const forward = M.matchRevision(prev, next)
    const backward = M.matchRevision([...prev].reverse(), [...next].reverse())
    assert.ok(forward.step2Skipped > 0, 'бюджет превышен')
    assert.equal(forward.step2Skipped, 1300)
    assert.equal(forward.counts.step2, 5 * 650)
    assert.equal(backward.step2Skipped, forward.step2Skipped)
    assert.deepEqual(pairMap(backward), pairMap(forward))
    // пропущена группа с наибольшим ключом
    assert.ok(forward.added.every((r) => r.source_id.startsWith('n5-')))
  })

  it('step2 и confirm: keepsPrevName — только для MD и HTML и только у строки с уточнённым наименованием', () => {
    const prev = [P('k1', '1', 'C-1', 'Монтаж кронштейнов', { name_clarified: true }), P('k2', '2', 'C-2', 'Монтаж утеплителя')]
    const next = [N('n1', '1', 'C-1', 'Монтаж крошштейнов'), N('n2', '2', 'C-2', 'Монтаж утеплитель')]
    const stages = [{ row_key: 'k1' }]
    for (const [format, keeps] of [['md', true], ['prototype', true], ['xlsx', false], [null, true]]) {
      const m = M.matchRevision(prev, next, { stages, format })
      assert.equal(m.counts.step2, 2)
      assert.equal(m.step2.find((p) => p.row_key === 'k1').keepsPrevName, keeps, String(format))
      assert.equal(m.step2.find((p) => p.row_key === 'k2').keepsPrevName, false)
      assert.deepEqual(m.confirm.map((c) => [c.row_key, c.keepsPrevName]), [['k1', keeps]])
    }
  })
})

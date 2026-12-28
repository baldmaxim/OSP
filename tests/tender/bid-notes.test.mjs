// Примечания к ВОР («В единичных расценках должно быть учтено: …») в кабинете подрядчика: разбор перечня под таблицей «КП»
// или внизу «Главного листа» (bidVor.js, readVorNotes), упаковка в список условий для базы и слияние условий нескольких
// ведомостей (bidNotes.js). Без базы и браузера.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { readBidFileBytes, readVorNotes, readMainConditions, NOTES_MAX } from '../../src/utils/bidVor.js'
import { NOTES_MARK, packConditions, unpackConditions, mergeConditions } from '../../src/utils/bidNotes.js'

function bytesOf(sheets) {
  const wb = XLSX.utils.book_new()
  for (const [name, aoa] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name)
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
}
const sheetOf = (aoa) => XLSX.utils.aoa_to_sheet(aoa)

const KP = [
  ['№ п/п', 'КОД', 'Наименование затрат', 'Ед. изм.', 'Объем по виду работ'],
  ['1', 'Р', 'Кладка стен', 'м3', 10],
  ['', 'Мат', 'Кирпич', 'шт', 4000],
  ['', '', 'ИТОГО с НДС'],
]
const HEAD = ['!!!!!! В единичных расценках должно быть учтено:']
const TITLE = 'В единичных расценках должно быть учтено'
const item = (n) => [`${n}.`, `Пункт перечня ${n}`]

describe('Примечания к ВОР: разбор книги', () => {
  it('перечень под «ИТОГО»: заголовок без «!!!!!!» и двоеточия, пункты без номеров; пустые строки в нём не обрывают список', () => {
    const r = readBidFileBytes(bytesOf({ 'КП': [...KP, [], HEAD, item(1), [], [], item(2)] }))
    assert.deepEqual(r.notes, { title: TITLE, items: ['Пункт перечня 1', 'Пункт перечня 2'] })
    assert.equal(r.structure.length, 2, 'перечень — не строки КП')
  })

  it('заголовок «Примечания:» — тоже перечень; три пустые строки подряд — конец', () => {
    const notes = readVorNotes(sheetOf([['Примечания:'], ['Уборка мусора'], [], [], [], ['Подпись']]))
    assert.deepEqual(notes, { title: 'Примечания', items: ['Уборка мусора'] })
  })

  it('в «КП» перечня нет — берётся с «Главного листа»; есть в обоих — из «КП»', () => {
    const main = [['Особые условия'], ['ГУ 5 %'], [], HEAD, ['Пункт главного листа']]
    const fallback = readBidFileBytes(bytesOf({ 'Главный лист': main, 'КП': KP }))
    assert.deepEqual(fallback.notes, { title: TITLE, items: ['Пункт главного листа'] })
    const own = readBidFileBytes(bytesOf({ 'Главный лист': main, 'КП': [...KP, HEAD, ['Пункт листа КП']] }))
    assert.deepEqual(own.notes, { title: TITLE, items: ['Пункт листа КП'] })
  })

  it('длинный перечень — не больше предела NOTES_MAX', () => {
    const rows = Array.from({ length: NOTES_MAX + 10 }, (_, i) => item(i + 1))
    const notes = readVorNotes(sheetOf([HEAD, ...rows]))
    assert.equal(NOTES_MAX, 60)
    assert.equal(notes.items.length, NOTES_MAX)
    assert.equal(notes.items.at(-1), `Пункт перечня ${NOTES_MAX}`)
  })

  it('конец перечня — анкета или особые условия; «повышение квалификации» в пункте список не обрывает', () => {
    const inner = 'Расходы на повышение квалификации персонала'
    for (const end of ['Квалификационная и контактная информация', 'Контактная информация', 'Особые условия']) {
      const notes = readVorNotes(sheetOf([HEAD, [inner], [end], ['Наименование контрагента']]))
      assert.deepEqual(notes.items, [inner], end)
    }
  })

  it('книга без примечаний (и с пустым перечнем) — ключа notes в разборе нет', () => {
    assert.equal('notes' in readBidFileBytes(bytesOf({ 'КП': KP })), false)
    assert.equal('notes' in readBidFileBytes(bytesOf({ 'КП': [...KP, HEAD] })), false)
    assert.equal(readVorNotes(sheetOf([['Примечание', 'Объём']])), null, 'подпись столбца без двоеточия — не перечень')
  })
})

describe('Примечания к ВОР: на «КП» — только под таблицей и не из столбца подрядчика', () => {
  // Разметка книги EstiMat: примечание контрагента — пятая колонка, среди тех, где ищется перечень.
  const head = ['№ п/п', 'КОД', 'Тип', 'Наименование затрат', 'Примечание (комментарии) от контрагента', 'Ед. изм.', 'Объем по виду работ']
  const work = (name) => ['1', 'Р', '', name, '', 'м3', 10]
  const total = ['', '', '', 'ИТОГО с НДС']
  const under = [[], HEAD, ['1.', '', '', 'Пункт под таблицей']]
  const notesOf = (rows) => readBidFileBytes(bytesOf({ 'КП': [head, ...rows] })).notes
  const real = { title: TITLE, items: ['Пункт под таблицей'] }

  it('название раздела и строка «Примечание:» внутри таблицы — не заголовок перечня', () => {
    for (const row of [['', '', '', 'Отходы должны быть учтены в расценке:'], ['Примечание:']]) {
      assert.deepEqual(notesOf([row, work('Кладка'), total, ...under]), real, row.join(' '))
      // Раздел после последней позиции, но до «Итого», — тоже таблица.
      assert.deepEqual(notesOf([work('Кладка'), row, ['', '', '', 'Прочее'], total, ...under]), real, row.join(' '))
      assert.equal(notesOf([row, work('Кладка'), total]), undefined, row.join(' '))
    }
  })

  it('замечание контрагента не становится заголовком перечня — ни в таблице, ни под ней', () => {
    const comment = ['', '', '', '', 'Стоимость доставки должна быть учтена:']
    assert.deepEqual(notesOf([work('Кладка'), comment, work('Стяжка'), total, ...under]), real)
    assert.deepEqual(notesOf([work('Кладка'), total, comment, ['', '', '', 'лишнее'], ...under]), real)
    assert.equal(notesOf([work('Кладка'), total, comment, ['', '', '', 'лишнее']]), undefined)
  })

  it('замечание контрагента рядом с перечнем не становится пунктом', () => {
    const rows = [work('Кладка'), total, HEAD, ['', '', '', '', 'не согласны'], ['1.', '', '', '', 'дорого', 'Пункт под таблицей']]
    assert.deepEqual(notesOf(rows), real)
  })

  it('«Итого» по разделам и не в столбце наименования: перечень ищется после конца всей таблицы', () => {
    const inner = ['', '', '', 'Примечания:']
    const bySection = [work('Кладка'), ['', '', '', 'Итого по разделу'], inner, work('Стяжка'), total, ...under]
    assert.deepEqual(notesOf(bySection), real)
    assert.deepEqual(notesOf([work('Кладка'), inner, work('Стяжка'), ['ИТОГО с НДС'], ...under]), real)
  })

  it('строки «Итого» нет — перечень после последней позиции', () => {
    assert.deepEqual(notesOf([['Примечания:'], work('Кладка'), ...under]), real)
  })

  it('столбец примечаний участника, поставщика, претендента, исполнителя — не «Примечание» отдела', () => {
    for (const who of ['участника', 'поставщика', 'претендента', 'исполнителя', 'подрядчика', 'контрагента']) {
      const r = readBidFileBytes(bytesOf({
        'КП': [['№ п/п', 'КОД', 'Наименование затрат', 'Объем', `Примечание ${who}`], ['1', 'Р', 'Кладка', 5, 'чужое']],
      }))
      assert.equal('note' in r.structure[0], false, who)
    }
  })
})

describe('Примечания к ВОР: соседство с особыми условиями и длина', () => {
  it('перечень вплотную под «Особыми условиями»: условия кончаются на его заголовке, в примечаниях — один раз', () => {
    for (const title of [HEAD[0], 'Примечания', 'Примечания к ВОР:']) {
      const main = [['Особые условия'], ['ГУ 5 %'], [title], ['Уборка мусора']]
      assert.deepEqual(readMainConditions(sheetOf(main)), ['ГУ 5 %'], title)
      const r = readBidFileBytes(bytesOf({ 'Главный лист': main, 'КП': KP }))
      assert.deepEqual([r.conditions, r.notes.items], [['ГУ 5 %'], ['Уборка мусора']], title)
    }
  })

  it('условие со словами «должна быть учтена» без вида заголовка условия не обрывает', () => {
    const rows = ['Доставка должна быть учтена в цене', 'Гарантия 60 мес.']
    assert.deepEqual(readMainConditions(sheetOf([['Особые условия'], ...rows.map((row) => [row])])), rows)
  })

  it('длинные «Тип», «Примечание», пункт и заголовок перечня обрезаются с «…»; позиции и объёмы те же', () => {
    const long = (n) => 'я'.repeat(n)
    const name = `Кладка ${long(2500)}`
    const book = (workType, note, title, item) => readBidFileBytes(bytesOf({
      'КП': [['№ п/п', 'КОД', 'Тип', 'Наименование затрат', 'Объем', 'Примечание'], ['1', 'Р', workType, name, 7, note],
        ['', '', '', 'ИТОГО'], [`!${title}`], [item]],
    }))
    const full = book(long(200), long(2000), `Должно быть учтено ${long(981)}`, long(1000))
    assert.deepEqual([full.structure[0].workType, full.structure[0].note, full.notes.items[0]], [long(200), long(2000), long(1000)])
    assert.equal(full.notes.title.length, 1000, 'по пределу — без обрезки')
    const over = book(long(201), long(2001), `Должно быть учтено ${long(982)}`, long(1001))
    assert.deepEqual([over.structure[0].workType, over.structure[0].note, over.notes.items[0]],
      [`${long(199)}…`, `${long(1999)}…`, `${long(999)}…`])
    assert.deepEqual([over.notes.title.length, over.notes.title.at(-1)], [1000, '…'])
    assert.deepEqual([over.works, over.structure[0].name], [full.works, name])
    assert.equal(over.works[0].volume, 7)
  })
})

// Воспроизведённые случаи: по всей книге — и условия, и примечания. Условия договора не должны пропадать.
describe('Примечания к ВОР: заголовок сильный и слабый, условия не теряются', () => {
  const COND = ['ГУ 5 %', 'Доставка должна быть учтена в цене', 'Гарантия 60 мес.', 'Аванс не предусмотрен']
  const column = (rows) => rows.map((row) => [row])
  const main = (...rows) => [['Особые условия'], ...rows]
  const read = (mainRows, kpRows = KP) => {
    const r = readBidFileBytes(bytesOf({ ...(mainRows ? { 'Главный лист': mainRows } : {}), 'КП': kpRows }))
    return [r.conditions, r.notes]
  }
  const real = (...items) => ({ title: TITLE, items })

  it('«должна быть учтена» без вида заголовка — условие, а не начало перечня; настоящий перечень ниже читается', () => {
    assert.deepEqual(read(main(...column(COND))), [COND, undefined])
    assert.deepEqual(read(main(...column(COND), [], [], [], [], HEAD, ['Уборка мусора'])), [COND, real('Уборка мусора')])
  })

  it('строка анкеты «… должны быть учтены в цене (да/нет)» — не заголовок', () => {
    const form = [['Квалификационная и контактная информация'], ['Все налоги должны быть учтены в цене (да/нет)'], ['ИНН']]
    assert.deepEqual(read(main(['ГУ 5 %'], [], ...form)), [['ГУ 5 %'], undefined])
  })

  it('та же фраза под «ИТОГО» на «КП» не прячет настоящий перечень', () => {
    const rows = [...KP, ['Все работы должны быть учтены в цене договора'], [], HEAD, ['Охрана']]
    assert.deepEqual(read(null, rows), [[], real('Охрана')])
  })

  it('слабый заголовок внутри условий: все строки остаются условиями и примечаниями не повторяются', () => {
    const rows = ['ГУ 5 %', 'В цене должно быть учтено:', 'доставка до корпуса 3', 'Гарантия 60 мес.']
    assert.deepEqual(read(main(...column(rows))), [rows, undefined])
    assert.deepEqual(read(main(...column(rows)), [...KP, HEAD, ['Охрана']]), [rows, real('Охрана')])
  })

  it('сильный заголовок важнее слабого, найденного раньше', () => {
    const rows = [...KP, ['В цене должно быть учтено:'], ['не тот'], [], [], [], HEAD, ['Охрана']]
    assert.deepEqual(read(null, rows), [[], real('Охрана')])
    assert.deepEqual(read([['В цене должно быть учтено:'], ['не тот'], [], [], [], HEAD, ['Охрана']]), [[], real('Охрана')])
  })

  it('перечень, оборвавший условия, при своём перечне «КП»: чего в «КП» нет — дописано следом', () => {
    const rows = main(['ГУ 5 %'], ['Примечания:'], ['Уборка мусора'], ['Охрана'])
    assert.deepEqual(read(rows, [...KP, HEAD, ['охрана'], ['Вывоз грунта']]),
      [['ГУ 5 %'], real('охрана', 'Вывоз грунта', 'Уборка мусора')])
  })

  it('поправлен только перечень «КП», на «Главном листе» прежний: показывается один перечень «КП»', () => {
    const rows = main(['ГУ 5 %'], [], HEAD, ['Уборка мусора раз в неделю'], ['Охрана'])
    assert.deepEqual(read(rows, [...KP, HEAD, ['Уборка мусора ежедневно'], ['Охрана']]),
      [['ГУ 5 %'], real('Уборка мусора ежедневно', 'Охрана')])
  })

  it('те же пункты с другими номерами на двух листах не повторяются', () => {
    const rows = main(['ГУ 5 %'], ['Примечания:'], ['1. Уборка мусора'], ['2.1) Охрана'], ['3. Склад'])
    assert.deepEqual(read(rows, [...KP, HEAD, ['4) Уборка мусора'], ['Охрана']]),
      [['ГУ 5 %'], real('4) Уборка мусора', 'Охрана', '3. Склад')])
  })

  it('строка анкеты «Примечания» на «Главном листе» ничего не добавляет к перечню «КП»', () => {
    const form = [['Квалификационная и контактная информация'], ['Примечания'], ['Контактное лицо'], ['ИНН']]
    assert.deepEqual(read(main(['ГУ 5 %'], [], ...form), [...KP, HEAD, ['Охрана']]), [['ГУ 5 %'], real('Охрана')])
  })

  it('пункт, начинающийся с «Итого», не обрывает перечень под таблицей', () => {
    const items = ['Мусор', 'Итого в КП указывать с НДС', 'Склад']
    assert.deepEqual(read(null, [...KP, HEAD, ...column(items)]), [[], real(...items)])
  })

  it('перечень, оборвавший условия, читается из их колонок: текст левее не прячет его', () => {
    const rows = [['', 'Особые условия'], ['', 'ГУ 5 %'], ['п.', HEAD[0]], ['п.', 'Уборка мусора']]
    assert.deepEqual(read(rows), [['ГУ 5 %'], real('Уборка мусора')])
  })

  it('строки «Итого» нет: пункт «Всего…» — не итог, перечень на месте', () => {
    const table = KP.slice(0, -1)
    for (const head of [HEAD[0], 'В единичных расценках должно быть учтено:']) {
      assert.deepEqual(read(null, [...table, [head], ['Всего три корпуса: учесть каждый'], ['Охрана']]),
        [[], real('Всего три корпуса: учесть каждый', 'Охрана')], head)
    }
  })

  it('перечень между последней позицией и «ИТОГО» читается, «ИТОГО» — не пункт', () => {
    const rows = [...KP.slice(0, -1), HEAD, ['Охрана'], ['', '', 'ИТОГО с НДС'], ['1', '', 'Наличие авансирования']]
    assert.deepEqual(read(null, rows), [[], real('Охрана')])
  })

  it('строки «Итого» нет: замыкающий раздел «… должны быть учтены в расценке» — не перечень', () => {
    const section = [['', '', 'Отходы должны быть учтены в расценке'], ['', '', 'Прочее']]
    assert.deepEqual(read(null, [...KP.slice(0, -1), ...section]), [[], undefined])
    assert.deepEqual(read(null, [...KP.slice(0, -1), ...section, [], HEAD, ['Охрана']]), [[], real('Охрана')])
  })

  it('материалы без кода и итог раздела в первой колонке: «Примечания:» внутри таблицы не собирает её строки', () => {
    const rows = [KP[0], KP[1], ['Итого по разделу 1'], ['', '', 'Примечания:'], ['', '', 'Кирпич', 'шт', 100], ['', '', 'ИТОГО']]
    assert.deepEqual(read(null, rows), [[], undefined])
  })
})

describe('Примечания к ВОР: список условий базы и показ', () => {
  const notes = { title: TITLE, items: ['Уборка мусора', 'Охрана'] }

  it('упаковка: после условий — заголовок с отметкой, за ним пункты; распаковка возвращает то же', () => {
    const packed = packConditions(['ГУ 5 %'], notes)
    assert.deepEqual(packed, ['ГУ 5 %', NOTES_MARK + TITLE, 'Уборка мусора', 'Охрана'])
    assert.equal(NOTES_MARK, '!!!!!! ')
    assert.deepEqual(unpackConditions(packed), { conditions: ['ГУ 5 %'], notes })
    assert.deepEqual(unpackConditions(packConditions([], notes)), { conditions: [], notes })
  })

  it('без примечаний список прежний и ключа notes нет — в том числе у разбора прежней версии', () => {
    for (const none of [undefined, null, { title: TITLE, items: [] }]) assert.deepEqual(packConditions(['ГУ 5 %'], none), ['ГУ 5 %'])
    assert.deepEqual(packConditions(undefined, undefined), [])
    assert.deepEqual(unpackConditions(['ГУ 5 %']), { conditions: ['ГУ 5 %'] })
    assert.deepEqual(unpackConditions(null), { conditions: [] })
  })

  it('слияние ведомостей: одинаковые условия и пункты — по одному разу, разные заголовки — разными блоками', () => {
    const merged = mergeConditions([
      { parsed: { conditions: ['ГУ 5 %', 'Гарантия 60 мес.'], notes } },
      { parsed: { conditions: ['Гарантия 60 мес.', 'ГУ 5 %'], notes: { title: TITLE, items: ['Охрана', 'Вывоз мусора'] } } },
      { parsed: { notes: { title: 'Примечания', items: ['Охрана'] } } },
      { parsed: {} },
    ])
    assert.deepEqual(merged, {
      conditions: ['Гарантийное удержание 5 %', 'Гарантия 60 мес.'],
      notes: [{ title: TITLE, items: ['Уборка мусора', 'Охрана', 'Вывоз мусора'] }, { title: 'Примечания', items: ['Охрана'] }],
    })
    assert.deepEqual(mergeConditions([]), { conditions: [], notes: [] })
  })

  it('«ГУ» словами — только отдельным словом в начале строки', () => {
    const rows = ['ГУ в размере 5 %', 'ГУ: 5 %', 'Размер ГУ — 5 %', 'ГУП «Мосводосток»']
    assert.deepEqual(mergeConditions([{ parsed: { conditions: rows } }]).conditions,
      ['Гарантийное удержание в размере 5 %', 'Гарантийное удержание: 5 %', 'Размер ГУ — 5 %', 'ГУП «Мосводосток»'])
  })
})

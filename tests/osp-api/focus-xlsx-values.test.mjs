// Нормализация значений выгрузки «Контур.Фокус» (server/osp-api/src/lib/focus/values.js): деньги по лексеме без Number,
// даты (серийные с учётом 1904 и строки), идентификаторы с ведущими нулями, текст и отметки. Данные вымышленные.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import {
  DIGITS_LOST, ID_SPECS, INVALID, checkLines, cleanText, dateValue, decodeOoxmlEscapes, identifierValue, integerValue, isValidOgrn,
  moneyValue, normalizeLabel, parseDecimal, serialToDate, textValue,
} from '../../server/osp-api/src/lib/focus/values.js'
import { canonicalMoney } from '../../server/osp-api/src/lib/focus/focusData.js'
import { INN_A, INN_IP, INN_LEADING_ZERO, KPP_A, OGRN_A, OGRNIP_A, fakeOgrn13 } from './lib/focus-xlsx-builder.mjs'

const num = (text) => ({ kind: 'number', text })
const txt = (text) => ({ kind: 'text', text })
const EMPTY = { kind: 'empty', text: '' }

describe('деньги: каноническая десятичная строка без Number', () => {
  const k = { thousands: true }
  it('примеры из задания', () => {
    assert.equal(moneyValue(num('327500'), k), '327500000')
    assert.equal(moneyValue(txt('1250,40')), '1250.40')
    assert.equal(moneyValue(txt('1,5'), k), '1500')
    assert.equal(moneyValue(num('0.0004'), k), '0.4')
    assert.equal(moneyValue(txt('-12'), k), '-12000')
    assert.equal(moneyValue(EMPTY, k), null)
    assert.equal(moneyValue(num('0'), k), '0')
  })
  it('сдвиг точки один раз: знаков дроби max(0, исходные − 3)', () => {
    assert.equal(moneyValue(num('1.2345'), k), '1234.5')
    assert.equal(moneyValue(num('1.234'), k), '1234')
    assert.equal(moneyValue(num('1.2'), k), '1200')
    assert.equal(moneyValue(txt('1,5000'), k), '1500.0', 'нули записи справа сохраняются: знаков дроби 4 − 3 = 1')
    assert.equal(moneyValue(num('0.000123'), k), '0.123')
    assert.equal(moneyValue(num('1250.40'), {}), '1250.40')
  })
  it('нуль: «-0» → «0», ведущие нули убираются, нулевое значение с дробью — «0»', () => {
    assert.equal(moneyValue(num('-0'), k), '0')
    assert.equal(moneyValue(num('0.00'), k), '0')
    assert.equal(moneyValue(txt('007'), {}), '7')
    assert.equal(moneyValue(txt('-0,5'), {}), '-0.5')
  })
  it('лексема за пределами точного Number записывается без потерь', () => {
    assert.equal(moneyValue(num('123456789012345678.91'), {}), '123456789012345678.91')
    assert.equal(moneyValue(num('9007199254740993'), {}), '9007199254740993')
    assert.equal(moneyValue(num('9007199254740993'), k), '9007199254740993000')
  })
  it('экспонента из исходной лексемы', () => {
    assert.equal(moneyValue(num('1.5E-2'), {}), '0.015')
    assert.equal(moneyValue(num('1.5e-2'), k), '15')
    assert.equal(moneyValue(num('1.50E+3'), {}), '1500')
    assert.equal(moneyValue(num('1E+3'), {}), '1000')
    assert.equal(moneyValue(num('-2.5E3'), {}), '-2500')
  })
  it('шум записи double у числовой ячейки округляется до 15 значащих цифр (точность Excel)', () => {
    assert.equal(moneyValue(num('1234.5678900000001'), k), '1234567.89')
    assert.equal(moneyValue(num('1234.5600000000002'), k), '1234560')
    assert.equal(moneyValue(num('0.30000000000000004'), {}), '0.3')
    assert.equal(moneyValue(num('-0.30000000000000004'), {}), '-0.3')
    assert.equal(moneyValue(num('0.30000000000000004'), k), '300')
    assert.equal(moneyValue(num('0.99999999999999999'), {}), '1', 'перенос в старший разряд')
    assert.equal(moneyValue(num('2.499999999999995'), {}), '2.5', 'половина — от нуля')
    assert.equal(moneyValue(num('-2.499999999999995'), {}), '-2.5')
    assert.equal(moneyValue(num('2.499999999999994'), {}), INVALID, 'округление вниз не даёт короткой дроби')
  })
  it('шум не округляется: текст, 18+ значащих цифр и дробь, остающаяся длинной после округления', () => {
    assert.equal(moneyValue(txt('0.30000000000000004'), {}), INVALID, 'текстовая ячейка — строго')
    assert.equal(moneyValue(txt('1234,5678900000001'), k), INVALID)
    assert.equal(moneyValue(num('0.300000000000000044'), {}), INVALID, '18 значащих цифр')
    assert.equal(moneyValue(num('1234.56789000000001'), k), INVALID)
    assert.equal(moneyValue(num('0.1234567'), {}), INVALID, '7 знаков при ≤15 цифрах — не шум')
    assert.equal(moneyValue(num('0.123456789012345'), {}), INVALID, 'после округления дробь всё ещё длинная')
    assert.equal(moneyValue(num('1E-999'), {}), INVALID)
    assert.equal(moneyValue(num(`0.${'0'.repeat(5000)}1`), {}), INVALID)
    assert.equal(moneyValue(num('9007199254740993'), {}), '9007199254740993', 'целое — точный путь, без округления')
    assert.equal(moneyValue(num('123456789012345678.91'), {}), '123456789012345678.91', 'точный путь: дробь в пределах, цифр больше 17 не мешает')
  })
  it('суммы с копейками через double (рубли/1000 и рубли×0.001) читаются без ложных ошибок', () => {
    let seed = 12345
    const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    for (let i = 0; i < 20_000; i++) {
      const kopecks = Math.floor(next() * 1e11) + 1
      const want = canonicalMoney((kopecks / 100).toFixed(2))
      assert.equal(moneyValue(num(String(kopecks / 100 / 1000)), k), want, `${kopecks} копеек: /1000`)
      assert.equal(moneyValue(num(String((kopecks / 100) * 0.001)), k), want, `${kopecks} копеек: ×0.001`)
    }
  })
  it('текст: группы через пробел/U+00A0/U+202F, дробь через «,» или «.»', () => {
    assert.equal(moneyValue(txt('1 234 567,50'), {}), '1234567.50')
    assert.equal(moneyValue(txt('1\u00a0234\u00a0567.5'), {}), '1234567.5')
    assert.equal(moneyValue(txt('12\u202f345'), {}), '12345')
    assert.equal(moneyValue(txt('  -327 500  '), k), '-327500000')
  })
  it('суффиксы «руб.», «руб», «₽» отбрасываются; масштаб тыс. руб применяется к числу', () => {
    assert.equal(moneyValue(txt('150 000 руб.'), {}), '150000')
    assert.equal(moneyValue(txt('150\u00a0000,50\u00a0руб'), {}), '150000.50')
    assert.equal(moneyValue(txt('100₽'), {}), '100')
    assert.equal(moneyValue(txt('-1,5 Руб.'), k), '-1500')
  })
  it('иные записи — ошибка поля', () => {
    for (const bad of ['1,234.56', '1.234,56', '1 23', '12 3456', '1e3', 'abc', '₽ 100', '100 рублей', '100 тыс. руб', 'руб.', '+5', '--5', '', '.', '1,', '- 5', '1,2,3', 'NaN', '−5']) {
      if (bad === '') continue
      assert.equal(moneyValue(txt(bad), {}), INVALID, JSON.stringify(bad))
    }
    for (const bad of ['NaN', 'INF', '1,5', '1e', '--1', '1E99999', '1' + '0'.repeat(60)]) {
      assert.equal(moneyValue(num(bad), {}), INVALID, JSON.stringify(bad))
    }
    assert.equal(moneyValue({ kind: 'bool', text: '1' }, {}), INVALID)
  })
})

describe('целые числа', () => {
  it('число и текст, группы и нулевая дробь', () => {
    assert.equal(integerValue(num('12')), 12)
    assert.equal(integerValue(num('1.2E1')), 12)
    assert.equal(integerValue(num('12.0')), 12)
    assert.equal(integerValue(txt('1 234')), 1234)
    assert.equal(integerValue(txt('7,00')), 7)
    assert.equal(integerValue(num('0')), 0)
    assert.equal(integerValue(num('-0')), 0)
    assert.equal(integerValue(EMPTY), null)
  })
  it('дробное, отрицательное и нечисло — ошибка; границы года', () => {
    for (const bad of ['12.5', '-1', 'abc', '1e400']) assert.equal(integerValue(num(bad)), INVALID, bad)
    assert.equal(integerValue(txt('1,5')), INVALID)
    assert.equal(integerValue(num('1989'), { min: 1990, max: 2100 }), INVALID)
    assert.equal(integerValue(num('2101'), { min: 1990, max: 2100 }), INVALID)
    assert.equal(integerValue(num('2024'), { min: 1990, max: 2100 }), 2024)
    assert.equal(integerValue(num('99999999999999999999')), INVALID)
  })
})

describe('даты', () => {
  it('серийные номера: система 1900 и граница 1900', () => {
    assert.equal(serialToDate(44197), '2021-01-01')
    assert.equal(serialToDate(25569), '1970-01-01')
    assert.equal(serialToDate(1), '1900-01-01')
    assert.equal(serialToDate(59), '1900-02-28')
    assert.equal(serialToDate(60), INVALID, 'несуществующее 29.02.1900')
    assert.equal(serialToDate(61), '1900-03-01')
    assert.equal(serialToDate(0), INVALID)
    assert.equal(serialToDate(-5), INVALID)
    assert.equal(serialToDate(44197.75), '2021-01-01', 'время суток отбрасывается')
  })
  it('система 1904: 0 — 01.01.1904, смещение 1462 дня', () => {
    assert.equal(serialToDate(0, true), '1904-01-01')
    assert.equal(serialToDate(44197 - 1462, true), '2021-01-01')
    assert.equal(dateValue(num('42735'), { date1904: true }), '2021-01-01')
    assert.equal(dateValue(num('42735'), { date1904: false }), '2016-12-31')
  })
  it('совпадает с XLSX.SSF.parse_date_code на всём диапазоне', () => {
    for (const date1904 of [false, true]) {
      for (let serial = date1904 ? 0 : 61; serial < 80000; serial += 37) {
        const p = XLSX.SSF.parse_date_code(serial, { date1904 })
        const want = `${String(p.y).padStart(4, '0')}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`
        const got = serialToDate(serial, date1904)
        if (p.y > 2100) assert.equal(got, INVALID)
        else assert.equal(got, want, `serial ${serial}, 1904=${date1904}`)
      }
    }
  })
  it('строки ДД.ММ.ГГГГ, ГГГГ-ММ-ДД и ГГГГ-ММ-ДДTчч:мм:сс', () => {
    assert.equal(dateValue(txt('05.03.2019')), '2019-03-05')
    assert.equal(dateValue(txt(' 2019-03-05 ')), '2019-03-05')
    assert.equal(dateValue(txt('2019-03-05T10:20:30')), '2019-03-05')
    assert.equal(dateValue(txt('2019-03-05T10:20')), '2019-03-05')
    assert.equal(dateValue(txt('2019-03-05T10:20:30.123Z')), '2019-03-05')
    assert.equal(dateValue(txt('2019-03-05T10:20:30+03:00')), '2019-03-05')
    assert.equal(dateValue(txt('29.02.2020')), '2020-02-29')
    assert.equal(dateValue(EMPTY), null)
  })
  it('неверные даты и записи', () => {
    for (const bad of ['31.02.2020', '29.02.2019', '00.01.2020', '32.01.2020', '01.13.2020', '1.1.2020', '2020/01/01', '2019-03-05T25:00', '01.01.1799', '01.01.2101', 'вчера', '44197', '2019-3-5']) {
      assert.equal(dateValue(txt(bad)), INVALID, bad)
    }
    assert.equal(dateValue(num('abc')), INVALID)
    assert.equal(dateValue(num('1E400')), INVALID)
    assert.equal(dateValue(num('1000000')), INVALID, 'за 2100 годом')
    assert.equal(dateValue(num('-100')), INVALID)
  })
})

describe('идентификаторы', () => {
  const inn = ID_SPECS.inn
  const zero = '0'.repeat(10)
  it('текст: пробельные знаки убираются, ведущие нули сохраняются', () => {
    assert.deepEqual(identifierValue(txt(INN_LEADING_ZERO), inn), { value: INN_LEADING_ZERO, raw: INN_LEADING_ZERO, error: null })
    const spaced = `${INN_A.slice(0, 4)}\u00a0${INN_A.slice(4, 7)} ${INN_A.slice(7)}\u202f`
    assert.equal(identifierValue(txt(spaced), inn).value, INN_A)
    assert.equal(identifierValue(txt(INN_IP), inn).value, INN_IP)
    assert.equal(identifierValue(EMPTY, inn).value, null)
    assert.equal(identifierValue(txt('   '), inn).value, null)
  })
  it('текст с ошибкой — invalid, число цифр не «теряется»', () => {
    assert.equal(identifierValue(txt('123456789'), inn).error, INVALID)
    assert.equal(identifierValue(txt(INN_A.slice(0, 9) + '0'), inn).error, INVALID, 'контрольная цифра')
    assert.equal(identifierValue(txt('99ab000011'), inn).error, INVALID)
  })
  it('число: нули — только из явного формата ячейки', () => {
    const lost = String(Number(INN_LEADING_ZERO))
    assert.equal(identifierValue(num(lost), inn, 10).value, INN_LEADING_ZERO, 'формат 0000000000')
    assert.equal(identifierValue(num(lost), inn, 0).error, DIGITS_LOST)
    assert.equal(identifierValue(num(lost), inn, 5).error, DIGITS_LOST, 'формата с нулями меньше нужного — цифры всё ещё потеряны')
    assert.equal(identifierValue(num(INN_A), inn).value, INN_A)
    assert.equal(identifierValue(num('99'), inn).error, DIGITS_LOST)
    assert.equal(identifierValue(num('12345678901'), inn).error, DIGITS_LOST, '11 цифр — потерян ноль у 12-значного')
    assert.equal(identifierValue(num('1.5'), inn).error, INVALID)
    assert.equal(identifierValue(num('-77'), inn).error, INVALID)
    assert.equal(identifierValue(num('1' + '0'.repeat(13)), inn).error, INVALID, 'длиннее допустимого')
    assert.equal(identifierValue(num(INN_A + '.0'), inn).value, INN_A)
    assert.equal(identifierValue(num(zero), inn, 10).error, INVALID)
  })
  it('КПП: цифры и латинские буквы в 5–6 знаках, регистр приводится к заглавному', () => {
    const kpp = ID_SPECS.kpp
    assert.equal(identifierValue(txt(KPP_A), kpp).value, KPP_A)
    assert.equal(identifierValue(txt('7701 01 001'), kpp).value, KPP_A)
    assert.equal(identifierValue(txt('7701ab001'), kpp).value, '7701AB001')
    assert.equal(identifierValue(txt('770101'), kpp).error, INVALID)
    assert.equal(identifierValue(txt('000000000'), kpp).error, INVALID)
    assert.equal(identifierValue(num('77010100'), kpp).error, DIGITS_LOST)
    assert.equal(identifierValue(num('77010100'), kpp, 9).value, '077010100')
    assert.equal(identifierValue(num('123456789'), kpp).value, '123456789')
  })
  it('ОГРН 13 и ОГРНИП 15: контрольная цифра', () => {
    assert.ok(isValidOgrn(OGRN_A))
    assert.ok(isValidOgrn(OGRNIP_A))
    assert.ok(!isValidOgrn(OGRN_A.slice(0, 12) + String((Number(OGRN_A[12]) + 1) % 10)))
    assert.ok(!isValidOgrn('1'.repeat(14)))
    assert.ok(!isValidOgrn('0'.repeat(13)))
    assert.ok(!isValidOgrn(null))
    const ogrn = ID_SPECS.ogrn
    assert.equal(identifierValue(num(OGRN_A), ogrn).value, OGRN_A)
    assert.equal(identifierValue(num(OGRNIP_A), ogrn).value, OGRNIP_A)
    assert.equal(identifierValue(num('12345678901234'), ogrn).error, DIGITS_LOST)
    const lowLeading = fakeOgrn13('000000000001')
    assert.equal(identifierValue(num(String(Number(lowLeading))), ogrn, 13).value, lowLeading)
  })
})

describe('текст и отметки', () => {
  it('parseDecimal: пустое и мусор', () => {
    assert.equal(parseDecimal(''), null)
    assert.equal(parseDecimal('.'), null)
    assert.equal(parseDecimal('e5'), null)
    assert.deepEqual(parseDecimal('5.'), { negative: false, digits: '5', scale: 0 })
  })
  it('cleanText: переводы строк, управляющие знаки, края', () => {
    assert.equal(cleanText('  а\r\nб\rв\u0000г\tд  '), 'а\nб\nвг\tд')
    assert.equal(cleanText('\u00a0 \n'), null)
    assert.equal(cleanText(''), null)
    assert.equal(textValue(num('12')), '12')
    assert.equal(textValue(num('12'), { allowNumber: false }), INVALID)
    assert.equal(textValue({ kind: 'bool', text: '1' }), INVALID)
  })
  it('_xHHHH_ декодируются, «_x005F_» — подчёркивание', () => {
    assert.equal(decodeOoxmlEscapes('а_x000D__x000A_б'), 'а\r\nб')
    assert.equal(decodeOoxmlEscapes('_x005F_x0041_'), '_x0041_')
    assert.equal(decodeOoxmlEscapes('без'), 'без')
  })
  it('отметки: по строкам, без пустых, порядок сохраняется; пусто — []', () => {
    assert.deepEqual(checkLines(EMPTY), [])
    assert.deepEqual(checkLines(txt(' Первая \r\n\r\n  \nВторая\rТретья  ')), ['Первая', 'Вторая', 'Третья'])
    assert.equal(checkLines(num('5')), INVALID)
  })
  it('заголовки: регистр, «ё», пробельные знаки', () => {
    assert.equal(normalizeLabel('  Отчётный\u00a0ГОД\n по   финансам '), 'отчетный год по финансам')
    assert.equal(normalizeLabel('Баланс,\u202fтыс.\u00a0руб'), 'баланс, тыс. руб')
  })
})

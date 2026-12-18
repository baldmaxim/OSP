// Мелкие общие функции реестра и карточки договора, вынесенные из ContractsPage.jsx: краткое ФИО (formatPersonShortName),
// генподрядный коэффициент (gpMarkup), подпись процента (formatPercent) и дата ДД.ММ.ГГГГ (formatDateRu). Поведение — как было в реестре.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { formatPersonShortName, shortPersonName } from '../../src/utils/personName.js'
import { formatPercent, gpMarkup } from '../../src/utils/contractAmounts.js'
import { formatDateRu } from '../../src/utils/contractDates.js'

describe('formatPersonShortName: «Фамилия И.О.» для таблицы', () => {
  it('полное ФИО — фамилия и инициалы без пробела между ними', () => {
    assert.equal(formatPersonShortName('Юристова Юлия Юрьевна'), 'Юристова Ю.Ю.')
    assert.equal(formatPersonShortName('  Правова   Анна  Сергеевна '), 'Правова А.С.', 'лишние пробелы сжимаются')
    assert.equal(formatPersonShortName('ёлкина ольга петровна'), 'ёлкина О.П.', 'фамилия — как написана, инициалы — заглавные')
  })

  it('«Фамилия Имя» — один инициал', () => {
    assert.equal(formatPersonShortName('Ёлкина Ольга'), 'Ёлкина О.')
  })

  it('уже сокращённое — как есть', () => {
    assert.equal(formatPersonShortName('Иванов И.И.'), 'Иванов И.И.')
    assert.equal(formatPersonShortName('Россолов И.'), 'Россолов И.')
    assert.equal(formatPersonShortName('Egorova O.Yu.'), 'Egorova O.Yu.')
  })

  it('пусто и «—» — «—»; одно слово — как есть', () => {
    assert.equal(formatPersonShortName(''), '—')
    assert.equal(formatPersonShortName(null), '—')
    assert.equal(formatPersonShortName(undefined), '—')
    assert.equal(formatPersonShortName('   '), '—')
    assert.equal(formatPersonShortName('—'), '—')
    assert.equal(formatPersonShortName('Иванов'), 'Иванов')
  })

  it('shortPersonName другого экрана не тронут: «Иванов И. И.» с пробелами', () => {
    assert.equal(shortPersonName('Костомаров Дмитрий Викторович'), 'Костомаров Д. В.')
  })
})

describe('gpMarkup: ДГП / ДП, в процентах', () => {
  it('100 млн генподряда против 93 млн подряда', () => {
    assert.equal(gpMarkup({ contract_amount: 93000000, gp_amount: 100000000 }).toFixed(1), '107.5')
    assert.equal(gpMarkup({ contract_amount: '200', gp_amount: '100' }), 50, 'суммы-строки тоже считаются')
  })

  it('сумма подряда — по применённой ПСДЦ, иначе ручная', () => {
    assert.equal(gpMarkup({ contract_amount: 50, psdc_total: 200, gp_amount: 300 }), 150)
  })

  it('нет ДГП, нет суммы подряда или она нулевая — null', () => {
    assert.equal(gpMarkup({ contract_amount: 100 }), null)
    assert.equal(gpMarkup({ contract_amount: 100, gp_amount: null }), null)
    assert.equal(gpMarkup({ contract_amount: 100, gp_amount: 0 }), null)
    assert.equal(gpMarkup({ gp_amount: 100 }), null)
    assert.equal(gpMarkup({ contract_amount: 0, gp_amount: 100 }), null)
    assert.equal(gpMarkup({ contract_amount: 100, gp_amount: 'abc' }), null)
    assert.equal(gpMarkup(null), null)
  })
})

describe('formatPercent: одна цифра после запятой', () => {
  it('русская запятая и знак процента', () => {
    assert.equal(formatPercent(107.5), '107,5%')
    assert.equal(formatPercent(100), '100,0%')
    assert.equal(formatPercent(0), '0,0%')
    assert.equal(formatPercent(107.46), '107,5%', 'округление до десятых')
  })

  it('разряды тысяч — неразрывным пробелом', () => {
    assert.equal(formatPercent(1050), '1\u00a0050,0%')
  })

  it('нет значения — null', () => {
    assert.equal(formatPercent(null), null)
    assert.equal(formatPercent(undefined), null)
  })

  it('вместе с gpMarkup: «% ГП 107,5%»', () => {
    assert.equal(formatPercent(gpMarkup({ contract_amount: 93000000, gp_amount: 100000000 })), '107,5%')
    assert.equal(formatPercent(gpMarkup({ contract_amount: 100 })), null)
  })
})

describe('formatDateRu: ISO → ДД.ММ.ГГГГ', () => {
  it('дата и дата со временем', () => {
    assert.equal(formatDateRu('2026-12-18'), '18.12.2026')
    assert.equal(formatDateRu('2026-01-05T10:30:00Z'), '05.01.2026')
  })

  it('пусто и не дата — null (подставляет «—» вызывающий)', () => {
    assert.equal(formatDateRu(''), null)
    assert.equal(formatDateRu(null), null)
    assert.equal(formatDateRu(undefined), null)
    assert.equal(formatDateRu('не дата'), null)
  })
})

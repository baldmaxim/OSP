// Строки разобранной выгрузки «Контур.Фокус» для тестов сверки и воркера: такая же форма, как у результата parseFocusWorkbook
// (row, inn, kpp, ogrn, name, fullName, values, errors). Все значения вымышленные.

// Строка результата разбора с переопределениями; values.company / .finance мерджатся поверх образца, остальное заменяется целиком.
export function fileRow(over = {}) {
  const { values: v = {}, ...rest } = over
  return {
    row: 2, inn: null, innRaw: null, kpp: null, ogrn: null, name: 'ООО «Тест»', fullName: null, errors: [],
    values: {
      company: { status: 'Действует', registeredOn: '2015-01-01', liquidatedOn: null, okvedCode: '41.20', okvedName: 'Строительство', smeCategory: null, staff: 10, authorizedCapital: '10000', otherInfo: null, ...v.company },
      checks: v.checks ?? [{ text: 'Активность в течение года', tone: 'positive' }],
      finance: { year: 2025, revenue: '1500000', netProfit: '-12000', balance: '327500000', ...v.finance },
      arbitration: v.arbitration ?? { defendant: { count: 1, amount: '100000' }, plaintiff: { count: 0, amount: null } },
      enforcement: v.enforcement ?? { count: 0, amount: null },
    },
    ...rest,
  }
}

// Успешный результат разбора книги из строк.
export const parsedBook = (rows, over = {}) => ({
  ok: true, sheet: 'Список организаций', columns: {}, warnings: [], missingOptional: [], stats: { sheetRows: rows.length + 1, cells: 0, blankRows: 0 }, rows, ...over,
})

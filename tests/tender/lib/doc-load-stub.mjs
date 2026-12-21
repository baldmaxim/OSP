// Подмена адреса загрузки документа для стенда реестра договоров: стенд открывается по /index.html, а реестр решает, восстанавливать ли
// вид при обновлении страницы (F5), по тому, что документ загружен с типом reload по адресу самого реестра
// (performance.getEntriesByType('navigation')[0]: type и name). Подменяется только name — адрес «документа»; type остаётся настоящим
// (page.reload() даёт reload, page.goto — navigate). Использование: page.addInitScript(stubDocumentPath, '/contracts/registry').
// Функция самодостаточна: Playwright передаёт её в страницу текстом.
export function stubDocumentPath(path) {
  const real = performance.getEntriesByType.bind(performance)
  performance.getEntriesByType = (type) => (type === 'navigation'
    ? real(type).map((entry) => new Proxy(entry, {
      get: (target, key) => {
        if (key === 'name') return `${location.origin}${path}`
        const value = target[key]
        return typeof value === 'function' ? value.bind(target) : value
      },
    }))
    : real(type))
}

// Подмена маршрутов загрузки файла заявки в Signal для стенда (server/osp-api/src/routes/signalUpload.js): включается вместе с сервером
// сверки (?signal=1, signal-fake.js) параметром ?signalUpload=1. Без него маршрутов загрузки нет (404) — значка «Экспортировать в
// Signal» у файлов заявки нет, как на сервере без загрузки.
//   signalUpload=1      — контекст есть у заявок dcr-2 и dcr-3 (договор ID 2080 и 2083), у прочих — 404;
//   signalUploadLink=1  — у договора уже есть ссылка Signal (строка «Сейчас: … будет заменена»);
//   signalUploadOff=1   — загрузка выключена на сервере (контекст — 503);
//   signalUploadNoChoice=1 — база без 20270312: в контексте linkChoice: false (отметки «Привязать к договору» нет);
//   signalUploadNoFiles=1  — база без 20270403: в контексте filesList: false, маршрут файлов — 503 (окно его не вызывает);
//   signalUploadFilesFail=1 — маршрут файлов отвечает 500 (чтение сорвалось): окно пишет «Список файлов недоступен», загрузка работает.
// Загрузка с link: false — итог «uploaded»: ссылка договора в подделке не меняется.
// Дерево папок объекта: «Альфа» → «1», «2», «10», «11», «Акты», «Договоры» (→ «ДП СУ2-001»), «Много папок» (105 подпапок, вторая страница
// по курсору «k1…»). Порядок — как отдаёт сервер (числа как числа): окно его не меняет. Файлы папки — отдельным маршрутом /upload/files
// (только имя и расширение): в «Договорах» есть «ДП СУ2-001.pdf» (то же имя, что у выгружаемого файла), в «Актах» — «Акт 1, 2, 10», чертёж,
// таблица и файл без расширения. Список /upload/folders файлов не содержит.
// Ответы на загрузку — очередь window.__signalUpload.next (тест кладёт { status, body } через page.evaluate); пусто — успех
// «linked». hold — следующий ответ на загрузку ждёт window.__signalUpload.release(). Журнал запросов — window.__signal.calls.
const params = new URLSearchParams(window.location.search)

if (params.get('signal') && params.get('signalUpload') === '1' && window.__signal) {
  const api = window.__signal
  const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  const DATA_AT = api.dataAt
  const CONTRACTS = { 'dcr-2': { id: 'k-dcr-2', displayId: 2080, recordType: 'dp' }, 'dcr-3': { id: 'k-dcr-3', displayId: 2083, recordType: 'dp' } }
  const LINK = params.get('signalUploadLink') === '1' ? 'https://signal.su10.ru/folder/00000000-0000-4000-8000-000000000903' : null
  const OFF = params.get('signalUploadOff') === '1'
  const CHOICE = params.get('signalUploadNoChoice') !== '1'
  const FILES_LIST = params.get('signalUploadNoFiles') !== '1'
  const FILES_FAIL = params.get('signalUploadFilesFail') === '1'
  const MANY = Array.from({ length: 105 }, (_, i) => ({ nodeId: uuid(1000 + i), name: `Раздел ${i + 1}`, path: `Альфа / Много папок / Раздел ${i + 1}`, hasChildren: false }))
  const TREE = {
    '': [{ nodeId: uuid(901), name: 'Альфа', path: 'Альфа', hasChildren: true }],
    [uuid(901)]: [
      ...['1', '2', '10', '11'].map((n, i) => ({ nodeId: uuid(905 + i), name: n, path: `Альфа / ${n}`, hasChildren: false })),
      { nodeId: uuid(902), name: 'Акты', path: 'Альфа / Акты', hasChildren: false },
      { nodeId: uuid(903), name: 'Договоры', path: 'Альфа / Договоры', hasChildren: true },
      { nodeId: uuid(909), name: 'Много папок', path: 'Альфа / Много папок', hasChildren: true },
    ],
    [uuid(903)]: [{ nodeId: uuid(904), name: 'ДП СУ2-001', path: 'Альфа / Договоры / ДП СУ2-001', hasChildren: false }],
    [uuid(909)]: MANY,
  }
  const FILES = {
    [uuid(903)]: [{ name: 'ДП СУ2-001.pdf', ext: 'pdf' }, { name: 'Реестр договоров.xlsx', ext: 'xlsx' }],
    [uuid(902)]: [
      { name: 'Акт 1.pdf', ext: 'pdf' }, { name: 'Акт 2.pdf', ext: 'pdf' }, { name: 'Акт 10.pdf', ext: 'pdf' }, { name: 'Схема узла.dwg', ext: 'dwg' },
      { name: 'Смета.xlsx', ext: 'xlsx' }, { name: 'Пояснительная записка', ext: '' },
    ],
  }
  const CURSOR = (id) => `k1\u001fключ\u001f${id}`
  const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } })
  const up = window.__signalUpload = {
    next: [],
    links: Object.fromEntries(Object.keys(CONTRACTS).map((k) => [k, LINK])),
    // Ответы на чтение списка папок вне очереди ({ status, body }): отказ курсора, сбой чтения.
    foldersNext: [],
    holding: false,
    gate: null,
    hold() { up.holding = true },
    release() { up.holding = false; up.gate?.(); up.gate = null },
  }
  const route = (method, re, run) => api.routes.push({ method, re, run })
  const contractOf = (m) => CONTRACTS[decodeURIComponent(m[1])]

  route('GET', /^\/api\/signal\/requests\/([^/]+)\/upload$/, ({ match }) => {
    if (OFF) return json(503, { error: 'Загрузка в Signal недоступна', code: 'upload_unavailable' })
    const c = contractOf(match)
    if (!c) return json(404, { error: 'Не найдено', code: 'not_found' })
    const link = up.links[decodeURIComponent(match[1])]
    return json(200, { contract: c, current: link ? { path: 'Альфа / Договоры / ДП СУ2-001' } : null, signalLink: link, dataAt: DATA_AT, linkChoice: CHOICE, filesList: FILES_LIST })
  })
  route('GET', /^\/api\/signal\/requests\/([^/]+)\/upload\/folders$/, ({ match, query }) => {
    if (!contractOf(match)) return json(404, { error: 'Не найдено', code: 'not_found' })
    const queued = up.foldersNext.shift()
    if (queued) return json(queued.status, queued.body)
    const parent = query.get('parentId') || ''
    const all = TREE[parent] || []
    const after = query.get('after')
    // Страницы по 100: курсор — «k1», ключ и id последней строки; курсор другого вида — 400 (как база после 20270403).
    if (after && !after.startsWith('k1\u001f')) return json(400, { error: 'Неверный запрос', code: 'invalid' })
    const from = after ? all.findIndex((n) => n.nodeId === after.slice(-36)) + 1 : 0
    const page = all.slice(from, from + 100)
    return json(200, { items: page, next: from + 100 < all.length ? CURSOR(page.at(-1).nodeId) : null })
  })
  route('GET', /^\/api\/signal\/requests\/([^/]+)\/upload\/files$/, ({ match, query }) => {
    if (!contractOf(match)) return json(404, { error: 'Не найдено', code: 'not_found' })
    if (!FILES_LIST) return json(503, { error: 'Список файлов недоступен', code: 'files_unavailable' })
    if (FILES_FAIL) return json(500, { error: 'Внутренняя ошибка', code: 'internal' })
    return json(200, { items: FILES[query.get('parent') || ''] || [], more: false })
  })
  route('POST', /^\/api\/signal\/requests\/([^/]+)\/upload$/, async ({ match, body }) => {
    const c = contractOf(match)
    if (!c) return json(404, { error: 'Не найдено', code: 'not_found' })
    if (up.holding) await new Promise((resolve) => { up.gate = resolve })
    const queued = up.next.shift()
    if (queued) return json(queued.status, queued.body)
    const itemId = uuid(950 + api.calls.length)
    const url = `https://signal.su10.ru/folder/${body.parentNodeId}/items/${itemId}`
    if (body.link === false) return json(200, { status: 'uploaded', itemId, url, repeated: false, contract: { id: c.id, displayId: c.displayId }, conflict: null })
    up.links[decodeURIComponent(match[1])] = url
    return json(200, { status: 'linked', itemId, url, repeated: false, contract: { id: c.id, displayId: c.displayId }, conflict: null })
  })
}

// Подмена маршрутов загрузки файла заявки в Signal для стенда (server/osp-api/src/routes/signalUpload.js): включается вместе с сервером
// сверки (?signal=1, signal-fake.js) параметром ?signalUpload=1. Без него маршрутов загрузки нет (404) — значка «Экспортировать в
// Signal» у файлов заявки нет, как на сервере без загрузки.
//   signalUpload=1      — контекст есть у заявок dcr-2 и dcr-3 (договор ID 2080 и 2083), у прочих — 404;
//   signalUploadLink=1  — у договора уже есть ссылка Signal (строка «Сейчас: … будет заменена»);
//   signalUploadOff=1   — загрузка выключена на сервере (контекст — 503);
//   signalUploadNoChoice=1 — база без 20270312: в контексте linkChoice: false (отметки «Привязать к договору» нет).
// Загрузка с link: false — итог «uploaded»: ссылка договора в подделке не меняется.
// Дерево папок объекта: «Альфа» → «Договоры» (→ «ДП СУ2-001»), «Акты»; файлов в ответах нет (только папки).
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
  const TREE = {
    '': [{ nodeId: uuid(901), name: 'Альфа', path: 'Альфа', hasChildren: true }],
    [uuid(901)]: [
      { nodeId: uuid(902), name: 'Акты', path: 'Альфа / Акты', hasChildren: false },
      { nodeId: uuid(903), name: 'Договоры', path: 'Альфа / Договоры', hasChildren: true },
    ],
    [uuid(903)]: [{ nodeId: uuid(904), name: 'ДП СУ2-001', path: 'Альфа / Договоры / ДП СУ2-001', hasChildren: false }],
  }
  const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } })
  const up = window.__signalUpload = {
    next: [],
    links: Object.fromEntries(Object.keys(CONTRACTS).map((k) => [k, LINK])),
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
    return json(200, { contract: c, current: link ? { path: 'Альфа / Договоры / ДП СУ2-001' } : null, signalLink: link, dataAt: DATA_AT, linkChoice: CHOICE })
  })
  route('GET', /^\/api\/signal\/requests\/([^/]+)\/upload\/folders$/, ({ match, query }) => {
    if (!contractOf(match)) return json(404, { error: 'Не найдено', code: 'not_found' })
    return json(200, { items: TREE[query.get('parentId') || ''] || [], next: null })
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

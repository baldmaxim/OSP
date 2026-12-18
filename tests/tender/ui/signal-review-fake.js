// Надстройка стенда карточки (signal-stand.html, page=card) для окна сверки Signal: два договора, которых нет в signal-card-fake.js
// (tests/tender/signal-review-dialog.test.mjs). Включается параметром ?sigReview=1; без него и без ?signal=… ничего не делает, состояния
// других договоров и тестов не меняются.
//   ctr-17 (ДП) — у ссылки противоречие (conflict:number_mismatch); сервер предложил другую папку, которую при подтверждении отклоняет
//          409 hard_conflict (поле refuse в signal-fake.js);
//   ctr-24 (ДС) — ссылки нет; предложена папка допсоглашения: у кандидата флаг kind_mismatch (подтвердить можно, ответ несёт warning).
// Остальное окно берёт из signal-fake.js (ctr-2…ctr-8: предложения, ссылка с предложением, предупреждение корпуса у ДС ctr-3) и
// signal-card-fake.js (ctr-14, ctr-18…ctr-21, ctr-30: состояния текущей ссылки).
const params = new URLSearchParams(window.location.search)
const api = window.__signal

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const folder = (n, path) => ({ nodeId: uuid(n), path, files: 4 })
const linkOf = (n) => `https://signal.su10.ru/folder/${uuid(n)}`

if (api && params.get('signal') && params.get('sigReview') === '1') {
  const contracts = () => window.__fakeDb?.contracts || []
  const place = (id, link, patch) => {
    const c = contracts().find((x) => x.id === id)
    if (!c) return
    c.signal_link = link
    api.set(id, { link, ...patch })
  }
  place('ctr-17', linkOf(3017), {
    state: 'conflict', reason: 'number_mismatch', node: folder(3017, 'корп.8 / ДП 91-26'),
    candidates: [{ status: 'open', node: folder(3117, 'корп.8 / ДП 17-26 (черновик)'), reasons: ['number'], flags: [], refuse: 'hard_conflict' }],
  })
  place('ctr-24', null, {
    state: 'suggested', reason: 'candidates', node: null,
    candidates: [{ status: 'open', node: folder(3124, 'корп.8 / ДП 23-26 / ДС 24-26'), reasons: ['ds_number'], flags: ['kind_mismatch'] }],
  })
}

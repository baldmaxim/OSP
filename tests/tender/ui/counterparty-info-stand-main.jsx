// Стенд «Окно контрагента» (CounterpartyInfoModal): имя контрагента в строке-заглушке реестра договоров открывает окно.
// Своя точка входа (counterparty-info-stand.html): общий стенд main.jsx не правится. Данные — seed.js (?cpCard=1: «Подрядчик 01» с
// НДС, примечанием, аффилированным «Подрядчик 02», договором П-15/26 с двумя ДС, договором Т-7 второй стороной и договором Л-3,
// прикреплённым вручную; ?cpContacts=1 — контакт «Сапаров Ержан Болатович»); роль — fake-role.jsx (asRole, noView).
//   cp=<id>       — какого контрагента открывает имя (по умолчанию cp-1);
//   open=1        — окно открыто сразу (без щелчка по имени);
//   preview=1     — окну передана уже известная запись контрагента (шапка до загрузки);
//   cpInfoDocs=1  — у «Подрядчика 01» файлы: «Согласование СБ» (1) и «Должная осмотрительность» (2);
//   cpInfoStatus=blacklist|inactive — статус контрагента в шапке;
//   strict=1      — стенд в React.StrictMode (двойной запуск эффектов, как в приложении: src/main.jsx).
// У файлов cpInfoDocs=1 есть содержимое в «хранилище» стенда (window.__fakeFiles): скачивание работает; медленное — window.__fakeFileDelay
// и window.__fakeRemoteFiles = true (init-скрипт теста), как в tests/tender/file-download.test.mjs.
// window.__cpInfoHold({ table, op, cols, filters }) → { delay?, wait?, error? } — тест задерживает или роняет отдельный запрос окна.
// window.__openOther() — поверх окна открывается чужое модальное окно (role="dialog" aria-modal, z-index 3000, две кнопки и свой круг Tab,
// без Escape), как DpRequestAlert и ReloginModal: окно контрагента не должно перехватывать в нём клавиши.
// Что окно просило у «базы» — window.__cpInfoQueries ([{ table, op, cols, filterCols }]): тест сверяет их с настоящими правилами
// шлюза (server/osp-api/src/data/db-sections.json) под правами выбранной роли. window.__rowClicks — сколько раз щелчок дошёл до
// строки-заглушки (окно в <body>, но по дереву React лежит в строке: щелчки внутри окна строку трогать не должны).
// window.__location — текущий адрес стенда; адрес «/general/counterparties…» отдаётся текстом (страницы «Контрагенты» здесь нет).
import './seed.js'
import { StrictMode, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import '../../../src/index.css'
import '../../../src/App.css'
import '../../../src/mobile.css'
import CounterpartyInfoModal from '../../../src/components/counterparty/CounterpartyInfoModal'

const params = new URLSearchParams(window.location.search)
const cpId = params.get('cp') || 'cp-1'
const fdb = window.__fakeDb

if (params.get('cpInfoStatus')) fdb.counterparties.find((c) => c.id === 'cp-1').status = params.get('cpInfoStatus')
if (params.get('cpInfoDocs') === '1') {
  const file = (id, category, name, createdAt) => ({
    id, owner_type: 'counterparty', owner_id: 'cp-1', doc_category: category, file_name: name, s3_key: `counterparty/cp-1/${id}-${name}`,
    size_bytes: 2048, mime_type: 'application/pdf', created_at: createdAt, uploaded_by_name: 'Иванов И. И.',
  })
  const docs = [
    file('cpi-sb-1', 'sb_approval', 'Согласование СБ.pdf', '2026-11-05T10:00:00Z'),
    file('cpi-do-1', 'other', 'Выписка ЕГРЮЛ.pdf', '2026-11-19T10:00:00Z'),
    file('cpi-do-2', 'other', 'Устав.pdf', '2026-12-02T10:00:00Z'),
  ]
  fdb.s3_documents.push(...docs)
  window.__fakeFiles = Object.fromEntries(docs.map((d) => [d.s3_key, `data:application/pdf;base64,${btoa(`file ${d.id}`)}`]))
}

window.__cpInfoQueries = []
window.__fakeHold = ({ table, op, cols, filters }) => {
  window.__cpInfoQueries.push({
    table,
    op,
    cols: cols ?? '*',
    filterCols: (filters || []).map((f) => (f.op === 'or' ? 'or' : f.col)),
  })
  return window.__cpInfoHold?.({ table, op, cols, filters }) || {}
}
window.__rowClicks = 0

function LocationBridge() {
  const location = useLocation()
  useEffect(() => {
    window.__location = { pathname: location.pathname, search: location.search }
  }, [location])
  return null
}

function Where() {
  const { pathname, search } = useLocation()
  return <div data-testid="stand-location">{`${pathname}${search}`}</div>
}

// Чужое модальное окно (как DpRequestAlert): фокус на первой кнопке, Tab ходит по двум кнопкам, Escape ничего не делает.
function OtherModal() {
  const keepFocus = (e) => {
    if (e.key !== 'Tab') return
    const buttons = [...e.currentTarget.querySelectorAll('button')]
    const at = buttons.indexOf(document.activeElement)
    e.preventDefault()
    buttons[(at + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus()
  }
  return createPortal(
    <div style={{ position: 'fixed', inset: 0, zIndex: 3000, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,.3)' }}>
      <div role="alertdialog" aria-modal="true" aria-label="Чужое окно" onKeyDown={keepFocus} style={{ background: '#fff', color: '#000', padding: '1rem' }}>
        <button id="other-a" type="button" autoFocus>Первая</button>
        <button id="other-b" type="button">Вторая</button>
      </div>
    </div>,
    document.body,
  )
}

function Row() {
  const [open, setOpen] = useState(params.get('open') === '1')
  const [other, setOther] = useState(false)
  window.__openOther = () => setOther(true)
  const shown = fdb.counterparties.find((c) => c.id === cpId)
  return (
    <div className="stand-row" style={{ padding: '2rem' }} onClick={() => { window.__rowClicks += 1 }}>
      <p>Строка реестра договоров (заглушка)</p>
      <button id="cpim-opener" type="button" onClick={(e) => { e.stopPropagation(); setOpen(true) }}>{shown?.name || cpId}</button>
      {other && <OtherModal />}
      {open && (
        <CounterpartyInfoModal
          counterpartyId={cpId}
          counterparty={params.get('preview') === '1' && shown ? { id: shown.id, name: shown.name, inn: shown.inn, status: shown.status } : null}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  )
}

const app = (
  <MemoryRouter initialEntries={['/contracts/registry']}>
    <LocationBridge />
    <Routes>
      <Route path="/contracts/registry" element={<Row />} />
      <Route path="*" element={<Where />} />
    </Routes>
  </MemoryRouter>
)
createRoot(document.getElementById('root')).render(params.get('strict') === '1' ? <StrictMode>{app}</StrictMode> : app)

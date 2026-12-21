// Стенд общих частей экрана тендера без страницы и без сервера: вкладки-карточки с недоступными вкладками (TenderTabCards,
// disabled / disabledReason / onDisabledSelect) и окошко под кнопкой (TenderPopover). Недоступные вкладки у экрана подрядчика
// (src/pages/contractor-tender) проверяет contractor-tender-stand.html; здесь — сами общие части. ?route=/stand/tab-cards.
// Журнал событий — window.__tabLog.
import { useRef, useState } from 'react'
import '../../../src/index.css'
import '../../../src/App.css'
import '../../../src/components/Tenders.css'
import '../../../src/components/TenderDetail.css'
import '../../../src/components/tender-screen/TenderScreen.css'
import '../../../src/styles/fonts.css'
import '../../../src/styles/workUi.css'
import TenderTabCards from '../../../src/components/tender-screen/TenderTabCards'
import TenderPopover from '../../../src/components/tender-screen/TenderPopover'

const summary = (text) => ({ text, parts: [{ text, strong: true }] })
const log = (entry) => { window.__tabLog = [...(window.__tabLog || []), entry] }

const MIXED = [
  { key: 'pkg', title: 'Пакет', summary: summary('открыт') },
  { key: 'bid', title: 'Предложение', summary: summary('после заявки'), disabled: true, disabledReason: 'Откроется после заявки на участие' },
  { key: 'kp', title: 'Анкета', summary: summary('после заявки'), disabled: true, disabledReason: 'Закрыто: отдел не включил вас в участники' },
  { key: 'part', title: 'Участие', summary: summary('без заявки') },
]
const PLAIN = [
  { key: 'a', title: 'Первая', summary: summary('раз') },
  { key: 'b', title: 'Вторая', summary: summary('два') },
  { key: 'c', title: 'Третья', summary: summary('три') },
]

// busy — «идёт запись»: окошко отказывается закрываться (onClose возвращает false), фокус на кнопку не переносится.
function PopoverDemo() {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const anchor = useRef(null)
  return (
    <div className="tsc-popdemo" style={{ position: 'relative', marginTop: '1rem', display: 'flex', gap: '0.5rem' }}>
      <button ref={anchor} type="button" id="pop-anchor" aria-expanded={open} aria-controls="pop-box" onClick={() => { if (!busy) setOpen((v) => !v) }}>Окошко</button>
      <button type="button" id="pop-other">Другая кнопка</button>
      <TenderPopover
        id="pop-box"
        open={open}
        anchorRef={anchor}
        label="Тестовое окошко"
        onClose={(how) => {
          if (busy) { log({ refused: how }); return false }
          log({ close: how })
          setOpen(false)
          return true
        }}
      >
        <label>Ссылка <input id="pop-input" type="text" /></label>
        <label><input type="checkbox" id="pop-busy" checked={busy} onChange={(e) => setBusy(e.target.checked)} /> занято</label>
      </TenderPopover>
    </div>
  )
}

export default function TabCardsStand() {
  const [mixed, setMixed] = useState('pkg')
  const [plain, setPlain] = useState('a')
  return (
    <div className="tender-detail-page tsc ui-work" style={{ padding: '1rem' }}>
      <div id="mixed">
        <TenderTabCards
          tabs={MIXED}
          active={mixed}
          label="Смешанные"
          onSelect={(k) => { log({ select: k }); setMixed(k) }}
          onDisabledSelect={(k) => log({ disabled: k })}
        />
      </div>
      <div id="plain">
        <TenderTabCards tabs={PLAIN} active={plain} label="Обычные" onSelect={(k) => { log({ plainSelect: k }); setPlain(k) }} />
      </div>
      <PopoverDemo />
    </div>
  )
}

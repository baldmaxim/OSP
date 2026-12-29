import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Discussion from '../../../components/discussion/Discussion'
import { blockStrayDrop } from '../../../components/discussion/blockStrayDrop'
import { confirmDropDraft, draftKey } from '../../../components/discussion/draftStore'
import useDiscussion from '../../../components/discussion/useDiscussion'
import { IconPencil } from '../../../components/icons/ActionIcons'
import { dcRequestTalk } from '../../../services/dcRequestTalk'
import { postedChatFiles } from '../../../utils/discussion'
import '../../../components/requests/requestWindow.css'

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
// Что лежит поверх окна и закрывается по Escape и щелчку мимо раньше него.
const ABOVE = '.fdrop-panel, .doc-md-menu'

export function WinBox({ title, aside, children }) {
  return <section className="dc-box"><h4 className="dc-box-head">{title}{aside != null && <span className="dc-box-aside">{aside}</span>}</h4>{children}</section>
}
export function WinRow({ label, children }) {
  return <div className="dc-row-kv"><dt>{label}</dt><dd>{children}</dd></div>
}

// Самое верхнее из других окон страницы (окно заявки стоит в разметке раньше них).
const upperOverlay = node => [...document.querySelectorAll('.modal-overlay, .s3-doc-modal-overlay')].filter(el => !el.contains(node)).at(-1)

// Tab не уходит из окна: с последнего — на первое и обратно.
function keepTab(e, node) {
  const items = [...node.querySelectorAll(FOCUSABLE)].filter(el => el.offsetParent !== null)
  const first = items[0]
  const last = items[items.length - 1]
  const active = document.activeElement
  // Фокус не на элементе из списка (на самом окне, вне его) — Tab ведёт на первый, Shift+Tab на последний.
  if (!items.includes(active)) { e.preventDefault(); (e.shiftKey ? last : first)?.focus() }
  else if (e.shiftKey && active === first) { e.preventDefault(); last?.focus() }
  else if (!e.shiftKey && active === last) { e.preventDefault(); first?.focus() }
}

// Окно заявки на ДС, вкладки «Общая», «ОКС», «История» — в виде окна ДП/ДС. На «Общей» слева описание и документы, справа этап с
// реквизитами и расчётная часть — всё правится на месте теми же действиями, что в реестре. oks — содержимое вкладки «ОКС», null — вкладки нет (в базе нет
// колонок); history — список изменений, строится только на своей вкладке; initialTab — с какой вкладки открыть. layer — какие окна страницы
// открыты поверх (правка, итог проверки, файл): пока они есть, это окно выключено (inert), а клавиши и фокус — у верхнего. cardId — заявка
// окна: закрытое, оно возвращает фокус на карточку.
// talk — обсуждение на «Общей» справа: { currentUserId, readMark, refreshKey, onCounts, onSeen, onOpenFile, onFilesSent }; null — его
// нет в базе, и окно прежней ширины. left({ chatFiles, talkReady }) получает файлы, отправленные в обсуждении, и прочитано ли оно.
// Обсуждение на других вкладках спрятано, но не снято: набранное и выбранные файлы остаются. Пока в нём есть неотправленное (текст,
// выбранные файлы, идёт отправка), «×» переспрашивает; щелчок мимо и Escape на «Общей» окно не закрывают (набранное на виду), на других
// вкладках спрашивают так же, как «×». Согласие стирает черновик; прочий уход из окна его хранит (discussion/draftStore.js).
export default function DcRequestWindow({ cardId, title, sub, layer, onEdit, onClose, left, right, oks = null, history, initialTab = 'general', talk = null }) {
  const ref = useRef(null)
  const titleId = useId()
  const tabs = [{ key: 'general', label: 'Общая' }, oks && { key: 'oks', label: 'ОКС' }, { key: 'history', label: 'История' }].filter(Boolean)
  const [picked, setPicked] = useState(initialTab)
  const tab = picked === 'oks' && !oks ? 'general' : picked
  const onGeneral = tab === 'general'
  // Переписка строится при первом показе «Общей»: спрятанной ей некуда прокрутиться к новым сообщениям.
  const [talkShown, setTalkShown] = useState(onGeneral)
  const load = useCallback(() => dcRequestTalk.fetchComments(cardId), [cardId])
  const { comments, state, retry, change, unreadAfter } = useDiscussion({
    requestId: cardId, currentUserId: talk?.currentUserId, load, enabled: !!talk, refreshKey: talk?.refreshKey, shown: !!talk && !layer && onGeneral,
    readMark: talk?.readMark ?? null, onCounts: talk?.onCounts, onSeen: talk?.onSeen, onFilesSent: talk?.onFilesSent,
  })
  const chatFiles = useMemo(() => postedChatFiles(comments), [comments])
  // Сообщения, пришедшие, пока «Общая» была спрятана: переписка не прокручивается без показа. При возвращении показываем её конец,
  // а когда первое из пришедших там не видно — его у верха списка, как Discussion черту новых (черта прямо над ним — с неё). Ушли
  // до загрузки — целью черта новых.
  const awayCount = useRef(null) // сколько сообщений было при уходе с «Общей»
  useLayoutEffect(() => {
    const was = awayCount.current
    if (!onGeneral || was === null) return
    awayCount.current = null
    const list = ref.current?.querySelector('.dc-talk-list')
    if (!list || comments.length === was) return
    list.scrollTop = list.scrollHeight
    const first = was ? list.querySelectorAll('.dc-talk-msg')[was] : null
    const mark = list.querySelector('.dc-talk-new-mark')
    const target = !was || mark?.nextElementSibling === first ? mark : first
    if (!target) return
    const above = target.getBoundingClientRect().top - list.getBoundingClientRect().top
    if (above < 0) list.scrollTop += above - 8
  }, [onGeneral, comments.length])
  const hasDraft = useRef(false)
  const onDraftChange = useCallback((value) => { hasDraft.current = value }, [])
  const closeAsking = () => {
    if (hasDraft.current && !confirmDropDraft(draftKey(talk?.currentUserId, cardId))) return
    onClose()
  }
  // Щелчок мимо и Escape (при раскрытом списке или меню они — их, ABOVE). На «Общей» неотправленное на виду — окно молча остаётся;
  // на других вкладках его не видно — спрашиваем.
  const closeQuietly = () => { if (!hasDraft.current || !onGeneral) closeAsking() }
  const latest = useRef(null)
  latest.current = { layer, onClose: closeQuietly }
  // Где был фокус в этом окне — туда он вернётся, когда закроется окно поверх.
  const inside = useRef(null)

  useEffect(() => {
    ref.current?.focus({ preventScroll: true })
    const onKey = (e) => {
      const node = ref.current
      const now = latest.current
      if (!node || document.querySelector(ABOVE)) return
      if (now.layer) {
        const top = upperOverlay(node)
        if (e.key === 'Tab' && top) keepTab(e, top)
        return
      }
      if (e.key === 'Escape') {
        // Из поля ввода Escape окно не закрывает: набранное ещё не сохранено.
        if (!e.target.closest?.('input, textarea')) now.onClose()
        return
      }
      if (e.key === 'Tab') keepTab(e, node)
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      // Карточка могла переехать или уйти из показанных — тогда фокус на доску.
      const card = document.querySelector(`.dcb-board .dc-card[data-id="${cardId}"] .dc-card-title`)
      const back = card?.offsetParent ? card : document.querySelector('.dcb-board')
      back?.focus({ preventScroll: true })
    }
  }, [cardId])

  // Выбор, на котором стоял фокус, выключается на время записи — фокус остаётся в окне, а не уходит на страницу.
  useEffect(() => {
    const was = inside.current
    if (!layer && was?.disabled && (document.activeElement === was || document.activeElement === document.body)) ref.current?.focus({ preventScroll: true })
  })

  useEffect(() => {
    if (!layer) return undefined
    const node = ref.current
    const dialog = upperOverlay(node)?.firstElementChild
    if (dialog && !dialog.contains(document.activeElement)) {
      if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1')
      dialog.focus({ preventScroll: true })
    }
    // Пока другое окно поверх, focus() на выключенном ничего не делает.
    return () => (inside.current?.isConnected ? inside.current : node)?.focus({ preventScroll: true })
  }, [layer])

  const select = (key) => {
    if (key === 'general') setTalkShown(true)
    else if (onGeneral && talkShown) awayCount.current = comments.length
    setPicked(key)
  }
  // Стрелки, Home и End переходят между вкладками.
  const onTabKey = (e) => {
    const at = tabs.findIndex(t => t.key === tab)
    const next = { ArrowRight: (at + 1) % tabs.length, ArrowLeft: (at + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 }[e.key]
    if (next === undefined) return
    e.preventDefault()
    select(tabs[next].key)
    e.currentTarget.children[next].focus()
  }
  const panel = key => ({ id: `${titleId}-${key}`, role: 'tabpanel', 'aria-labelledby': `${titleId}-${key}-tab` })

  return (
    <div className="doc-check-page dcb-window-host">
      <div className="modal-overlay" inert={layer ? '' : undefined} onMouseDown={e => { if (e.target === e.currentTarget && !document.querySelector(ABOVE)) closeQuietly() }}>
        <div
          ref={ref} className={`modal dc-detail-modal dcb-window${talk ? ' has-talk' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
          onFocus={(e) => { inside.current = e.target }} {...(talk ? blockStrayDrop : null)}
        >
          <div className="modal-header dc-detail-head">
            <div className="dc-detail-heading"><h3 id={titleId}>{title}</h3><p className="dc-detail-sub">{sub}</p></div>
            <div className="dcb-win-actions">
              {onEdit && <button type="button" className="dc-mode-toggle" onClick={onEdit}><IconPencil size={14} /><span>Изменить</span></button>}
              <button type="button" className="modal-close" aria-label="Закрыть" onClick={closeAsking}>×</button>
            </div>
          </div>
          <div className="dc-detail-tabs" role="tablist" aria-label="Разделы заявки" onKeyDown={onTabKey}>
            {tabs.map(t => (
              <button
                key={t.key} type="button" role="tab" id={`${titleId}-${t.key}-tab`} aria-selected={tab === t.key}
                aria-controls={tab === t.key || t.key === 'general' ? `${titleId}-${t.key}` : undefined}
                className={`dc-detail-tab${tab === t.key ? ' is-active' : ''}`} onClick={() => select(t.key)}
              >{t.label}</button>
            ))}
          </div>
          <div {...panel('general')} className={`dc-detail-body${talk ? ' dc-general has-talk' : ''}`} hidden={!onGeneral}>
            <div className={talk ? 'dc-general-main' : undefined}>
              <div className="dc-info"><div className="dc-info-col">{left({ chatFiles, talkReady: !!talk && state === 'ready' })}</div><div className="dc-info-col">{right}</div></div>
            </div>
            {talk && talkShown && (
              <aside className="dc-general-talk">
                <Discussion
                  service={dcRequestTalk} requestId={cardId} comments={comments} onCommentsChange={change} currentUserId={talk.currentUserId}
                  unreadAfter={unreadAfter} canWrite state={state} onRetry={retry} chatFiles onFilesSent={talk.onFilesSent}
                  onOpenFile={talk.onOpenFile} active={!layer && onGeneral} onDraftChange={onDraftChange}
                />
              </aside>
            )}
          </div>
          {/* На этих вкладках может не быть ни одного элемента под Tab — фокус берёт сама вкладка: тогда её листают клавишами. */}
          {tab === 'oks' && <div {...panel('oks')} className="dc-detail-body" tabIndex={0}>{oks}</div>}
          {tab === 'history' && <div {...panel('history')} className="dc-detail-body" tabIndex={0}>{history}</div>}
        </div>
      </div>
    </div>
  )
}

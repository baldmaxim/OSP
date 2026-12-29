import { useCallback, useEffect, useId, useMemo, useRef } from 'react'
import Discussion from '../../../components/discussion/Discussion'
import { blockStrayDrop } from '../../../components/discussion/blockStrayDrop'
import useDiscussion from '../../../components/discussion/useDiscussion'
import { IconHistory, IconPencil } from '../../../components/icons/ActionIcons'
import { dcRequestTalk } from '../../../services/dcRequestTalk'
import { postedChatFiles } from '../../../utils/discussion'

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
// Что лежит поверх окна и закрывается по Escape раньше него.
const ABOVE = '.fdrop-panel, .dcr-deadline-popover, .dcr-status-popover, .doc-md-menu'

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

// Окно заявки на ДС: слева описание, суммы и документы, справа этап, СТО, ОКС и примечание — всё правится на месте теми же действиями, что в
// реестре. layer — какие окна страницы открыты поверх (правка, итог проверки, история, файл): пока они есть, это окно выключено (inert), а
// клавиши и фокус — у верхнего. popover — открыто окошко срока: клавиши его. cardId — заявка окна: закрытое, оно возвращает фокус на карточку.
// talk — обсуждение справа, как в окне ДП/ДС: { currentUserId, readMark, refreshKey, onCounts, onSeen, onOpenFile, onFilesSent }; null — его
// нет в базе, и окно прежнего размера. left({ chatFiles, talkReady }) получает файлы, отправленные в обсуждении, и прочитано ли оно. Пока в нём есть неотправленное (текст,
// выбранные файлы, идёт отправка), щелчок мимо и Escape окно не закрывают, «×» переспрашивает.
export default function DcRequestWindow({ cardId, title, sub, layer, popover, onEdit, onHistory, onClose, left, right, talk = null }) {
  const ref = useRef(null)
  const titleId = useId()
  const load = useCallback(() => dcRequestTalk.fetchComments(cardId), [cardId])
  const { comments, state, retry, change, unreadAfter } = useDiscussion({
    requestId: cardId, currentUserId: talk?.currentUserId, load, enabled: !!talk, refreshKey: talk?.refreshKey, shown: !!talk && !layer,
    readMark: talk?.readMark ?? null, onCounts: talk?.onCounts, onSeen: talk?.onSeen,
  })
  const chatFiles = useMemo(() => postedChatFiles(comments), [comments])
  const hasDraft = useRef(false)
  const onDraftChange = useCallback((value) => { hasDraft.current = value }, [])
  const closeQuietly = () => { if (!hasDraft.current) onClose() }
  const closeByButton = () => {
    if (hasDraft.current && !window.confirm('Сообщение в обсуждении не отправлено. Закрыть окно без него?')) return
    onClose()
  }
  const latest = useRef(null)
  latest.current = { layer, popover, onClose: closeQuietly }
  // Где был фокус в этом окне — туда он вернётся, когда закроется окно поверх.
  const inside = useRef(null)

  useEffect(() => {
    ref.current?.focus({ preventScroll: true })
    const onKey = (e) => {
      const node = ref.current
      const now = latest.current
      if (!node || now.popover || document.querySelector(ABOVE)) return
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

  return (
    <div className="doc-check-page dcb-window-host">
      <div className="modal-overlay" inert={layer ? '' : undefined} onMouseDown={e => { if (e.target === e.currentTarget) closeQuietly() }}>
        <div
          ref={ref} className={`modal dc-detail-modal dcb-window${talk ? ' has-talk' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
          onFocus={(e) => { inside.current = e.target }} {...(talk ? blockStrayDrop : null)}
        >
          <div className="modal-header dc-detail-head">
            <div className="dc-detail-heading"><h3 id={titleId}>{title}</h3><p className="dc-detail-sub">{sub}</p></div>
            <div className="dcb-win-actions">
              {onEdit && <button type="button" className="dc-mode-toggle" onClick={onEdit}><IconPencil size={14} /><span>Изменить</span></button>}
              <button type="button" className="dc-mode-toggle" onClick={onHistory}><IconHistory size={14} /><span>История</span></button>
              <button type="button" className="modal-close" aria-label="Закрыть" onClick={closeByButton}>×</button>
            </div>
          </div>
          <div className={`dc-detail-body${talk ? ' dc-general has-talk' : ''}`}>
            <div className={talk ? 'dc-general-main' : undefined}>
              <div className="dc-info"><div className="dc-info-col">{left({ chatFiles, talkReady: !!talk && state === 'ready' })}</div><div className="dc-info-col">{right}</div></div>
            </div>
            {talk && (
              <aside className="dc-general-talk">
                <Discussion
                  service={dcRequestTalk} requestId={cardId} comments={comments} onCommentsChange={change} currentUserId={talk.currentUserId}
                  unreadAfter={unreadAfter} canWrite state={state} onRetry={retry} chatFiles onFilesSent={talk.onFilesSent}
                  onOpenFile={talk.onOpenFile} active={!layer} onDraftChange={onDraftChange}
                />
              </aside>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

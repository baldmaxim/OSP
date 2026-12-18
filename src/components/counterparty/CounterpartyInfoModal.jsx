import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { useRole } from '../../contexts/RoleContext'
import { useIsPhone } from '../../hooks/useMediaQuery'
import useBodyClass from '../../hooks/useBodyClass'
import CounterpartyDocBadges from '../CounterpartyDocBadges'
import S3DocumentList from '../S3DocumentList'
import CounterpartyGeneralTab from './CounterpartyGeneralTab'
import { fetchCounterpartyDocSummary } from '../../services/s3'
import { loadCounterpartyAffiliates, loadCounterpartyInfo } from '../../services/counterpartyInfo'
import { counterpartyInfoAccess } from '../../utils/counterpartyInfoAccess'
import { CP_INACTIVE_HINT, cpStatusLabel } from '../../utils/counterpartyStatus'
import './CounterpartyInfoModal.css'

// Окно контрагента — карточка контрагента только для чтения (клик по названию контрагента в реестре договоров).
//   <CounterpartyInfoModal counterpartyId onClose [counterparty] [returnFocus] />
//   counterpartyId — id контрагента; counterparty — уже известная запись ({ id, name, inn, status }): шапка видна сразу, остальное
//   грузится в окне; returnFocus — элемент или функция, возвращающая его: куда вернуть фокус при закрытии (по умолчанию — элемент,
//   бывший в фокусе при открытии; нет его в странице — никуда).
// Шапка: название, ИНН, статус, значки «Согласование СБ» и «Должная осмотрительность» с датами и «Открыть в «Контрагентах»»
// (/general/counterparties?cp=<id>; только при праве просмотра «Контрагентов»). Вкладки: «Общая информация» (CounterpartyGeneralTab
// без правки и без поиска аффилированных) и «Документы» (два списка S3DocumentList без загрузки и удаления). «Истории участия»,
// «Изменений» и «Контур.Фокус» нет — они остаются на странице «Контрагенты».
// Права не расширяются (utils/counterpartyInfoAccess.js): что роли не отдаёт шлюз, окно не запрашивает и не показывает.
// Окно в <body>; закрывается крестиком, Esc и щелчком по подложке; фокус — внутрь, при закрытии — обратно; на телефоне — на весь экран.
const NO_COUNTERPARTIES = []
const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
const TABS = [['general', 'Общая информация'], ['documents', 'Документы']]

const statusClass = (status) => (status === 'blacklist' ? 'is-blacklist' : status === 'inactive' ? 'is-inactive' : 'is-active')

export default function CounterpartyInfoModal({ counterpartyId, counterparty = null, onClose, returnFocus = null }) {
  const { canView } = useRole()
  const isPhone = useIsPhone()
  const uid = useId()
  const titleId = `${uid}-title`
  const dialogRef = useRef(null)
  const titleRef = useRef(null)
  const openerRef = useRef(typeof document !== 'undefined' ? document.activeElement : null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const returnFocusRef = useRef(returnFocus)
  returnFocusRef.current = returnFocus
  const downOnOverlay = useRef(false)
  useBodyClass('cpim-open')

  // Что роли можно читать — примитивами: canView в контексте новая функция на каждый рендер.
  const access = counterpartyInfoAccess(canView)
  const { contacts: readContacts, affiliates: readAffiliates } = access

  // Открытое из окна «аффилированное» — следующий контрагент в окне; «Назад» возвращает к предыдущему.
  const [trail, setTrail] = useState([counterpartyId])
  useEffect(() => { setTrail([counterpartyId]) }, [counterpartyId])
  const currentId = trail[trail.length - 1]

  const [tab, setTab] = useState('general')
  const [info, setInfo] = useState({ state: 'loading', cp: null, message: '' })
  const [affiliates, setAffiliates] = useState([])
  // undefined — сводка ещё не пришла (значков нет, а не «нет документов»), null — документов СБ и ДО у контрагента нет.
  const [summary, setSummary] = useState(undefined)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let alive = true
    setAffiliates([])
    setSummary(undefined)
    if (!currentId) {
      setInfo({ state: 'missing', cp: null, message: '' })
      return undefined
    }
    setInfo({ state: 'loading', cp: null, message: '' })
    loadCounterpartyInfo(currentId, { contacts: readContacts })
      .then((cp) => { if (alive) setInfo(cp ? { state: 'ready', cp, message: '' } : { state: 'missing', cp: null, message: '' }) })
      .catch((err) => {
        console.warn('Окно контрагента: не удалось загрузить карточку:', err?.message || err)
        if (alive) setInfo({ state: 'error', cp: null, message: err?.message || 'ошибка запроса' })
      })
    fetchCounterpartyDocSummary([currentId])
      .then((map) => { if (alive) setSummary(map.get(currentId) || null) })
      .catch((err) => console.warn('Окно контрагента: не удалось загрузить сводку документов:', err?.message || err))
    if (readAffiliates) {
      loadCounterpartyAffiliates(currentId)
        .then((list) => { if (alive) setAffiliates(list) })
        .catch((err) => console.warn('Окно контрагента: не удалось загрузить аффилированных:', err?.message || err))
    }
    return () => { alive = false }
  }, [currentId, readContacts, readAffiliates, attempt])

  const close = useCallback(() => { onCloseRef.current?.() }, [])

  // Фокус — в окно (на название), при закрытии — на того, кто открыл.
  useEffect(() => {
    const opener = openerRef.current
    titleRef.current?.focus({ preventScroll: true })
    return () => {
      setTimeout(() => {
        const back = typeof returnFocusRef.current === 'function' ? returnFocusRef.current() : returnFocusRef.current
        const target = back?.isConnected ? back : opener?.isConnected ? opener : null
        target?.focus?.()
      }, 0)
    }
  }, [])

  // Escape закрывает окно (просмотр файла внутри окна закрывается своим Escape), Tab ходит по кругу внутри окна.
  useEffect(() => {
    const onKey = (e) => {
      const dialog = dialogRef.current
      if (!dialog) return
      const previewOpen = Boolean(dialog.querySelector('.s3-doc-preview-overlay'))
      if (e.key === 'Escape') {
        if (e.defaultPrevented || previewOpen) return
        e.stopPropagation()
        close()
        return
      }
      if (e.key !== 'Tab' || previewOpen) return
      const items = [...dialog.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null)
      if (!items.length) return
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (!dialog.contains(active) || active === titleRef.current) {
        if (e.shiftKey) { e.preventDefault(); last.focus() }
        return
      }
      if (e.shiftKey && active === first) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [close])

  const shown = info.cp || (counterparty && counterparty.id === currentId ? counterparty : null)
  const tabNow = tab === 'documents' && access.documents ? 'documents' : 'general'
  const tabs = TABS.filter(([key]) => key === 'general' || access.documents)

  const onTabKey = (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    e.preventDefault()
    const i = tabs.findIndex(([key]) => key === tabNow)
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length][0]
    setTab(next)
    document.getElementById(`${uid}-tab-${next}`)?.focus()
  }

  const cp = info.cp
  const body = info.state === 'loading' ? (
    <p className="cpim-note" role="status">Загрузка…</p>
  ) : info.state === 'missing' ? (
    <p className="cpim-note">Контрагент не найден: запись удалена или недоступна.</p>
  ) : info.state === 'error' ? (
    <p className="cpim-note">
      Не удалось загрузить контрагента: {info.message}{' '}
      <button type="button" className="cpim-link-btn" onClick={() => setAttempt((n) => n + 1)}>Повторить</button>
    </p>
  ) : tabNow === 'documents' ? (
    <div className="cpim-docs" key={cp.id}>
      <section className="cpim-doc-section">
        <S3DocumentList ownerType="counterparty" ownerId={cp.id} category="sb_approval" title="Согласование СБ" canEdit={false} canDelete={false} />
      </section>
      <section className="cpim-doc-section">
        <S3DocumentList
          ownerType="counterparty"
          ownerId={cp.id}
          category="other"
          title="Должная осмотрительность"
          canEdit={false}
          canDelete={false}
          downloadAllOwner={cp.name || ''}
          dateFolders
        />
      </section>
    </div>
  ) : (
    <CounterpartyGeneralTab
      counterparty={cp}
      counterparties={NO_COUNTERPARTIES}
      canEdit={false}
      isAdmin={false}
      canViewContracts={access.contracts}
      canViewDcRequests={access.dcRequests}
      isPhone={isPhone}
      vatSupported={Object.prototype.hasOwnProperty.call(cp, 'vat_exempt')}
      affiliates={affiliates}
      showAffiliates={access.affiliates}
      manualLinks={access.manualLinks}
      onOpenCounterparty={(other) => setTrail((t) => [...t, other.id])}
    />
  )

  return createPortal(
    <div
      className="cpim-overlay"
      onMouseDown={(e) => { downOnOverlay.current = e.target === e.currentTarget }}
      onClick={(e) => {
        // Окно в <body>, но по дереву React его события доходят до строки реестра, из которой оно открыто: строку не трогаем.
        e.stopPropagation()
        if (downOnOverlay.current && e.target === e.currentTarget) close()
        downOnOverlay.current = false
      }}
      // Клавиши (кроме Escape: его слушает и просмотр файла внутри окна) до строки реестра тоже не доходят.
      onKeyDown={(e) => { if (e.key !== 'Escape') e.stopPropagation() }}
    >
      <div ref={dialogRef} className="cpim-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header className="cpim-head">
          <div className="cpim-head-main">
            {trail.length > 1 && (
              <button type="button" className="cpim-back" onClick={() => setTrail((t) => t.slice(0, -1))}>‹ Назад</button>
            )}
            <h2 id={titleId} ref={titleRef} tabIndex={-1} className="cpim-title">{shown?.name || 'Контрагент'}</h2>
            <div className="cpim-meta">
              {shown?.inn && <span className="cpim-inn">ИНН {shown.inn}</span>}
              {shown && (
                <span
                  className={`cpim-status ${statusClass(shown.status)}`}
                  title={shown.status === 'inactive' ? CP_INACTIVE_HINT : undefined}
                >
                  {cpStatusLabel(shown.status)}
                </span>
              )}
              {cp?.deleted_at && <span className="cpim-status is-deleted" title="Контрагента убрали в корзину">Удалён</span>}
              {summary !== undefined && (
                <CounterpartyDocBadges
                  summary={summary || { sb: null, other: null }}
                  showDate
                  onOpen={access.documents ? () => setTab('documents') : undefined}
                />
              )}
            </div>
          </div>
          {access.openInCounterparties && (
            <Link className="cpim-open-link" to={`/general/counterparties?cp=${encodeURIComponent(currentId)}`}>
              Открыть в «Контрагентах»
            </Link>
          )}
          <button type="button" className="cpim-x" onClick={close} aria-label="Закрыть" title="Закрыть">×</button>
        </header>

        <div className="cpim-tabs" role="tablist" aria-label="Разделы карточки контрагента" onKeyDown={onTabKey}>
          {tabs.map(([key, label]) => (
            <button
              key={key}
              id={`${uid}-tab-${key}`}
              type="button"
              role="tab"
              aria-selected={tabNow === key}
              aria-controls={`${uid}-panel`}
              tabIndex={tabNow === key ? 0 : -1}
              className={`cpim-tab${tabNow === key ? ' is-active' : ''}`}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="cpim-body" id={`${uid}-panel`} role="tabpanel" aria-labelledby={`${uid}-tab-${tabNow}`}>
          {body}
        </div>
      </div>
    </div>,
    document.body,
  )
}

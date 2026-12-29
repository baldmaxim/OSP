import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { useRole } from '../../contexts/RoleContext'
import { ROLES } from '../../contexts/roleConstants'
import { ackAssignAlerts, ackDpAlerts, fetchAssignAlerts, fetchDpAlerts, isDpAlertRecipient } from '../../services/dpRequests'
import { DOC_CHECK_STATUS_LABEL, DOC_TYPE_LABEL, docTypeBase, isConclusion } from '../../utils/docCheckHelpers'
import { formatAmount } from '../../utils/money'
import {
  ASSIGN_REASON_TEXT, DP_ALERTS_EVENT, DP_CREATED_EVENT, DP_ROLE_LABEL, assignAlertKey, assignTitle, commonAssignReason,
  groupAssignAlerts, isAssignAlertsMissing, newRequestsLabel, normalizeAssignAlert,
} from '../../utils/dpRequests'
import { IconDpRequest } from '../icons/NavIcons'
import './DpRequestAlert.css'

// Большое окно по заявкам доски — на любой странице сайта. Два повода, одно окно (два окна поверх друг друга спорили бы за фокус):
//  • новая заявка на заключение договора — любого из трёх типов (29.12.2026; решение пользователя 05.11.2026: «большое всплывать») — у получателей из списка
//    (dp_request_alert_recipients, ведёт администратор на доске «Заявки на проверку ДП/ДС»). С 19.11.2026 заявка на заключение ДП —
//    карточка этой доски (doc_type 'dp_conclusion', миграция 20270219): уведомление заводит база при её создании. Номер — «ID» доски;
//  • назначения (обязательные оповещения, решение владельца 29.12.2026; миграции 20270225, 20270426): исполнитель заявки любого
//    вида, ответственный за согласование ПСДЦ, ответственный инженер тендера «Заключения ДП». Уведомление заводит база; повод пропал
//    до прочтения — окна нет. Договор реестра база создаёт сама — окно даёт его ID и ссылку.
//
// Уведомление — строка в базе у каждого человека, поэтому его не потерять: кто был не на сайте, увидит окно при входе, на любом
// компьютере. Окно закрывается только кнопкой: щелчок мимо и Escape его не гасят, иначе заявку можно пропустить случайно. Пропало
// соединение или не записалось «прочитано» — окно вернётся при следующей проверке (для назначений — не позже чем через 30 с у любой
// роли: после сбоя десятиминутная пауза не действует).
//
// Раз в 30 с, только из открытой вкладки, спрашивают получатель (о новых заявках) и юрист, экономист, инженер ОСП (о назначениях).
// Остальные сотрудники — один запрос при входе и раз в 10 минут: инженером тендера может оказаться человек с любой ролью, а в
// получатели могли добавить. Подрядчики не спрашивают. Функций окна назначений нет (база раньше 20270225) — не спрашиваем до
// перезагрузки.
const POLL_MS = 30_000
const RECHECK_MS = 10 * 60_000
const FREQUENT_ROLES = [ROLES.LAWYER, ROLES.ECONOMIST, ROLES.ENGINEER]

export default function DpRequestAlert() {
  const { user, role, canView, previewActive } = useRole()
  const userId = user?.id || null
  const asksAssigned = !!role && role !== ROLES.CONTRACTOR
  const asksOften = FREQUENT_ROLES.includes(role)
  const navigate = useNavigate()
  const canOpen = canView('doc_check_requests')
  const canOpenContract = canView('contracts')
  const [alerts, setAlerts] = useState([])
  // Строки назначений как отдаёт база: по строке на заявку и повод.
  const [assigned, setAssigned] = useState([])
  const recipient = useRef({ yes: false, checkedAt: 0 })
  const knownIds = useRef(new Set())
  const closeRef = useRef(null)
  // Закрытые на этой вкладке: ответ на запрос, ушедший до закрытия, их не вернёт.
  const hiddenIds = useRef(new Set())
  const hiddenAssigned = useRef(new Set())
  const assignOff = useRef(false)
  const assignCheckedAt = useRef(0)

  const checkNew = useCallback(async () => {
    try {
      if (Date.now() - recipient.current.checkedAt >= RECHECK_MS) {
        recipient.current = { yes: await isDpAlertRecipient(userId), checkedAt: Date.now() }
      }
      if (!recipient.current.yes) {
        setAlerts([])
        return
      }
      const rows = await fetchDpAlerts()
      const visible = rows.filter((r) => !hiddenIds.current.has(r.request_id))
      if (visible.some((r) => !knownIds.current.has(r.request_id))) {
        window.dispatchEvent(new CustomEvent(DP_ALERTS_EVENT))
      }
      knownIds.current = new Set(visible.map((r) => r.request_id))
      setAlerts(visible)
    } catch (err) {
      console.warn('Уведомления о заявках на ДП не загружены:', err?.message || err)
    }
  }, [userId])

  const checkAssigned = useCallback(async () => {
    if (!asksAssigned || assignOff.current) {
      setAssigned([])
      return
    }
    if (!asksOften && Date.now() - assignCheckedAt.current < RECHECK_MS) return
    assignCheckedAt.current = Date.now()
    try {
      const rows = (await fetchAssignAlerts()).map(normalizeAssignAlert)
      setAssigned(rows.filter((r) => !hiddenAssigned.current.has(assignAlertKey(r))))
    } catch (err) {
      if (isAssignAlertsMissing(err)) {
        assignOff.current = true
        return
      }
      assignCheckedAt.current = 0
      console.warn('Уведомления о назначениях по заявкам не загружены:', err?.message || err)
    }
  }, [asksAssigned, asksOften])

  const check = useCallback(async () => {
    if (!userId || document.visibilityState !== 'visible') return
    await Promise.all([checkNew(), checkAssigned()])
  }, [userId, checkNew, checkAssigned])

  useEffect(() => {
    // Просмотр от имени роли — чужие глаза: своё окно не показываем и «прочитано» не ставим.
    if (!userId || previewActive) {
      setAlerts([])
      setAssigned([])
      return undefined
    }
    recipient.current = { yes: false, checkedAt: 0 }
    assignCheckedAt.current = 0
    check()
    const timer = setInterval(check, POLL_MS)
    const onVisible = () => { if (document.visibilityState === 'visible') check() }
    // Только что создали заявку: человек может сам быть получателем, а в списке его могли и добавить.
    const onCreated = () => { recipient.current.checkedAt = 0; check() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener(DP_CREATED_EVENT, onCreated)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener(DP_CREATED_EVENT, onCreated)
    }
  }, [userId, previewActive, check])

  const open = alerts.length > 0 || assigned.length > 0
  useEffect(() => {
    if (open) closeRef.current?.focus()
  }, [open])

  // Погасить: новые заявки и назначения — каждые своей функцией. Не записалось — при следующей проверке окно вернётся: лучше
  // показать ещё раз, чем потерять заявку.
  const dismiss = useCallback((newIds, assignedRows) => {
    if (newIds.length) {
      for (const id of newIds) hiddenIds.current.add(id)
      setAlerts((prev) => prev.filter((a) => !newIds.includes(a.request_id)))
      ackDpAlerts(newIds).catch((err) => {
        for (const id of newIds) hiddenIds.current.delete(id)
        console.warn('Отметка о прочтении заявки на ДП не сохранилась:', err?.message || err)
      })
    }
    if (assignedRows.length) {
      const keys = assignedRows.map(assignAlertKey)
      const requestIds = [...new Set(assignedRows.map((a) => a.request_id))]
      for (const key of keys) hiddenAssigned.current.add(key)
      setAssigned((prev) => prev.filter((a) => !requestIds.includes(a.request_id)))
      ackAssignAlerts(requestIds).catch((err) => {
        for (const key of keys) hiddenAssigned.current.delete(key)
        assignCheckedAt.current = 0
        console.warn('Отметка о прочтении назначения не сохранилась:', err?.message || err)
      })
    }
  }, [])

  // Переход гасит заявку в обоих списках: окно не должно остаться поверх открытой карточки.
  const leaveFor = (requestId, to) => {
    dismiss(alerts.some((a) => a.request_id === requestId) ? [requestId] : [],
      assigned.filter((a) => a.request_id === requestId))
    navigate(to)
  }
  const openRequest = (requestId) => leaveFor(requestId, `/doc-check-requests?request=${encodeURIComponent(requestId)}`)
  const openContract = (requestId, contractId) => leaveFor(requestId, `/contracts/${encodeURIComponent(contractId)}`)

  // Фокус не уходит за окно: щелчок мимо его не снимает, Tab ходит только по кнопкам окна.
  const keepFocus = (e) => {
    if (e.key !== 'Tab') return
    const buttons = [...e.currentTarget.querySelectorAll('button')]
    const at = buttons.indexOf(document.activeElement)
    e.preventDefault()
    buttons[(at + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus()
  }

  if (!open) return null
  const cards = groupAssignAlerts(assigned)
  const both = alerts.length > 0 && cards.length > 0
  const reason = commonAssignReason(cards)
  const allConclusion = cards.every(isConclusion)
  // Окно с одной заявкой и одним поводом называет его в заголовке — на карточке не повторяем.
  const capacityInTitle = !both && cards.length === 1 && !!reason
  const title = both
    ? (allConclusion ? 'Заявки на заключение договоров' : 'Заявки для вас')
    : cards.length > 0
      ? assignTitle(cards)
      : (alerts.length === 1 ? 'Новая заявка на заключение договора' : `Заявки на заключение договоров: ${newRequestsLabel(alerts.length)}`)
  // Что договор заводится сам, говорим, только когда это видно по всем заявкам окна: ДС и повторный договор в реестр не встают.
  const registered = allConclusion && cards.every((c) => c.contract_display_id != null)
  const lead = both
    ? `${reason === 'assignee' ? 'Вас назначили исполнителем и есть новые заявки' : 'Есть заявки для вас и новые заявки'} — всё в «Заявках на проверку ДП/ДС».`
    : cards.length > 0
      ? `${cards.length === 1 ? 'Заявка' : 'Заявки'}${allConclusion ? (cards.length === 1 ? ' на заключение договора' : ' на заключение договоров') : ''} в «Заявках на проверку ДП/ДС».${registered ? ' Договор в «Реестре по договорам» создаётся сам при подаче заявки.' : ''}`
      : 'Создана заявка на заключение договора — она в «Заявках на проверку ДП/ДС», колонка «Новые заявки».'

  return createPortal(
    <div className="dpa-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) e.preventDefault() }}>
      <div className="dpa-dialog" role="alertdialog" aria-modal="true" aria-labelledby="dpa-title" onKeyDown={keepFocus}>
        <header className="dpa-head">
          <span className="dpa-icon"><IconDpRequest /></span>
          <div>
            <h2 id="dpa-title">{title}</h2>
            <p>{lead}</p>
          </div>
        </header>
        <div className="dpa-list">
          {both && <h3 className="dpa-section">{reason === 'assignee' ? 'Вы — исполнитель' : 'Ваши заявки'}</h3>}
          {cards.map((a) => (
            <article key={`as-${a.request_id}`} className="dpa-card dpa-card--assigned" data-kind="assigned" data-request={a.request_id}>
              <div className="dpa-card-title">
                {a.request_number != null && <span className="dpa-num">ID {a.request_number}</span>}
                <span className="dpa-kind">{DOC_TYPE_LABEL[a.doc_type] || 'Документ'}</span>
                <span className="dpa-object">{a.object_name || 'Объект не указан'}</span>
                <span className="dpa-actions">
                  {canOpenContract && a.contract_id && (
                    <button type="button" className="dpa-open" onClick={() => openContract(a.request_id, a.contract_id)}>Открыть договор</button>
                  )}
                  {canOpen && (
                    <button type="button" className="dpa-open" onClick={() => openRequest(a.request_id)}>Открыть заявку</button>
                  )}
                </span>
              </div>
              {!capacityInTitle && (
                <ul className="dpa-capacity" aria-label="Почему вы видите эту заявку">
                  {a.reasons.map((r) => <li key={r}>{ASSIGN_REASON_TEXT[r]}</li>)}
                </ul>
              )}
              <dl className="dpa-facts">
                {a.counterparty_name && (
                  <>
                    <dt>Контрагент</dt>
                    <dd>{a.counterparty_name}</dd>
                  </>
                )}
                <dt>Статус</dt>
                <dd>{DOC_CHECK_STATUS_LABEL[a.status] || a.status || '—'}</dd>
                <dt>{docTypeBase(a.doc_type) === 'ds' ? 'ДС' : 'Договор'}</dt>
                <dd>
                  {a.contract_display_id != null
                    ? <>в «Реестре по договорам», ID {a.contract_display_id}</>
                    : `в реестре не ${docTypeBase(a.doc_type) === 'ds' ? 'создано' : 'создан'}`}
                </dd>
                {a.notes && (
                  <>
                    <dt>Примечание</dt>
                    <dd className="dpa-reason">{a.notes}</dd>
                  </>
                )}
                {a.created_by_name && (
                  <>
                    <dt>Создал(а)</dt>
                    <dd>{a.created_by_name}</dd>
                  </>
                )}
                {a.assigners.length > 0 && (
                  <>
                    <dt>Назначил(а)</dt>
                    <dd>{a.assigners.join(', ')}</dd>
                  </>
                )}
              </dl>
            </article>
          ))}
          {alerts.length > 0 && both && <h3 className="dpa-section">Новые заявки</h3>}
          {alerts.map((a) => (
            <article key={a.request_id} className="dpa-card" data-kind="new">
              <div className="dpa-card-title">
                {a.request_number != null && <span className="dpa-num">ID {a.request_number}</span>}
                {a.doc_type && <span className="dpa-kind">{DOC_TYPE_LABEL[a.doc_type] || 'Документ'}</span>}
                <span className="dpa-object">{a.object_name || 'Объект не указан'}</span>
                {canOpen && (
                  <button type="button" className="dpa-open" onClick={() => openRequest(a.request_id)}>Открыть заявку</button>
                )}
              </div>
              <dl className="dpa-facts">
                {a.contract_title && (
                  <>
                    <dt>Договор</dt>
                    <dd>{a.contract_title}</dd>
                  </>
                )}
                {a.amount != null && (
                  <>
                    <dt>Сумма</dt>
                    <dd className="dpa-amount">{formatAmount(Number(a.amount))} ₽</dd>
                  </>
                )}
                {a.responsible_name && (
                  <>
                    <dt>Ответственный</dt>
                    <dd>
                      {a.responsible_name}
                      {DP_ROLE_LABEL[a.responsible_role] && <small> · {DP_ROLE_LABEL[a.responsible_role]}</small>}
                    </dd>
                  </>
                )}
                {a.reason && (
                  <>
                    <dt>Примечание</dt>
                    <dd className="dpa-reason">{a.reason}</dd>
                  </>
                )}
                {a.created_by_name && (
                  <>
                    <dt>Создал(а)</dt>
                    <dd>{a.created_by_name}</dd>
                  </>
                )}
              </dl>
            </article>
          ))}
        </div>
        <footer className="dpa-foot">
          <button
            ref={closeRef}
            type="button"
            className="dpa-close"
            onClick={() => dismiss(alerts.map((a) => a.request_id), assigned)}
          >
            Понятно
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  )
}

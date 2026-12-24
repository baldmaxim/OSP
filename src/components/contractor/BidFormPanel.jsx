import { useCallback, useEffect, useRef, useState } from 'react'
import { saveForm } from '../../services/contractorBids'
import { companyFieldState, sourceOf } from '../../utils/bidFormLinks'

// Поля анкеты «Квалификационная и контактная информация» по одному тендеру — блок «Для тендера № N» в «Моей компании»
// (ContractorCompanyTab; решение 24.12.2026 № 9: вкладки «Анкета» в расценке нет). Поля ведёт администратор (bid_form_fields): текст
// или выбор из списка; их можно добавлять, переименовывать и скрывать — блок строится по списку. Ответ пишется при уходе из поля,
// выбор из списка — сразу (bid_form_save). Ответы прошлого тендера организации — по кнопке «Подставить».
// Поля о компании сюда не передают: их ответ один на организацию и стоит рядом, в «Для анкеты тендеров». Если таблицы ответов о
// компании нет (прежняя база), передают все поля; значение из карточки компании показывается без поля ввода.
//
// Ввод не теряется: поле, которое не записалось (отказ сервера), повторяется само при сбое связи (кроме отказов, которые повтором не
// лечатся — приём закрыт, нет доступа): пауза растёт 3 → 6 → 12 → 30 → 30 с, всего пять автоповторов, дальше — только «Повторить» и
// следующая потеря фокуса (любое такое действие начинает счёт автоповторов заново). Плашка с ошибкой объявляется как alert только
// при первом сбое подряд, затем как status. Не записанное при закрытии блока (уход на другой раздел) пытается записаться.

const RETRY_DELAYS_MS = [3000, 6000, 12000, 30000, 30000]
// Отказы, которые повтором не лечатся (приём закрыт, нет доступа, неверные данные): ждём человека, а не повторяем по таймеру.
const PERMANENT_FORM = new Set(['42501', '22023', 'P0001', 'P0002'])

export default function BidFormPanel({
  tenderId, canEdit, fields, answers, card = null, previous, error: loadError, onAnswers, onPreviousUsed,
}) {
  const [status, setStatus] = useState({}) // id поля → 'dirty' | 'saving' | 'saved' | 'error'
  const [error, setError] = useState('')
  // Для повтора: что на экране сейчас (ответы, статусы) и таймер повтора. Ссылки обновляются при каждой отрисовке.
  const live = useRef({})
  live.current = { answers, status }
  const retryTimer = useRef(null)
  const commitRef = useRef(null)
  const autoRetries = useRef(0) // сколько автоповторов подряд уже было (сбрасывается успехом и любым действием человека)
  const [failStreak, setFailStreak] = useState(0) // сколько записей подряд отказано: alert — только у первой

  // Записать заново всё, что не записалось: поля в состоянии «не сохранено» — их текущими значениями. auto — повтор по таймеру.
  const retryFailed = useCallback((auto = false) => {
    clearTimeout(retryTimer.current)
    retryTimer.current = null
    const { answers: now, status: st } = live.current
    const patch = {}
    for (const [id, state] of Object.entries(st)) if (state === 'error') patch[id] = now[id] || ''
    if (Object.keys(patch).length) commitRef.current(patch, auto === true)
  }, [])

  const commit = async (patch, auto = false) => {
    if (!auto) autoRetries.current = 0
    const ids = Object.keys(patch)
    setStatus((s) => ({ ...s, ...Object.fromEntries(ids.map((id) => [id, 'saving'])) }))
    setError('')
    try {
      await saveForm(tenderId, patch)
      setStatus((s) => ({ ...s, ...Object.fromEntries(ids.map((id) => [id, 'saved'])) }))
      autoRetries.current = 0
      setFailStreak(0)
    } catch (e) {
      setStatus((s) => ({ ...s, ...Object.fromEntries(ids.map((id) => [id, 'error'])) }))
      setError(e.message || String(e))
      setFailStreak((n) => n + 1)
      // Повтор сам — только при сбое связи и не больше пяти раз с растущей паузой; отказ, который повтором не лечится, и исчерпанные
      // автоповторы ждут «Повторить» или следующей потери фокуса.
      if (!PERMANENT_FORM.has(String(e?.code || '')) && autoRetries.current < RETRY_DELAYS_MS.length) {
        clearTimeout(retryTimer.current)
        retryTimer.current = setTimeout(() => {
          autoRetries.current += 1
          retryFailed(true)
        }, RETRY_DELAYS_MS[autoRetries.current])
      }
    }
  }
  commitRef.current = commit

  // Блок закрывается (другой раздел, уход со страницы) — таймер снимается, а то, что не записано (изменено или не записалось),
  // пробует записаться в последний раз: ответ уже не покажется, но запись уйдёт.
  useEffect(() => () => {
    clearTimeout(retryTimer.current)
    const { answers: now, status: st } = live.current
    const patch = {}
    for (const [id, state] of Object.entries(st)) if (state === 'dirty' || state === 'error') patch[id] = now[id] || ''
    if (Object.keys(patch).length) commitRef.current(patch)
  }, [])

  const rows = fields.map((f) => ({ f, state: companyFieldState(f, card, null) }))

  // Ответы прошлой анкеты — только в пустые поля.
  const fillFromPrevious = async () => {
    const patch = {}
    for (const { f, state } of rows) {
      const value = previous?.answers?.[f.id]?.value
      if (!value || state.locked || answers[f.id]) continue
      if (f.kind === 'select' && !(f.options || []).includes(value)) continue
      patch[f.id] = value
    }
    onPreviousUsed?.()
    if (!Object.keys(patch).length) return
    onAnswers((a) => ({ ...a, ...patch }))
    await commit(patch)
  }

  const stateText = (f) => {
    const st = status[f.id]
    if (st === 'saving') return 'сохраняем…'
    if (st === 'error') return 'не сохранено — повторим'
    if (st === 'saved') return 'сохранено'
    return ''
  }

  const input = (f) => (f.kind === 'select' ? (
    <select
      id={`bid-f-${f.id}`}
      className="cab-org-input"
      value={answers[f.id] || ''}
      disabled={!canEdit}
      onChange={(e) => {
        const v = e.target.value
        onAnswers((a) => ({ ...a, [f.id]: v }))
        commit({ [f.id]: v })
      }}
    >
      <option value="">— выберите —</option>
      {(f.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
      {answers[f.id] && !(f.options || []).includes(answers[f.id]) && <option value={answers[f.id]}>{answers[f.id]}</option>}
    </select>
  ) : (
    <textarea
      id={`bid-f-${f.id}`}
      className="cab-org-input"
      rows={1}
      maxLength={2000}
      value={answers[f.id] || ''}
      disabled={!canEdit}
      placeholder={canEdit ? (f.hint || 'ответ') : ''}
      onChange={(e) => {
        const v = e.target.value
        onAnswers((a) => ({ ...a, [f.id]: v }))
        setStatus((s) => ({ ...s, [f.id]: 'dirty' }))
      }}
      onBlur={() => { if (status[f.id] === 'dirty' || status[f.id] === 'error') commit({ [f.id]: answers[f.id] || '' }) }}
    />
  ))

  return (
    <>
      {(error || loadError) && (
        <div className="cab-note is-warn" role={failStreak > 1 ? 'status' : 'alert'}>
          {error || loadError}
          {error && <> <button type="button" className="cab-btn-small" onClick={() => retryFailed(false)}>Повторить</button></>}
        </div>
      )}
      {canEdit && previous && (
        <button type="button" className="cab-btn cab-org-previous" onClick={fillFromPrevious}>Подставить ответы из прошлой анкеты</button>
      )}
      <dl className="cab-org-list cab-org-form">
        {rows.map(({ f, state }) => (
          <div key={f.id} className={`cab-org-row${!state.locked && !String(answers[f.id] || '').trim() ? ' is-empty' : ''}`}>
            <dt>
              <label htmlFor={state.locked ? undefined : `bid-f-${f.id}`}>{f.label}</label>
              {f.hint && <span className="cab-org-hint">{f.hint}</span>}
            </dt>
            <dd>
              {state.locked ? (
                <>
                  <span>{state.value}</span>
                  <span className="cab-org-from">из карточки компании{sourceOf(f) ? ` · ${sourceOf(f).label}` : ''}</span>
                </>
              ) : input(f)}
              <span className={`cab-org-state is-${status[f.id] || 'idle'}`} aria-live="polite">{stateText(f)}</span>
            </dd>
          </div>
        ))}
      </dl>
    </>
  )
}

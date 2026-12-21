import { useCallback, useEffect, useRef, useState } from 'react'
import { saveForm, saveCompanyAnswers } from '../../services/contractorBids'
import { VAT_FIELD_CODE } from '../../utils/bidForm'
import { companyFieldState, fieldGroups, isCompanyField, sourceOf } from '../../utils/bidFormLinks'

// Анкета «Квалификационная и контактная информация» по тендеру. Поля ведёт администратор (bid_form_fields): текст
// или выбор из списка (ставка НДС — как выпадающий список на «Главном листе» ВОР); их можно добавлять,
// переименовывать и скрывать — анкета строится по списку. Ответ пишется при уходе из поля, выбор из списка — сразу
// (bid_form_save). Ответы прошлого тендера организации — по кнопке «Подставить». Поля и ответы грузит BidWorkspace:
// ставка НДС нужна итогам расценки и до открытия анкеты.
//
// Анкета и «Моя компания» — одни сведения (миграция 20270115, просьба пользователя 11.11.2026): поля о компании — отдельной группой
// сверху. Связанное с карточкой компании поле, где в карточке есть значение, — только показ (карточку ведёт отдел); остальные поля
// о компании подрядчик заполняет один раз: ответ пишется и в «Мою компанию» (bid_company_save — она же поправляет анкеты идущих
// тендеров), и в анкету этого тендера. Без миграции — одна группа, как раньше.
//
// keepInput (экран тендера подрядчика, 12.2026): ввод не теряется. Поле, которое не записалось (отказ сервера), повторяется само при сбое
// связи (кроме отказов, которые повтором не лечатся — приём закрыт, нет доступа): пауза растёт 3 → 6 → 12 → 30 → 30 с, всего пять
// автоповторов, дальше — только «Повторить» и следующая потеря фокуса (не только у поля в состоянии «изменено»; любое такое действие
// начинает счёт автоповторов заново). Плашка с ошибкой объявляется как alert только при первом сбое подряд, затем как status. Не записанное
// при закрытии панели (уход к другому тендеру) пытается записаться. Без keepInput — как раньше: запись только по потере фокуса, повтора нет.

const RETRY_DELAYS_MS = [3000, 6000, 12000, 30000, 30000]
// Отказы, которые повтором не лечатся (приём закрыт, нет доступа, неверные данные): ждём человека, а не повторяем по таймеру.
const PERMANENT_FORM = new Set(['42501', '22023', 'P0001', 'P0002'])

const IconLock = ({ size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
)

export default function BidFormPanel({
  tenderId, canEdit, fields, answers, card = null, companyAnswers = null, onCompanyAnswers,
  previous, error: loadError, onAnswers, onPreviousUsed, keepInput = false, onFailed,
}) {
  const [status, setStatus] = useState({}) // id поля → 'dirty' | 'saving' | 'saved' | 'error'
  const [error, setError] = useState('')
  const linked = (fields || []).some(isCompanyField)
  // Ответы о компании хранятся у организации, только если таблица есть (companyAnswers не null).
  const companyStore = linked && companyAnswers != null
  // Для повтора: что на экране сейчас (ответы, статусы) и таймер повтора. Ссылки обновляются при каждой отрисовке.
  const live = useRef({})
  live.current = { answers, status, fields }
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
      const own = companyStore ? Object.fromEntries(Object.entries(patch).filter(([id]) => isCompanyField(fields.find((f) => f.id === id)))) : {}
      await Promise.all([
        saveForm(tenderId, patch),
        Object.keys(own).length ? saveCompanyAnswers(own) : null,
      ])
      if (Object.keys(own).length) {
        onCompanyAnswers?.((prev) => {
          const next = { ...(prev || {}) }
          for (const [id, v] of Object.entries(own)) {
            if (String(v ?? '').trim()) next[id] = { label: fields.find((f) => f.id === id)?.label, value: String(v).trim() }
            else delete next[id]
          }
          return next
        })
      }
      setStatus((s) => ({ ...s, ...Object.fromEntries(ids.map((id) => [id, 'saved'])) }))
      autoRetries.current = 0
      setFailStreak(0)
    } catch (e) {
      setStatus((s) => ({ ...s, ...Object.fromEntries(ids.map((id) => [id, 'error'])) }))
      setError(e.message || String(e))
      setFailStreak((n) => n + 1)
      // Повтор сам — только при сбое связи и не больше пяти раз с растущей паузой; отказ, который повтором не лечится, и исчерпанные
      // автоповторы ждут «Повторить» или следующей потери фокуса.
      if (keepInput && !PERMANENT_FORM.has(String(e?.code || '')) && autoRetries.current < RETRY_DELAYS_MS.length) {
        clearTimeout(retryTimer.current)
        retryTimer.current = setTimeout(() => {
          autoRetries.current += 1
          retryFailed(true)
        }, RETRY_DELAYS_MS[autoRetries.current])
      }
    }
  }
  commitRef.current = commit

  // keepInput: есть поле, которое не записалось, — рабочее место отмечает вкладку «Анкета» (панель может быть скрыта).
  const failedNow = keepInput && Object.values(status).includes('error')
  useEffect(() => { onFailed?.(failedNow) }, [failedNow, onFailed])

  // keepInput: панель закрывается (другой тендер, уход со страницы) — таймер снимается, а то, что не записано (изменено или
  // не записалось), пробует записаться в последний раз: ответ уже не покажется, но запись уйдёт.
  useEffect(() => {
    if (!keepInput) return undefined
    return () => {
      clearTimeout(retryTimer.current)
      const { answers: now, status: st } = live.current
      const patch = {}
      for (const [id, state] of Object.entries(st)) if (state === 'dirty' || state === 'error') patch[id] = now[id] || ''
      if (Object.keys(patch).length) commitRef.current(patch)
    }
  }, [keepInput])

  // Ответы прошлой анкеты — только на поля по тендеру: поля о компании и так стоят сами.
  const fillFromPrevious = async () => {
    const active = new Map((fields || []).map((f) => [f.id, f]))
    const patch = {}
    for (const [id, v] of Object.entries(previous?.answers || {})) {
      const f = active.get(id)
      if (!f || !v?.value || answers[id] || (linked && isCompanyField(f))) continue
      if (f.kind === 'select' && !(f.options || []).includes(v.value)) continue
      patch[id] = v.value
    }
    onPreviousUsed?.()
    if (!Object.keys(patch).length) return
    onAnswers((a) => ({ ...a, ...patch }))
    await commit(patch)
  }

  if (fields === null) return <div className="bid-state">Загрузка анкеты…</div>
  if (!fields.length) return <div className="bid-state">{loadError ? `Анкета не загрузилась: ${loadError}` : 'Анкета пока не настроена.'}</div>

  const filled = fields.filter((f) => String(answers[f.id] || '').trim()).length
  const stateText = (f) => {
    const st = status[f.id]
    if (st === 'saving') return 'сохраняем…'
    if (st === 'error') return keepInput ? 'не сохранено — повторим' : 'не сохранено'
    if (st === 'saved') return companyStore && isCompanyField(f) ? 'сохранено — и в «Моей компании», и во всех ваших идущих тендерах' : 'сохранено'
    return ''
  }
  const tenderFieldsLeft = fields.some((f) => !(linked && isCompanyField(f)))
  const showPrevious = canEdit && previous && tenderFieldsLeft

  const input = (f) => (f.kind === 'select' ? (
    <select
      id={`bid-f-${f.id}`}
      className="bid-select bid-form-select"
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
      onBlur={() => { if (status[f.id] === 'dirty' || (keepInput && status[f.id] === 'error')) commit({ [f.id]: answers[f.id] || '' }) }}
    />
  ))

  const row = (f) => {
    const company = linked && isCompanyField(f)
    const st = company ? companyFieldState(f, card, companyAnswers) : null
    const empty = !String(answers[f.id] || '').trim()
    return (
      <li key={f.id} className={`bid-form-row${f.code === VAT_FIELD_CODE ? ' is-vat' : ''}${company && empty ? ' is-empty-company' : ''}`}>
        <label className="bid-form-label" htmlFor={`bid-f-${f.id}`}>
          {f.label}
          {f.hint && <span className="bid-form-hint">{f.hint}</span>}
        </label>
        <div className="bid-form-input">
          {st?.locked ? (
            <>
              <div className="bid-form-value" id={`bid-f-${f.id}`}><IconLock />{st.value}</div>
              <span className="bid-form-from is-card">
                из «Моей компании» ({sourceOf(f)?.label || 'карточка компании'}) · изменить — письмом на tender.osp@su10.ru
              </span>
            </>
          ) : (
            <>
              {input(f)}
              <span className={`bid-form-state is-${status[f.id] || 'idle'}`} aria-live="polite">{stateText(f)}</span>
              {company && st?.cardRaw && (
                <span className="bid-form-from">В «Моей компании»: {st.cardRaw} — такого варианта в анкете нет{canEdit ? ', выберите подходящий' : ''}.</span>
              )}
              {company && canEdit && !st?.cardRaw && !status[f.id] && companyStore && (
                <span className="bid-form-from">
                  {sourceOf(f) ? 'В «Моей компании» не указано — ответ сохранится для всех тендеров.' : 'Один ответ на компанию: подставится в каждый тендер и виден в «Моей компании».'}
                </span>
              )}
            </>
          )}
        </div>
      </li>
    )
  }

  const { company, tender } = fieldGroups(fields)
  return (
    <div className="bid-form">
      <div className="bid-filters">
        <span className="bid-filters-total">Заполнено {filled} из {fields.length}</span>
        {showPrevious && (
          <button type="button" className="cab-btn" onClick={fillFromPrevious}>Подставить ответы из прошлой анкеты</button>
        )}
      </div>
      {(error || loadError) && (
        <div className="bid-note is-warn" role={keepInput ? (failStreak > 1 ? 'status' : 'alert') : undefined}>
          {error || loadError}
          {keepInput && error && <> <button type="button" className="bid-link" onClick={() => retryFailed(false)}>Повторить</button></>}
        </div>
      )}
      {linked ? (
        <>
          {company.length > 0 && (
            <section className="bid-form-group is-company" aria-label="О компании">
              <div className="bid-form-group-head">
                <b>О компании</b>
                <span>одинаково во всех тендерах — из «Моей компании»; заполненное здесь сохраняется там же</span>
              </div>
              <ol className="bid-form-list">{company.map(row)}</ol>
            </section>
          )}
          {tender.length > 0 && (
            <section className="bid-form-group" aria-label="По этому тендеру">
              <div className="bid-form-group-head">
                <b>По этому тендеру</b>
                <span>свои ответы в каждом тендере</span>
              </div>
              <ol className="bid-form-list">{tender.map(row)}</ol>
            </section>
          )}
        </>
      ) : (
        <ol className="bid-form-list">{fields.map(row)}</ol>
      )}
    </div>
  )
}

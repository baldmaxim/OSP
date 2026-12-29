import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import TenderPopover from '../TenderPopover'
import { showToast } from '../../CopyToast'
import { IconLink, IconPencil } from '../../icons/ActionIcons'
import { parseSummaryLinkInput, safeHttpUrl } from '../../../utils/tenderScreenModel'

function ExternalIcon({ size = 12 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </svg>
  )
}

// «Сводная КП» — кнопка в строке «Сравнение КП» (2.3 экрана тендера) с окошком для ссылки.
//   есть ссылка http(s)  — ссылка «Сводная КП ↗» в новой вкладке и (при правке) ✎, открывающий то же окошко с текущим значением;
//   нет ссылки           — кнопка «Сводная КП · нет ссылки» → окошко с полем; без права правки — неактивная подпись;
//   прежнее значение, не http(s) (реестр сохранял ссылку как есть: путь `\\сервер\папка`, текст) — показывается текстом с подсказкой,
//                           без <a>; ✎ у редактора; сохранить из окошка можно только http(s) или пустое поле.
// Записи в базу здесь нет: onSave(value | null) → Promise<{ ok, message }> — запись, журнал и обновление сводки делает страница.
// Какое окошко открыто, решает родитель (open / onOpenChange): одновременно открыто одно. onOpenChange(open) возвращает false,
// если родитель отказал (занято другое окошко). Пока идёт запись, окошко не закрывается и не переключается — ни щелчком по кнопке,
// ни Esc, ни щелчком мимо: ответ сервера (в том числе ошибка) должен остаться перед глазами; занятость сообщает onBusyChange.
//   link — tenders.summary_proposal_link; canEdit — правка «Тендеров» у неудалённого тендера.
export default function KpSummaryLinkControl({ link, canEdit, open, onOpenChange, onSave, onBusyChange }) {
  // Одна кнопка на экране: id постоянные (aria-controls, подпись поля).
  const inputId = 'tsc-summary-url'
  const popId = 'tsc-pop-summary'
  const errorId = 'tsc-summary-err'
  const anchorRef = useRef(null)
  const inputRef = useRef(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  // После неудачной записи фокус возвращается в поле (оно на время записи недоступно): счётчик запускает эффект уже после перерисовки.
  const [refocus, setRefocus] = useState(0)
  const busyRef = useRef(onBusyChange)
  busyRef.current = onBusyChange
  // Контрол ушёл с экрана посреди записи — занятость снимаем: иначе родитель так и не откроет другие окошки.
  useEffect(() => () => { busyRef.current?.(false) }, [])

  const current = String(link || '').trim()
  const isLink = !!safeHttpUrl(current)

  // Окошко открылось: поле — с текущим значением, без прежней ошибки, фокус в поле.
  useEffect(() => {
    if (!open) return
    setDraft(current)
    setError('')
    inputRef.current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    if (refocus) inputRef.current?.focus()
  }, [refocus])

  // После удачной записи фокус — на кнопку, пришедшую на смену якорю (нет ссылки ↔ ✎). Ставится, когда React уже закрыл окошко и заменил
  // кнопку: раньше якорем была бы прежняя кнопка, и фокус пропадал вместе с ней. Если человек за время записи увёл фокус на другой
  // элемент, не перехватываем.
  const returnFocus = useRef(false)
  useLayoutEffect(() => {
    if (open || !returnFocus.current) return
    returnFocus.current = false
    const active = document.activeElement
    if (!active || active === document.body) anchorRef.current?.focus()
  }, [open])

  const close = () => onOpenChange(false)
  // Пока запись идёт, окошко не закрывается (false — отказ: TenderPopover не переносит фокус на кнопку).
  const onPopClose = () => (savingRef.current ? false : close())

  const submit = async (e) => {
    e.preventDefault()
    if (savingRef.current) return
    const parsed = parseSummaryLinkInput(draft)
    if (parsed.error) { setError(parsed.error); return }
    if (parsed.value === (current || null)) { close(); anchorRef.current?.focus(); return }
    savingRef.current = true
    setSaving(true)
    setError('')
    onBusyChange?.(true)
    let result
    try {
      result = await onSave(parsed.value)
    } catch (err) {
      result = { ok: false, message: 'Не удалось сохранить: ' + (err?.message || err) }
    }
    savingRef.current = false
    onBusyChange?.(false) // до close(): занятое окошко родитель не закрывает
    setSaving(false)
    if (result?.ok) {
      if (parsed.value) showToast('Ссылка на сводную КП сохранена') // удалили ссылку — «сохранена» не говорим
      returnFocus.current = true
      close()
    } else {
      setError(result?.message || 'Не удалось сохранить ссылку')
      setRefocus((n) => n + 1)
    }
  }

  // Пока идёт запись, щелчок по кнопке-якорю окошко не закрывает.
  const toggle = () => { if (!savingRef.current) onOpenChange(!open) }

  const popover = canEdit && (
    <TenderPopover id={popId} open={open} onClose={onPopClose} anchorRef={anchorRef} label="Ссылка на сводную КП">
      <form className="tsc-link-form" onSubmit={submit} noValidate>
        <label className="tsc-kpd-label" htmlFor={inputId}>Ссылка на сводную КП</label>
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          inputMode="url"
          autoComplete="off"
          placeholder="https://…"
          value={draft}
          onChange={(e) => { setDraft(e.target.value); if (error) setError('') }}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={error ? errorId : undefined}
          disabled={saving}
        />
        <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Сохранение…' : 'Сохранить'}</button>
        <button type="button" className="btn-secondary" onClick={close} disabled={saving}>Отмена</button>
        {error && <p className="tsc-kpd-error" id={errorId} role="alert">{error}</p>}
      </form>
    </TenderPopover>
  )

  // Нет ссылки.
  if (!current) {
    if (!canEdit) return <span className="tsc-kpd-note">Сводная КП: нет ссылки</span>
    return (
      <>
        <button
          ref={anchorRef}
          type="button"
          className="btn-secondary tsc-kpd-btn"
          aria-expanded={open}
          aria-controls={popId}
          onClick={toggle}
        >
          <IconLink size={15} /> Сводная КП <span className="tsc-kpd-none">нет ссылки</span>
        </button>
        {popover}
      </>
    )
  }

  const edit = canEdit && (
    <button
      ref={anchorRef}
      type="button"
      className="btn-secondary tsc-kpd-edit"
      aria-expanded={open}
      aria-controls={popId}
      aria-label="Изменить ссылку на сводную КП"
      title="Изменить ссылку"
      onClick={toggle}
    >
      <IconPencil size={14} />
    </button>
  )

  return (
    <>
      <span className="tsc-kpd-sum">
        {isLink ? (
          <a className="btn-secondary tsc-kpd-btn" href={current} target="_blank" rel="noopener noreferrer" title="Открыть сводную КП">
            <IconLink size={15} /> Сводная КП <ExternalIcon size={12} />
          </a>
        ) : (
          // Прежнее значение — не ссылка: показываем как есть, открыть его нельзя.
          <span className="btn-secondary tsc-kpd-btn tsc-kpd-text" title={current}>
            <IconLink size={15} /> <span className="tsc-kpd-textlabel">Сводная КП:</span> <span className="tsc-kpd-path">{current}</span>
          </span>
        )}
        {edit}
      </span>
      {popover}
    </>
  )
}

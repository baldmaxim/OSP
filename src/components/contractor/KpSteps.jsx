import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ActionButton } from '../../shared/ui/action-button'
import { IconAction } from '../../shared/ui/icon-action'
import { IconCheck, IconChevronDown, IconLetter } from '../icons/ActionIcons'
import { IconCopy } from '../icons/ToolbarIcons'
import { TENDER_MAILBOX } from '../../utils/bidMail'
import { fieldsCount } from '../../utils/bidKpReady'

// Путь КП: «Расценить ВОР → Заполнить анкету → Подтвердить КП → Зафиксировать письмом» (решения владельца 24 и 25.12.2026). Шаги показывают
// только состояние; действия — в строке «Объединённый ВОР» (BidVorSummary). Один список — для строки над сводкой, нижней панели телефона и
// окна «Как отправить КП».

// mode — kpView; priced / items — позиции всех ведомостей; blank — пустые поля анкеты (null — ещё читается, false — анкеты нет);
// vatText — подпись ставки; anketaTo — адрес «Моей компании»; ready — всё расценено и заполнено; confirmedText — дата отметки.
// → [{ key, title, note, done, now, warn }]
export function kpStepList({ mode, priced, items, blank, vatText, anketaTo, editable, ready, confirmedText, mailed, mailHref, onMail, onFirstEmpty }) {
  const closed = mode === 'closed' || mode === 'closed-stale'
  const full = items > 0 && priced === items
  const confirmNote = {
    error: 'не загрузилось', confirm: ready ? 'кнопкой в строке ВОР' : 'после шагов 1 и 2', stale: ready ? 'подтвердите снова' : 'после шагов 1 и 2',
    confirmed: confirmedText, closed: 'не подтверждено', 'closed-stale': `${confirmedText} · устарело`,
  }[mode] ?? 'загружаем…'
  const steps = [
    !closed && {
      key: 'price', title: 'Расценить ВОР', done: full,
      note: full ? 'все позиции с ценой' : <>{priced} из {items}{editable && items > 0 && <> · <button type="button" className="bid-link" onClick={onFirstEmpty}>к пустой</button></>}</>,
    },
    !closed && blank !== false && {
      key: 'anketa', title: 'Заполнить анкету', done: blank === 0,
      note: blank === null ? 'загружаем…' : blank === 0 ? vatText || 'заполнена' : <Link to={anketaTo}>осталось {fieldsCount(blank)}</Link>,
    },
    mode !== 'legacy' && { key: 'confirm', title: 'Подтвердить КП', done: mode === 'confirmed', note: confirmNote, warn: mode === 'stale' || mode === 'error' },
    {
      key: 'mail', title: 'Зафиксировать письмом', done: mailed,
      note: <span className="kp-mailbox"><a href={mailHref} onClick={onMail}>{TENDER_MAILBOX}</a><CopyMailbox /></span>,
    },
  ].filter(Boolean)
  const now = closed ? -1 : steps.findIndex((s) => !s.done)
  return steps.map((s, i) => ({ ...s, now: i === now }))
}

export function KpSteps({ steps, column = false }) {
  return (
    <ol className={`kp-steps${column ? ' is-column' : ''}`}>
      {steps.map((s, i) => (
        <li key={s.key} data-step={s.key} className={[s.done && 'is-done', s.now && 'is-now', s.warn && 'is-warn'].filter(Boolean).join(' ') || undefined}
          aria-current={s.now ? 'step' : undefined}>
          <span className="kp-step-mark" aria-hidden="true">{s.done ? <IconCheck size={12} /> : i + 1}</span>
          <span className="kp-step-text"><b>{s.title}</b>{s.done && <span className="bid-sr-only"> — выполнено</span>}{s.note && <small>{s.note}</small>}</span>
        </li>
      ))}
    </ol>
  )
}

export function CopyMailbox() {
  const [result, setResult] = useState('')
  const timer = useRef(null)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = async () => {
    let next = 'Скопировано'
    try { await navigator.clipboard.writeText(TENDER_MAILBOX) } catch { next = 'Не удалось скопировать' }
    setResult(next)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setResult(''), 2500)
  }
  return (
    <>
      <IconAction size="xs" label={result || 'Скопировать адрес'} icon={result === 'Скопировано' ? <IconCheck size={14} /> : <IconCopy size={14} />} onClick={copy} />
      <span className="bid-sr-only" aria-live="polite">{result}</span>
    </>
  )
}

// Строка шагов над сводкой: «?» открывает окно «Как отправить КП».
export function KpStepsLine({ steps, onHow }) {
  return (
    <section className="kp-line" aria-label="Как отправить КП">
      <KpSteps steps={steps} />
      <button type="button" className="kp-how" aria-label="Как отправить КП" title="КП фиксируется электронным письмом на почту тендерного отдела" onClick={onHow}>?</button>
    </section>
  )
}

// Телефон: текущий шаг — закреплённой панелью снизу. Панель открывает окно с шагами, кнопка справа ведёт к делу текущего шага; пока
// вводят цену, панель скрыта (BidWorkspace.css) — над клавиатурой остаётся место таблице.
export function KpPhoneBar({ steps, open, onOpen, onFirstEmpty, anketaTo, onShowConfirm, canConfirm, mailHref, onMail }) {
  const at = steps.findIndex((s) => s.now)
  const now = steps[at]
  const action = {
    price: () => <ActionButton onClick={onFirstEmpty}>К пустой</ActionButton>,
    anketa: () => <ActionButton to={anketaTo}>Анкета</ActionButton>,
    confirm: () => canConfirm && <ActionButton onClick={onShowConfirm}>К кнопке</ActionButton>,
    mail: () => <ActionButton href={mailHref} onClick={onMail}><IconLetter size={14} />Написать</ActionButton>,
  }[now?.key]
  return (
    <div className="kp-bar">
      <button type="button" className="kp-bar-main" aria-haspopup="dialog" aria-expanded={open} onClick={onOpen}>
        <span className="kp-bar-seg" aria-hidden="true">{steps.map((s) => <i key={s.key} className={s.done ? 'is-done' : s.now ? 'is-now' : undefined} />)}</span>
        <span className="kp-bar-text"><small>{now ? `Шаг ${at + 1} из ${steps.length}` : 'Готово'}</small><b>{now ? now.title : 'КП отправлено'}</b></span>
        <span className="kp-bar-up" aria-hidden="true"><IconChevronDown size={16} /></span>
      </button>
      {action?.()}
    </div>
  )
}

import { useEffect, useRef, useState } from 'react'
import { ActionButton } from '../../shared/ui/action-button'
import { Notice } from '../../shared/ui/notice'
import { IconCheck, IconFileCheck, IconLetter } from '../icons/ActionIcons'
import { TENDER_MAILBOX } from '../../utils/bidMail'

// «КП фиксируется электронным письмом на почту тендерного отдела» (решения владельца 24.12.2026): постоянный блок под
// сводкой ВОР с тремя шагами и отметкой выполненных. Те же шаги — в окне «Как отправить КП» (KpSendDialog).
// withConfirm = false (прежний портал без подтверждения, расценка закрыта) — только шаги «скачайте» и «отправьте».

export function KpSteps({ withConfirm = true, confirmed = false, downloaded = false, mailed = false, mailHref, onMail }) {
  const steps = [
    withConfirm && [confirmed, 'Подтвердите КП (кнопка «Подтвердить» справа в строке ИТОГО).'],
    [downloaded, <>Скачайте заполненное КП (значок{' '}
      <span className="kp-inline" role="img" aria-label="файл с галочкой"><IconFileCheck size={14} /></span>).</>],
    [mailed, <>Отправьте письмом на <a href={mailHref} onClick={onMail}>{TENDER_MAILBOX}</a>.</>],
  ].filter(Boolean)
  return (
    <ol className="kp-steps">
      {steps.map(([done, text], i) => (
        <li key={i} className={done ? 'is-done' : undefined}>
          <span className="kp-step-mark" aria-hidden="true">{done ? <IconCheck size={12} /> : i + 1}</span>
          <span>{text}{done && <span className="bid-sr-only"> — выполнено</span>}</span>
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
    <button type="button" className="cab-btn" onClick={copy}>
      <span aria-live="polite">{result || 'Скопировать адрес'}</span>
    </button>
  )
}

export default function KpMailNotice({ steps, mailHref, onMail, onHow }) {
  return (
    <div className="kp-mail">
      <Notice role="note" icon={<IconLetter size={16} />}>
        <h3>КП фиксируется электронным письмом на почту тендерного отдела</h3>
        <KpSteps {...steps} mailHref={mailHref} onMail={onMail} />
        <div className="kp-actions">
          <ActionButton href={mailHref} onClick={onMail}><IconLetter size={14} />Написать письмо</ActionButton>
          <CopyMailbox />
          <button type="button" className="bid-link kp-how" onClick={onHow}>Как отправить КП</button>
        </div>
      </Notice>
    </div>
  )
}

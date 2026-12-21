import { useEffect, useRef, useState } from 'react'
import { IconCopy } from '../../../components/icons/ToolbarIcons'

// «Бабл» контакта: подпись, значение-ссылка (почта, телефон) и кнопка «Скопировать». Без знаний о предметной области:
// что за контакт, подписи и адрес ссылки передаёт хозяин.
//
// label          — подпись над значением («Связь с отделом»);
// value          — значение («name@example.ru»): текст ссылки и то, что попадёт в буфер обмена;
// href           — адрес ссылки (mailto:, tel:); без него значение — обычный текст;
// icon           — необязательный значок (узел 16px) слева, декоративный;
// copyLabel      — подпись кнопки копирования («Скопировать»); у узкого чипа остаётся значок, имя — в aria-label и title;
// copyAriaLabel  — имя кнопки для диктора (по умолчанию «<copyLabel> <value>»); обязано содержать copyLabel;
// copiedLabel    — подпись кнопки после копирования («Скопировано»), failedLabel — если буфер недоступен;
// copy           — своя функция копирования (value → Promise<boolean>), например с запасным путём для http; по умолчанию —
//                  navigator.clipboard.writeText;
// align          — start (по умолчанию) | end: чип прижат к левому или правому краю своего контейнера;
// data-*         — пробрасываются на корень.
//
// Адаптив — по собственному контейнеру (корень — блок с container-type), ширину ему задаёт хозяин (во flex-строке — своей
// обёрткой: min-width и flex-grow; у корня с container-type ширина по содержимому нулевая): до 36rem чип занимает всю ширину,
// копирование — значком.
const COPIED_MS = 1800

const dataAttributes = (rest) => Object.fromEntries(Object.entries(rest).filter(([name]) => name.startsWith('data-')))

async function defaultCopy(value) {
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    return false
  }
}

export default function ContactChip({
  label, value, href, icon = null, copyLabel = 'Скопировать', copyAriaLabel, copiedLabel = 'Скопировано',
  failedLabel = 'Не удалось скопировать', copy = defaultCopy, align = 'start', className = '', ...rest
}) {
  // null — покой; 'done' | 'failed' — итог последнего копирования (сбрасывается через пару секунд).
  const [result, setResult] = useState(null)
  const timer = useRef(null)
  useEffect(() => () => clearTimeout(timer.current), [])

  const onCopy = async () => {
    const ok = await copy(value)
    setResult(ok ? 'done' : 'failed')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setResult(null), COPIED_MS)
  }

  const shown = result === 'done' ? copiedLabel : result === 'failed' ? failedLabel : copyLabel
  const buttonName = copyAriaLabel || `${copyLabel} ${value}`
  return (
    <div className={`sh-contact-chip${align === 'end' ? ' sh-contact-chip--end' : ''}${className ? ` ${className}` : ''}`} {...dataAttributes(rest)}>
      <div className="sh-contact-chip__body">
        {icon && <span className="sh-contact-chip__icon" aria-hidden="true">{icon}</span>}
        <span className="sh-contact-chip__text">
          <span className="sh-contact-chip__label">{label}</span>
          {href
            ? <a className="sh-contact-chip__value" href={href} title={value}>{value}</a>
            : <span className="sh-contact-chip__value" title={value}>{value}</span>}
        </span>
        <button
          type="button"
          className={`sh-contact-chip__copy${result ? ` is-${result}` : ''}`}
          aria-label={buttonName}
          title={buttonName}
          onClick={onCopy}
        >
          <IconCopy size={14} />
          <span className="sh-contact-chip__copy-text">{shown}</span>
        </button>
        {/* Итог копирования — для диктора: имя кнопки остаётся прежним, а сообщение приходит отдельно. */}
        <span className="ui-sr-only" role="status" aria-live="polite">{result ? shown : ''}</span>
      </div>
    </div>
  )
}

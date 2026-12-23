import { Link } from 'react-router-dom'

/**
 * Очевидное действие значком: имя для диктора (`label`) обязательно, подсказка (`title`) по умолчанию та же. С `to` или
 * `href` — ссылка, иначе кнопка. Класс `.btn-icon` — чтобы действовали правила кнопок-значков рабочего слоя и экранов.
 */
export default function IconAction({
  label, title = label, icon, to, href, state, target, rel, tone = 'neutral', size = 'md', disabled = false, className, ...rest
}) {
  const classes = ['btn-icon', 'sh-icon-action', size !== 'md' && `sh-icon-action--${size}`,
    tone === 'danger' && 'sh-icon-action--danger', className].filter(Boolean).join(' ')
  const common = { ...rest, className: classes, title, 'aria-label': label }
  // Недоступное действие — кнопка: у ссылки нет disabled.
  if (to && !disabled) return <Link {...common} to={to} state={state} target={target} rel={rel}>{icon}</Link>
  if (href && !disabled) {
    return <a {...common} href={href} target={target} rel={rel ?? (target === '_blank' ? 'noopener noreferrer' : undefined)}>{icon}</a>
  }
  return <button {...common} type="button" disabled={disabled}>{icon}</button>
}

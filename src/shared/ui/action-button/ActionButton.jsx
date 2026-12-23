import { Link } from 'react-router-dom'

/**
 * Значимое действие кнопкой с подписью. Элемент — `as`, иначе по адресу: `to` — ссылка портала, `href` — обычная ссылка,
 * без них — `button`.
 */
export default function ActionButton({
  as, to, href, tone = 'accent', block = false, trailingIcon, ariaLabel, className, children, ...rest
}) {
  const Tag = as ?? (to ? Link : href ? 'a' : 'button')
  const classes = ['sh-action-button', `sh-action-button--${tone}`, block && 'sh-action-button--block', className]
    .filter(Boolean).join(' ')
  const target = Tag === 'button' ? { type: 'button' } : to ? { to } : { href }
  return (
    <Tag {...target} {...rest} className={classes} aria-label={ariaLabel}>
      {children}
      {trailingIcon && <span className="sh-action-button__icon" aria-hidden="true">{trailingIcon}</span>}
    </Tag>
  )
}

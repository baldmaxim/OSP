import ExpandChevron from './ExpandChevron.jsx'

/**
 * Кнопка раскрытия строки. `label` — доступное имя и подсказка. `aria-expanded`, `aria-controls` и `onClick` приходят
 * из `toggleProps(row)` таблицы — остальными свойствами.
 */
export default function ExpandToggle({ label, className, ...rest }) {
  const expanded = rest['aria-expanded'] === true
  return (
    <button type="button" className={className ? `sh-registry-toggle ${className}` : 'sh-registry-toggle'} aria-label={label} title={label} {...rest}>
      <ExpandChevron open={expanded} />
    </button>
  )
}

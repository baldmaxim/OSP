import { IconChevronRight } from '../../../components/icons/ActionIcons'

/**
 * Стрелка раскрытия — только признак состояния, скрыта от диктора: раскрывает кнопка (ExpandToggle или своя кнопка
 * хозяина). `placeholder` — пустое место той же ширины у строки без раскрытия.
 */
export default function ExpandChevron({ open = false, placeholder = false, className }) {
  const classes = ['sh-registry-chevron', open && 'is-open', placeholder && 'is-placeholder', className].filter(Boolean).join(' ')
  return <span className={classes} aria-hidden="true"><IconChevronRight /></span>
}

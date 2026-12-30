/**
 * Переключатель из нескольких кнопок в одной рамке: выбрано всегда одно значение.
 * Высота — `--ui-control-h` того места, где он стоит.
 *
 * @param {object} props
 * @param {Array<{ value: string, label: import('react').ReactNode, title?: string }>} props.options
 * @param {string} props.value Выбранное значение.
 * @param {(value: string) => void} props.onChange Нажата кнопка (в том числе уже выбранная): что значит повторное
 *   нажатие, решает хозяин.
 * @param {string} [props.label] Доступное имя группы.
 * @param {string} [props.labelledBy] Или id видимой подписи.
 * @param {'md' | 'sm'} [props.size] `sm` — мельче и теснее.
 * @param {boolean} [props.stretch] Вся ширина, равные части.
 * @param {string} [props.className] Класс хозяина на корне — только для внешнего расположения.
 */
export default function Segmented({ options, value, onChange, label, labelledBy, size = 'md', stretch = false, className }) {
  const classes = ['sh-segmented', `sh-segmented--${size}`, stretch && 'sh-segmented--stretch', className].filter(Boolean).join(' ')
  return (
    <div className={classes} role="group" aria-label={label} aria-labelledby={labelledBy}>
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            className={`sh-segmented__btn${active ? ' is-active' : ''}`}
            aria-pressed={active}
            title={option.title}
            onClick={() => onChange(option.value)}
          >{option.label}</button>
        )
      })}
    </div>
  )
}

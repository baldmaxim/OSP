import tabPanelProps from './tabPanelProps.js'

/**
 * Строка вкладок. Выбранную вкладку держит хозяин; панели рисует он же и даёт им `tabPanelProps(idPrefix, key)`.
 * Стрелки влево и вправо ходят по кругу, Home и End — к краям; все вкладки остаются в порядке Tab.
 *
 * @param {object} props
 * @param {Array<{ key: string, label: import('react').ReactNode, mounted?: boolean }>} props.tabs `mounted` — панель
 *   остаётся в DOM скрытой, и вкладка ссылается на неё, даже когда не выбрана.
 * @param {string} props.value Ключ выбранной вкладки.
 * @param {(key: string) => void} props.onChange Нажата вкладка (в том числе уже выбранная).
 * @param {string} props.label Доступное имя списка вкладок.
 * @param {string} props.idPrefix Начало id вкладок и панелей.
 * @param {import('react').ReactNode} [props.aside] Что стоит у правого края строки, вне списка вкладок.
 * @param {string} [props.className] Класс хозяина на корне — только для внешнего расположения.
 */
export default function Tabs({ tabs, value, onChange, label, idPrefix, aside = null, className }) {
  const onKeyDown = (event) => {
    // Alt+стрелка — переход назад в браузере, его не занимаем.
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const buttons = [...event.currentTarget.querySelectorAll('[role="tab"]')]
    const at = buttons.indexOf(event.target)
    if (at < 0) return
    const last = buttons.length - 1
    const next = { ArrowRight: at === last ? 0 : at + 1, ArrowLeft: at === 0 ? last : at - 1, Home: 0, End: last }[event.key]
    if (next === undefined) return
    event.preventDefault()
    onChange(tabs[next].key)
    buttons[next].focus({ preventScroll: true })
    buttons[next].scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  return (
    <div className={`sh-tabs${aside ? ' has-aside' : ''}${className ? ` ${className}` : ''}`}>
      <div className="sh-tabs__bar">
        <div className="sh-tabs__list" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
          {tabs.map((tab) => {
            const selected = tab.key === value
            const panel = tabPanelProps(idPrefix, tab.key)
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                id={panel['aria-labelledby']}
                aria-selected={selected}
                aria-controls={selected || tab.mounted ? panel.id : undefined}
                className={`sh-tabs__tab${selected ? ' is-active' : ''}`}
                onClick={() => onChange(tab.key)}
              >{tab.label}</button>
            )
          })}
        </div>
        {aside && <div className="sh-tabs__aside">{aside}</div>}
      </div>
    </div>
  )
}

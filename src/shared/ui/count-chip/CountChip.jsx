// Чип «число + подпись» (например «5 в работе»). Без знаний о предметной области: число, подпись и тон передаёт хозяин.
//
// value  — число или null (нет данных);
// label  — подпись («в работе»);
// tone   — accent | neutral | warn; для нуля тон игнорируется — чип нейтральный и приглушённый;
// state  — ready (по умолчанию) | loading (заглушка той же высоты, скрыта от диктора) | failed («— подпись»);
// title  — подсказка; у failed по умолчанию «Не удалось загрузить»;
// data-* — пробрасываются на корень (хозяин ставит по ним ключи для тестов).
//
// Доступное имя: перед значением — скрытая запятая (.ui-sr-only из workUi.css), поэтому строка списка читается
// «Название, 5 в работе, 4 не начаты», а баннер — «Название, 23 в работе».
const TONES = new Set(['accent', 'neutral', 'warn'])

function dataAttributes(rest) {
  return Object.fromEntries(Object.entries(rest).filter(([name]) => name.startsWith('data-')))
}

export default function CountChip({ value = null, label, tone = 'neutral', state = 'ready', title, className = '', ...rest }) {
  const data = dataAttributes(rest)
  const hasValue = typeof value === 'number' && Number.isFinite(value)

  if (state === 'loading') {
    return <span className={`sh-count-chip sh-count-chip--loading ${className}`.trim()} aria-hidden="true" {...data} />
  }

  if (state === 'failed' || !hasValue) {
    return (
      <span
        className={`sh-count-chip sh-count-chip--failed ${className}`.trim()}
        title={title || 'Не удалось загрузить'}
        {...data}
      >
        <span className="ui-sr-only">, </span>
        <span aria-hidden="true">—</span>
        <span className="sh-count-chip__label">{label}</span>
        <span className="ui-sr-only">: не удалось загрузить</span>
      </span>
    )
  }

  const kind = value === 0 ? 'zero' : (TONES.has(tone) ? tone : 'neutral')
  return (
    <span className={`sh-count-chip sh-count-chip--${kind} ${className}`.trim()} title={title} {...data}>
      <span className="ui-sr-only">, </span>
      <span className="sh-count-chip__value">{value.toLocaleString('ru-RU')}</span>
      <span className="sh-count-chip__label">{label}</span>
    </span>
  )
}

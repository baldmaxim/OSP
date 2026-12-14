import { IconCoins, IconCompare } from '../../icons/ToolbarIcons'
import { safeHttpUrl } from '../../../utils/tenderScreenModel'

// Стрелка «открыть в новой вкладке» — как у «ПЗ ↗» в «Проверке КП».
function ExternalIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M7 17 17 7" /><path d="M8 7h9v9" />
    </svg>
  )
}

// Плашка документа: значок и короткая подпись, без «Открыть документ».
//   ссылка http(s) — открывается в новой вкладке (↗), полный адрес — в подсказке;
//   прежнее значение-путь (\\сервер\папка, текст) — подписью, значение в подсказке: подставлять его в адрес нельзя;
//   пусто — приглушённая плашка «нет ссылки», чтобы место документа было видно всегда.
// kind — ключ для тестов (data-doc), label — подпись на плашке, what — «план затрат» / «сводную КП» для подсказки.
export function TenderDocLink({ kind, label, what, icon, value }) {
  const raw = String(value || '').trim()
  const href = safeHttpUrl(raw)
  if (href) {
    return (
      <a
        className="tsc-doclink is-ready"
        data-doc={kind}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        title={`Открыть ${what} в новой вкладке\n${href}`}
        aria-label={`${label} — открыть ${what}`}
      >
        {icon}<span>{label}</span><ExternalIcon />
      </a>
    )
  }
  return (
    <span className={`tsc-doclink ${raw ? 'is-text' : 'is-none'}`} data-doc={kind} title={raw ? `${label}: ${raw}` : `${label}: ссылки пока нет`}>
      {icon}<span>{label}</span>
      <span className="ui-sr-only">{raw ? `: ${raw}` : ': нет ссылки'}</span>
    </span>
  )
}

// Ссылки шапки: план затрат и сводная КП. Значения — из строки тендера: после записи ссылки в «Сводных КП» плашка меняется сразу.
export default function TenderDocLinks({ tender }) {
  return (
    <>
      <TenderDocLink kind="pz" label="ПЗ" what="план затрат" icon={<IconCoins size={14} />} value={tender?.cost_plan_link} />
      <TenderDocLink kind="summary" label="Сводная КП" what="сводную КП" icon={<IconCompare size={14} />} value={tender?.summary_proposal_link} />
    </>
  )
}

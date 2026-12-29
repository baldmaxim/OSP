import { memo } from 'react'
import DiscussionCounter from '../../../components/discussion/DiscussionCounter'
import PaperclipIcon from '../../../components/icons/PaperclipIcon'
import { IconCalendar, IconMore } from '../../../components/icons/ActionIcons'
import { avatarTone, createdShort, dueShort, fmtDocDate, initials } from '../../../utils/docCheckHelpers'
import { CHECK_STATUS_CLASS, CHECK_STATUS_LABEL, CHECK_STATUS_SHORT, hasVerdict } from '../../../utils/dcRequestOptions'
import { amountDelta } from '../../../utils/dcRequestAmounts'
import { formatAmount } from '../../../utils/money'
import { BOARD_SETS, columnOf, dueStateOf } from '../model/board'

const DUE_TITLE = { overdue: 'Срок прошёл', today: 'Срок — сегодня', soon: 'Срок скоро', upcoming: 'Срок согласования', closed: 'Срок (заявка завершена)' }
// Копейки — только если они есть: на карточке важен порядок суммы.
const rub = v => formatAmount(Number(v)).replace(/,00$/, '')
const has = v => v != null && v !== ''
const pctText = pct => `${pct > 0 ? '+' : '−'}${Math.abs(pct).toFixed(2).replace('.', ',')}%`

// Одна строка суммы: что подал подрядчик и что согласовано. Все пять сумм — в окне заявки.
function Sum({ req }) {
  const { amount_before: before, amount_contractor: asked, amount_after: agreed } = req
  if (has(asked) && has(agreed)) {
    const delta = amountDelta(asked, agreed)
    return (
      <div className="dcb-sum" title="ДС подрядчика → Согласовано ДС ОСП">
        <span>{rub(asked)} →</span><b>{rub(agreed)} ₽</b>
        {!!delta?.change && delta.pct != null && <em className={delta.pct > 0 ? 'is-up' : 'is-down'}>{pctText(delta.pct)}</em>}
      </div>
    )
  }
  const [label, value] = has(agreed) ? ['Согласовано', agreed] : has(asked) ? ['ДС подрядчика', asked] : ['Было ПСДЦ', before]
  return has(value) ? <div className="dcb-sum"><span>{label}</span><b>{rub(value)} ₽</b></div> : null
}

// Свойства карточки — простые значения и устойчивые функции: memo не перерисовывает неизменившиеся.
// Карточка заявки: контрагент и № ДС с описанием, номер, объект, дата, срок, файлы, сообщения обсуждения, ответственный; под ними сумма и статусы (tracks —
// наборы, что есть в базе), кроме того, по которому сейчас стоят колонки. Остальное — в окне заявки по щелчку.
function DcBoardCard({ req, setKey, title, respKey, respName, filesCount, messages, unread, canMove, tracks, onOpen, onMenu }) {
  const due = dueStateOf(req)
  const created = createdShort(req.created_at)
  const done = setKey === 'stage' && req.status === 'completed'
  const verdictBad = hasVerdict(req) && req.check_status !== 'matches'
  const classes = ['dc-card', 'dcb-card', canMove && 'is-movable', done && 'is-done', due === 'overdue' && 'is-overdue'].filter(Boolean).join(' ')
  return (
    <article className={classes} data-id={req.id} data-movable={canMove ? 'true' : undefined} onClick={() => onOpen(req.id)}>
      <div className="dc-card-main">
        <button type="button" className="dc-card-title">
          <span className="dc-card-name">{title}</span>
          {req.works_description && <span className="dc-card-notes"> {req.works_description}</span>}
        </button>
        <button
          type="button" className="dc-card-more" aria-label="Действия с заявкой" title="Действия"
          onClick={(e) => { e.stopPropagation(); onMenu(req, e.currentTarget) }}
        ><IconMore size={16} /></button>
      </div>
      <div className="dc-card-foot">
        <div className="dc-card-chips">
          <span className="dc-card-where">
            <span className="dc-chip dc-chip--id" title="Номер заявки">№ {req.requestNo}</span>
            <span className="dc-chip dc-chip--object" title={req.objects?.name || 'Объект не указан'}>{req.objects?.name || 'Без объекта'}</span>
            {created && <span className="dc-chip dc-chip--created" title={`Создана: ${fmtDocDate(req.created_at)}`}>{created}</span>}
          </span>
          {req.expected_approval_date && (
            <span className={`dc-chip dc-due is-${due}`} title={`${DUE_TITLE[due] || 'Срок'}: ${fmtDocDate(req.expected_approval_date)}`}>
              <IconCalendar size={11} />{dueShort(req.expected_approval_date)}
            </span>
          )}
          {filesCount > 0 && <span className="dc-count" title="Файлы заявки"><PaperclipIcon size={12} />{filesCount}</span>}
          <DiscussionCounter messages={messages} unread={unread} />
        </div>
        {respName && (
          <span className="dc-avatars" title={`Ответственный: ${respName}`}>
            <span className={`dc-avatar dc-avatar--t${avatarTone(respKey)}`} aria-hidden="true">{initials(respName)}</span>
            <span className="ui-sr-only">Ответственный: {respName}</span>
          </span>
        )}
      </div>
      <Sum req={req} />
      <div className="dcb-tracks">
        {verdictBad && (
          <span className={`dcb-verdict ${CHECK_STATUS_CLASS[req.check_status]}`} title={`Итог проверки: ${CHECK_STATUS_LABEL[req.check_status]}`}>
            {CHECK_STATUS_SHORT[req.check_status]}
          </span>
        )}
        {tracks.filter(key => key !== setKey).map(key => {
          const col = columnOf(BOARD_SETS[key], req)
          return (
            <span key={key} className="dcb-track" title={`${BOARD_SETS[key].label}: ${col.label}`}>
              <i style={{ background: col.color }} aria-hidden="true" /><span>{BOARD_SETS[key].track}:</span> <b>{col.short}</b>
            </span>
          )
        })}
      </div>
    </article>
  )
}

export default memo(DcBoardCard)

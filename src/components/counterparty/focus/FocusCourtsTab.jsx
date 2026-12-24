// Подвкладка «Суды»: дела, где организация истец и ответчик. Строка дела раскрывается — стороны, инстанции, аннотация и примечание
// (нераспознанные дата и сумма; с переносами).
// У тяжёлого отчёта тексты инстанций и аннотаций сервер не отдаёт: они запрашиваются один раз при первом раскрытии дела (texts.load).
import { useEffect, useId, useState } from 'react'
import { Notice } from '../../../shared/ui/notice'
import { IconChevronDown } from '../../icons/ActionIcons'
import { FocusCard } from './FocusFields'
import { TRUNCATION_KEYS, caseTextsNote, formatAmount, formatDay, formatRubles, hasCaseDetails, truncationNote } from './focusDetailsModel.js'

const LIMIT = 25
const PARTIES = [
  ['plaintiffs', 'Истцы'],
  ['defendants', 'Ответчики'],
  ['thirdParties', 'Третьи лица'],
  ['interestedParties', 'Заинтересованные лица'],
]

const partyText = (p) => [p.name, p.inn && `ИНН ${p.inn}`, p.ogrn && `ОГРН ${p.ogrn}`].filter(Boolean).join(' · ')

function CaseSummary({ item }) {
  const value = (label, content, className) => (content === null ? null : (
    <span className={className}><span className="ui-sr-only">{label}: </span>{content} </span>
  ))
  return (
    <>
      {value('Дата', item.date === null ? null : formatDay(item.date), 'cpf-case-date')}
      {value('Номер дела', item.number, 'cpf-case-number')}
      {value('Категория', item.category, 'cpf-case-category')}
      {value('Сумма иска', item.amountRub === null ? null : formatRubles(item.amountRub), 'cpf-case-amount')}
      {value('Статус', item.status, 'cpf-case-status')}
    </>
  )
}

function CaseBody({ item, id, omitted, texts }) {
  return (
    <div className="cpf-case-body" id={id}>
      {PARTIES.map(([key, label]) => item[key].length > 0 && (
        <div key={key}>
          <p className="cpf-case-label">{label}</p>
          <ul className="cpf-plain-list">{item[key].map((p, index) => <li key={index}>{partyText(p)}</li>)}</ul>
        </div>
      ))}
      {item.instances !== null && (
        <div>
          <p className="cpf-case-label">Инстанции</p>
          <p className="cpf-prewrap">{item.instances}</p>
        </div>
      )}
      {item.annotation !== null && (
        <div>
          <p className="cpf-case-label">Аннотация</p>
          <p className="cpf-prewrap">{item.annotation}</p>
        </div>
      )}
      {item.note !== null && (
        <div>
          <p className="cpf-case-label">Примечание</p>
          <p className="cpf-prewrap">{item.note}</p>
        </div>
      )}
      {omitted && texts.state !== 'error' && <p className="cpf-note" role="status">Загружаем тексты дела…</p>}
      {omitted && texts.state === 'error' && (
        <div className="cpf-state">
          <Notice tone="danger" role="alert">Не удалось загрузить инстанции и аннотацию.</Notice>
          <button type="button" className="btn-secondary cpf-retry-texts" onClick={texts.load}>Повторить</button>
        </div>
      )}
    </div>
  )
}

function CaseList({ role, title, cases, note, open, toggle, omitted, texts }) {
  const [all, setAll] = useState(false)
  const id = useId()
  if (cases.length === 0) return null
  const shown = all ? cases : cases.slice(0, LIMIT)
  return (
    <FocusCard title={title}>
      <ul className="cpf-cases" data-role={role}>
        {shown.map((item, index) => {
          const key = `${role} ${index} ${item.number ?? ''} ${item.date ?? ''}`
          const expandable = omitted || hasCaseDetails(item)
          const expanded = expandable && open.has(key)
          const bodyId = `${id}-case-${index}`
          return (
            <li key={key} className="cpf-case">
              {expandable ? (
                <button type="button" className="cpf-case-head" aria-expanded={expanded} aria-controls={expanded ? bodyId : undefined} onClick={() => toggle(key)}>
                  <IconChevronDown />
                  <CaseSummary item={item} />
                </button>
              ) : (
                <div className="cpf-case-head is-plain"><CaseSummary item={item} /></div>
              )}
              {expanded && <CaseBody item={item} id={bodyId} omitted={omitted} texts={texts} />}
            </li>
          )
        })}
      </ul>
      {cases.length > LIMIT && (
        <button type="button" className="btn-secondary cpf-more" aria-expanded={all} onClick={() => setAll((value) => !value)}>
          {all ? 'Свернуть' : `Показать все (${formatAmount(cases.length)})`}
        </button>
      )}
      {note && <p className="cpf-note">{note}</p>}
    </FocusCard>
  )
}

const NO_TEXTS = { state: 'idle', load: () => {} }

export default function FocusCourtsTab({ details, texts = NO_TEXTS }) {
  const [open, setOpen] = useState(() => new Set())
  const omitted = details.caseTextsOmitted
  const { state, load } = texts
  // Первое раскрытие дела у отчёта без текстов — один запрос полного отчёта; после сбоя повторяет только человек.
  useEffect(() => {
    if (open.size > 0 && omitted && state === 'idle') load()
  }, [open, omitted, state, load])

  const toggle = (key) => setOpen((current) => {
    const next = new Set(current)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })
  const { plaintiff, defendant } = details.arbitration
  const textsNote = caseTextsNote(details)
  return (
    <>
      <CaseList
        role="plaintiff" title="Истец" cases={plaintiff} note={truncationNote(details, TRUNCATION_KEYS.plaintiff, plaintiff.length)}
        open={open} toggle={toggle} omitted={omitted} texts={texts}
      />
      <CaseList
        role="defendant" title="Ответчик" cases={defendant} note={truncationNote(details, TRUNCATION_KEYS.defendant, defendant.length)}
        open={open} toggle={toggle} omitted={omitted} texts={texts}
      />
      {textsNote && <p className="cpf-note">{textsNote}</p>}
    </>
  )
}

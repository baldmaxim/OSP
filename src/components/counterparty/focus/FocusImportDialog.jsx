// Импорт из реестра контрагентов: выбор сценария («Реквизиты контрагентов» — прежний импорт Excel, «Контур.Фокус (.xlsx)» — выгрузка «Мои
// контрагенты» или карточка компании) и сам диалог загрузки выгрузки: передача файла → очередь → обработка → итог. Ход ведёт focusImportFlow.js
// (без React), здесь — только представление и подписка на него. Окно — общий примитив shared/ui/dialog.
// Режим одной компании (вкладка «Контур.Фокус» карточки, кнопка «Обновить из файла Фокуса»): окно открывается сразу на загрузке, с выбранным файлом
// (initialFile) и ИНН карточки (company.inn); файл другой компании или не карточка компании отклоняется до отправки (focusCompanyFile.js).
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { counterpartyFocus } from '../../../api/counterpartyFocus'
import { readCsrfMark } from '../../../api/session'
import { useRole } from '../../../contexts/RoleContext'
import { Dialog } from '../../../shared/ui/dialog'
import { Notice } from '../../../shared/ui/notice'
import { companyFileProblem, digitsOf } from './focusCompanyFile.js'
import { emitFocusImportApplied } from './focusEvents.js'
import { createImportFlow, isBusyPhase, isSettledPhase } from './focusImportFlow.js'
import { MAX_FILE_BYTES, MIN_REPORT_DATE, codeSummary, formatDate, groupSkipsByRow, jobErrorText, moscowToday, resultNotes, successNote } from './focusImportModel.js'
import './FocusImportDialog.css'

const STEPS = ['Передача файла', 'Очередь', 'Обработка', 'Итог']
const STEP_OF = { sending: 0, unknown: 0, refused: 0, queued: 1, running: 2, succeeded: 3, failed: 3 }
const STATUS_TEXT = {
  checking: 'Проверяем файл…',
  sending: 'Передаём файл на сервер…',
  queued: 'Файл принят, задание стоит в очереди…',
  running: 'Файл обрабатывается…',
}
const XLSX_ACCEPT = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const numberText = (value) => (Number(value) || 0).toLocaleString('ru-RU')

function formatSize(bytes) {
  const size = Number(bytes) || 0
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} МиБ`
  return `${Math.max(1, Math.round(size / 1024)).toLocaleString('ru-RU')} КиБ`
}

function sessionStore() {
  try { return window.sessionStorage } catch { return null }
}

// Ход импорта этого окна: создаётся при открытии, запускается (восстановление незавершённых попыток) и останавливается при закрытии.
// companyRef — { inn } карточки в режиме одной компании: файлы проверяются на ту же компанию до отправки; null — обычный импорт.
function useImportFlow(companyRef) {
  const role = useRole()
  const roleRef = useRef(role)
  roleRef.current = role
  const [flow] = useState(() => createImportFlow({
    client: counterpartyFocus,
    storage: sessionStore(),
    getSession: () => ({ userId: roleRef.current?.user?.id ?? null, csrf: readCsrfMark() }),
    onApplied: emitFocusImportApplied,
    precheck: companyRef.current ? (bytes) => companyFileProblem(bytes, companyRef.current?.inn) : null,
  }))
  useEffect(() => {
    flow.start()
    return () => flow.stop()
  }, [flow])
  return { flow, state: useSyncExternalStore(flow.subscribe, flow.getState) }
}

function Steps({ phase }) {
  const current = STEP_OF[phase]
  if (current === undefined) return null
  const warn = phase === 'unknown' || phase === 'refused' || phase === 'failed'
  return (
    <ol className="cpfi-steps" aria-label="Этапы загрузки">
      {STEPS.map((label, index) => {
        const done = index < current || (index === current && (phase === 'succeeded'))
        const here = index === current
        const state = done ? 'is-done' : here ? (warn ? 'is-warn' : 'is-current') : ''
        return (
          <li key={label} className={`cpfi-step ${state}`} aria-current={here && !done ? 'step' : undefined}>
            <span className="cpfi-step__mark" aria-hidden="true">{done ? '✓' : index + 1}</span>
            <span className="cpfi-step__label">{label}</span>
            <span className="ui-sr-only">{done ? ', выполнено' : here ? (warn ? ', требует внимания' : ', идёт сейчас') : ', впереди'}</span>
          </li>
        )
      })}
    </ol>
  )
}

function Counters({ result }) {
  const items = [
    ['Строк в файле', result.rows, ''],
    ['Обновлено карточек', result.updated, Number(result.updated) > 0 ? 'is-good' : ''],
    ['Уже актуальны', result.unchanged, ''],
    ['Пропущено строк', result.skipped, Number(result.skipped) > 0 ? 'is-warn' : ''],
    // Только у детальной выгрузки, когда сведения записаны без отчёта карточки (в ней отчёт новее файла или совпал с ним).
    ...(Number(result.detailsUpdated) > 0 ? [['Сведения обновлены без отчёта', result.detailsUpdated, 'is-good']] : []),
  ]
  return (
    <dl className="cpfi-counters" data-testid="focus-import-counters">
      {items.map(([label, value, tone]) => (
        <div className={`cpfi-counter ${tone}`} key={label}>
          <dt>{label}</dt>
          <dd>{numberText(value)}</dd>
        </div>
      ))}
    </dl>
  )
}

function SkipList({ op, onMore }) {
  const groups = groupSkipsByRow(op.skips.items)
  if (!groups.length && op.skips.nextAfter == null) return null
  const shown = op.skips.items.length
  return (
    <section className="cpfi-skips" aria-label="Причины пропуска строк">
      <h4 className="cpfi-subtitle">Строки, которые не применены</h4>
      <ul className="cpfi-skip-list">
        {groups.map((group) => (
          <li className="cpfi-skip" key={group.row} data-row={group.row}>
            <span className="cpfi-skip__row">Строка {group.row}</span>
            <ul className="cpfi-skip__reasons">
              {group.reasons.map((reason, index) => <li key={`${reason.code}-${reason.field ?? ''}-${index}`}>{reason.text}</li>)}
            </ul>
          </li>
        ))}
      </ul>
      {op.skips.nextAfter != null && (
        <div className="cpfi-more">
          <span className="cpfi-hint">Показано записей: {numberText(shown)} из {numberText(op.skips.total)}</span>
          <button type="button" className="btn-secondary cpfi-btn" onClick={onMore} disabled={op.skips.loading}>
            {op.skips.loading ? 'Загружаем…' : 'Показать ещё'}
          </button>
        </div>
      )}
      {op.skips.error && <Notice tone="danger" role="alert">{op.skips.error}</Notice>}
    </section>
  )
}

function Result({ op, onMore }) {
  const result = op.job?.result
  if (!result) return null
  const note = successNote(result)
  const summary = codeSummary(result.codes)
  return (
    <div className="cpfi-result" data-result="succeeded">
      <Notice tone={note.tone} role="status">{note.text}</Notice>
      <p className="cpfi-hint">Дата отчёта: <strong>{formatDate(op.job.reportDate || op.reportDate)}</strong> · строк в файле: <strong>{numberText(result.rows)}</strong></p>
      <Counters result={result} />
      {resultNotes(result).map((item) => <Notice key={item.key} tone="warning">{item.text}</Notice>)}
      {result.skipsTruncated && (
        <Notice tone="warning">
          Счётчики и сводка по причинам полные, а список строк ниже — только сохранённая часть записей (первые 20 000): остальные строки в нём не показаны.
        </Notice>
      )}
      {summary.length > 0 && (
        <section aria-label="Сводка по причинам">
          <h4 className="cpfi-subtitle">Причины пропуска — всего записей</h4>
          <ul className="cpfi-codes">
            {summary.map((item) => (
              <li key={item.code}><span className="cpfi-codes__count">{numberText(item.count)}</span><span>{item.text}</span></li>
            ))}
          </ul>
        </section>
      )}
      <SkipList op={op} onMore={onMore} />
    </div>
  )
}

function Operation({ op, flow, today }) {
  const dateId = useId()
  const settled = isSettledPhase(op.phase)
  const status = STATUS_TEXT[op.phase]
  const canSend = op.hasFile && !op.dateProblem
  return (
    <li className="cpfi-op" data-phase={op.phase} data-op={op.id}>
      <div className="cpfi-op__head">
        <span className="cpfi-op__name">{op.fileName}</span>
        <span className="cpfi-hint">
          {op.reportDate && !op.dateProblem ? `Дата отчёта ${formatDate(op.reportDate)}` : null}
          {op.reportDate && !op.dateProblem && op.fileSize ? ' · ' : null}
          {op.fileSize ? formatSize(op.fileSize) : null}
          {op.restored ? ' · восстановлено после закрытия окна или перезагрузки' : null}
        </span>
      </div>

      <Steps phase={op.phase} />

      {status && (
        <p className="cpfi-status" role="status" aria-busy={isBusyPhase(op.phase) || undefined}>{status}</p>
      )}
      {op.notice && <Notice tone="warning" role="status">{op.notice}</Notice>}
      {op.repeated && !settled && <p className="cpfi-hint">Этот файл уже был принят раньше: показан ход прежнего задания, нового не создано.</p>}

      {op.phase === 'ready' && (
        <div className="cpfi-date">
          {op.nameDate ? (
            <p className="cpfi-hint" id={dateId}>
              Дата отчёта взята из имени файла: <strong>{formatDate(op.reportDate)}</strong>. Чтобы указать другую, переименуйте файл.
            </p>
          ) : (
            <>
              <label className="cpfi-label" htmlFor={`${dateId}-input`}>Дата отчёта</label>
              <input
                id={`${dateId}-input`}
                className="cpfi-input"
                type="date"
                value={op.reportDate}
                min={MIN_REPORT_DATE}
                max={today}
                onChange={(event) => flow.setDate(op.id, event.target.value)}
                aria-describedby={`${dateId}-hint`}
                aria-invalid={op.reportDate && op.dateProblem ? true : undefined}
              />
              <p className="cpfi-hint" id={`${dateId}-hint`}>В имени файла даты нет — укажите день, на который выгружен отчёт.</p>
            </>
          )}
          {op.dateProblem && (op.nameDate || op.reportDate) && <p className="cpfi-error" role="alert">{op.dateProblem}</p>}
        </div>
      )}

      {(op.phase === 'invalid' || op.phase === 'rejected' || op.phase === 'stopped' || op.phase === 'gone') && (
        <Notice tone={op.phase === 'gone' ? 'warning' : 'danger'} role="alert">{op.message}</Notice>
      )}
      {(op.phase === 'unknown' || op.phase === 'refused') && <Notice tone="warning" role="status" busy={op.finding}>{op.message}</Notice>}
      {op.phase === 'failed' && (
        <div className="cpfi-result" data-result="failed">
          <Notice tone="danger" role="alert">
            <strong>Файл не принят в работу.</strong> {jobErrorText(op.errorCode)}
          </Notice>
          <p className="cpfi-hint">Номер задания для администратора: <span className="cpfi-mono">{op.jobId}</span></p>
        </div>
      )}
      {op.phase === 'succeeded' && <Result op={op} onMore={() => flow.loadMoreSkips(op.id)} />}

      <div className="cpfi-actions">
        {isBusyPhase(op.phase) && (
          <button type="button" className="btn-secondary cpfi-btn" onClick={() => flow.cancel(op.id)} data-action="cancel">Прервать передачу</button>
        )}
        {op.phase === 'ready' && (
          <button type="button" className="btn-primary cpfi-btn" onClick={() => flow.send(op.id)} disabled={!canSend} data-action="send">Отправить</button>
        )}
        {op.phase === 'refused' && op.hasFile && (
          <button type="button" className="btn-primary cpfi-btn" onClick={() => flow.retry(op.id)} disabled={!canSend} data-action="retry">Повторить</button>
        )}
        {op.phase === 'unknown' && (
          <>
            <button type="button" className="btn-secondary cpfi-btn" onClick={() => flow.check(op.id)} disabled={op.finding} data-action="check">Проверить ещё раз</button>
            {op.hasFile && (
              <button type="button" className="btn-primary cpfi-btn" onClick={() => flow.retry(op.id)} disabled={op.finding || !canSend} data-action="resend">Отправить снова</button>
            )}
          </>
        )}
        {(op.phase === 'ready' || op.phase === 'refused' || op.phase === 'unknown' || settled) && (
          <button type="button" className="btn-secondary cpfi-btn" onClick={() => flow.dismiss(op.id)} data-action="dismiss">Убрать</button>
        )}
      </div>
    </li>
  )
}

function FocusImportView({ flow, state, pickRef, company }) {
  const inputRef = useRef(null)
  const labelId = useId()
  const today = moscowToday()
  const onFile = (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) flow.select(file)
  }
  return (
    <div className="cpfi">
      {company ? (
        <p className="cpfi-lead">
          Выберите файл карточки этой компании из Контур.Фокуса (.xlsx с листом «Сводка и история», до {Math.round(MAX_FILE_BYTES / 1024 / 1024)} МиБ). ИНН в файле должен
          совпадать с ИНН карточки: {digitsOf(company.inn)}. Обновятся отчёт и расширенные сведения этой карточки.
        </p>
      ) : (
        <p className="cpfi-lead">
          Выберите выгрузку «Мои контрагенты» или карточку компании из Контур.Фокуса — один файл .xlsx до {Math.round(MAX_FILE_BYTES / 1024 / 1024)} МиБ. Отчёты обновятся
          во всех карточках реестра, найденных по ИНН: фильтры и поиск списка на это не влияют.
        </p>
      )}
      <div className="cpfi-pick">
        <span className="cpfi-label" id={labelId}>{company ? 'Карточка компании (.xlsx)' : 'Мои контрагенты или карточка компании (.xlsx)'}</span>
        <button type="button" className="btn-secondary cpfi-btn" ref={pickRef} onClick={() => inputRef.current?.click()} data-action="pick" aria-describedby={labelId}>Выбрать файл (.xlsx)</button>
        <input ref={inputRef} type="file" accept={XLSX_ACCEPT} hidden onChange={onFile} data-focus-import-file aria-labelledby={labelId} />
      </div>
      {state.notice && <Notice tone="neutral" role="status">{state.notice}</Notice>}
      {state.ops.length > 0 && (
        <ul className="cpfi-ops" aria-label="Загрузки">
          {state.ops.map((op) => <Operation key={op.id} op={op} flow={flow} today={today} />)}
        </ul>
      )}
    </div>
  )
}

function Choice({ title, hint, onClick, choice, first }) {
  return (
    <button type="button" className="cpfi-choice" onClick={onClick} data-choice={choice} data-autofocus={first ? '' : undefined}>
      <span className="cpfi-choice__title">{title}</span>
      <span className="cpfi-choice__hint">{hint}</span>
    </button>
  )
}

/**
 * Окно «Импорт»: выбор сценария и загрузка выгрузки Контур.Фокуса.
 * @param {{onClose: () => void, onChooseRequisites?: () => void, opener?: HTMLElement | null, company?: {inn: string | null} | null, initialFile?: File | null}} props
 *   onChooseRequisites — выбран прежний импорт реквизитов: окно закрывается, дальше работает прежний обработчик страницы.
 *   company — режим одной компании (вкладка карточки): сразу загрузка, файл проверяется на ИНН карточки до отправки;
 *   initialFile — файл, уже выбранный пользователем (кнопка «Обновить из файла Фокуса»): проверяется и ставится в ход при открытии окна.
 */
export default function FocusImportDialog({ onClose, onChooseRequisites = () => {}, opener = null, company = null, initialFile = null }) {
  const companyRef = useRef(company)
  companyRef.current = company
  const { flow, state } = useImportFlow(companyRef)
  const [mode, setMode] = useState(company ? 'focus' : 'choose')
  const pickRef = useRef(null)
  const busy = state.ops.some((op) => isBusyPhase(op.phase))
  const pending = state.ops.filter((op) => !isSettledPhase(op.phase)).length

  useEffect(() => {
    if (mode === 'focus') pickRef.current?.focus()
  }, [mode])

  // Файл, выбранный до открытия окна: после запуска хода (его эффект объявлен выше, поэтому выполняется раньше этого) он ставится в работу.
  useEffect(() => {
    if (initialFile) flow.select(initialFile)
  }, [flow, initialFile])

  return (
    <Dialog
      title={mode === 'choose' ? 'Импорт контрагентов' : company ? 'Обновление из файла Контур.Фокуса' : 'Импорт из Контур.Фокуса'}
      size="wide"
      className="cpfi-dialog"
      onClose={onClose}
      busy={busy}
      opener={opener}
      footer={<button type="button" className="btn-secondary cpfi-btn" onClick={onClose} disabled={busy} data-action="close">Закрыть</button>}
    >
      {mode === 'choose' ? (
        <div className="cpfi-choices" role="group" aria-label="Что импортировать">
          <Choice
            choice="requisites"
            title="Реквизиты контрагентов"
            hint="Таблица Excel (.xls или .xlsx): наименования, ИНН, контакты. Откроется инструкция по формату файла."
            onClick={() => { onChooseRequisites(); onClose() }}
            first
          />
          <Choice
            choice="focus"
            title="Контур.Фокус (.xlsx)"
            hint={pending > 0
              ? `Выгрузка «Мои контрагенты» или карточка компании: отчёты обновятся в карточках по ИНН. Незавершённых загрузок: ${pending}.`
              : 'Выгрузка «Мои контрагенты» или карточка компании: отчёты обновятся в карточках реестра по ИНН.'}
            onClick={() => setMode('focus')}
          />
        </div>
      ) : (
        <FocusImportView flow={flow} state={state} pickRef={pickRef} company={company} />
      )}
    </Dialog>
  )
}

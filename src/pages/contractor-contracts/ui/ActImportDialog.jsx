// «Загрузить КС-2»: файл → сопоставление строк с позициями ПДЦ → перенос в акт. Ничего не переносится молча: столбец объёма,
// которого не понять по подписям, выбирает человек, а строка без позиции и две строки на одну позицию держат кнопку, пока он
// не решит. Объёмы черновика перенос заменяет целиком.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { KpSteps } from '../../../components/contractor/KpSteps'
import { IconFileDown, IconUpload } from '../../../components/icons/ActionIcons'
import { Dialog } from '../../../shared/ui/dialog'
import { currencySymbol } from '../../../utils/estimateImport'
import { checkAct } from '../model/contracts'
import { readKs2File, unitsDiffer } from '../model/ks2File'
import { money, parseQty, periodLabel, qty } from '../model/format'
import { fromQtyUnits } from '../model/money'
import { saveKs2Template } from '../model/xlsx'
import { FilePicker, mainOf, totalsHint, useExport, vatWords, withNow, withUnit } from './parts'
import PositionPicker, { SKIP } from './PositionPicker'

const moved = (line) => line.pick && line.pick !== SKIP
// Сколько после показа нового вида (выбор столбца ↔ сопоставление) подвал окна не принимает касаний и щелчков, мс.
const SWITCH_MS = 500

export default function ActImportDialog({ contract, derived, act, onClose, onApply }) {
  // Ответ readKs2File и имя файла. Где столбец выбирает человек: choose и read — из чего и чем читать, choice — отмеченный,
  // readAt — прочитанный, choosing — открыт выбор.
  const [file, setFile] = useState(null)
  const [error, setError] = useState('')
  const [run, exportError] = useExport()
  const formId = useId()
  const form = useRef(null)
  const source = useRef(null)
  const latest = useRef(0) // номер последнего взятого файла: ответ на прежний его не заменяет
  const offered = !!file?.choose
  const choosing = !!file?.choosing
  const read = async ([picked]) => {
    const turn = (latest.current += 1)
    setError('')
    try {
      const found = await readKs2File(picked, derived.rows)
      if (turn === latest.current) setFile({ name: picked.name, choosing: !!found.choose, ...found })
    } catch (e) {
      if (turn !== latest.current) return
      setFile(null)
      setError(e.message)
    }
  }
  // Другой столбец строит строки заново; тот же — возвращает к прежним, с уже выбранными позициями.
  const readColumn = (event) => {
    event.preventDefault()
    const { choice } = file
    if (choice === file.readAt) { setFile((f) => ({ ...f, choosing: false })); return }
    try {
      const found = file.read(choice)
      setFile((f) => ({ ...f, ...found, readAt: choice, choosing: false }))
    } catch (e) { setError(e.message) }
  }
  const mark = (choice) => {
    setError('')
    setFile((f) => ({ ...f, choice }))
  }
  // Кнопки подвала после смены вида оказываются под пальцем: второе касание двойного нажатия попало бы в «Перенести в акт»
  // или «Отмена», которых человек ещё не видел. Пропускаются касания и щелчки, сделанные до показа нового вида (раскладка
  // тысяч строк долгая, поэтому отсчёт — после кадра) и ещё SWITCH_MS после него. Клавиатуру пауза не касается
  // (event.detail = 0): фокус при смене вида уходит с подвала, двойного нажатия там не бывает.
  const switched = useRef(-Infinity)
  const shown = useRef(false)
  useLayoutEffect(() => {
    if (shown.current === choosing) return undefined
    shown.current = choosing
    switched.current = Infinity
    let timer
    const frame = requestAnimationFrame(() => { timer = setTimeout(() => { switched.current = performance.now() }) })
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [choosing])
  const settled = (action) => (event) => {
    if (event.detail && event.timeStamp - switched.current < SWITCH_MS) event.preventDefault()
    else action?.()
  }
  // Кнопка, что была в фокусе, при смене вида пропадает: фокус — на отмеченный (или первый) столбец, после выбора — на строку
  // о том, что прочитано.
  useEffect(() => {
    if (!offered) return
    if (!choosing) source.current?.focus()
    else (form.current?.querySelector('input:checked') || form.current?.querySelector('input'))?.focus()
  }, [offered, choosing, file?.choose])
  const options = useMemo(() => {
    const labels = new Map(derived.parts.length > 1 ? derived.parts.map((part) => [part.ref.key, part.ref.label]) : [])
    return derived.rows.map((row) => ({
      id: row.id, code: row.code, name: row.name, unit: row.unit, part: labels.get(row.partKey) || '',
      rest: row.volumeUnits - derived.presentedUnits(row.id, act.number),
    }))
  }, [derived, act.number])
  const byId = useMemo(() => new Map(options.map((o) => [o.id, o])), [options])

  const matching = !!file && !choosing
  const lines = useMemo(() => (file && !file.choosing ? file.lines : []), [file])
  // used — сколько строк файла встало на позицию; в акт идут только позиции с одной строкой.
  const { used, input, check } = useMemo(() => {
    const count = new Map()
    for (const line of lines.filter(moved)) count.set(line.pick, (count.get(line.pick) || 0) + 1)
    const values = Object.fromEntries(lines.filter((l) => moved(l) && count.get(l.pick) === 1).map((l) => [l.pick, l.value]))
    // Превышение, нечисловые объёмы и сумму считает модель — как у черновика с этими объёмами.
    return { used: count, input: values, check: checkAct(derived, { number: act.number, state: 'draft', input: values, sources: {} }) }
  }, [lines, derived, act.number])
  const over = new Set(check.over)
  const bad = new Set(check.bad)
  const none = lines.filter((l) => !l.pick).length
  const repeated = lines.filter((l) => moved(l) && used.get(l.pick) > 1).length
  const ready = lines.filter(moved).length
  const left = lines.filter((l) => l.pick === SKIP).length
  let hint = ''
  if (file && !ready) hint = 'Нет строк для переноса'
  if (repeated) hint = 'Оставьте по одной строке на позицию: у лишней выберите «Не переносить»'
  if (none) hint = 'Выберите позицию или «Не переносить» у строк без позиции'

  const steps = withNow([
    {
      key: 'file', title: 'Выбрать файл', done: matching, warn: choosing,
      note: choosing ? 'выберите столбец' : file ? `строк: ${lines.length}` : 'XLSX или XLS',
    },
    {
      key: 'match', title: 'Сопоставить строки', done: matching && !none && !repeated, warn: none > 0 || repeated > 0,
      note: [none && `без позиции: ${none}`, repeated && `повтор позиции: ${repeated}`, left && `не переносится: ${left}`].filter(Boolean).join(', ')
        || (matching ? 'все с позицией' : 'с позициями ПДЦ'),
    },
    { key: 'apply', title: 'Перенести в акт', done: false, note: `за ${periodLabel(act.periodFrom)}` },
  ])
  const pick = (i, value) => setFile((f) => ({ ...f, lines: f.lines.map((l, at) => (at === i ? { ...l, pick: value, how: 'own' } : l)) }))
  const otherUnit = (line) => moved(line) && unitsDiffer(line.unit, byId.get(line.pick)?.unit)
  const stateOf = (line) => {
    if (!line.pick) return ['is-off', line.how === 'many' ? 'несколько позиций' : 'нет позиции', true]
    if (line.pick === SKIP) return ['', 'не переносится']
    if (used.get(line.pick) > 1) return ['is-off', 'повтор позиции', true]
    if (bad.has(line.pick)) return ['is-off', 'неверный объём', true]
    if (over.has(line.pick)) return ['is-off', 'больше ПДЦ', true]
    if (otherUnit(line)) return ['is-wait', 'другая единица, проверьте']
    if (line.how === 'similar') return ['is-wait', 'похоже, проверьте']
    return ['is-done', line.how === 'own' ? 'выбрано' : 'совпало']
  }

  const picker = (label, primary) => (
    <FilePicker accept=".xlsx,.xls" label="Файл КС-2" className={`cab-btn${primary ? ' cab-btn-primary' : ''}`} onFiles={read}><IconUpload size={14} />{label}</FilePicker>
  )
  const mode = derived.pdc.mode === 'mixed' ? 'without' : derived.pdc.mode
  return (
    <Dialog title={`КС-2 из Excel в акт № ${act.number}`} size={matching ? 'wide' : 'md'} className="kp-dialog ccn-import" onClose={onClose}
      footer={(
        <>
          <button type="button" className="cab-btn" onClick={settled(onClose)}>Отмена</button>
          {choosing ? (
            <button key="column" type="submit" form={formId} className="cab-btn cab-btn-primary" disabled={file.choice === undefined}
              onClick={settled()}>Сопоставить строки</button>
          ) : (
            <button key="apply" type="button" className="cab-btn cab-btn-primary" disabled={!file || !!hint} title={hint || undefined}
              onClick={settled(() => onApply(input))}>Перенести в акт</button>
          )}
        </>
      )}>
      <div className="kp-line"><KpSteps steps={steps} /></div>
      {error && <p className="ccn-error" role="alert">{error}</p>}
      {exportError}
      {!file ? (
        <div className="ccn-drop">
          <p>Подойдёт заполненный шаблон, выгруженная КС-2 или ваша форма с колонками «Наименование» и «Количество».</p>
          <span>
            {picker('Выбрать файл', true)}
            <button type="button" className="cab-btn" onClick={() => run(() => saveKs2Template(contract, derived, act))}><IconFileDown size={14} />Шаблон КС-2</button>
          </span>
        </div>
      ) : (
        <>
          <div className="ccn-import-file"><b>{file.name}</b>{picker('Другой файл')}</div>
          {choosing ? (
            <form id={formId} ref={form} className="ccn-choice" onSubmit={readColumn}>
              <p className="ccn-import-source cab-muted">Лист «{file.sheet}»</p>
              <fieldset>
                <legend>По заголовкам не понять, в каком столбце объём за период, — выберите его.</legend>
                {file.choose.map(({ column, name, values }) => (
                  <label key={column} className={file.choice === column ? 'is-on' : undefined}>
                    <input type="radio" name={`${formId}column`} checked={file.choice === column} onChange={() => mark(column)}
                      aria-labelledby={`${formId}name${column}`} aria-describedby={`${formId}values${column}`} />
                    <span>
                      <b id={`${formId}name${column}`}>{name}</b>
                      <small id={`${formId}values${column}`}>{values.length ? `первые значения: ${values.join('; ')}` : 'значений нет'}</small>
                    </span>
                  </label>
                ))}
              </fieldset>
            </form>
          ) : (
            <>
              {offered ? (
                <div className="ccn-import-chosen">
                  <p ref={source} tabIndex={-1} className="ccn-import-source cab-muted">Лист «{file.sheet}», столбец «{file.column}» — выбран вами</p>
                  <button type="button" className="cab-btn" onClick={() => setFile((f) => ({ ...f, choosing: true }))}>Другой столбец</button>
                </div>
              ) : <p className="ccn-import-source cab-muted">Лист «{file.sheet}», столбец «{file.column}»</p>}
              {file.skipped.length > 0 && (
                <p className="ctp-note is-warn" role="note">Объёмы есть и на других листах, они не прочитаны: {file.skipped.map((sheet) => `«${sheet}»`).join(', ')}.</p>
              )}
              <ul className="ccn-match" aria-label="Строки файла">
                {lines.map((line, i) => {
                  const [chip, state, wrong] = stateOf(line)
                  const position = byId.get(line.pick)
                  const value = parseQty(line.value)
                  return (
                    <li key={line.sourceRow} data-line={line.sourceRow} className={wrong ? 'is-bad' : line.pick === SKIP ? 'is-skip' : undefined}>
                      <span className="ccn-match-name">{line.code && <span className="cab-muted">{line.code} </span>}{line.name}</span>
                      <span className="ccn-match-qty">
                        <b className="ui-num">{withUnit(Number.isNaN(value) ? line.value : qty(value), line.unit)}</b>
                        {line.rounded && <small title="В файле больше 5 знаков после запятой">округлено</small>}
                      </span>
                      <PositionPicker options={options} byId={byId} value={line.pick} candidates={line.candidates} onChange={(next) => pick(i, next)}
                        label={`Позиция ПДЦ для строки «${line.name || line.code}»`} />
                      <span className="ccn-match-state">
                        <span className={`cab-chip ${chip}`}>{state}</span>
                        {used.get(line.pick) > 1 && <small>строка файла {line.sourceRow}</small>}
                        {otherUnit(line) && <small>в файле «{line.unit}», в ПДЦ «{position.unit}»</small>}
                        {position && <small>остаток {withUnit(qty(fromQtyUnits(position.rest)), position.unit)}</small>}
                      </span>
                    </li>
                  )
                })}
              </ul>
              <p className="ccn-import-total">
                <span>Сумма{vatWords(mode) && ` ${vatWords(mode)}`}: <b title={totalsHint(check.total)}>{money(mainOf({ ...check.total, mode: derived.pdc.mode }))} {currencySymbol(contract.currency)}</b></span>
                {left > 0 && <span>не переносится: {left}</span>}
                {check.over.length > 0 && <span className="ccn-over">больше ПДЦ: {check.over.length} — исправьте после переноса</span>}
                {check.bad.length > 0 && <span className="ccn-over">неверный объём: {check.bad.length} — исправьте после переноса</span>}
                <span className="cab-muted">Прежние объёмы черновика заменятся</span>
              </p>
            </>
          )}
        </>
      )}
    </Dialog>
  )
}

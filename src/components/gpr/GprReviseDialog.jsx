// Вкладка «ГПР», окно «Изменить сроки по ДС» (этап 3в): правка начала и окончания выбранных строк подписанным ДС (gpr_revise). Выбор строк — поиск по
// коду, № п/п и наименованию; дату можно очистить (пустая ставит «Требует уточнения», исправленная пара — снимает). Основание — ДС карточки либо новый
// файл (создаётся документом additional_agreement тем же путём, что во вкладке «Документы»). Отказ функции документ не откатывает.
import { useEffect, useMemo, useRef, useState } from 'react'
import { gprErrorText, isDefiniteRefusal, reviseDates } from '../../services/gpr'
import { loadCardDocuments, loadContractChoices } from '../../services/gprEdit'
import { useRole } from '../../contexts/RoleContext'
import GprDocPicker, { initialBasisChoice, useChoice } from './GprDocPicker'
import GprModal from './GprModal'
import { basisDocChoices, pickerProblem, revisePayload, rowChoiceLabel, rowChoices } from './gprEditModel'
import { ensureDocument } from './gprFiles'
import { formatDateRu, endOf, startOf } from './gprModel'

export default function GprReviseDialog({ objectId, active, rows, onClose, onWritten, onDocumentsChanged }) {
  const { canView } = useRole()
  const contractsView = canView('contracts')
  const [docs, setDocs] = useState(null)
  const [contractIds, setContractIds] = useState({ ids: [], labels: new Map() })
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState([]) // row_key в порядке добавления
  const [draft, setDraft] = useState({})
  const [basis, setBasis] = useChoice(initialBasisChoice(false))
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const lock = useRef(false)
  const created = useRef({ basis: null })

  useEffect(() => {
    let cancelled = false
    loadCardDocuments(objectId).then((d) => { if (!cancelled) { setDocs(d); setBasis({ mode: basisDocChoices(d).length ? 'existing' : 'new' }) } }).catch((e) => { if (!cancelled) { setDocs([]); setError(gprErrorText(e)) } })
    if (contractsView) {
      loadContractChoices(objectId).then(({ contracts }) => {
        if (!cancelled) setContractIds({ ids: contracts.map((c) => c.id), labels: new Map(contracts.map((c) => [c.id, `№ ${c.contract_number}`])) })
      }).catch(() => {})
    }
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [objectId, contractsView])

  const byKey = useMemo(() => new Map(rows.map((r) => [r.row_key, r])), [rows])
  const found = useMemo(() => rowChoices(rows, query, { limit: 15 }), [rows, query])
  const changes = revisePayload(draft, rows)
  const basisProblem = docs ? pickerProblem('basis', basis, docs) : 'Загрузка документов карточки…'
  const problem = !changes.length ? 'Измените срок хотя бы у одной строки' : basisProblem

  const add = (row) => {
    if (selected.includes(row.row_key)) return
    setSelected((s) => [...s, row.row_key])
    setDraft((d) => ({ ...d, [row.row_key]: { start: startOf(row) || '', end: endOf(row) || '' } }))
  }
  const remove = (key) => {
    setSelected((s) => s.filter((k) => k !== key))
    setDraft((d) => { const next = { ...d }; delete next[key]; return next })
  }
  const edit = (key, field, value) => setDraft((d) => ({ ...d, [key]: { ...d[key], [field]: value } }))

  const submit = async () => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    let calling = false
    let id = null
    try {
      id = await ensureDocument({ objectId, kind: 'basis', choice: basis, created: created.current, slot: 'basis', onProgress: setProgress, onCreated: onDocumentsChanged })
      if (basis.mode !== 'existing') {
        setDocs(await loadCardDocuments(objectId))
        setBasis({ mode: 'existing', docId: id, file: null, dup: null })
      }
      setProgress('Записываем сроки…')
      calling = true
      const res = await reviseDates({ objectId, expectedRevision: active.id, basis: { document_id: id }, changes })
      setResult(res)
      onWritten?.(res)
    } catch (e) {
      if (calling && !isDefiniteRefusal(e)) {
        setError(`${gprErrorText(e)}. Ответ сервера не получен: запись могла пройти. Вкладка перечитана — проверьте график.`)
        onWritten?.()
      } else {
        setError(`${gprErrorText(e)}${id && id === created.current.basis?.id ? '. ДС добавлен в «Документы», график не изменён.' : ''}`)
      }
    } finally {
      lock.current = false
      setBusy(false)
      setProgress('')
    }
  }

  const footer = result ? null : (
    <button type="button" className="gpr-btn gpr-btn--primary" disabled={busy || Boolean(problem)} title={problem || undefined} onClick={submit}>{busy ? 'Выполняем…' : 'Изменить сроки'}</button>
  )
  return (
    <GprModal title="Изменить сроки по ДС" onClose={onClose} busy={busy} wide className="gpr-revise" footer={footer} closeLabel={result ? 'Закрыть' : 'Отмена'}>
      {result ? (
        <p role="status" data-result="done"><b>Сроки изменены.</b> Редакция № {result.revision_no}: изменено строк — {result.changed}, всего строк — {result.rows}. Прежняя редакция ушла в историю.</p>
      ) : (
        <>
          <label className="gpr-field-label">Найти строку (код, № п/п, наименование)
            <input className="gpr-field" type="search" value={query} onChange={(e) => setQuery(e.target.value)} disabled={busy} />
          </label>
          <ul className="gpr-match-list" aria-label="Найденные строки">
            {found.map((r) => (
              <li key={r.row_key} className="gpr-pick-row">
                <span>{rowChoiceLabel(r)} <span className="gpr-muted">· {formatDateRu(startOf(r)) || '—'} — {formatDateRu(endOf(r)) || '—'}</span></span>
                <button type="button" className="gpr-btn gpr-btn--sm" disabled={busy || selected.includes(r.row_key)} onClick={() => add(r)}>{selected.includes(r.row_key) ? 'Добавлена' : 'Править'}</button>
              </li>
            ))}
            {!found.length && <li className="gpr-muted">Ничего не найдено</li>}
          </ul>
          {selected.length > 0 && (
            <section aria-label="Выбранные строки">
              <h4 className="gpr-info-title">Выбранные строки ({selected.length})</h4>
              <ul className="gpr-match-list">
                {selected.map((key) => {
                  const r = byKey.get(key)
                  const d = draft[key]
                  return (
                    <li key={key} data-row={key} className="gpr-pick-row gpr-pick-row--edit">
                      <span>{rowChoiceLabel(r)}</span>
                      <label className="gpr-field-label">Начало
                        <input className="gpr-field" type="date" value={d.start} disabled={busy} onChange={(e) => edit(key, 'start', e.target.value)} />
                      </label>
                      <label className="gpr-field-label">Окончание
                        <input className="gpr-field" type="date" value={d.end} disabled={busy} onChange={(e) => edit(key, 'end', e.target.value)} />
                      </label>
                      <button type="button" className="gpr-btn gpr-btn--sm" disabled={busy} onClick={() => remove(key)} aria-label={`Убрать строку ${rowChoiceLabel(r)}`}>Убрать</button>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}
          {docs && <GprDocPicker kind="basis" docs={docs} value={basis} set={setBasis} objectId={objectId} contractIds={contractIds.ids} contractLabels={contractIds.labels} disabled={busy} />}
          {progress && <p className="gpr-muted" role="status">{progress}</p>}
          {error && <p className="gpr-error" role="alert" data-error="1">{error}</p>}
          {!busy && problem && <p className="gpr-muted" data-problem="1">{problem}</p>}
        </>
      )}
    </GprModal>
  )
}

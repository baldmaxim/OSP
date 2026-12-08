// Вкладка «ГПР», окно «Сменить документ листов» (этап 3в): исправляет источник листов без новой редакции (gpr_source_set) — документ удалили из
// карточки или нумерация выбрана неверно. Документ карточки + нумерация («страницы как в документе» / «первая страница = N»), новый файл
// (документом карточки) либо листы отдельными файлами (файлы объекта категории gpr_sheet). Строки, перенесённые из прежней редакции, ссылаются на
// её листы: «Какие листы менять» выбирает редакцию (target_revision_id).
import { useEffect, useMemo, useRef, useState } from 'react'
import { useRole } from '../../contexts/RoleContext'
import { gprErrorText, isDefiniteRefusal, setSource } from '../../services/gpr'
import { loadCardDocuments, loadContractChoices, uploadSheetFiles } from '../../services/gprEdit'
import GprDocPicker, { initialSheetChoice, useChoice } from './GprDocPicker'
import GprModal from './GprModal'
import { pickerProblem, sheetSourceFields } from './gprEditModel'
import { ensureDocument, releaseUploads } from './gprFiles'

const pageOfName = (name) => (/(\d{1,6})(?!.*\d)/.exec(String(name || '')) || [])[1] || ''

export default function GprSheetSourceDialog({ objectId, active, rows, revisions, onClose, onWritten, onDocumentsChanged }) {
  const { canView } = useRole()
  const contractsView = canView('contracts')
  const [docs, setDocs] = useState(null)
  const [contractIds, setContractIds] = useState({ ids: [], labels: new Map() })
  const [choice, set] = useChoice({ ...initialSheetChoice(false), mode: 'doc' })
  const [files, setFiles] = useState([]) // [{ file, page }]
  const [target, setTarget] = useState(active.id)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const lock = useRef(false)
  const created = useRef({ source: null })

  useEffect(() => {
    let cancelled = false
    loadCardDocuments(objectId).then((d) => { if (!cancelled) setDocs(d) }).catch((e) => { if (!cancelled) { setDocs([]); setError(gprErrorText(e)) } })
    if (contractsView) {
      loadContractChoices(objectId).then(({ contracts }) => {
        if (!cancelled) setContractIds({ ids: contracts.map((c) => c.id), labels: new Map(contracts.map((c) => [c.id, `№ ${c.contract_number}`])) })
      }).catch(() => {})
    }
    return () => { cancelled = true }
  }, [objectId, contractsView])

  // Какие листы можно менять: действующей редакции и тех, на чьи листы ссылаются её строки (с числом таких строк).
  const targets = useMemo(() => {
    const counts = new Map()
    for (const r of rows) if (r.sheet_revision_id) counts.set(r.sheet_revision_id, (counts.get(r.sheet_revision_id) || 0) + 1)
    const ids = [...new Set([active.id, ...counts.keys()])]
    return ids.map((id) => ({ id, label: `Редакция № ${revisions.find((r) => r.id === id)?.revision_no ?? '?'}${id === active.id ? ' (действующая)' : ''} — строк: ${counts.get(id) || 0}` }))
  }, [rows, revisions, active.id])

  const pages = files.map((f) => Number(f.page))
  const filesProblem = choice.mode !== 'files' ? null
    : !files.length ? 'Выберите файлы листов'
      : pages.some((n) => !Number.isInteger(n) || n < 1) ? 'У каждого файла укажите номер листа — целое число от 1'
        : new Set(pages).size !== pages.length ? 'Номера листов не должны повторяться' : null
  const problem = !docs ? 'Загрузка документов карточки…' : (choice.mode === 'files' ? filesProblem : pickerProblem('sheets', choice, docs))

  const pickFiles = (list) => setFiles(Array.from(list || []).map((file) => ({ file, page: pageOfName(file.name) })))

  const submit = async () => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    let uploaded = []
    let calling = false
    let docId = null
    try {
      let source = { source_document_id: null, sheet_mode: 'document', first_page: null, sheets: [] }
      if (choice.mode === 'doc' || choice.mode === 'new') {
        docId = await ensureDocument({ objectId, kind: 'sheets', choice, created: created.current, slot: 'source', onProgress: setProgress, onCreated: onDocumentsChanged })
        if (choice.mode !== 'doc') { setDocs(await loadCardDocuments(objectId)); set({ mode: 'doc', docId, file: null, dup: null }) }
        const f = sheetSourceFields({ ...choice, mode: 'doc' })
        source = { source_document_id: docId, sheet_mode: f.sheetMode, first_page: f.firstPage, sheets: [] }
      } else if (choice.mode === 'files') {
        setProgress('Загружаем листы…')
        const up = await uploadSheetFiles({ objectId, sheets: files.map((f) => ({ page: Number(f.page), file: f.file })), onProgress: ({ index, total }) => setProgress(`Загружаем листы: ${index} из ${total}…`) })
        uploaded = up.files
        source = { ...source, sheets: up.sheets }
      }
      if (target !== active.id) source.target_revision_id = target
      setProgress('Записываем источник…')
      calling = true
      const res = await setSource({ objectId, expectedRevision: active.id, source })
      setResult(res)
      onWritten?.(res)
    } catch (e) {
      const unsure = calling && !isDefiniteRefusal(e)
      await releaseUploads(uploaded, { unsure })
      if (unsure) {
        setError(`${gprErrorText(e)}. Ответ сервера не получен: запись могла пройти. Вкладка перечитана — проверьте график.`)
        onWritten?.()
      } else {
        setError(`${gprErrorText(e)}${docId && docId === created.current.source?.id ? '. Документ добавлен в «Документы», источник листов не изменён.' : ''}`)
      }
    } finally {
      lock.current = false
      setBusy(false)
      setProgress('')
    }
  }

  const footer = result ? null : (
    <button type="button" className="gpr-btn gpr-btn--primary" disabled={busy || Boolean(problem)} title={problem || undefined} onClick={submit}>{busy ? 'Выполняем…' : 'Сохранить источник'}</button>
  )
  return (
    <GprModal title="Сменить документ листов" onClose={onClose} busy={busy} wide className="gpr-sheet-source" footer={footer} closeLabel={result ? 'Закрыть' : 'Отмена'}>
      {result ? (
        <p role="status" data-result="done">{result.changed ? <><b>Источник листов обновлён.</b> Строк, которых это касается: {result.rows_affected}.</> : <><b>Изменений нет.</b> Источник листов остался прежним.</>}</p>
      ) : (
        <>
          <p className="gpr-muted">Новая редакция при этом не создаётся: исправляется только то, откуда открываются листы.</p>
          {targets.length > 1 && (
            <label className="gpr-field-label">Какие листы менять
              <select className="gpr-field" value={target} disabled={busy} onChange={(e) => setTarget(e.target.value)}>
                {targets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            </label>
          )}
          {docs && (
            <GprDocPicker
              kind="sheets" docs={docs} value={choice} set={set} objectId={objectId} contractIds={contractIds.ids} contractLabels={contractIds.labels} disabled={busy}
              filesSlot={(
                <div className="gpr-sheet-files">
                  <label className="gpr-field-label">Файлы листов (PDF или изображения)
                    <input className="gpr-field" type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.webp" onChange={(e) => pickFiles(e.target.files)} />
                  </label>
                  {files.map((f, i) => (
                    <label key={`${f.file.name}-${i}`} className="gpr-field-label gpr-pick-row">
                      <span>{f.file.name}</span>
                      <input className="gpr-field gpr-field--short" type="number" min="1" aria-label={`Номер листа для файла ${f.file.name}`} value={f.page} onChange={(e) => setFiles((list) => list.map((x, j) => (j === i ? { ...x, page: e.target.value } : x)))} />
                    </label>
                  ))}
                </div>
              )}
            />
          )}
          {progress && <p className="gpr-muted" role="status">{progress}</p>}
          {error && <p className="gpr-error" role="alert" data-error="1">{error}</p>}
          {!busy && problem && <p className="gpr-muted" data-problem="1">{problem}</p>}
        </>
      )}
    </GprModal>
  )
}

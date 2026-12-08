// Вкладка «ГПР», окно «Добавить график ДГП» и «Загрузить новую редакцию» (этап 3в). Источники — HTML или JSON прототипа и Excel по шаблону
// (разбор MD отложен решением владельца 2026-12-08: .md — отказ с подсказкой). Шаги:
//   1. файл → разбор → сводка, ошибки с номером строки (загрузка заблокирована), сверка с объектом («Это график другого объекта?»);
//   2. документ с листами: документ карточки + нумерация, новый файл (станет приложением к ДГП в «Документах») или листы из файла;
//   — график уже есть: пробный вызов gpr_import без основания: «Изменений нет» (ДС не спрашивается, документы не создаются) либо basis_required;
//   3. основание — ДС (документ карточки или новый файл);
//   4. сопоставление строк (matchRevision / buildPMap) → загрузка с p_map, p_basis и p_stages_seen.
// Документы создаются в самый последний момент — перед вызовом, который записывает редакцию; отказ функции документы не откатывает, и окно говорит об
// этом прямо («ДС добавлен в «Документы», график не изменён»). Созданный документ при повторе берётся как выбранный, второй копии не будет.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useRole } from '../../contexts/RoleContext'
import { gprErrorInfo, gprErrorText, importGraph, isDefiniteRefusal, loadContracts } from '../../services/gpr'
import { loadCardDocuments, loadContractChoices, uploadSheetFiles } from '../../services/gprEdit'
import GprDocPicker, { initialBasisChoice, initialSheetChoice, useChoice } from './GprDocPicker'
import GprMatchPanel from './GprMatchPanel'
import GprModal from './GprModal'
import { buildPMap, matchRevision } from './gprModel'
import { buildSourcePayload, checkAgainstObject, summarizeParsed, toRowsPayload } from './gprImport'
import { readGraphFile } from './gprRead'
import { basisDocChoices, contractNumbersOf, flatStages, pickerProblem, sheetSourceFields, stagesSeenOf } from './gprEditModel'
import { ensureDocument, releaseUploads } from './gprFiles'

const STEP_TITLE = { file: 'Файл графика', sheets: 'Документ с листами', basis: 'Основание: ДС', match: 'Сопоставление строк', done: 'Результат' }

export default function GprUploadDialog({ objectId, objectName, active, rows, onClose, onWritten, onDocumentsChanged }) {
  const { canView } = useRole()
  const contractsView = canView('contracts')
  const revision = Boolean(active)
  const [docs, setDocs] = useState(null)
  const [contractIds, setContractIds] = useState({ ids: [], labels: new Map() })
  const [step, setStep] = useState('file')
  const [fileName, setFileName] = useState('')
  const [parsed, setParsed] = useState(null)
  const [refusal, setRefusal] = useState('')
  const [dgpNo, setDgpNo] = useState('')
  const [dgpDate, setDgpDate] = useState('')
  const [confirmOther, setConfirmOther] = useState(false)
  const [sheetChoice, setSheet] = useChoice(initialSheetChoice(false))
  const [basisChoice, setBasis] = useChoice(initialBasisChoice(false))
  const [match, setMatch] = useState(null)
  const [snapshot, setSnapshot] = useState(null)
  const [decisions, setDecisions] = useState({ confirmed: [], manual: {} })
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const busyRef = useRef(false)
  const created = useRef({ source: null, basis: null }) // документы, созданные этим окном: повтор берёт их, а не создаёт второй раз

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

  const summary = useMemo(() => (parsed ? summarizeParsed(parsed) : null), [parsed])
  const check = useMemo(
    () => (parsed && docs ? checkAgainstObject(parsed, { objectId, objectName, contractNumbers: contractNumbersOf(docs), contractNo: dgpNo.trim() || null }) : null),
    [parsed, docs, objectId, objectName, dgpNo],
  )
  const hasSheets = Boolean(parsed?.sheets?.length)
  const fileProblem = !parsed ? 'Выберите файл графика' : !parsed.ok ? 'В файле есть ошибки: исправьте их и выберите файл снова' : check?.reject ? check.reasons[0] : check?.needsConfirm && !confirmOther ? 'Подтвердите, что это график этого объекта' : null
  const sheetProblem = pickerProblem('sheets', sheetChoice, docs)
  const basisProblem = pickerProblem('basis', basisChoice, docs)

  const pickFile = async (file) => {
    setError('')
    setRefusal('')
    setParsed(null)
    setConfirmOther(false)
    setMatch(null)
    setFileName(file?.name || '')
    if (!file) return
    try {
      const res = await readGraphFile(file, objectId)
      if (res.refusal) { setRefusal(res.refusal); return }
      const p = res.parsed
      setParsed(p)
      setDgpNo(p.meta.contract_no || (contractNumbersOf(docs).length === 1 ? contractNumbersOf(docs)[0] : ''))
      setDgpDate(p.meta.contract_date || '')
      setSheet(initialSheetChoice(Boolean(p.sheets?.length), p.sheet_numbers))
    } catch (e) {
      setRefusal(`Файл не прочитан: ${e.message || e}`)
    }
  }

  const sourcePayload = ({ sourceDocumentId = null, sheets = [], fields = { sheetMode: 'document', firstPage: null } } = {}) => buildSourcePayload(parsed, {
    contractNo: dgpNo.trim() || null, contractDate: dgpDate || null, sourceDocumentId, sheetMode: fields.sheetMode, firstPage: fields.firstPage, sheets,
  })

  // Любое обращение к базе — под замком от двойного щелчка; кнопки окна на время запроса отключены (busy).
  const guarded = async (job) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try { await job() } finally { busyRef.current = false; setBusy(false); setProgress('') }
  }

  // Шаг «Далее» из выбора листов: графика нет — сразу загрузка; есть — пробный вызов без основания.
  const afterSheets = () => guarded(async () => {
    if (!revision) { await write(false); return }
    try {
      const res = await importGraph({ objectId, expectedRevision: active.id, source: sourcePayload(), rows: toRowsPayload(parsed), map: null, basis: null, stagesSeen: null })
      setResult(res?.created === false ? { same: true, res } : { res })
      setStep('done')
      if (res?.created !== false) onWritten?.(res)
    } catch (e) {
      if (gprErrorInfo(e).key === 'basis_required') setStep('basis')
      else setError(gprErrorText(e))
    }
  })

  const toMatch = () => guarded(async () => {
    try {
      const contracts = await loadContracts(objectId)
      const stages = flatStages(contracts)
      const m = matchRevision(rows, parsed.rows, {
        stages, format: parsed.format, fileKeys: parsed.file_keys, passport: parsed.passport, objectId, activeRevisionId: active.id, activeFingerprint: active.fingerprint,
      })
      setSnapshot(stagesSeenOf(contracts))
      setMatch(m)
      setDecisions({ confirmed: [], manual: {} })
      setStep('match')
    } catch (e) {
      setError(gprErrorText(e))
    }
  })

  const pmap = useMemo(() => (match ? buildPMap(match, decisions) : null), [match, decisions])

  // Документ из выбора окна: существующий — его id; новый — создаётся (однажды) тем же путём, что вкладка «Документы»; после создания выбор
  // переключается на него, а список документов обновляется.
  const documentFor = async (kind, choice, slot, setChoice) => {
    const id = await ensureDocument({ objectId, kind, choice, created: created.current, slot, onProgress: setProgress, onCreated: onDocumentsChanged })
    const existing = kind === 'basis' ? 'existing' : 'doc'
    if (choice.mode !== existing) {
      setDocs(await loadCardDocuments(objectId))
      setChoice({ mode: existing, docId: id, file: null, dup: null })
    }
    return id
  }

  // Запись графика: документ-основание (ДС) и документ с листами при необходимости создаются тут же, перед вызовом функции.
  // Загруженные листы после определённого отказа базы убираются; если результат вызова неизвестен (обрыв сети, 5xx, тайм-аут шлюза), запись могла пройти:
  // вкладка перечитывается, а файлы, на которые график уже ссылается, остаются.
  const write = async (withBasis) => {
    let uploaded = []
    let calling = false
    let basisId = null
    let sourceId = null
    try {
      if (withBasis) basisId = await documentFor('basis', basisChoice, 'basis', setBasis)
      let sheets = []
      let reused = 0
      if (sheetChoice.mode === 'doc' || sheetChoice.mode === 'new') {
        sourceId = await documentFor('sheets', sheetChoice, 'source', setSheet)
      } else if (sheetChoice.mode === 'files' && parsed.sheets.length) {
        setProgress('Загружаем листы…')
        const up = await uploadSheetFiles({ objectId, sheets: parsed.sheets, onProgress: ({ index, total }) => setProgress(`Загружаем листы: ${index} из ${total}…`) })
        sheets = up.sheets
        uploaded = up.files
        reused = up.reused
      }
      setProgress('Записываем график…')
      calling = true
      const res = await importGraph({
        objectId,
        expectedRevision: active?.id ?? null,
        source: sourcePayload({ sourceDocumentId: sourceId, sheets, fields: sheetSourceFields({ ...sheetChoice, mode: sourceId ? 'doc' : 'none' }) }),
        rows: toRowsPayload(parsed),
        map: pmap?.map ?? null,
        basis: basisId ? { document_id: basisId } : null,
        stagesSeen: snapshot,
      })
      setResult({ res, sheets: sheetChoice.mode === 'files' ? { uploaded: uploaded.length, reused } : null })
      setStep('done')
      onWritten?.(res)
    } catch (e) {
      const unsure = calling && !isDefiniteRefusal(e)
      await releaseUploads(uploaded, { unsure })
      if (unsure) {
        setError(`${gprErrorText(e)}. Ответ сервера не получен: запись могла пройти. Вкладка перечитана — проверьте график.`)
        onWritten?.()
        return
      }
      // Документы, созданные этим окном, остаются в карточке: график не изменён — говорим об этом прямо.
      const note = basisId && basisId === created.current.basis?.id ? 'ДС добавлен в «Документы», график не изменён'
        : sourceId && sourceId === created.current.source?.id ? 'Документ с листами добавлен в «Документы», график не изменён' : ''
      setError(`${gprErrorText(e)}${note ? `. ${note}.` : ''}`)
    }
  }

  const onPrimary = () => {
    if (step === 'file') setStep('sheets')
    else if (step === 'sheets') afterSheets()
    else if (step === 'basis') toMatch()
    else if (step === 'match') guarded(() => write(true))
  }
  const back = () => setStep(step === 'match' ? 'basis' : step === 'basis' ? 'sheets' : 'file')

  const sheetsLast = !revision
  const primaryLabel = step === 'file' ? 'Далее' : step === 'sheets' ? (sheetsLast ? 'Загрузить график' : 'Далее') : step === 'basis' ? 'Далее' : 'Загрузить редакцию'
  const problem = step === 'file' ? fileProblem : step === 'sheets' ? sheetProblem : step === 'basis' ? basisProblem : pmap && !pmap.ready ? 'Решите все пары сопоставления' : null
  const footer = step === 'done' ? null : (
    <>
      {step !== 'file' && <button type="button" className="gpr-btn" disabled={busy} onClick={back}>Назад</button>}
      <button type="button" className="gpr-btn gpr-btn--primary" disabled={busy || Boolean(problem)} onClick={onPrimary} title={problem || undefined}>{busy ? 'Выполняем…' : primaryLabel}</button>
    </>
  )

  return (
    <GprModal title={revision ? 'Загрузить новую редакцию графика' : 'Добавить график ДГП'} onClose={onClose} busy={busy} wide className="gpr-upload" footer={footer} closeLabel={step === 'done' ? 'Закрыть' : 'Отмена'}>
      <p className="gpr-muted gpr-step" data-step={step}>{STEP_TITLE[step]}</p>
      {docs === null && <p className="gpr-muted">Загрузка документов карточки…</p>}
      {docs !== null && step === 'file' && (
        <>
          <label className="gpr-field-label">Файл графика: HTML или JSON прототипа, Excel (.xlsx) по шаблону
            <input className="gpr-field" type="file" accept=".html,.htm,.json,.xlsx,.xlsm" onChange={(e) => pickFile(e.target.files?.[0] || null)} />
          </label>
          {refusal && <p className="gpr-error" role="alert" data-refusal="1">{refusal}</p>}
          {parsed && summary && (
            <div data-summary="1">
              <ul className="gpr-summary-list">
                <li>Файл: {fileName} · формат: {parsed.format === 'xlsx' ? 'Excel по шаблону' : 'прототип'}</li>
                <li>Строк: <b>{summary.total}</b>, вех: <b>{summary.milestones}</b>, «Требует уточнения»: <b>{summary.clarify}</b></li>
                <li>Листов в файле: <b>{summary.sheetFiles.length}</b>{summary.sheets.length ? ` (номера в строках: ${summary.sheets.join(', ')})` : ''}</li>
                <li>Номер ДГП в файле: <b>{summary.contractNo || 'не указан'}</b>{summary.project ? ` · проект: ${summary.project}` : ''}</li>
              </ul>
              {parsed.errors.length > 0 && (
                <div role="alert" className="gpr-error"><b>Ошибки в файле ({parsed.errors.length}):</b>
                  <ul>{parsed.errors.slice(0, 20).map((e, i) => <li key={i}>{e.line != null ? `Строка ${e.line}: ` : ''}{e.message}</li>)}</ul>
                </div>
              )}
              {parsed.warnings.length > 0 && (
                <div className="gpr-note gpr-note--warn"><b>Предупреждения ({parsed.warnings.length}):</b>
                  <ul>{parsed.warnings.slice(0, 10).map((e, i) => <li key={i}>{e.line != null ? `Строка ${e.line}: ` : ''}{e.message}</li>)}</ul>
                </div>
              )}
              {parsed.ok && (
                <div className="gpr-form-grid">
                  <label className="gpr-field-label">Номер ДГП
                    <input className="gpr-field" type="text" value={dgpNo} onChange={(e) => setDgpNo(e.target.value)} />
                  </label>
                  <label className="gpr-field-label">Дата ДГП
                    <input className="gpr-field" type="date" value={dgpDate} onChange={(e) => setDgpDate(e.target.value)} />
                  </label>
                </div>
              )}
              {check?.reject && <p className="gpr-error" role="alert" data-reject="1">{check.reasons.join(' ')}</p>}
              {check?.needsConfirm && (
                <div className="gpr-note gpr-note--warn" data-other-object="1">
                  <b>Это график другого объекта?</b>
                  <ul>{check.reasons.map((t) => <li key={t}>{t}</li>)}</ul>
                  <label className="gpr-radio"><input type="checkbox" checked={confirmOther} onChange={(e) => setConfirmOther(e.target.checked)} /> Нет, это график этого объекта — всё верно</label>
                </div>
              )}
            </div>
          )}
        </>
      )}
      {docs !== null && step === 'sheets' && (
        <GprDocPicker kind="sheets" docs={docs} value={sheetChoice} set={setSheet} objectId={objectId} contractIds={contractIds.ids} contractLabels={contractIds.labels} hasSheets={hasSheets} disabled={busy} />
      )}
      {docs !== null && step === 'basis' && (
        <>
          <p className="gpr-note">График отличается от действующей редакции № {active.revision_no}: изменить сроки можно только по подписанному дополнительному соглашению. Выберите ДС или приложите новый.</p>
          <GprDocPicker kind="basis" docs={docs} value={basisChoice} set={setBasis} objectId={objectId} contractIds={contractIds.ids} contractLabels={contractIds.labels} disabled={busy} />
        </>
      )}
      {step === 'match' && match && pmap && <GprMatchPanel match={match} decisions={decisions} setDecisions={setDecisions} pmap={pmap} disabled={busy} />}
      {step === 'done' && result && <UploadResult result={result} active={active} />}
      {progress && <p className="gpr-muted" role="status">{progress}</p>}
      {error && <p className="gpr-error" role="alert" data-error="1">{error}</p>}
      {!busy && problem && step !== 'done' && step !== 'file' && <p className="gpr-muted" data-problem="1">{problem}</p>}
    </GprModal>
  )
}

function UploadResult({ result, active }) {
  const { res, same } = result
  if (same) {
    return <p role="status" data-result="same"><b>Изменений нет.</b> График совпадает с действующей редакцией № {active?.revision_no ?? res.revision_no}: новая редакция не создана, документы не добавлялись.</p>
  }
  const missing = res.missing_stages || []
  return (
    <div role="status" data-result="done">
      <p><b>{res.revision_no === 1 ? 'График загружен' : 'Новая редакция загружена'}.</b> Редакция № {res.revision_no}: строк — {res.rows}
        {res.revision_no > 1 ? `, сопоставлено — ${res.matched}, добавлено — ${res.added}, убрано — ${res.removed}, изменено — ${res.changed}` : ''}.
        {result.sheets ? ` Листы: загружено ${result.sheets.uploaded}, уже были среди листов ГПР объекта ${result.sheets.reused}.` : ''}</p>
      {missing.length > 0 && (
        <div className="gpr-note gpr-note--warn" data-missing-stages="1">
          <b>Этапы, чья строка ДГП пропала ({missing.length}):</b>
          <ul>
            {missing.map((m) => <li key={m.stage_id}>{m.contract_number || 'договор'}: {m.stage_name}{m.prev ? ` — была строка ${[m.prev.code, m.prev.name].filter(Boolean).join(' ')}` : ''}</li>)}
          </ul>
          <p className="gpr-muted">Они остаются, пока их не перепривяжут («Изменить» у договора) или не удалят; на вкладке видны с отметкой «Строка ДГП отсутствует в действующей редакции».</p>
        </div>
      )}
    </div>
  )
}

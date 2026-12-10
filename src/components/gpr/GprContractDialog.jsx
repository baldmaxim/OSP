// Вкладка «ГПР», редактор договора подряда (этап 3в): «Добавить договор подряда», «Изменить» и «Добавить этап подрядчика» (из окна работы).
// Договор — только из реестра этого объекта: подрядчик, затем договор (record_type = 'dp', не удалённый, ещё не в графике); для выбора нужен просмотр
// «Договоров» (без него — подсказка). У записи, чей договор удалён из реестра или перенесён, договор не меняется — правятся этапы. Основание: документ
// карточки либо файл самого договора (для файлов договоров нужно право «Договоры»; новый файл загружается файлом этого договора со сверкой повторов
// среди его файлов). Этапы: наименование, срок, строка ДГП (поиск по коду и наименованию, в списке № п/п и лист); вехи выбрать нельзя; порядок.
// Запись — gpr_contract_save с row_version: «Договор изменён другим сотрудником» — текстом, вкладка перечитывается.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useRole } from '../../contexts/RoleContext'
import { gprErrorInfo, gprErrorText, isDefiniteRefusal, saveContract } from '../../services/gpr'
import { loadCardDocuments, loadContractChoices, loadContractFiles, uploadContractFile } from '../../services/gprEdit'
import GprModal from './GprModal'
import { buildStagesPayload, rowChoiceLabel, rowChoices, sheetDocChoices } from './gprEditModel'
import { discardUploads, findContractDuplicates, unsureMessage } from './gprFiles'
import { contractorNameOf, endOf, formatDateRu, isIsoDate, startOf } from './gprModel'
import { canOpenContractFiles, contractStateMark, contractTitle } from './gprView'

let seq = 0
const newKey = () => { seq += 1; return `n${seq}` }

const draftOf = (record, preset, rows) => {
  const stages = (record?.stages || []).map((s) => ({ key: s.id, id: s.id, name: s.name, start: s.start_date, end: s.end_date, row_key: s.row_key, original: { row_key: s.row_key, name: s.name, start: s.start_date, end: s.end_date } }))
  if (preset) {
    const r = rows.find((x) => x.row_key === preset.row_key)
    stages.push({ key: newKey(), id: null, name: r?.name || '', start: startOf(r) || '', end: endOf(r) || '', row_key: preset.row_key, original: null })
  }
  return stages
}

// contractId — запись gpr_contracts, открытая на правку (null — новая). Окно хранит её как была при открытии: если коллега удалил договор, окно остаётся с сообщением.
export default function GprContractDialog({ objectId, rows, contracts, contractId: openedId = null, preset = null, onClose, onWritten, onStale }) {
  const { canView, canEdit } = useRole()
  const contractsView = canView('contracts')
  const filesRight = canOpenContractFiles({ canView, canEdit })
  const [contract] = useState(() => contracts.find((c) => c.id === openedId) || null) // как была при открытии
  const [target, setTarget] = useState(openedId) // запись gpr_contracts; null — новая
  const record = useMemo(() => contracts.find((c) => c.id === target) || null, [contracts, target])
  const gone = Boolean(target && !record) // договор записи удалил коллега, пока окно было открыто
  const [stale, setStale] = useState(false) // отказ stale_contract: повтор в этом окне невозможен
  const [choices, setChoices] = useState(null) // { contracts, counterparties } из реестра
  const [docs, setDocs] = useState(null)
  const [cpPick, setCpPick] = useState(null) // подрядчик, выбранный руками; пока не выбран — подрядчик договора записи по реестру
  const [contractId, setContractId] = useState(contract?.contract_id || '')
  // row_version — на момент открытия записи: перечитывание вкладки после отказа stale_contract его не обновляет, иначе повтор молча затёр бы правку коллеги.
  const [version, setVersion] = useState(contract?.row_version ?? null)
  const [draft, setDraft] = useState(() => draftOf(contract, preset, rows))
  const [picking, setPicking] = useState(null) // key этапа, для которого открыт поиск строки
  const [pickQuery, setPickQuery] = useState('')
  const [note, setNote] = useState(contract?.basis_note || '')
  const [basis, setBasis] = useState({ mode: contract ? 'keep' : 'none', docId: '', fileId: '', file: null, dup: null })
  const [contractFiles, setContractFiles] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const lock = useRef(false)
  const dupSeq = useRef(0)

  useEffect(() => {
    let cancelled = false
    loadCardDocuments(objectId).then((d) => { if (!cancelled) setDocs(d) }).catch((e) => { if (!cancelled) { setDocs([]); setError(gprErrorText(e)) } })
    if (contractsView) loadContractChoices(objectId).then((c) => { if (!cancelled) setChoices(c) }).catch((e) => { if (!cancelled) { setChoices({ contracts: [], counterparties: new Map() }); setError(gprErrorText(e)) } })
    return () => { cancelled = true }
  }, [objectId, contractsView])

  // Файлы выбранного договора (основание) — только при праве на файлы договоров и действующем договоре реестра.
  const locked = Boolean(record && record.state !== 'active')
  useEffect(() => {
    let cancelled = false
    setContractFiles([])
    if (filesRight && contractId && !locked) loadContractFiles(contractId).then((f) => { if (!cancelled) setContractFiles(f) }).catch(() => {})
    return () => { cancelled = true }
  }, [filesRight, contractId, locked])

  const cpId = cpPick ?? (choices?.contracts.find((c) => c.id === contractId)?.counterparty_id || record?.counterparty_id || '')
  const mark = record ? contractStateMark(record.state) : null
  // Основание «как есть»: имя файла договора в графике не хранится — с правом на файлы оно читается из списка файлов договора.
  const keepFile = filesRight && record?.basis_s3_document_id ? contractFiles.find((f) => f.id === record.basis_s3_document_id) : null
  const keepLabel = keepFile?.owner_type === 'contract' ? keepFile.file_name : (record?.basis_label || 'основание не указано')
  const takenIds = useMemo(() => new Set(contracts.filter((c) => c.id !== record?.id).map((c) => c.contract_id).filter(Boolean)), [contracts, record])
  const cpOptions = useMemo(() => {
    if (!choices) return []
    const ids = [...new Set(choices.contracts.map((c) => c.counterparty_id))]
    return ids.map((id) => ({ id, name: choices.counterparties.get(id) || 'без названия' })).sort((a, b) => a.name.localeCompare(b.name, 'ru'))
  }, [choices])
  const contractOptions = useMemo(() => (choices ? choices.contracts.filter((c) => c.counterparty_id === cpId) : []), [choices, cpId])

  const changeTarget = (id) => {
    const next = id || null
    const rec = contracts.find((c) => c.id === next) || null
    setTarget(next)
    setDraft(draftOf(rec, preset, rows))
    setCpPick(null)
    setVersion(rec?.row_version ?? null)
    setContractId(rec?.contract_id || '')
    setNote(rec?.basis_note || '')
    setBasis({ mode: rec ? 'keep' : 'none', docId: '', fileId: '', file: null, dup: null })
  }

  const setStage = (key, patch) => setDraft((d) => d.map((s) => (s.key === key ? { ...s, ...patch } : s)))
  const move = (i, delta) => setDraft((d) => {
    const j = i + delta
    if (j < 0 || j >= d.length) return d
    const next = [...d]
    ;[next[i], next[j]] = [next[j], next[i]]
    return next
  })
  const addStage = () => setDraft((d) => [...d, { key: newKey(), id: null, name: '', start: '', end: '', row_key: '', original: null }])

  const pickFile = async (file) => {
    const id = ++dupSeq.current
    setBasis((b) => ({ ...b, file, dup: file ? { state: 'checking' } : null }))
    if (!file) return
    try {
      const res = await findContractDuplicates({ contractId, file })
      if (id === dupSeq.current) setBasis((b) => ({ ...b, dup: { state: 'done', items: res.items } }))
    } catch (e) {
      if (id === dupSeq.current) setBasis((b) => ({ ...b, dup: { state: 'error', text: e.message || 'не удалось' } }))
    }
  }

  // Что мешает отправить.
  const stagesCheck = useMemo(() => buildStagesPayload(draft, rows), [draft, rows])
  const firstStageError = Object.entries(stagesCheck.errors)[0]
  let problem = null
  if (gone) problem = 'Договор удалён другим сотрудником'
  else if (stale) problem = 'Договор изменён другим сотрудником: закройте окно и откройте договор заново'
  else if (!docs) problem = 'Загрузка документов карточки…'
  else if (!record && !contractId) problem = contractsView ? 'Выберите договор из реестра' : 'Выбрать договор из реестра может сотрудник с правом просмотра «Договоров»'
  else if (record && !locked && contractsView && !contractId) problem = 'Выберите договор из реестра'
  else if (firstStageError) problem = `Этап ${Number(firstStageError[0]) + 1}: ${firstStageError[1]}`
  else if (basis.mode === 'doc' && !basis.docId) problem = 'Выберите документ карточки'
  else if (basis.mode === 'file' && !basis.fileId) problem = 'Выберите файл договора'
  else if (basis.mode === 'new' && !basis.file) problem = 'Приложите файл договора'
  else if (basis.mode === 'new' && basis.dup?.state === 'checking') problem = 'Проверяем, нет ли такого файла среди файлов договора…'
  else if (basis.mode === 'new' && basis.dup?.items?.length) problem = 'Такой файл уже есть среди файлов договора: выберите его'
  else if (basis.mode === 'keep' && record?.basis_s3_document_id && contractId !== record.contract_id) problem = 'Файл-основание принадлежит прежнему договору: выберите основание заново'

  const submit = async () => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    let uploaded = null
    let calling = false
    try {
      const payload = {}
      if (contractId && (!record || contractId !== record.contract_id)) payload.contract_id = contractId
      if (basis.mode === 'none') Object.assign(payload, { basis_document_id: null, basis_s3_document_id: null })
      else if (basis.mode === 'doc') Object.assign(payload, { basis_document_id: basis.docId, basis_s3_document_id: null })
      else if (basis.mode === 'file') Object.assign(payload, { basis_document_id: null, basis_s3_document_id: basis.fileId })
      else if (basis.mode === 'new') {
        uploaded = await uploadContractFile({ contractId, file: basis.file })
        Object.assign(payload, { basis_document_id: null, basis_s3_document_id: uploaded.id })
      }
      if (!record || note.trim() !== (record.basis_note || '')) payload.basis_note = note.trim() || null
      calling = true
      const res = await saveContract({ objectId, id: record?.id ?? null, expectedVersion: record ? version : null, contract: payload, stages: stagesCheck.stages })
      setResult(res)
      onWritten?.(res)
    } catch (e) {
      const unsure = calling && !isDefiniteRefusal(e)
      await discardUploads(uploaded ? [uploaded] : [], { unsure })
      const key = gprErrorInfo(e).key
      if (unsure) {
        setError(unsureMessage(e, { files: Boolean(uploaded) }))
        onStale?.()
      } else if (key === 'stale_contract') {
        // row_version намеренно не обновляется: повтор записал бы поверх правки коллеги. Вкладка перечитывается, а это окно — закрыть и открыть заново.
        setStale(true)
        setError('Договор изменён другим сотрудником: закройте окно и откройте договор заново (ваши правки не сохранены)')
        onStale?.()
      } else {
        setError(gprErrorText(e))
        if (key === 'stale_revision') onStale?.()
      }
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  const rowOf = (key) => rows.find((r) => r.row_key === key)
  const footer = result ? null : (
    <button type="button" className="gpr-btn gpr-btn--primary" disabled={busy || Boolean(problem)} title={problem || undefined} onClick={submit}>{busy ? 'Сохраняем…' : 'Сохранить договор'}</button>
  )
  return (
    <GprModal title={record ? 'Изменить договор подряда' : 'Добавить договор подряда'} onClose={onClose} busy={busy} wide className="gpr-contract-dialog" footer={footer} closeLabel={result ? 'Закрыть' : 'Отмена'}>
      {result ? (
        <p role="status" data-result="done"><b>Договор сохранён.</b> {contractTitle(record || { number: choices?.contracts.find((c) => c.id === contractId)?.contract_number })}: этапов — {result.stages.length}.</p>
      ) : (
        <>
          {gone && <p className="gpr-error" role="alert" data-gone="1">Договор удалён другим сотрудником. Сохранить правки нельзя: закройте окно.</p>}
          {preset && (
            <label className="gpr-field-label">К какому договору добавить этап
              <select className="gpr-field" aria-label="К какому договору добавить этап" value={target || ''} disabled={busy} onChange={(e) => changeTarget(e.target.value)}>
                <option value="">Новый договор подряда</option>
                {contracts.map((c) => <option key={c.id} value={c.id}>{contractTitle(c)} · {contractorNameOf(c) || 'подрядчик не указан'}</option>)}
              </select>
            </label>
          )}

          <fieldset className="gpr-fieldset" disabled={busy} data-section="contract">
            <legend>Договор из реестра</legend>
            {locked ? (
              <>
                <p><b>{contractTitle(record)}</b> · {contractorNameOf(record) || 'подрядчик не указан'} {mark && <span className={`gpr-chip gpr-chip--${mark.tone}`}>{mark.text}</span>}</p>
                <p className="gpr-muted">Договор в реестре изменить нельзя ({mark?.text.toLowerCase()}): правятся этапы и основание.</p>
              </>
            ) : !contractsView ? (
              <p className="gpr-note gpr-note--warn" data-hint="contracts">
                Выбрать договор из реестра может сотрудник с правом просмотра «Договоров».{record ? ` Договор ${contractTitle(record)} остаётся прежним: правятся этапы и основание.` : ''}
              </p>
            ) : (
              <div className="gpr-form-grid">
                <label className="gpr-field-label">Подрядчик
                  <select className="gpr-field" aria-label="Подрядчик" value={cpId} onChange={(e) => { setCpPick(e.target.value); setContractId('') }}>
                    <option value="">{choices ? 'Выберите подрядчика…' : 'Загрузка реестра…'}</option>
                    {cpOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </label>
                <label className="gpr-field-label">Договор
                  <select className="gpr-field" aria-label="Договор подряда из реестра" value={contractId} disabled={!cpId} onChange={(e) => setContractId(e.target.value)}>
                    <option value="">{cpId ? 'Выберите договор…' : 'Сначала выберите подрядчика'}</option>
                    {contractOptions.map((c) => {
                      const taken = takenIds.has(c.id)
                      return <option key={c.id} value={c.id} disabled={taken}>{`${c.contract_number}${isIsoDate(c.contract_date) ? ` от ${formatDateRu(c.contract_date)}` : ''}${taken ? ' — уже в графике' : ''}`}</option>
                    })}
                  </select>
                </label>
              </div>
            )}
          </fieldset>

          <fieldset className="gpr-fieldset" disabled={busy} data-section="basis">
            <legend>Документ-основание</legend>
            {record && (
              <label className="gpr-radio"><input type="radio" name="basis" checked={basis.mode === 'keep'} onChange={() => setBasis((b) => ({ ...b, mode: 'keep' }))} /> Оставить как есть: {keepLabel}</label>
            )}
            <label className="gpr-radio"><input type="radio" name="basis" checked={basis.mode === 'none'} onChange={() => setBasis((b) => ({ ...b, mode: 'none' }))} /> Без основания</label>
            <label className="gpr-radio"><input type="radio" name="basis" checked={basis.mode === 'doc'} onChange={() => setBasis((b) => ({ ...b, mode: 'doc' }))} /> Документ карточки</label>
            {basis.mode === 'doc' && docs && (
              <select className="gpr-field" aria-label="Документ карточки в основании" value={basis.docId} onChange={(e) => setBasis((b) => ({ ...b, docId: e.target.value }))}>
                <option value="">Выберите документ…</option>
                {sheetDocChoices(docs).map((c) => <option key={c.doc.id} value={c.doc.id}>{c.label}</option>)}
              </select>
            )}
            {filesRight && !locked && contractId && (
              <>
                <label className="gpr-radio"><input type="radio" name="basis" checked={basis.mode === 'file'} onChange={() => setBasis((b) => ({ ...b, mode: 'file' }))} /> Файл этого договора</label>
                {basis.mode === 'file' && (
                  <select className="gpr-field" aria-label="Файл договора в основании" value={basis.fileId} onChange={(e) => setBasis((b) => ({ ...b, fileId: e.target.value }))}>
                    <option value="">{contractFiles.length ? 'Выберите файл…' : 'У договора нет файлов'}</option>
                    {contractFiles.map((f) => <option key={f.id} value={f.id}>{f.file_name}</option>)}
                  </select>
                )}
                <label className="gpr-radio"><input type="radio" name="basis" checked={basis.mode === 'new'} onChange={() => setBasis((b) => ({ ...b, mode: 'new' }))} /> Приложить новый файл <span className="gpr-muted">(станет файлом этого договора в реестре)</span></label>
                {basis.mode === 'new' && (
                  <>
                    <input className="gpr-field" type="file" aria-label="Новый файл договора" onChange={(e) => pickFile(e.target.files?.[0] || null)} />
                    {basis.dup?.state === 'done' && basis.dup.items.map((it) => (
                      <p key={it.file.id} className="gpr-note gpr-note--warn" data-dup="contract">
                        Такой файл уже есть среди файлов этого договора: «{it.file.file_name}».{' '}
                        <button type="button" className="gpr-link" onClick={() => { dupSeq.current += 1; setBasis((b) => ({ ...b, mode: 'file', fileId: it.file.id, file: null, dup: null })) }}>Выбрать этот файл</button>
                      </p>
                    ))}
                  </>
                )}
              </>
            )}
            {!filesRight && <p className="gpr-muted" data-hint="files">Файлы договоров открывает и прикладывает сотрудник с правом «Договоры»: доступны документы карточки.</p>}
            <label className="gpr-field-label">Примечание к основанию
              <input className="gpr-field" type="text" maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
          </fieldset>

          <fieldset className="gpr-fieldset" disabled={busy} data-section="stages">
            <legend>Этапы ({draft.length})</legend>
            {draft.length === 0 && <p className="gpr-muted">Этапов пока нет.</p>}
            <ol className="gpr-stage-edit">
              {draft.map((s, i) => {
                const r = rowOf(s.row_key)
                const err = stagesCheck.errors[i]
                return (
                  <li key={s.key} data-stage-edit={i + 1} className={err ? 'has-error' : undefined}>
                    <div className="gpr-form-grid">
                      <label className="gpr-field-label">Наименование
                        <input className="gpr-field" type="text" aria-label={`Наименование этапа ${i + 1}`} value={s.name} onChange={(e) => setStage(s.key, { name: e.target.value })} />
                      </label>
                      <label className="gpr-field-label">Начало
                        <input className="gpr-field" type="date" aria-label={`Начало этапа ${i + 1}`} value={s.start || ''} onChange={(e) => setStage(s.key, { start: e.target.value })} />
                      </label>
                      <label className="gpr-field-label">Окончание
                        <input className="gpr-field" type="date" aria-label={`Окончание этапа ${i + 1}`} value={s.end || ''} onChange={(e) => setStage(s.key, { end: e.target.value })} />
                      </label>
                    </div>
                    <div className="gpr-pick-row">
                      <span>Строка ДГП: {r ? <b>{rowChoiceLabel(r)}</b> : s.row_key ? <span className="gpr-chip gpr-chip--warn">Строки нет в действующей редакции</span> : <span className="gpr-muted">не выбрана</span>}</span>
                      <span className="gpr-stage-tools">
                        <button type="button" className="gpr-btn gpr-btn--sm" aria-label={`Выбрать строку ДГП для этапа ${i + 1}`} onClick={() => { setPicking(picking === s.key ? null : s.key); setPickQuery('') }}>{r ? 'Другая строка' : 'Выбрать строку'}</button>
                        <button type="button" className="gpr-btn gpr-btn--sm" aria-label={`Поднять этап ${i + 1}`} disabled={i === 0} onClick={() => move(i, -1)}>Выше</button>
                        <button type="button" className="gpr-btn gpr-btn--sm" aria-label={`Опустить этап ${i + 1}`} disabled={i === draft.length - 1} onClick={() => move(i, 1)}>Ниже</button>
                        <button type="button" className="gpr-btn gpr-btn--sm gpr-btn--danger" aria-label={`Убрать этап ${i + 1}`} onClick={() => setDraft((d) => d.filter((x) => x.key !== s.key))}>Убрать</button>
                      </span>
                    </div>
                    {picking === s.key && (
                      <div className="gpr-row-picker">
                        <input className="gpr-field" type="search" aria-label={`Найти строку ДГП для этапа ${i + 1}`} placeholder="Код или наименование" value={pickQuery} onChange={(e) => setPickQuery(e.target.value)} autoFocus />
                        <ul className="gpr-match-list" aria-label="Строки ДГП">
                          {rowChoices(rows, pickQuery, { limit: 20, withMilestones: false }).map((rr) => (
                            <li key={rr.row_key}>
                              <button type="button" className="gpr-link" onClick={() => { setStage(s.key, { row_key: rr.row_key }); setPicking(null) }}>{rowChoiceLabel(rr)}</button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {err && <p className="gpr-error" role="alert">{err}</p>}
                  </li>
                )
              })}
            </ol>
            <button type="button" className="gpr-btn gpr-btn--sm" onClick={addStage}>Добавить этап</button>
          </fieldset>

          {error && <p className="gpr-error" role="alert" data-error="1">{error}</p>}
          {!busy && problem && <p className="gpr-muted" data-problem="1">{problem}</p>}
        </>
      )}
    </GprModal>
  )
}

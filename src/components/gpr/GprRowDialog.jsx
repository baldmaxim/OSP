// Вкладка «ГПР»: окно работы — сроки ДГП, «Требует уточнения» с пояснением, «Сроки изменены ДС № N от …», текст и номер строки MD,
// «Открыть лист N» (предпросмотр PDF на нужной странице), «Файл MD», этапы подрядчиков по этой строке. Откуда лист — по редакции,
// на которую указывает sheet_revision_id строки; файл документа читается при открытии окна (замена файла в карточке ссылку не ломает).
// Этап 3в: «Добавить этап подрядчика» — через onAddStage (без обработчика кнопки нет).
import { useEffect, useMemo, useRef, useState } from 'react'
import { downloadS3File } from '../FileDownload'
import { previewKind } from '../../utils/filePreview'
import { loadFilesByIds, loadRowMdText, resolveDocumentFile } from '../../services/gpr'
import GprModal from './GprModal'
import { GPR_TEXT, contractNumberOf, contractorNameOf, daysPhrase, formatDateRu, isIsoDate } from './gprModel'
import { DELETED_DOC_TEXT, NOT_PDF_TEXT, clarifyReason, contractStateMark, datesText, deviationLabel, revisionSourceKind, rowDatesText, sheetPage } from './gprView'

// Откуда открывается лист строки. status: 'none' (у строки нет листа) | 'plain' (лист есть, источник неизвестен) | 'ready' (file, page) |
// 'deleted' | 'no_file' | 'not_pdf' | 'bad_page' | 'no_sheet' | 'file_deleted' | 'error'. mdFile — файл .md документа-источника.
async function resolveSheet({ objectId, row, rev, sheets }) {
  if (!row.sheet) return { status: 'none' }
  if (!rev) return { status: 'plain' }
  const kind = revisionSourceKind(rev, sheets)
  if (kind === 'document') {
    const { document, file, mdFile } = await resolveDocumentFile(objectId, rev.source_document_id)
    if (!document) return { status: 'deleted', label: rev.source_label }
    if (!file) return { status: 'no_file', label: rev.source_label, mdFile }
    if (previewKind(file.mime_type, file.file_name) !== 'pdf') return { status: 'not_pdf', file, mdFile }
    const { page, problem, first } = sheetPage(rev, row.sheet)
    if (!page) return { status: 'bad_page', problem, first, mdFile }
    return { status: 'ready', file, page, mdFile }
  }
  if (kind === 'sheets') {
    const sheet = sheets.find((s) => s.page === row.sheet)
    if (!sheet) return { status: 'no_sheet' }
    const [file] = sheet.s3_document_id ? await loadFilesByIds([sheet.s3_document_id]) : []
    return file ? { status: 'ready', file, page: null, mdFile: null } : { status: 'file_deleted', name: sheet.file_name }
  }
  if (kind === 'deleted') return { status: 'deleted', label: rev.source_label }
  return { status: 'plain' }
}

function SheetBlock({ row, sheet, onOpen }) {
  const n = row.sheet
  if (sheet.status === 'none') return <span className="gpr-muted">не указан</span>
  if (sheet.status === 'loading') return <><span>{n}</span> <button type="button" className="gpr-btn gpr-btn--sm" disabled aria-busy="true">Открыть лист {n}</button></>
  if (sheet.status === 'ready') {
    return <><span>{n}</span> <button type="button" className="gpr-btn gpr-btn--sm" onClick={() => onOpen(sheet.file, sheet.page)}>Открыть лист {n}</button></>
  }
  const reason = {
    plain: '',
    deleted: `${DELETED_DOC_TEXT}${sheet.label ? `: ${sheet.label}` : ''}`,
    no_file: `У документа нет подписанного файла${sheet.label ? `: ${sheet.label}` : ''}`,
    not_pdf: NOT_PDF_TEXT,
    bad_page: sheet.problem === 'before_first_page' ? `Лист ${n} раньше первой страницы файла (лист ${sheet.first})` : 'Нумерация листов не задана',
    no_sheet: `Файла листа ${n} нет среди загруженных`,
    file_deleted: `Файл листа удалён${sheet.name ? `: ${sheet.name}` : ''}`,
    error: sheet.text,
  }[sheet.status]
  return <><span>{n}</span>{reason ? <span className="gpr-muted gpr-sheet-note" role="note"> {reason}</span> : null}</>
}

export default function GprRowDialog({ objectId, info, revisionsById, sheetsByRevision, onClose, onOpenDocument, onPreview, onAddStage = null }) {
  const row = info.row
  const rev = revisionsById.get(row.sheet_revision_id) || null
  const changedRev = revisionsById.get(row.changed_revision_id) || null
  const sheets = useMemo(() => sheetsByRevision.get(row.sheet_revision_id) || [], [sheetsByRevision, row.sheet_revision_id])
  const [sheet, setSheet] = useState({ status: 'loading' })
  const [mdText, setMdText] = useState(null)
  const [actionError, setActionError] = useState('')
  // Окно закрыли, пока шёл запрос документа ДС, — предпросмотр поверх страницы уже не нужен (GprBoard.openDocument проверяет isAlive).
  const aliveRef = useRef(true)
  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  useEffect(() => {
    let cancelled = false
    setSheet({ status: row.sheet ? 'loading' : 'none' })
    resolveSheet({ objectId, row, rev, sheets })
      .then((res) => { if (!cancelled) setSheet(res) })
      .catch((e) => { if (!cancelled) setSheet({ status: 'error', text: `Лист не открывается: ${e.message || e}` }) })
    return () => { cancelled = true }
  }, [objectId, row, rev, sheets])

  useEffect(() => {
    let cancelled = false
    setMdText(null)
    if (row.md_line) loadRowMdText(row.id).then((t) => { if (!cancelled) setMdText(t) }).catch(() => {})
    return () => { cancelled = true }
  }, [row.id, row.md_line])

  const guard = async (action) => {
    setActionError('')
    try { await action() } catch (e) { setActionError(e.message || 'Не удалось выполнить действие') }
  }
  const title = [row.code, row.name].filter(Boolean).join(' ')
  const overflow = info.parentOverflow
  const parentRow = info.node.parent?.row
  const md = sheet.mdFile

  return (
    <GprModal title={title || 'Работа ДГП'} onClose={onClose} wide className="gpr-row-dialog">
      <dl className="gpr-dl">
        <div><dt>Срок по ДГП</dt><dd><b className="gpr-nowrap">{rowDatesText(row)}</b>{info.needsClarification && <> <span className="gpr-chip gpr-chip--warn">{GPR_TEXT.clarify}</span></>}</dd></div>
        {row.pos_no ? <div><dt>№ п/п</dt><dd>{row.pos_no}</dd></div> : null}
        {row.work_type ? <div><dt>Вид работ</dt><dd>{row.work_type}</dd></div> : null}
        <div><dt>Лист</dt><dd><SheetBlock row={row} sheet={sheet} onOpen={(file, page) => onPreview(file, page)} /></dd></div>
        {row.md_line ? <div><dt>Строка MD</dt><dd>№ {row.md_line}</dd></div> : null}
      </dl>

      {info.needsClarification && (
        <p className="gpr-note gpr-note--warn"><b>{GPR_TEXT.clarify}.</b> {clarifyReason(row)}</p>
      )}
      {overflow && parentRow && (
        <p className="gpr-note gpr-note--warn">
          <b>{overflow.message}.</b> Срок укрупнённой строки «{parentRow.name}» — {datesText(parentRow)}
          {overflow.startBeforeDays ? `; начало раньше на ${daysPhrase(overflow.startBeforeDays)}` : ''}
          {overflow.endAfterDays ? `; окончание позже на ${daysPhrase(overflow.endAfterDays)}` : ''}.
        </p>
      )}
      {row.changed_revision_id && (
        <p className="gpr-note" data-changed-by="ds">
          Сроки изменены {changedRev ? (changedRev.basis_label || 'дополнительным соглашением') : 'дополнительным соглашением'}.{' '}
          {changedRev?.basis_document_id
            ? <button type="button" className="gpr-link" onClick={() => guard(() => onOpenDocument(changedRev.basis_document_id, () => aliveRef.current))}>Открыть ДС</button>
            : <span className="gpr-muted">{DELETED_DOC_TEXT}{changedRev?.basis_label ? `: ${changedRev.basis_label}` : ''}</span>}
        </p>
      )}

      {(mdText || md) && (
        <section className="gpr-md" aria-label="Строка MD">
          {mdText ? <pre className="gpr-md-text">{mdText}</pre> : null}
          {md ? (
            <button type="button" className="gpr-btn gpr-btn--sm" onClick={() => guard(() => downloadS3File(md.s3_key, md.file_name))}>Файл MD</button>
          ) : null}
        </section>
      )}
      {actionError && <p className="gpr-error" role="alert">{actionError}</p>}

      <section className="gpr-dialog-stages" aria-label="Этапы подрядчиков">
        <h4 className="gpr-info-title">Этапы подрядчиков</h4>
        {info.items.length ? (
          <ul className="gpr-stage-list">
            {info.items.map(({ contract, stage, cmp }) => {
              const mark = contractStateMark(contract.state)
              const label = deviationLabel(cmp)
              return (
                <li key={stage.id} className="gpr-stage-item" data-stage={stage.id}>
                  <div><b>{contractNumberOf(contract) || 'Договор без номера'}</b>{contract.date && isIsoDate(contract.date) ? ` от ${formatDateRu(contract.date)}` : ''} · {contractorNameOf(contract) || 'подрядчик не указан'}
                    {mark && <> <span className={`gpr-chip gpr-chip--${mark.tone}`}>{mark.text}</span></>}</div>
                  <div>{stage.name}: <span className="gpr-nowrap">{datesText(stage)}</span></div>
                  {label && <div className={cmp.deviates ? 'gpr-dev-text' : 'gpr-muted'}>{label}</div>}
                </li>
              )
            })}
          </ul>
        ) : <p className="gpr-muted">Этапов подрядчиков по этой работе нет.</p>}
        {onAddStage && <button type="button" className="gpr-btn gpr-btn--sm" onClick={() => onAddStage(info)}>Добавить этап подрядчика</button>}
      </section>
    </GprModal>
  )
}

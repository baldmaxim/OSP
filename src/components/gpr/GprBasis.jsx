// Вкладка «ГПР»: блоки «Основания» (документ карточки со ссылкой-предпросмотром, листы файлами, строки MD договора) и «Контрольные
// сроки ДГП». Документ открывается при щелчке: файл читается заново (resolveDocumentFile), удалённый из карточки — подпись-слепок.
import { useState } from 'react'
import { formatDateRu, isIsoDate } from './gprModel'
import { DELETED_DOC_TEXT, revisionSourceKind } from './gprView'

const byLine = (a, b) => (Number(a[0]) - Number(b[0])) || String(a[0]).localeCompare(String(b[0]))

// sources — [{ revision, sheets }] (первая — показанная редакция; следующие — редакции, на чьи листы ссылаются перенесённые строки);
// onOpenDocument(documentId) и onOpenFile(fileId) открывают предпросмотр или бросают исключение с текстом для человека.
export default function GprBasis({ sources, sourceLines, milestones, shownRevisionId, onOpenDocument, onOpenFile }) {
  const [linesOpen, setLinesOpen] = useState(false)
  const [error, setError] = useState('')
  const run = async (action) => {
    setError('')
    try { await action() } catch (e) { setError(e.message || 'Не удалось открыть файл') }
  }
  // Редакция без своего источника листов (правка по ДС оставляет строкам листы прежней) не выводится, если источники есть у других.
  const known = sources.filter(({ revision, sheets }) => revisionSourceKind(revision, sheets) !== 'none')
  const shownSources = known.length ? known : sources.slice(0, 1)
  const lines = Object.entries(sourceLines || {}).sort(byLine)
  const marks = Array.isArray(milestones) ? milestones : []

  return (
    <>
      <section className="gpr-info-block" aria-label="Основания">
        <h4 className="gpr-info-title">Основания</h4>
        <ul className="gpr-info-list">
          {shownSources.map(({ revision, sheets }) => {
            const kind = revisionSourceKind(revision, sheets)
            const prefix = revision.id === shownRevisionId ? '' : `Редакция № ${revision.revision_no}: `
            if (kind === 'document') {
              const mode = revision.sheet_mode === 'offset' ? `файл начинается с листа ${revision.first_page}` : 'страницы как в документе'
              return (
                <li key={revision.id} data-source="document">
                  {prefix}Документ карточки:{' '}
                  <button type="button" className="gpr-link" onClick={() => run(() => onOpenDocument(revision.source_document_id))}>
                    {revision.source_label || 'Открыть документ'}
                  </button>
                  <span className="gpr-muted"> ({mode})</span>
                </li>
              )
            }
            if (kind === 'sheets') {
              return (
                <li key={revision.id} data-source="sheets">
                  {prefix}Листы приложения:{' '}
                  {sheets.map((s) => (
                    <span key={s.id}>
                      {s.s3_document_id
                        ? <button type="button" className="gpr-link gpr-link--sheet" onClick={() => run(() => onOpenFile(s.s3_document_id))}>Лист {s.page}</button>
                        : <span className="gpr-muted gpr-link--sheet" title={s.file_name || ''}>Лист {s.page}: файл удалён</span>}{' '}
                    </span>
                  ))}
                </li>
              )
            }
            if (kind === 'deleted') {
              return <li key={revision.id} data-source="deleted">{prefix}{DELETED_DOC_TEXT}: {revision.source_label}</li>
            }
            return <li key={revision.id} data-source="none" className="gpr-muted">{prefix}Источник листов не указан</li>
          })}
        </ul>
        {error && <p className="gpr-error" role="alert">{error}</p>}
        {lines.length > 0 && (
          <>
            <button type="button" className="gpr-link" aria-expanded={linesOpen} onClick={() => setLinesOpen((v) => !v)}>
              {linesOpen ? 'Скрыть строки договора' : `Строки договора-основания (${lines.length})`}
            </button>
            {linesOpen && (
              <dl className="gpr-source-lines">
                {lines.map(([no, text]) => (
                  <div key={no} className="gpr-source-line">
                    <dt>Строка MD № {no}</dt>
                    <dd>{text}</dd>
                  </div>
                ))}
              </dl>
            )}
          </>
        )}
      </section>

      <section className="gpr-info-block" aria-label="Контрольные сроки ДГП">
        <h4 className="gpr-info-title">Контрольные сроки ДГП</h4>
        {marks.length ? (
          <ul className="gpr-info-list">
            {marks.map((m, i) => (
              <li key={`${m.no}-${i}`}>
                <span className="gpr-ms-no">{m.no ? `п. ${String(m.no).replace(/\.$/, '')}` : ''}</span> {m.label}
                {m.date ? <> — <b className="gpr-nowrap">{isIsoDate(m.date) ? formatDateRu(m.date) : m.date}</b></> : null}
              </li>
            ))}
          </ul>
        ) : <p className="gpr-muted">В графике контрольных сроков нет.</p>}
      </section>
    </>
  )
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { saveAs } from 'file-saver'
import { downloadS3File } from '../FileDownload'
import {
  JOURNAL_PAGE, isMissingRefExchange, loadImportDocument, loadImports, loadRecordTitles, loadRefContext, loadRefCounts, revertImport,
} from '../../services/refExchange'
import { createAttemptStore } from '../../utils/refExchange/attempts'
import { conflictLines, conflictTotal } from '../../utils/refExchange/errors'
import { importSummary } from '../../utils/refExchange/journal'
import { buildGptPrompt } from '../../utils/refExchange/prompt'
import { REF_KINDS, REF_SCHEMAS, rulesText } from '../../utils/refExchange/schemas'
import {
  RefExportError, bookToBytes, buildExportBook, buildTemplateBook, exportFileName, templateFileName,
} from '../../utils/refExchange/workbook'
import { moscowToday } from '../../utils/kpRegistrySources'
import { ruDateTime } from '../../utils/signalPathRow'
import { groupInt } from '../../utils/refExchange/normalize'
import RefExchangeImportDialog, { RxModal } from './RefExchangeImportDialog'
import { copyText } from './SignalTab.Parts'
import './RefExchangeTab.css'

// «Администрирование» → «Обмен справочников» (только администратор; AdminPage показывает вкладку, права проверяют сервер и база).
// Четыре справочника: цены КП подрядчиков, цены снабжения СУ-10, контрагенты, объекты. По каждому: «Выгрузить» книгу (лист данных
// и лист «Правила»), «Шаблон», «Загрузить…» (окно RefExchangeImportDialog), «Правила и промт» для GPT (портал ничего в GPT не
// отправляет — промт копирует человек). Журнал загрузок: кто и когда, файл книги, итоги, «Отменить» целиком.
// Загрузка и отмена — функции базы Яндекса (миграция 20270316); на прежнем портале их нет — выгрузка и шаблон работают, загрузка нет.

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

// Предупреждения окна отмены: побочные действия, которых отмена не возвращает (решения владельца 2026-12-09), — по виду справочника.
const REVERT_WARNINGS = {
  counterparties: [
    'Если загрузка перевела контрагентов в «Чёрный список», их учётки остаются заблокированными: отмена статус вернёт, но не разблокирует учётки — их открывает администратор.',
    'Отмена не видит регистраций подрядчиков, которые сослались на добавленного контрагента: если такая регистрация есть, сначала разберите её.',
  ],
  objects: [
    'Если загрузка меняла статус объектов, отмена вернёт статус, но отделы их тендеров перепишутся заново по статусу.',
    'Объекты, переименованные загрузкой, снова встанут в очередь Signal, названия в реестре СУ-10 пересчитаются.',
  ],
  kp_rates: [
    'Файлы документов, откреплённые загрузкой от строк (новая ссылка заменяла файл), из хранилища не удаляются; привязка вернётся, если файл на месте, иначе строка попадёт в перечень конфликтов.',
  ],
  supply_rates: [
    'Строки, удалённые на вкладке «Расценки от снабжения СУ-10» после загрузки, считаются уже удалёнными; пустая загрузка там исчезнет.',
  ],
}

// Номера попыток записи живут выше окна загрузки: sessionStorage браузера, нет доступа — память вкладки.
const sessionStore = () => {
  try { return window.sessionStorage } catch { return null }
}

// Окно подтверждения отмены загрузки: постоянные предупреждения по виду, затем отмена; ответ с конфликтами — перечнем.
// Сколько записей перечня конфликтов показываем в окне (остальные — числом).
const CONFLICTS_SHOWN = 100

function RevertDialog({ row, opener, onClose, onReverted, onLegacy }) {
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [conflicts, setConflicts] = useState(null) // { lines, total, titles }
  const title = REF_SCHEMAS[row.kind]?.title || row.kind

  const run = async () => {
    setBusy(true)
    setError('')
    try {
      const res = await revertImport(row.id)
      if (res?.ok) onReverted(row, res)
      else {
        // Отказ: перечень записей и причин по-русски; полное число — из поля total (перечень сервера обрезан на 1000).
        const lines = conflictLines(res?.conflicts)
        const total = conflictTotal(res, lines)
        setConflicts({ lines, total, titles: new Map() })
        // Названия записей — из справочника вида (коду одному ничего не скажешь); не прочиталось — остаются коды.
        const codes = lines.filter((l) => !l.truncated).slice(0, CONFLICTS_SHOWN).map((l) => l.rowId)
        loadRecordTitles(row.kind, codes).then((titles) => { if (alive.current) setConflicts((c) => (c ? { ...c, titles } : c)) })
      }
    } catch (e) {
      setError(e.message || String(e))
      if (e.legacy) onLegacy()
    } finally {
      setBusy(false)
    }
  }

  const listed = (conflicts?.lines || []).filter((l) => !l.truncated)
  const shown = listed.slice(0, CONFLICTS_SHOWN)
  const footer = (
    <>
      <span />
      <div className="rx-foot-group">
        <button type="button" className="rx-btn" onClick={onClose} disabled={busy}>{conflicts ? 'Закрыть' : 'Не отменять'}</button>
        {!conflicts && (
          <button type="button" className="rx-btn rx-btn-danger" onClick={run} disabled={busy}>{busy ? 'Отменяем…' : 'Отменить загрузку'}</button>
        )}
      </div>
    </>
  )
  return (
    <RxModal title="Отменить загрузку?" onClose={onClose} busy={busy} footer={footer} opener={opener}>
      <p className="rx-note" style={{ color: 'var(--text-primary)' }}>
        «{row.file_name}» — {title}, {ruDateTime(row.created_at)}{row.created_by_name ? `, ${row.created_by_name}` : ''}: {importSummary(row)}.
      </p>
      <p className="rx-note">
        Добавленные записи будут удалены, изменённые вернутся к прежним значениям. Если после загрузки записи правили или на добавленные уже
        ссылаются, отмена откажет и ничего не изменит — вы увидите перечень.
      </p>
      {(REVERT_WARNINGS[row.kind] || []).length > 0 && (
        <div className="rx-warn" role="note" data-testid="rx-revert-warnings">
          <ul className="rx-perm">{REVERT_WARNINGS[row.kind].map((t) => <li key={t}>{t}</li>)}</ul>
        </div>
      )}
      {error && <p className="rx-error" role="alert">{error}</p>}
      {conflicts && (
        <div className="rx-error" role="alert" data-testid="rx-conflicts">
          <p style={{ margin: 0 }}>Отмена не выполнена, ничего не изменено. Записей с конфликтами: {groupInt(conflicts.total)}.</p>
          <ul className="rx-conflicts">
            {shown.map((c, i) => {
              const title = conflicts.titles.get(c.rowId.toLowerCase())
              return (
                <li key={`${c.rowId}-${i}`}>
                  {title && <b>{title} </b>}
                  <code>{c.rowId}</code> — {c.reason}
                </li>
              )
            })}
            {conflicts.total > shown.length && <li>и ещё {groupInt(conflicts.total - shown.length)} (полный перечень не показан)</li>}
          </ul>
        </div>
      )}
    </RxModal>
  )
}

function RulesBlock({ kind }) {
  const [copied, setCopied] = useState('')
  const prompt = buildGptPrompt(kind)
  const copy = async (what, text) => {
    const ok = await copyText(text)
    setCopied(ok ? `${what} скопирован` : 'Не удалось скопировать — выделите текст и скопируйте вручную')
    setTimeout(() => setCopied(''), 3000)
  }
  return (
    <div className="rx-rules" data-testid={`rx-rules-${kind}`}>
      <h4>Правила файла</h4>
      <pre className="rx-text" tabIndex={0} aria-label="Правила файла">{rulesText(kind)}</pre>
      <h4>Промт для GPT</h4>
      <pre className="rx-text" tabIndex={0} aria-label="Промт для GPT" data-testid={`rx-prompt-${kind}`}>{prompt}</pre>
      <div className="rx-copy-line">
        <button type="button" className="rx-btn" onClick={() => copy('Промт', prompt)}>Копировать</button>
        <span className="rx-muted" role="status">{copied}</span>
      </div>
      <p className="rx-hint">Портал ничего не отправляет в GPT: промт копируете вы.</p>
    </div>
  )
}

function RefCard({ kind, count, legacy, busyWhat, onExport, onTemplate, onUpload }) {
  const schema = REF_SCHEMAS[kind]
  const [open, setOpen] = useState(false)
  const rulesId = `rx-rules-pane-${kind}`
  return (
    <section className="rx-card" data-kind={kind} aria-label={schema.title}>
      <div className="rx-card-head">
        <h3 className="rx-card-title">{schema.title}</h3>
        <span className="rx-card-count">{count == null ? 'записей: —' : `записей для обмена: ${groupInt(count)}`}</span>
      </div>
      <p className="rx-card-about">{schema.about}</p>
      <div className="rx-actions">
        <button type="button" className="rx-btn" onClick={onExport} disabled={!!busyWhat}>{busyWhat === 'export' ? 'Готовим…' : 'Выгрузить'}</button>
        <button type="button" className="rx-btn" onClick={onTemplate} disabled={!!busyWhat}>Шаблон</button>
        <button
          type="button" className="rx-btn rx-btn-primary" onClick={(e) => onUpload(e.currentTarget)} disabled={legacy || !!busyWhat}
          title={legacy ? 'Загрузка доступна только в новом портале' : undefined}
        >
          Загрузить…
        </button>
      </div>
      <button
        type="button" className="rx-btn rx-rules-toggle" aria-expanded={open} aria-controls={rulesId} onClick={() => setOpen((v) => !v)}
      >
        {open ? 'Скрыть правила и промт' : 'Правила и промт'}
      </button>
      {open && <div id={rulesId}><RulesBlock kind={kind} /></div>}
    </section>
  )
}

export default function RefExchangeTab({ notify }) {
  const [legacy, setLegacy] = useState(false)
  const [counts, setCounts] = useState({})
  const [journal, setJournal] = useState({ status: 'loading', rows: [], hasMore: false, error: '' })
  const [busy, setBusy] = useState(null) // { kind, what }
  const [exportError, setExportError] = useState('')
  const [importKind, setImportKind] = useState(null)
  const [revertRow, setRevertRow] = useState(null)
  const [opener, setOpener] = useState(null) // кнопка, которой открыли окно: на неё вернётся фокус
  const attempts = useMemo(() => createAttemptStore({ storage: sessionStore() }), [])
  const [moreBusy, setMoreBusy] = useState(false)
  const [downloading, setDownloading] = useState(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const markLegacy = useCallback(() => setLegacy(true), [])

  // Журнал: первая страница (после записи и отмены — заново).
  // Возвращает строки первой страницы (окно загрузки по ним ищет недавнюю загрузку перед повтором записи); не прочиталось — [].
  const reloadJournal = useCallback(async () => {
    try {
      const page = await loadImports(0)
      if (alive.current) setJournal({ status: 'ready', rows: page.rows, hasMore: page.hasMore, error: '' })
      return page.rows
    } catch (e) {
      if (!alive.current) return []
      if (e.legacy || isMissingRefExchange(e)) {
        setLegacy(true)
        setJournal({ status: 'legacy', rows: [], hasMore: false, error: '' })
      } else {
        setJournal({ status: 'error', rows: [], hasMore: false, error: e.message || String(e) })
      }
      return []
    }
  }, [])
  const reloadCounts = useCallback(() => {
    loadRefCounts().then((c) => { if (alive.current) setCounts(c) })
  }, [])
  useEffect(() => { reloadJournal(); reloadCounts() }, [reloadJournal, reloadCounts])

  const showMore = async () => {
    setMoreBusy(true)
    try {
      const page = await loadImports(journal.rows.length)
      setJournal((j) => ({ ...j, rows: [...j.rows, ...page.rows], hasMore: page.hasMore }))
    } catch (e) {
      notify?.('err', e.message || String(e))
    } finally {
      setMoreBusy(false)
    }
  }

  // Выгрузка и шаблон — книга xlsx из памяти; на прежнем портале работают так же (чтение справочников — как у страниц).
  const exportBook = async (kind, what) => {
    setBusy({ kind, what })
    setExportError('')
    try {
      const XLSX = await import('xlsx')
      let wb
      let name
      if (what === 'export') {
        const { current, refs } = await loadRefContext(kind, { accounts: false })
        wb = buildExportBook(XLSX, kind, current, refs)
        name = exportFileName(kind, moscowToday())
      } else {
        wb = buildTemplateBook(XLSX, kind)
        name = templateFileName(kind)
      }
      saveAs(new Blob([bookToBytes(XLSX, wb)], { type: XLSX_MIME }), name)
    } catch (e) {
      setExportError(e instanceof RefExportError ? e.message : `Книга не собрана: ${e?.message || e}`)
    } finally {
      setBusy(null)
    }
  }

  const downloadBook = async (row) => {
    setDownloading(row.id)
    try {
      const doc = await loadImportDocument(row.s3_document_id)
      if (!doc) notify?.('err', 'Файл книги не найден: возможно, его удалили из хранилища')
      else await downloadS3File(doc.s3_key, doc.file_name || row.file_name)
    } catch (e) {
      notify?.('err', e.message || String(e))
    } finally {
      setDownloading(null)
    }
  }

  const onImported = ({ added, updated, unchanged, fileSaved }) => {
    reloadJournal()
    reloadCounts()
    notify?.('ok', `Загрузка записана: добавлено ${added}, изменено ${updated}, без изменений ${unchanged}${fileSaved ? '' : ' (файл книги не сохранён)'}`)
  }
  const onReverted = (row, res) => {
    setRevertRow(null)
    reloadJournal()
    reloadCounts()
    const gone = res.already_gone ? `, уже удалено ${res.already_gone}` : ''
    notify?.('ok', `Загрузка отменена: удалено ${res.removed ?? 0}, возвращено ${res.restored ?? 0}${gone}`)
  }

  return (
    <div className="rx-tab" data-testid="rx-tab">
      <div>
        <h2 className="rx-title">Обмен справочников</h2>
        <p className="rx-subtitle">
          Выгрузите справочник книгой Excel, поправьте или дополните её и загрузите обратно: портал добавляет и обновляет записи, ничего не
          удаляет. Каждую загрузку можно отменить целиком. «Правила и промт» помогут подготовить книгу из исходных документов.
        </p>
      </div>

      {legacy && (
        <p className="rx-info rx-legacy" role="status" data-testid="rx-legacy">
          Загрузка доступна только в новом портале. Выгрузка и шаблон работают.
        </p>
      )}
      {exportError && <p className="rx-error" role="alert">{exportError}</p>}

      <div className="rx-cards">
        {REF_KINDS.map((kind) => (
          <RefCard
            key={kind} kind={kind} count={counts[kind]} legacy={legacy} busyWhat={busy?.kind === kind ? busy.what : (busy ? 'other' : '')}
            onExport={() => exportBook(kind, 'export')} onTemplate={() => exportBook(kind, 'template')} onUpload={(el) => { setOpener(el); setImportKind(kind) }}
          />
        ))}
      </div>

      <section className="rx-journal" aria-label="Журнал загрузок">
        <h3 className="rx-title">Журнал загрузок</h3>
        {journal.status === 'loading' && <p className="rx-muted" role="status">Читаем журнал…</p>}
        {journal.status === 'legacy' && <p className="rx-note">Журнала загрузок на прежнем портале нет.</p>}
        {journal.status === 'error' && (
          <p className="rx-error" role="alert">
            {journal.error}{' '}
            <button type="button" className="rx-link" onClick={reloadJournal}>Повторить</button>
          </p>
        )}
        {journal.status === 'ready' && journal.rows.length === 0 && <p className="rx-muted">Загрузок ещё не было.</p>}
        {journal.rows.length > 0 && (
          <div className="rx-table-wrap">
            <table className="rx-table rx-journal-table">
              <thead>
                <tr>
                  <th>Когда</th>
                  <th>Кто</th>
                  <th>Справочник</th>
                  <th>Файл</th>
                  <th>Итог</th>
                  <th>Состояние</th>
                  <th><span className="rx-sr">Действия</span></th>
                </tr>
              </thead>
              <tbody>
                {journal.rows.map((r) => (
                  <tr key={r.id} data-import={r.id} data-status={r.status}>
                    <td data-label="Когда">{ruDateTime(r.created_at)}</td>
                    <td data-label="Кто">{r.created_by_name || '—'}</td>
                    <td data-label="Справочник">{REF_SCHEMAS[r.kind]?.title || r.kind}</td>
                    <td data-label="Файл">
                      {r.s3_document_id ? (
                        <button type="button" className="rx-link" onClick={() => downloadBook(r)} disabled={downloading === r.id} title="Скачать загруженную книгу">
                          {r.file_name}
                        </button>
                      ) : (
                        <>{r.file_name} <span className="rx-chip is-warn">файл не сохранён</span></>
                      )}
                    </td>
                    <td data-label="Итог">{importSummary(r)}</td>
                    <td data-label="Состояние">
                      {r.status === 'reverted'
                        ? <span className="rx-chip">Отменена{r.reverted_by_name ? ` · ${r.reverted_by_name}` : ''}{r.reverted_at ? `, ${ruDateTime(r.reverted_at)}` : ''}</span>
                        : <span className="rx-chip is-ok">Записана</span>}
                    </td>
                    <td>
                      {r.status === 'applied' && (
                        <button type="button" className="rx-btn" onClick={(e) => { setOpener(e.currentTarget); setRevertRow(r) }}>Отменить</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {journal.hasMore && (
          <button type="button" className="rx-btn rx-more" onClick={showMore} disabled={moreBusy}>
            {moreBusy ? 'Читаем…' : `Показать ещё (по ${JOURNAL_PAGE})`}
          </button>
        )}
      </section>

      {importKind && (
        <RefExchangeImportDialog
          kind={importKind} attempts={attempts} opener={opener} onClose={() => setImportKind(null)} onImported={onImported} onLegacy={markLegacy}
          onCheckJournal={reloadJournal}
        />
      )}
      {revertRow && <RevertDialog row={revertRow} opener={opener} onClose={() => setRevertRow(null)} onReverted={onReverted} onLegacy={markLegacy} />}
    </div>
  )
}

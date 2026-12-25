import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { deleteDocument, fetchDocuments, moveDocument, uploadFile } from '../../services/s3'
import { takePrefetched } from '../../services/docCheckCard'
import { fetchDocCheckMd, isPdfDoc, mdAuthor, mdNameOf, openDocCheckMd, removeDocCheckMd, saveDocCheckMd } from '../../services/docCheckMd'
import { downloadS3File, downloadServedFile } from '../FileDownload'
import MdFileButton from '../MdFileButton'
import DocCheckMdPreview from './DocCheckMdPreview'
import S3DocumentPreview from '../S3DocumentPreview'
import PaperclipIcon from '../icons/PaperclipIcon'
import { IconCloud, IconDownload, IconTrash } from '../icons/ActionIcons'
import { DOC_CHECK_CHAT_CATEGORY, DOC_CHECK_CONCEPT_CATEGORY, fmtDocDateTime, formatBytes } from '../../utils/docCheckHelpers'

// Файлы заявки на проверку ДП/ДС — в разделе «Документы» вкладки «Общая» (11.11.2026, решение пользователя: вкладки
// «Документы» больше нет, раздел разделён на две части). 1 — «Понятийное соглашение» (doc_category DOC_CHECK_CONCEPT_CATEGORY),
// 2 — «Загружаемые документы»: всё остальное, в том числе файлы, загруженные до разделения (у них категории нет).
//
// Список — строками, а не таблицей общего S3DocumentList: раздел стоит в колонке окна шириной около 28rem. Имя файла открывает
// просмотр (там же — переименовать, если можно менять), рядом — скачать и удалить. Файл можно перетащить на свою часть.
// Права — как у прежней вкладки: менять файлы может право правки раздела (база — s3_documents_doc_check_guard), скачать — любой,
// кто видит заявку; автор своей заявки в «Новых» — тоже менять (canEdit решает окно, note — пояснение ему). Один запрос на все части.
//
// Файлы обсуждения (20270216) — не документы заявки: в двух частях их нет. Отправленные в переписке — третьей частью «Из
// обсуждения», только просмотр и скачивание (отправленный файл не меняется и не удаляется никем); черновики вложений (сообщение
// не ушло) не показываются. Какие отправлены — postedChatIds (из сообщений); число изменилось — список перечитывается.
//
// «Экспортировать в Signal» (облако у файла, во всех трёх частях): файл загружается в Signal и привязывается к договору заявки
// (SignalUploadDialog). Значок — только при контексте загрузки signalUpload (ответ GET /api/signal/requests/:id/upload: договор,
// текущая ссылка): его спрашивает окно заявки один раз (DocCheckDetailModal), любой другой ответ — значка нет. Права проверяет
// сервер: редактор договоров или исполнитель заявки. После привязки окно заявки получает новую ссылку (onSignalUploaded) — следующая
// загрузка идёт от неё. «Открыть в реестре» в итоге — только при праве смотреть «Договоры» (canViewContracts).
//
// «.md» (распознанный текст) — у PDF во всех трёх частях, один к одному (миграция 20270411): серая кнопка — файла нет
// (нажатие выбирает файл), зелёная — есть: «Посмотреть / Скачать / Заменить / Удалить». Менять может тот же, кто меняет
// файлы заявки (у файла из обсуждения — тоже: сам файл неизменен, текст к нему — нет); без права — только посмотреть и
// скачать, серой кнопки нет. Список .md читается вместе с файлами отдельным запросом: не прочитался (сервер без функции,
// сбой) — кнопок «.md» нет, остальное работает как раньше.

// Перенос между частями 1 и 2 (24.12.2026, решение пользователя: «как карточку в таск-трекере»): строку файла перетаскивают в
// соседнюю часть; меняется только doc_category — файл, имя и «.md» те же, в истории заявки — «Файл перенесён». Право — то же,
// что на удаление; файлы из обсуждения не переносятся. На сенсорном экране перетаскивания нет — у строки кнопка «Перенести»
// (с клавиатуры она же показывается при фокусе).

const SignalUploadDialog = lazy(() => import('../signal/SignalUploadDialog'))

const OWNER = 'doc_check_request'
export const DOC_CHECK_FILE_PARTS = [
  { key: 'concept', title: 'Понятийное соглашение', category: DOC_CHECK_CONCEPT_CATEGORY, empty: 'Не загружено' },
  { key: 'files', title: 'Загружаемые документы', category: null, empty: 'Документы не загружены' },
  { key: 'chat', title: 'Из обсуждения', category: DOC_CHECK_CHAT_CATEGORY, readOnly: true },
]
const partOf = (doc) => (doc.doc_category === DOC_CHECK_CONCEPT_CATEGORY ? 'concept'
  : doc.doc_category === DOC_CHECK_CHAT_CATEGORY ? 'chat' : 'files')
const NO_POSTED = new Set()
const NO_BUSY = new Set()

const carriesFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files')
// Своя метка переноса строки: чужое перетаскивание (текст, ссылка) части не принимают.
const MOVE_TYPE = 'application/x-osp-doc-check-file'
const carriesRow = (e) => [...(e.dataTransfer?.types || [])].includes(MOVE_TYPE)
const otherPart = (part) => DOC_CHECK_FILE_PARTS.find(p => !p.readOnly && p.key !== part.key)

export default function DocCheckFiles({
  requestId, canEdit, note = null, onChange, postedChatIds = NO_POSTED, canViewContracts = false, signalUpload = null, onSignalUploaded,
  contractIdLabel = null, // ID документа реестра для человека (у ДС — 131.1); null — сквозной из signalUpload
}) {
  const [docs, setDocs] = useState([])
  const [state, setState] = useState('loading') // loading | ready | error
  const [uploading, setUploading] = useState(null) // ключ части, куда грузим
  const [over, setOver] = useState(null)
  const [dragging, setDragging] = useState(null) // строка, которую тащат в другую часть
  const [moving, setMoving] = useState(NO_BUSY)
  const [preview, setPreview] = useState(null)
  const inputs = useRef({})
  const signalCtx = signalUpload?.contract?.id ? signalUpload : null
  const [exporting, setExporting] = useState(null)
  const exportOpener = useRef(null)
  // Файл привязан к договору — окно заявки знает новую ссылку: следующая загрузка идёт от неё (без лишнего запроса).
  const uploaded = useCallback((res, { path } = {}) => {
    if (res?.status !== 'linked' || !res.url || !signalCtx) return
    onSignalUploaded?.({ ...signalCtx, signalLink: res.url, current: { path: path || null } })
  }, [signalCtx, onSignalUploaded])

  const [md, setMd] = useState(null) // Map ID PDF → .md; null — кнопок «.md» нет
  const [mdBusy, setMdBusy] = useState(NO_BUSY)
  const [mdOpen, setMdOpen] = useState(null) // { doc, opener } — окно просмотра
  // Растёт при каждом изменении .md здесь: ответ списка, запрошенного раньше, уже устарел и не применяется.
  const mdVersion = useRef(0)
  const loadMd = useCallback(async () => {
    const version = ++mdVersion.current
    try {
      const map = await fetchDocCheckMd(requestId)
      if (version === mdVersion.current) setMd(map)
    } catch (err) {
      console.warn('Не удалось загрузить список файлов .md:', err.message)
    }
  }, [requestId])

  const load = useCallback(async () => {
    loadMd()
    try {
      // Нажали на карточку — файлы уже читаются (prefetchCard); иначе — свой запрос.
      const list = await (takePrefetched(requestId, 'files') || fetchDocuments(OWNER, requestId))
      setDocs(list)
      setState('ready')
    } catch (err) {
      console.warn('Не удалось загрузить файлы заявки:', err.message)
      setState(prev => (prev === 'ready' ? prev : 'error'))
    }
  }, [requestId, loadMd])
  useEffect(() => { load() }, [load])
  // Отправили файлы в переписке — перечитать (часть «Из обсуждения»), если их ещё нет среди прочитанных. При открытии окна
  // переписка и файлы читаются разом, и файлы переписки уже в списке — второй запрос не нужен (13.11.2026: окно открывалось
  // с лишним чтением файлов).
  const docsRef = useRef(docs)
  docsRef.current = docs
  useEffect(() => {
    if (state !== 'ready' || !postedChatIds.size) return
    const known = new Set(docsRef.current.map(d => d.id))
    if ([...postedChatIds].some(id => !known.has(id))) load()
  }, [postedChatIds, state, load])

  // Файлы — по одному: не загрузившийся не мешает остальным, причина — одним сообщением в конце.
  const upload = async (part, fileList) => {
    const files = Array.from(fileList || [])
    if (!files.length || uploading) return
    setUploading(part.key)
    const failed = []
    for (const file of files) {
      try {
        const row = await uploadFile({ file, ownerType: 'doc_check_request', ownerId: requestId, category: part.category })
        if (row) setDocs(prev => [row, ...prev.filter(d => d.id !== row.id)])
      } catch (err) {
        failed.push(`${file.name}: ${err.message || err}`)
      }
    }
    setUploading(null)
    if (failed.length < files.length) onChange?.()
    if (failed.length) alert(`Не все файлы загрузились:\n${failed.join('\n')}`)
    load()
  }

  const remove = async (doc) => {
    const withMd = md?.get(doc.id) ? '\nВместе с ним удалится его текст .md.' : ''
    if (!window.confirm(`Удалить файл «${doc.file_name}»?${withMd}`)) return
    try {
      await deleteDocument(doc)
      setDocs(prev => prev.filter(d => d.id !== doc.id))
      onChange?.()
    } catch (err) {
      alert('Не удалось удалить файл: ' + (err.message || err))
    }
  }

  // Строка сразу встаёт в новую часть; отказ сервера — сообщением, список перечитывается.
  const move = async (doc, part) => {
    if (moving.has(doc.id) || partOf(doc) === part.key) return
    setMoving(prev => new Set(prev).add(doc.id))
    // У «Загружаемых документов» своей категории нет — это значение колонки по умолчанию (пустой она не бывает).
    const category = part.category || 'general'
    setDocs(prev => prev.map(d => (d.id === doc.id ? { ...d, doc_category: category } : d)))
    try {
      await moveDocument(doc, category)
      onChange?.()
    } catch (err) {
      setDocs(prev => prev.map(d => (d.id === doc.id ? { ...d, doc_category: doc.doc_category } : d)))
      alert(`Не удалось перенести файл: ${err.message || err}`)
      load()
    } finally {
      setMoving(prev => { const next = new Set(prev); next.delete(doc.id); return next })
    }
  }
  const dragEnd = () => { setDragging(null); setOver(null) }

  const download = async (doc) => {
    try {
      await downloadS3File(doc.s3_key, doc.file_name)
    } catch (err) {
      alert('Не удалось скачать файл: ' + (err.message || err))
    }
  }

  const renamed = (doc) => {
    setDocs(prev => prev.map(d => (d.id === doc.id ? { ...d, file_name: doc.file_name } : d)))
    onChange?.()
  }

  const setMdOf = (id, item) => {
    mdVersion.current += 1
    setMd(prev => {
      const next = new Map(prev)
      if (item) next.set(id, item)
      else next.delete(id)
      return next
    })
  }
  // Изменение .md одного файла: пока идёт — вместо кнопки «…». Отказ — сообщением, список перечитывается (что-то могли
  // изменить другие или бот по API).
  const changeMd = async (doc, failText, work) => {
    setMdBusy(prev => new Set(prev).add(doc.id))
    try {
      setMdOf(doc.id, await work())
    } catch (err) {
      alert(`${failText}: ${err.message || err}`)
      loadMd()
    } finally {
      setMdBusy(prev => { const next = new Set(prev); next.delete(doc.id); return next })
    }
  }
  const uploadMd = (doc, file) => changeMd(doc, 'Файл .md не загружен', () => saveDocCheckMd(doc.id, file))
  const removeMd = (doc) => {
    if (!window.confirm(`Удалить файл «${mdNameOf(doc)}»?`)) return
    changeMd(doc, 'Файл .md не удалён', async () => { await removeDocCheckMd(doc.id); return null })
  }
  const downloadMd = async (doc) => {
    try {
      await downloadServedFile(`md:${md?.get(doc.id)?.id || doc.id}`, mdNameOf(doc), (signal) => openDocCheckMd(doc.id, signal))
    } catch (err) {
      alert('Не удалось скачать файл .md: ' + (err.message || err))
      if (err.status === 404) loadMd()
    }
  }
  const mdNote = (item) => (item ? [mdAuthor(item), fmtDocDateTime(item.uploadedAt)].filter(Boolean).join(' · ') : null)

  // Часть принимает файлы с компьютера и строку из соседней части.
  const accepts = (e, part) => (carriesRow(e) ? !!dragging && partOf(dragging) !== part.key : carriesFiles(e))
  const dropProps = (part) => (canEdit ? {
    onDragOver: (e) => { if (accepts(e, part)) { e.preventDefault(); setOver(part.key) } },
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(null) },
    onDrop: (e) => {
      if (!accepts(e, part)) return
      e.preventDefault()
      setOver(null)
      if (!carriesRow(e)) { upload(part, e.dataTransfer.files); return }
      const doc = dragging
      dragEnd()
      move(doc, part)
    },
  } : {})

  return (
    <div className="dc-files">
      {note && <p className="dc-files-note">{note}</p>}
      {state === 'error' && (
        <p className="dc-files-note">
          Не удалось загрузить список файлов.{' '}
          <button type="button" className="dc-retry" onClick={() => { setState('loading'); load() }}>Повторить</button>
        </p>
      )}
      {DOC_CHECK_FILE_PARTS.map((part, i) => {
        const list = docs.filter(d => partOf(d) === part.key && (part.key !== 'chat' || postedChatIds.has(d.id)))
        if (part.readOnly && !list.length) return null
        const editable = canEdit && !part.readOnly
        return (
          <section
            key={part.key}
            className={`dc-files-part${over === part.key ? ' is-over' : ''}`}
            data-part={part.key}
            aria-label={part.title}
            {...(editable ? dropProps(part) : {})}
          >
            <div className="dc-files-head">
              <span className="dc-files-num" aria-hidden="true">{i + 1}</span>
              <span className="dc-files-title">{part.title}</span>
              {list.length > 0 && <span className="dc-files-count">{list.length}</span>}
              {editable && (
                <>
                  <button
                    type="button"
                    className="dc-files-add"
                    disabled={!!uploading || state === 'loading'}
                    onClick={() => inputs.current[part.key]?.click()}
                  >{uploading === part.key ? 'Загрузка…' : '+ Загрузить'}</button>
                  <input
                    ref={(el) => { inputs.current[part.key] = el }}
                    type="file"
                    hidden
                    multiple
                    aria-label={`Загрузить: ${part.title}`}
                    onChange={(e) => { upload(part, e.target.files); e.target.value = '' }}
                  />
                </>
              )}
            </div>
            {state === 'loading' ? (
              <p className="dc-files-empty">Загрузка…</p>
            ) : state === 'error' ? null : list.length === 0 ? (
              <p className="dc-files-empty">{part.empty}{editable ? ' · можно перетащить файл сюда' : ''}</p>
            ) : (
              <ul className="dc-files-list">
                {list.map(doc => {
                  const item = md?.get(doc.id) || null
                  const hasMd = !!md && isPdfDoc(doc) && (!!item || canEdit)
                  const movable = editable && !moving.has(doc.id)
                  const target = editable ? otherPart(part) : null
                  return (
                    <li
                      key={doc.id}
                      className={`dc-file${hasMd ? ' has-md' : ''}${movable ? ' is-movable' : ''}${dragging?.id === doc.id ? ' is-dragging' : ''}`}
                      draggable={movable || undefined}
                      onDragStart={movable ? (e) => {
                        e.dataTransfer.effectAllowed = 'move'
                        e.dataTransfer.setData(MOVE_TYPE, doc.id)
                        setDragging(doc)
                      } : undefined}
                      onDragEnd={movable ? dragEnd : undefined}
                    >
                      <span className="dc-file-icon" aria-hidden="true"><PaperclipIcon size={14} /></span>
                      <div className="dc-file-main">
                        <button type="button" className="dc-file-name" title={`Открыть: ${doc.file_name}`} onClick={() => setPreview(doc)}>
                          {doc.file_name}
                        </button>
                        <span className="dc-file-meta">
                          {[doc.uploaded_by_name, fmtDocDateTime(doc.created_at), formatBytes(doc.size_bytes)].filter(Boolean).join(' · ')}
                        </span>
                      </div>
                      <div className="dc-file-actions">
                        {target && (
                          <button
                            type="button"
                            className="dc-icon-btn dc-file-btn dc-file-move"
                            aria-label={`Перенести в «${target.title}»: ${doc.file_name}`}
                            title={`Перенести в «${target.title}»`}
                            disabled={moving.has(doc.id)}
                            onClick={() => move(doc, target)}
                          >{part.key === 'concept' ? '↓' : '↑'}</button>
                        )}
                        {hasMd && (
                          <MdFileButton
                            title={doc.file_name}
                            file={item ? { name: mdNameOf(doc) } : null}
                            canEdit={canEdit}
                            busy={mdBusy.has(doc.id)}
                            onPick={(file) => uploadMd(doc, file)}
                            onView={(opener) => setMdOpen({ doc, opener })}
                            onDownload={() => downloadMd(doc)}
                            onRemove={() => removeMd(doc)}
                            presentContent=".md"
                            absentContent=".md"
                            presentClass="dc-icon-btn dc-file-btn dc-file-md is-on"
                            absentClass="dc-icon-btn dc-file-btn dc-file-md"
                            busyClass="dc-icon-btn dc-file-btn dc-file-md"
                            presentHint={item ? `${mdNameOf(doc)} — ${mdNote(item)}` : undefined}
                            menuNote={mdNote(item)}
                            menuClass="dc-md-menu"
                          />
                        )}
                        {signalCtx && (
                          <button
                            type="button"
                            className="dc-icon-btn dc-file-btn dc-file-signal"
                            aria-label={`Экспортировать в Signal: ${doc.file_name}`}
                            title="Экспортировать в Signal"
                            onClick={(e) => { exportOpener.current = e.currentTarget; setExporting(doc) }}
                          ><IconCloud size={15} /></button>
                        )}
                        <button
                          type="button"
                          className="dc-icon-btn dc-file-btn"
                          aria-label={`Скачать ${doc.file_name}`}
                          title="Скачать"
                          onClick={() => download(doc)}
                        ><IconDownload size={15} /></button>
                        {editable && (
                          <button
                            type="button"
                            className="dc-icon-btn dc-file-btn dc-file-del"
                            aria-label={`Удалить ${doc.file_name}`}
                            title="Удалить"
                            onClick={() => remove(doc)}
                          ><IconTrash size={15} /></button>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        )
      })}
      {exporting && signalCtx && (
        <Suspense fallback={null}>
          <SignalUploadDialog
            requestId={requestId}
            doc={exporting}
            context={signalCtx}
            idLabel={contractIdLabel}
            canViewContracts={canViewContracts}
            returnFocus={() => exportOpener.current}
            onUploaded={uploaded}
            onClose={() => setExporting(null)}
          />
        </Suspense>
      )}
      {mdOpen && (
        <DocCheckMdPreview
          sourceId={mdOpen.doc.id}
          name={mdNameOf(mdOpen.doc)}
          note={mdNote(md?.get(mdOpen.doc.id))}
          opener={mdOpen.opener}
          onClose={() => setMdOpen(null)}
          onDownload={() => downloadMd(mdOpen.doc)}
          onMissing={loadMd}
        />
      )}
      {preview && (
        <S3DocumentPreview
          doc={preview}
          onClose={() => setPreview(null)}
          onRenamed={canEdit && partOf(preview) !== 'chat' ? renamed : undefined}
        />
      )}
    </div>
  )
}

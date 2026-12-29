import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { deleteDocument, fetchDocuments, moveDocument, uploadFile } from '../../services/s3'
import { takePrefetched } from '../../services/docCheckCard'
import { downloadS3File } from '../FileDownload'
import { RequestDocs } from '../requestDocs'
import DocCheckMdPreview from './DocCheckMdPreview'
import S3DocumentPreview from '../S3DocumentPreview'
import { IconCloud } from '../icons/ActionIcons'
import { DOC_CHECK_CHAT_CATEGORY, DOC_CHECK_CHAT_MOVED_CATEGORY, DOC_CHECK_CONCEPT_CATEGORY } from '../../utils/docCheckHelpers'

// Файлы заявки на проверку ДП/ДС — в разделе «Документы» вкладки «Общая»: «Понятийное соглашение» (doc_category
// DOC_CHECK_CONCEPT_CATEGORY), «Загружаемые документы» (всё остальное, в том числе файлы без категории) и «Из обсуждения». Вид, перенос
// и «.md» — общий блок RequestDocs, тот же, что в окне «Заявок на ДС»; здесь — запросы и правила раздела.
// Права: менять файлы может право правки раздела (база — s3_documents_doc_check_guard), скачать — любой, кто видит заявку; автор своей
// заявки в «Новых» — тоже менять (canEdit решает окно, note — пояснение ему). Один запрос на все части.
//
// «Из обсуждения» — файлы, отправленные в переписке (postedChatIds — из сообщений; число изменилось — список перечитывается); черновики
// вложений не показываются. Отправленный файл можно перенести в любой раздел — в сообщении он остаётся, поэтому удалить его нельзя ни в
// каком разделе. Файл раздела, перенесённый в «Из обсуждения», в переписку не попадает и остаётся обычным файлом: у него своя категория
// (DOC_CHECK_CHAT_MOVED_CATEGORY). Правила держит база (миграция 20270428).
//
// «Экспортировать в Signal» (облако у файла, во всех трёх частях): файл загружается в Signal и привязывается к договору заявки
// (SignalUploadDialog). Значок — только при контексте загрузки signalUpload (ответ GET /api/signal/requests/:id/upload: договор,
// текущая ссылка): его спрашивает окно заявки один раз (DocCheckDetailModal), любой другой ответ — значка нет. Права проверяет
// сервер: редактор договоров или исполнитель заявки. После привязки окно заявки получает новую ссылку (onSignalUploaded) — следующая
// загрузка идёт от неё. «Открыть в реестре» в итоге — только при праве смотреть «Договоры» (canViewContracts).
//
const SignalUploadDialog = lazy(() => import('../signal/SignalUploadDialog'))

const OWNER = 'doc_check_request'
export const DOC_CHECK_FILE_PARTS = [
  { key: 'concept', title: 'Понятийное соглашение', category: DOC_CHECK_CONCEPT_CATEGORY },
  { key: 'files', title: 'Загружаемые документы', category: null }, // новый файл — без категории, при переносе — 'general'
  { key: 'chat', title: 'Из обсуждения', category: DOC_CHECK_CHAT_MOVED_CATEGORY },
]
const partOf = (doc) => (doc.doc_category === DOC_CHECK_CONCEPT_CATEGORY ? 'concept'
  : doc.doc_category === DOC_CHECK_CHAT_CATEGORY || doc.doc_category === DOC_CHECK_CHAT_MOVED_CATEGORY ? 'chat' : 'files')
const NO_POSTED = new Set()
const NO_BUSY = new Set()

export default function DocCheckFiles({
  requestId, canEdit, note = null, onChange, postedChatIds = NO_POSTED, canViewContracts = false, signalUpload = null, onSignalUploaded,
  talkReady = false, // сообщения прочитаны (и обсуждение с файлами есть): можно переносить в «Из обсуждения»
  onCount, // сколько файлов показано — для заголовка раздела
  contractIdLabel = null, // ID документа реестра для человека (у ДС — 131.1); null — сквозной из signalUpload
}) {
  const [docs, setDocs] = useState([])
  const [state, setState] = useState('loading') // loading | ready | error
  const [uploading, setUploading] = useState(null) // ключ части, куда грузим
  const [moving, setMoving] = useState(NO_BUSY)
  const [preview, setPreview] = useState(null)
  const input = useRef(null)
  const pickFor = useRef(null) // раздел, для которого открыт выбор файлов
  const signalCtx = signalUpload?.contract?.id ? signalUpload : null
  const [exporting, setExporting] = useState(null)
  const exportOpener = useRef(null)
  // Файл привязан к договору — окно заявки знает новую ссылку: следующая загрузка идёт от неё (без лишнего запроса).
  const uploaded = useCallback((res, { path } = {}) => {
    if (res?.status !== 'linked' || !res.url || !signalCtx) return
    onSignalUploaded?.({ ...signalCtx, signalLink: res.url, current: { path: path || null } })
  }, [signalCtx, onSignalUploaded])

  const [mdOpen, setMdOpen] = useState(null) // просмотр .md: { doc, opener, name, note, onDownload, onMissing }
  const [reads, setReads] = useState(0) // список файлов перечитали — «.md» тоже

  const load = useCallback(async () => {
    setReads(n => n + 1)
    try {
      // Нажали на карточку — файлы уже читаются (prefetchCard); иначе — свой запрос.
      const list = await (takePrefetched(requestId, 'files') || fetchDocuments(OWNER, requestId))
      setDocs(list)
      setState('ready')
    } catch (err) {
      console.warn('Не удалось загрузить файлы заявки:', err.message)
      setState(prev => (prev === 'ready' ? prev : 'error'))
    }
  }, [requestId])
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
  const upload = async (key, fileList) => {
    const files = Array.from(fileList || [])
    const part = DOC_CHECK_FILE_PARTS.find(p => p.key === key)
    if (!files.length || uploading || !part) return
    setUploading(key)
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

  const remove = async (doc, hasMd) => {
    const withMd = hasMd ? '\nВместе с ним удалится его текст .md.' : ''
    if (!window.confirm(`Удалить файл «${doc.file_name}»?${withMd}`)) return
    try {
      await deleteDocument(doc)
      setDocs(prev => prev.filter(d => d.id !== doc.id))
      onChange?.()
    } catch (err) {
      alert('Не удалось удалить файл: ' + (err.message || err))
    }
  }

  // Строка сразу встаёт в новый раздел; отказ сервера — сообщением, список перечитывается.
  const move = async (doc, key) => {
    const part = DOC_CHECK_FILE_PARTS.find(p => p.key === key)
    if (!part || moving.has(doc.id) || partOf(doc) === key) return
    setMoving(prev => new Set(prev).add(doc.id))
    const category = key === 'chat' && postedChatIds.has(doc.id) ? DOC_CHECK_CHAT_CATEGORY : part.category || 'general'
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

  const download = async (doc) => {
    try {
      await downloadS3File(doc.s3_key, doc.file_name)
    } catch (err) {
      alert('Не удалось скачать файл: ' + (err.message || err))
    }
  }

  const renamed = (doc) => {
    setDocs(prev => prev.map(d => (d.id === doc.id ? { ...d, file_name: doc.file_name, notes: doc.notes ?? d.notes } : d)))
    onChange?.()
  }

  const sections = useMemo(() => DOC_CHECK_FILE_PARTS.map(({ key, title }) => {
    const chat = key === 'chat'
    return {
      key, title, chat, canAdd: canEdit && !chat, canTake: canEdit && (!chat || talkReady),
      docs: docs.filter(d => partOf(d) === key && (d.doc_category !== DOC_CHECK_CHAT_CATEGORY || postedChatIds.has(d.id))),
    }
  }).filter(s => s.key !== 'chat' || s.docs.length || s.canTake), [docs, canEdit, talkReady, postedChatIds])
  const count = state === 'ready' ? sections.reduce((n, s) => n + s.docs.length, 0) : null
  useEffect(() => { onCount?.(count) }, [count, onCount])

  return (
    <div className="dc-files">
      {note && <p className="dc-files-note">{note}</p>}
      {state === 'loading' && <p className="dc-files-note">Загрузка…</p>}
      {state === 'error' && (
        <p className="dc-files-note">
          Не удалось загрузить список файлов.{' '}
          <button type="button" className="dc-retry" onClick={() => { setState('loading'); load() }}>Повторить</button>
        </p>
      )}
      {state === 'ready' && (
        <RequestDocs
          requestId={requestId}
          sections={sections}
          canEdit={canEdit}
          postedIds={postedChatIds}
          moving={moving}
          uploading={uploading}
          filesKey={reads}
          onAdd={(key) => { pickFor.current = key; input.current?.click() }}
          onDropFiles={upload}
          onMove={move}
          onViewMd={setMdOpen}
          onPreview={setPreview}
          onDownload={download}
          onDelete={remove}
          onChanged={renamed}
          renderExtra={signalCtx ? (doc) => (
            <button
              type="button"
              className="dcr-doc-chip-action dc-file-signal"
              aria-label={`Экспортировать в Signal: ${doc.file_name}`}
              title="Экспортировать в Signal"
              onClick={(e) => { exportOpener.current = e.currentTarget; setExporting(doc) }}
            ><IconCloud size={13} /></button>
          ) : null}
        />
      )}
      {canEdit && (
        <input ref={input} type="file" hidden multiple aria-label="Добавить файлы" onChange={(e) => { upload(pickFor.current, e.target.files); e.target.value = '' }} />
      )}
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
          name={mdOpen.name}
          note={mdOpen.note}
          opener={mdOpen.opener}
          onClose={() => setMdOpen(null)}
          onDownload={mdOpen.onDownload}
          onMissing={mdOpen.onMissing}
        />
      )}
      {preview && (
        <S3DocumentPreview
          doc={preview}
          onClose={() => setPreview(null)}
          onRenamed={canEdit && preview.doc_category !== DOC_CHECK_CHAT_CATEGORY ? renamed : undefined}
        />
      )}
    </div>
  )
}

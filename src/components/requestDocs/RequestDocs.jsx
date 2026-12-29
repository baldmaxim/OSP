import { useEffect, useState } from 'react'
import RequestFileMd from '../doccheck/RequestFileMd'
import { useRequestFilesMd } from '../doccheck/useRequestFilesMd'
import { mdNameOf } from '../../services/docCheckMd'
import { fmtDocDateTime, formatBytes } from '../../utils/docCheckHelpers'
import { IconComment } from '../icons/ActionIcons'
import DocMoveMenu from './DocMoveMenu'
import RequestDocChip from './RequestDocChip'

// Своя метка переноса строки: чужое перетаскивание (текст, ссылка) разделы не принимают.
const MOVE_TYPE = 'application/x-osp-request-file'
const carries = (e, type) => [...(e.dataTransfer?.types || [])].includes(type)
const NONE = new Set()
const SENT_HINT = 'Отправлен в обсуждении: удалить нельзя, переписка хранится как есть'

// «Документы» окна заявки — один блок для досок «Заявки на проверку ДП/ДС» (DocCheckFiles) и «Заявки на ДС» (DcRequestsPage).
// Раздел сам решает, что куда можно:
//   sections — [{ key, title, docs, canAdd, canTake, chat }]: canAdd — «+ Файл» и файл с компьютера; canTake — принимает строку из
//   другого раздела; chat — «Из обсуждения»: отправленные файлы в нём не переименовывают.
//   postedIds — файлы, отправленные в обсуждении: в каком бы разделе ни стояли, удалить их нельзя — на них ссылается сообщение.
//   renderExtra(doc) — своя кнопка раздела портала (у ДП/ДС — «Экспортировать в Signal»); uploading — ключ раздела, куда идёт загрузка.
// Строку перетаскивают (захват «⠿» — ещё и для Firefox: он не тянет строку за кнопку, а имя файла — кнопка), на сенсорном экране и с
// клавиатуры раздел выбирают в меню «Перенести в…». Просмотр .md — у хозяина (onViewMd): под ним окно заявки может быть выключено.
export default function RequestDocs({
  requestId, sections, canEdit, postedIds = NONE, moving = NONE, uploading = null, filesKey = 0,
  onAdd, onDropFiles, onMove, onViewMd, onPreview, onDownload, onDelete, onChanged, renderExtra = null,
}) {
  const md = useRequestFilesMd(requestId)
  const { load } = md
  useEffect(() => { load() }, [load, filesKey])
  const [dragging, setDragging] = useState(null) // { doc, from }
  const [over, setOver] = useState(null)
  const dragEnd = () => { setDragging(null); setOver(null) }

  const accepts = (e, section) => (carries(e, MOVE_TYPE)
    ? section.canTake && !!dragging && dragging.from !== section.key
    : section.canAdd && carries(e, 'Files'))
  const dropProps = (section) => (section.canAdd || section.canTake ? {
    onDragOver: (e) => { if (accepts(e, section)) { e.preventDefault(); setOver(section.key) } },
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(null) },
    onDrop: (e) => {
      if (!accepts(e, section)) return
      e.preventDefault()
      const doc = carries(e, MOVE_TYPE) ? dragging.doc : null
      const files = [...(e.dataTransfer.files || [])]
      dragEnd()
      if (doc) onMove(doc, section.key)
      else if (files.length) onDropFiles(section.key, files)
    },
  } : {})
  const viewMd = (doc, opener) => onViewMd({
    doc, opener, name: mdNameOf(doc), note: md.note(doc), onDownload: () => md.download(doc), onMissing: load,
  })

  const renderFile = (doc, section) => {
    const busy = moving.has(doc.id)
    const targets = canEdit && !busy ? sections.filter(s => s !== section && s.canTake) : []
    const posted = postedIds.has(doc.id)
    return (
      <RequestDocChip
        key={doc.id}
        doc={doc}
        details={[doc.uploaded_by_name, fmtDocDateTime(doc.created_at), formatBytes(doc.size_bytes)].filter(Boolean).join(' · ')}
        canEdit={canEdit && !(section.chat && posted)}
        onPreview={onPreview}
        onDownload={onDownload}
        onDelete={posted ? null : () => onDelete(doc, !!md.of(doc))}
        onChanged={onChanged}
        lead={targets.length > 0 && <span className="rq-doc-grip" title="Перетащите в другой раздел" aria-hidden="true">⠿</span>}
        tail={canEdit && posted && (
          <span className="rq-doc-sent" role="img" title={SENT_HINT} aria-label={SENT_HINT}><IconComment size={13} /></span>
        )}
        rootProps={targets.length ? {
          draggable: true,
          'data-movable': '',
          'data-dragging': dragging?.doc.id === doc.id ? '' : undefined,
          onDragStart: (e) => {
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData(MOVE_TYPE, doc.id)
            setDragging({ doc, from: section.key })
          },
          onDragEnd: dragEnd,
        } : undefined}
        extra={(
          <>
            <RequestFileMd md={md} doc={doc} canEdit={canEdit} onView={viewMd} />
            {targets.length > 0 && (
              <DocMoveMenu name={doc.file_name} targets={targets.map(s => ({ key: s.key, label: s.title }))} onMove={key => onMove(doc, key)} />
            )}
            {renderExtra?.(doc)}
          </>
        )}
      />
    )
  }

  return (
    <div className="rq-docs">
      {sections.map(section => (
        <section
          key={section.key} className={`rq-part${over === section.key ? ' is-over' : ''}`} data-section={section.key} aria-label={section.title}
          {...dropProps(section)}
        >
          <div className="rq-part-head">
            <span>{section.title} {section.docs.length > 0 && <small>{section.docs.length}</small>}</span>
            {section.canAdd && (
              <button type="button" className="dcr-doc-add" disabled={!!uploading} onClick={() => onAdd(section.key)} aria-label={`Добавить файл: ${section.title}`}>
                {uploading === section.key ? 'Загрузка…' : '+ Файл'}
              </button>
            )}
          </div>
          {section.docs.length > 0
            ? <div className="dcr-doc-chips">{section.docs.map(doc => renderFile(doc, section))}</div>
            : <p className="rq-part-empty">Файлов нет{section.canAdd || section.canTake ? ' · можно перетащить сюда' : ''}</p>}
        </section>
      ))}
    </div>
  )
}

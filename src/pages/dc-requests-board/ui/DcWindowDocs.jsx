import { useEffect, useState } from 'react'
import RequestFileMd from '../../../components/doccheck/RequestFileMd'
import { useRequestFilesMd } from '../../../components/doccheck/useRequestFilesMd'
import { mdNameOf } from '../../../services/docCheckMd'
import DcDocMove from './DcDocMove'

// Своя метка переноса строки: чужое перетаскивание (текст, ссылка) разделы не принимают.
const MOVE_TYPE = 'application/x-osp-dc-request-file'
const titleOf = (section) => (section.key === 'general' ? 'Рабочие документы' : section.label)
const carries = (e, type) => [...(e.dataTransfer?.types || [])].includes(type)

// «Документы» окна заявки на ДС: разделы с файлами, у файла — «.md» (распознанный текст, как в окне ДП/ДС) и перенос в другой раздел:
// строку перетаскивают (захват «⠿» — ещё и для Firefox: он не тянет строку за кнопку, а имя файла — кнопка), на сенсорном экране и с
// клавиатуры раздел выбирают в меню «Перенести в…» (DcDocMove). Право — правка раздела; раздел, куда
// сейчас нельзя добавлять (canAdd), файл не принимает. Файл с компьютера, брошенный на раздел, — то же, что «+ Файл».
// Строку файла рисует страница: renderChip(doc, { lead, extra, rootProps, hasMd }). Просмотр .md — тоже её окно (onViewMd): окно заявки под ним выключено.
export default function DcWindowDocs({ requestId, docs, sections, canEdit, canAdd, onAdd, onDropFile, onMove, onViewMd, renderChip }) {
  const md = useRequestFilesMd(requestId)
  const { load } = md
  useEffect(() => { load() }, [load])
  const [dragging, setDragging] = useState(null)
  const [over, setOver] = useState(null)
  const dragEnd = () => { setDragging(null); setOver(null) }

  const sectionOf = (doc) => sections.find(s => s.has(doc))
  const accepts = (e, section) => (carries(e, MOVE_TYPE) ? !!dragging && sectionOf(dragging) !== section : carries(e, 'Files'))
  const dropProps = (section) => (canAdd(section.key) ? {
    onDragOver: (e) => { if (accepts(e, section)) { e.preventDefault(); setOver(section.key) } },
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(null) },
    onDrop: (e) => {
      if (!accepts(e, section)) return
      e.preventDefault()
      const doc = carries(e, MOVE_TYPE) ? dragging : null
      const files = [...(e.dataTransfer.files || [])]
      dragEnd()
      if (doc) onMove(doc, section.key)
      else if (files.length > 1) alert('Добавляйте файлы по одному: у каждого своё описание')
      else if (files.length) onDropFile(section.key, files[0])
    },
  } : {})
  const viewMd = (doc, opener) => onViewMd({
    doc, opener, name: mdNameOf(doc), note: md.note(doc), onDownload: () => md.download(doc), onMissing: load,
  })

  return sections.map(section => {
    const files = docs.filter(section.has)
    const open = canAdd(section.key)
    if (!files.length && !open) return null
    const targets = canEdit ? sections.filter(s => s !== section && canAdd(s.key)) : []
    return (
      <div key={section.key} className={`dcb-docs${over === section.key ? ' is-over' : ''}`} data-section={section.key} {...dropProps(section)}>
        <div className="dcb-docs-head">
          <span>{titleOf(section)} {files.length > 0 && <small>{files.length}</small>}</span>
          {open && <button type="button" className="dcr-doc-add" onClick={() => onAdd(section.key)} aria-label={`Добавить файл: ${section.label}`}>+ Файл</button>}
        </div>
        {files.length > 0 ? (
          <div className="dcr-doc-chips">
            {files.map(doc => renderChip(doc, {
              hasMd: !!md.of(doc),
              lead: targets.length > 0 && <span className="dcb-doc-grip" title="Перетащите в другой раздел" aria-hidden="true">⠿</span>,
              rootProps: targets.length ? {
                draggable: true,
                'data-movable': '',
                'data-dragging': dragging?.id === doc.id ? '' : undefined,
                onDragStart: (e) => {
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData(MOVE_TYPE, doc.id)
                  setDragging(doc)
                },
                onDragEnd: dragEnd,
              } : undefined,
              extra: (
                <>
                  <RequestFileMd md={md} doc={doc} canEdit={canEdit} onView={viewMd} />
                  {targets.length > 0 && (
                    <DcDocMove name={doc.file_name} targets={targets.map(s => ({ key: s.key, label: titleOf(s) }))} onMove={key => onMove(doc, key)} />
                  )}
                </>
              ),
            }))}
          </div>
        ) : docs.length > 0 && <p className="dcb-docs-empty">Файлов нет · можно перетащить сюда</p>}
      </div>
    )
  })
}

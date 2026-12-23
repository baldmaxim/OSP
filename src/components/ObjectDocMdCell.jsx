import { useState } from 'react'
import { attachDocMd, removeDocMd } from '../services/objectDocMd'
import { downloadS3File } from './FileDownload'
import MdFileButton from './MdFileButton'
import { IconCheck } from './icons/ActionIcons'
import './ObjectDocMdCell.css'

// Ячейка столбца «.md» в строке документа объекта: крестик и «.md» — файла нет, зелёная галочка — есть (один файл на
// документ). С правом правки нажатие на крестик загружает файл, на галочку — меню «Скачать / Заменить / Удалить». Без
// права галочка скачивает файл, крестик — просто отметка. Меню и состояния — MdFileButton.
// onChanged(id документа, строка s3_documents | null) — обновить документ у родителя без перечитывания всей карточки.

const IconCross = () => (
  <svg className="doc-md-cross" viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
    <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
  </svg>
)

export default function ObjectDocMdCell({ doc, canEdit, onChanged }) {
  const [busy, setBusy] = useState(false)
  const md = doc.md || null
  const title = doc.name || doc.document_number || 'документ'

  const upload = async (file) => {
    setBusy(true)
    try {
      onChanged(doc.id, await attachDocMd(doc, file))
    } catch (err) {
      alert('Файл .md не загружен: ' + (err.message || err))
    } finally {
      setBusy(false)
    }
  }

  const download = async () => {
    try {
      await downloadS3File(md.s3_key, md.file_name)
    } catch (err) {
      alert('Ошибка скачивания: ' + (err.message || err))
    }
  }

  const remove = async () => {
    if (!window.confirm(`Удалить файл «${md.file_name}»?`)) return
    setBusy(true)
    try {
      await removeDocMd(doc)
      onChanged(doc.id, null)
    } catch (err) {
      alert('Файл .md не удалён: ' + (err.message || err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="doc-md" data-md-doc={doc.id}>
      <MdFileButton
        title={title}
        file={md ? { name: md.file_name } : null}
        canEdit={canEdit}
        busy={busy}
        onPick={upload}
        onDownload={download}
        onRemove={remove}
        presentContent={<IconCheck size={14} />}
        absentContent={<><IconCross />.md</>}
        presentClass="doc-md-btn doc-md-yes"
        absentClass="doc-md-btn doc-md-no"
        absentStaticClass="doc-md-no"
        busyClass="doc-md-busy"
      />
    </div>
  )
}

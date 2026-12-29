import MdFileButton from '../MdFileButton'
import { canHaveMd, mdNameOf } from '../../services/docCheckMd'

// Нужна ли у файла кнопка «.md»: .md уже есть либо его можно приложить (файл не текстовый, есть право менять файлы заявки).
export const hasMdButton = (md, doc, canEdit) => !!md.map && (!!md.of(doc) || (canEdit && canHaveMd(doc)))

// Кнопка «.md» у файла заявки. md — useRequestFilesMd; onView(doc, кнопка) — «Посмотреть».
export default function RequestFileMd({ md, doc, canEdit, onView }) {
  if (!hasMdButton(md, doc, canEdit)) return null
  const item = md.of(doc)
  const note = md.note(doc)
  return (
    <MdFileButton
      title={doc.file_name}
      file={item ? { name: mdNameOf(doc) } : null}
      canEdit={canEdit}
      busy={md.busy.has(doc.id)}
      onPick={(file) => md.upload(doc, file)}
      onView={(opener) => onView(doc, opener)}
      onDownload={() => md.download(doc)}
      onRemove={() => md.remove(doc)}
      presentContent=".md"
      absentContent=".md"
      presentClass="dc-icon-btn dc-file-btn dc-file-md is-on"
      absentClass="dc-icon-btn dc-file-btn dc-file-md"
      busyClass="dc-icon-btn dc-file-btn dc-file-md"
      presentHint={item ? `${mdNameOf(doc)} — ${note}` : undefined}
      menuNote={note}
      menuClass="dc-md-menu"
    />
  )
}

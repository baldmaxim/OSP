import { useEffect, useRef, useState } from 'react'
import { Dialog } from '../../shared/ui/dialog'
import { readDocCheckMdText } from '../../services/docCheckMd'

// «Посмотреть» у «.md» файла заявки: текст как есть, без разметки — HTML и ссылки внутри файла остаются текстом.
// onMissing — .md на сервере уже нет (удалил другой): хозяин перечитывает список.
export default function DocCheckMdPreview({ sourceId, name, note, opener, onClose, onDownload, onMissing }) {
  const [text, setText] = useState(null)
  const [error, setError] = useState(null)
  const missing = useRef(onMissing)
  missing.current = onMissing

  useEffect(() => {
    const controller = new AbortController()
    readDocCheckMdText(sourceId, controller.signal).then(
      (value) => { if (!controller.signal.aborted) setText(value) },
      (err) => {
        if (controller.signal.aborted) return
        setError(err.message || 'Сервер недоступен')
        if (err.status === 404) missing.current?.()
      },
    )
    return () => controller.abort()
  }, [sourceId])

  return (
    <Dialog
      title={name}
      size="wide"
      className="dc-md-dialog"
      opener={opener}
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>Закрыть</button>
          <button type="button" className="btn-primary" disabled={!!error} onClick={onDownload}>Скачать</button>
        </>
      )}
    >
      {note && <p className="dc-md-note">{note}</p>}
      {error ? <p className="dc-md-state" role="alert">Не удалось открыть файл: {error}</p>
        : text === null ? <p className="dc-md-state" role="status">Загрузка…</p>
          : <pre className="dc-md-text" tabIndex={0} aria-label="Текст файла .md">{text}</pre>}
    </Dialog>
  )
}

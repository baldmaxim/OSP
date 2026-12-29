import { useCallback, useRef, useState } from 'react'
import { fetchDocCheckMd, mdAuthor, mdNameOf, openDocCheckMd, removeDocCheckMd, saveDocCheckMd } from '../../services/docCheckMd'
import { downloadServedFile } from '../FileDownload'
import { fmtDocDateTime } from '../../utils/docCheckHelpers'

const NO_BUSY = new Set()
const mdNote = (item) => (item ? [mdAuthor(item), fmtDocDateTime(item.uploadedAt)].filter(Boolean).join(' · ') : null)

// «.md» файлов одной заявки — общее для окон ДП/ДС (DocCheckFiles) и заявки на ДС (DcWindowDocs): список, загрузка, замена, удаление,
// скачивание. map — ID файла → .md; null — список не прочитан (сервер без функции, сбой): кнопок «.md» нет, остальное работает.
export function useRequestFilesMd(requestId) {
  const [map, setMap] = useState(null)
  const [busy, setBusy] = useState(NO_BUSY)
  // Растёт при каждом изменении .md здесь: ответ списка, запрошенного раньше, уже устарел и не применяется.
  const version = useRef(0)
  const load = useCallback(async () => {
    const mine = ++version.current
    try {
      const next = await fetchDocCheckMd(requestId)
      if (mine === version.current) setMap(next)
    } catch (err) {
      console.warn('Не удалось загрузить список файлов .md:', err.message)
    }
  }, [requestId])

  const setOf = (id, item) => {
    version.current += 1
    setMap(prev => {
      const next = new Map(prev)
      if (item) next.set(id, item)
      else next.delete(id)
      return next
    })
  }
  // Изменение .md одного файла: пока идёт — вместо кнопки «…». Отказ — сообщением, список перечитывается (что-то могли
  // изменить другие или бот по API).
  const change = async (doc, failText, work) => {
    setBusy(prev => new Set(prev).add(doc.id))
    try {
      setOf(doc.id, await work())
    } catch (err) {
      alert(`${failText}: ${err.message || err}`)
      load()
    } finally {
      setBusy(prev => { const next = new Set(prev); next.delete(doc.id); return next })
    }
  }

  return {
    map,
    busy,
    load,
    of: (doc) => map?.get(doc.id) || null,
    note: (doc) => mdNote(map?.get(doc.id)),
    upload: (doc, file) => change(doc, 'Файл .md не загружен', () => saveDocCheckMd(doc.id, file)),
    remove: (doc) => {
      if (!window.confirm(`Удалить файл «${mdNameOf(doc)}»?`)) return
      change(doc, 'Файл .md не удалён', async () => { await removeDocCheckMd(doc.id); return null })
    },
    download: async (doc) => {
      try {
        await downloadServedFile(`md:${map?.get(doc.id)?.id || doc.id}`, mdNameOf(doc), (signal) => openDocCheckMd(doc.id, signal))
      } catch (err) {
        alert('Не удалось скачать файл .md: ' + (err.message || err))
        if (err.status === 404) load()
      }
    },
  }
}

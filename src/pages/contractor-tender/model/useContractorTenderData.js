import { useCallback, useEffect, useMemo, useState } from 'react'
import { loadTenderFiles, loadServerPositions, VOR_CATEGORIES } from '../../../services/contractorBids'
import { fetchTenderResult } from '../../../services/contractorTenderResult'
import { downloadS3File, downloadVorFile } from '../../../components/FileDownload'
import { releaseDownloadTransform, releaseTransformFor } from '../../../utils/estimatReleaseView'
import { groupTenderFiles, fileCounts, hasAccess, isTenderOpen, readOpenBlocks, writeOpenBlocks } from './contractorTenderModel'

// Файлы «Тендерного пакета». Читаются, когда у организации есть доступ (участник или заявка, не отклонённая): правило строк
// s3_documents без доступа ничего не отдаёт, и запрос не нужен. Список — тот же запрос, что у расценки (loadTenderFiles с организацией:
// сервис отдаёт обоим один ответ). Учётке с регистрации s3_documents не открыты вовсе: её файлы ВОР — по ведомостям службы
// (bid_positions) и отдельному маршруту скачивания (downloadVorFile), документов и РД у неё нет.
// → { groups: { vor, rd, docs } | null, counts | null, error, download(файл), downloadError }; groups null — ещё читаются.
export function useTenderFiles({ tender, contractorId, selfRegistered }) {
  const tenderId = tender.id
  const wanted = hasAccess(tender.access)
  const [state, setState] = useState({ groups: null, error: '' })
  const [downloadError, setDownloadError] = useState('')

  useEffect(() => {
    if (!wanted) { setState({ groups: { vor: [], rd: [], docs: [] }, error: '' }); return undefined }
    let cancelled = false
    setState({ groups: null, error: '' })
    const read = selfRegistered
      ? loadServerPositions(tenderId).then((rows) => ({ vor: rows.map(({ id, file_name: title }) => ({ id, file_name: `${title}.xlsx`, viaServer: true })), rd: [], docs: [] }))
      : loadTenderFiles(tenderId, contractorId).then((docs) => groupTenderFiles(docs, VOR_CATEGORIES))
    read
      .then((groups) => { if (!cancelled) setState({ groups, error: '' }) })
      .catch((e) => {
        console.error('Файлы тендера:', e)
        if (!cancelled) setState({ groups: { vor: [], rd: [], docs: [] }, error: e.message || 'Не удалось загрузить файлы тендера.' })
      })
    return () => { cancelled = true }
  }, [tenderId, contractorId, wanted, selfRegistered])

  // Скачивание — только downloadS3File (по ключу файла) или downloadVorFile (учётке с регистрации — по id, ключа у неё нет).
  const download = useCallback(async (file) => {
    setDownloadError('')
    try {
      // Выпуск живого ВОР EstiMat — в оформлении EstiMat (estimatReleaseView.js): у файла s3_documents — по категории, у файла учётки
      // с регистрации (в её списке только книги ВОР) — всегда.
      if (file.viaServer) await downloadVorFile(file.id, file.file_name, releaseDownloadTransform)
      else await downloadS3File(file.s3_key, file.file_name, releaseTransformFor(file))
    } catch (e) {
      setDownloadError(`«${file.file_name}» не скачался: ${e.message || e}`)
    }
  }, [])

  const counts = useMemo(() => (state.groups ? fileCounts(state.groups) : null), [state.groups])
  return { groups: state.groups, counts, error: state.error, download, downloadError }
}

// Раскрытые блоки «Тендерного пакета»: всё свёрнуто, кроме раскрытых прежде (память тендера в браузере) и блока из прежней ссылки
// ?sub=vor|rd|docs (linked — прочитан при монтировании экрана: переключение вкладок параметр из адреса убирает).
export function usePackageBlocks(tenderId, linked) {
  const [open, setOpen] = useState(() => {
    const stored = readOpenBlocks(window.localStorage, tenderId)
    if (!linked || stored.includes(linked)) return stored
    const next = [...stored, linked]
    writeOpenBlocks(window.localStorage, tenderId, next)
    return next
  })
  const toggle = useCallback((key, isOpen) => {
    setOpen((prev) => {
      if (prev.includes(key) === isOpen) return prev
      const next = isOpen ? [...prev, key] : prev.filter((k) => k !== key)
      writeOpenBlocks(window.localStorage, tenderId, next)
      return next
    })
  }, [tenderId])
  return { open, toggle }
}

// Итог завершённого тендера (bid_tender_result). Идущему тендеру и учётке с регистрации он не нужен (ей функция пуста и вне списка
// шлюза). undefined — читается, null — итога нет (старая база без функции, нет права на итог, сбой чтения), иначе результат.
// accountId — учётка, от имени которой смотрит администратор (просмотр от имени подрядчика); previewing — идёт такой просмотр. Просмотр без
// учётки (у организации их нет): администратору без p_account функция отказывает (42501), поэтому её не зовут — итога нет, «Тендер завершён».
export function useTenderResult({ tender, selfRegistered, accountId = null, previewing = false }) {
  const tenderId = tender.id
  const wanted = !isTenderOpen(tender) && !selfRegistered && !(previewing && !accountId)
  const [result, setResult] = useState(undefined)

  useEffect(() => {
    if (!wanted) { setResult(null); return undefined }
    let cancelled = false
    setResult(undefined)
    fetchTenderResult(tenderId, { accountId })
      .then((r) => { if (!cancelled) setResult(r) })
      .catch((e) => {
        console.error('Итог тендера:', e)
        if (!cancelled) setResult(null)
      })
    return () => { cancelled = true }
  }, [tenderId, wanted, accountId])

  return wanted ? result : null
}

import { useCallback, useEffect, useMemo, useState } from 'react'
import { loadTenderFiles, loadServerPositions, VOR_CATEGORIES } from '../../../services/contractorBids'
import { fetchContractTemplateInfo } from '../../../services/s3'
import { fetchContractWorksTemplate } from '../../../services/sectionTemplates'
import { isWorksTender } from '../../../utils/tenderScreenModel'
import { fetchTenderResult } from '../../../services/contractorTenderResult'
import { downloadContractTemplate, downloadS3File, downloadVorFile } from '../../../components/FileDownload'
import { releaseDownloadTransform, releaseTransformFor } from '../../../utils/estimatReleaseView'
import { groupTenderFiles, fileCounts, hasAccess, isTenderOpen, readClosedBlocks, writeClosedBlocks, contractTemplateRow, previewSeesTemplate } from './contractorTenderModel'

// Файлы «Тендерного пакета». Читаются, когда у организации есть доступ (участник или заявка, не отклонённая): правило строк
// s3_documents без доступа ничего не отдаёт, и запрос не нужен. Список — тот же запрос, что у расценки (loadTenderFiles с организацией:
// сервис отдаёт обоим один ответ). Учётке с регистрации s3_documents не открыты вовсе: её файлы ВОР — по ведомостям службы
// (bid_positions) и отдельному маршруту скачивания (downloadVorFile), документов и РД у неё нет.
// Последней строкой «Документов» — общий «Шаблон договора подряда», если его отдаёт маршрут bid-contract-template (тендер на работы, файл
// прикреплён, доступ есть). В просмотре от имени подрядчика (previewing) маршрут не зовётся (он только для самого подрядчика): файл читается
// путём сотрудника — тем же, что в окне пакета, — и только там, где его отдал бы маршрут.
// → { groups: { vor, rd, docs } | null, counts | null, error, download(файл), downloadError, templateLoading, templateFailed };
// groups null — ещё читаются.
export function useTenderFiles({ tender, contractorId, selfRegistered, previewing = false }) {
  const tenderId = tender.id
  const wanted = hasAccess(tender.access)
  const [state, setState] = useState({ groups: null, error: '' })
  const [downloadError, setDownloadError] = useState('')
  // { row } — строка шаблона или null; loading — читается; failed — не прочитался (это не «нет шаблона»).
  const [template, setTemplate] = useState({ row: null, loading: true, failed: false })
  const previewWanted = previewing && isWorksTender(tender) && previewSeesTemplate(tender, { selfRegistered })

  useEffect(() => {
    if (!wanted || (previewing && !previewWanted)) { setTemplate({ row: null, loading: false, failed: false }); return undefined }
    let cancelled = false
    setTemplate({ row: null, loading: true, failed: false })
    const read = previewing
      // Ключ файла есть только у сотрудника: скачивается и попадает в архив как обычный файл.
      ? fetchContractWorksTemplate().then((file) => file && contractTemplateRow(file, { contractTemplate: false, s3_key: file.s3_key }))
      : fetchContractTemplateInfo(tenderId).then((info) => info && contractTemplateRow(info))
    read
      .then((row) => { if (!cancelled) setTemplate({ row: row || null, loading: false, failed: false }) })
      .catch((e) => {
        console.warn('Шаблон договора подряда:', e?.message || e)
        if (!cancelled) setTemplate({ row: null, loading: false, failed: true })
      })
    return () => { cancelled = true }
  }, [tenderId, contractorId, wanted, previewing, previewWanted])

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
      if (file.contractTemplate) await downloadContractTemplate(tenderId, file.file_name)
      else if (file.viaServer) await downloadVorFile(file.id, file.file_name, releaseDownloadTransform)
      else await downloadS3File(file.s3_key, file.file_name, releaseTransformFor(file))
    } catch (e) {
      setDownloadError(`«${file.file_name}» не скачался: ${e.message || e}`)
    }
  }, [tenderId])

  const groups = useMemo(() => (state.groups && template.row ? { ...state.groups, docs: [...state.groups.docs, template.row] } : state.groups), [state.groups, template.row])
  const counts = useMemo(() => (groups ? fileCounts(groups) : null), [groups])
  return { groups, counts, error: state.error, download, downloadError, templateLoading: template.loading, templateFailed: template.failed }
}

// Блоки «Тендерного пакета»: всё раскрыто, кроме свёрнутых прежде (память тендера в браузере). Блок из прежней ссылки ?sub=vor|rd|docs
// раскрывается, даже если был свёрнут (linked — прочитан при монтировании экрана: переключение вкладок параметр из адреса убирает).
export function usePackageBlocks(tenderId, linked) {
  const [closed, setClosed] = useState(() => {
    const stored = readClosedBlocks(window.localStorage, tenderId)
    if (!linked || !stored.includes(linked)) return stored
    const next = stored.filter((k) => k !== linked)
    writeClosedBlocks(window.localStorage, tenderId, next)
    return next
  })
  const toggle = useCallback((key, isOpen) => {
    setClosed((prev) => {
      if (prev.includes(key) !== isOpen) return prev
      const next = isOpen ? prev.filter((k) => k !== key) : [...prev, key]
      writeClosedBlocks(window.localStorage, tenderId, next)
      return next
    })
  }, [tenderId])
  return { closed, toggle }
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

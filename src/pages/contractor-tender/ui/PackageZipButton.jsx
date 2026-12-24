// «Скачать все документы» над блоками «Тендерного пакета»: всё, что видит организация (ВОР, РД, документы и общий шаблон договора), одним
// ZIP по папкам. Права — как у скачивания одного файла: ссылка по ключу, по id файла ВОР (учётке с регистрации) и маршрутом шаблона.
// Ход и итог — строкой слева от кнопки (вид — утверждённое превью П2).
import { useState } from 'react'
import { saveAs } from 'file-saver'
import { ActionButton } from '../../../shared/ui/action-button'
import { IconDownload } from '../../../components/icons/ActionIcons'
import { fetchContractTemplateFile, fetchContractTemplateInfo, fetchFileBytes, fetchVorFile } from '../../../services/s3'
import { releaseArchiveTransform } from '../../../utils/estimatReleaseView'
import { pluralRu } from '../../../utils/tenderScreenModel'
import { contractTemplateRow, CONTRACT_TEMPLATE_FALLBACK_NAME } from '../model/contractorTenderModel'

// Сборка ZIP (pizzip) — только по нажатию: экран тендера открывается без неё.
const loadArchive = () => import('../model/packageArchive')

// Архив собирается в памяти браузера — о большом объёме предупреждаем заранее.
const LARGE_ARCHIVE_BYTES = 500 * 1024 * 1024

// Шаблон на экране не прочитался — спрашиваем ещё раз: есть — берём в архив, нет — архив полон и без него, снова сбой — пометка в
// «Не скачано.txt».
async function withTemplate(groups, tenderId) {
  let row
  try {
    const info = await fetchContractTemplateInfo(tenderId)
    row = info && contractTemplateRow(info)
  } catch (e) {
    row = contractTemplateRow({ file_name: CONTRACT_TEMPLATE_FALLBACK_NAME }, { unavailable: e?.message || String(e) })
  }
  return row ? { ...groups, docs: [...groups.docs, row] } : groups
}

export default function PackageZipButton({ tenderId, tender, groups, templateFailed = false }) {
  // null — свободна; { done, total } — идёт сборка (total = 0 — ещё готовим список).
  const [progress, setProgress] = useState(null)
  // { tone: 'ok' | 'warn', title, hint } — итог последнего скачивания.
  const [result, setResult] = useState(null)
  const busy = progress != null

  const handleClick = async () => {
    if (busy) return
    setResult(null)
    setProgress({ done: 0, total: 0 })
    try {
      const archive = await loadArchive()
      const source = templateFailed ? await withTemplate(groups, tenderId) : groups
      const { entries, totalBytes } = archive.planPackageArchive(source, {
        fetchVor: fetchVorFile,
        fetchTemplate: () => fetchContractTemplateFile(tenderId),
      })
      if (totalBytes > LARGE_ARCHIVE_BYTES && !window.confirm(
        `Файлов: ${entries.length}, общий размер ${(totalBytes / 1024 / 1024).toFixed(0)} МБ. `
        + 'Архив собирается в памяти браузера — это займёт время. Скачать?',
      )) return

      setProgress({ done: 0, total: entries.length })
      const { bytes, added, failed } = await archive.buildTenderArchive(
        entries,
        (entry) => fetchFileBytes(entry.s3Key),
        // Выпуск живого ВОР EstiMat — в оформлении EstiMat и под понятным именем (estimatReleaseView.js).
        { onProgress: setProgress, failedHint: archive.PACKAGE_FAILED_HINT, transform: releaseArchiveTransform },
      )
      if (!added) {
        setResult({ tone: 'warn', title: 'Не удалось скачать ни одного файла', hint: failed[0]?.error || 'нет ответа хранилища' })
        return
      }
      saveAs(new Blob([bytes], { type: 'application/zip' }), `${archive.packageArchiveName(tender)}.zip`)
      setResult(failed.length
        ? { tone: 'warn', title: `Архив неполный: не скачано ${failed.length} из ${entries.length}`, hint: `Список — в файле «${archive.FAILED_LIST_NAME}» внутри архива.` }
        : { tone: 'ok', title: `Архив скачан: ${added} ${pluralRu(added, 'файл', 'файла', 'файлов')}` })
    } catch (e) {
      setResult({ tone: 'warn', title: 'Не удалось собрать архив', hint: e?.message || String(e) })
    } finally {
      setProgress(null)
    }
  }

  let label = 'Скачать все документы'
  if (busy) label = progress.total ? `Собираем архив: ${progress.done} из ${progress.total}…` : 'Собираем архив…'

  return (
    <div className="ctp-zip-bar">
      <p className={`ctp-zip-status${result ? ` is-${result.tone}` : ''}`} role="status">
        {result && (
          <>
            {result.tone === 'ok' && <span className="ctp-zip-mark" aria-hidden="true">✓</span>}
            <b>{result.title}</b>
            {result.hint && <span>{result.hint}</span>}
          </>
        )}
      </p>
      {/* Не disabled: фокус остаётся на кнопке, ход читается в подписи. */}
      <ActionButton className="ctp-zip" trailingIcon={<IconDownload size={14} />} onClick={handleClick} aria-disabled={busy || undefined} aria-busy={busy || undefined}>
        {label}
      </ActionButton>
    </div>
  )
}

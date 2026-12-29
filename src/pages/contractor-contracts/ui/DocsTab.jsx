// «Документы» — вид «Тендерного пакета»: блоки «Договор», «ДС № N» (файлы из «Документов договора» в портале) и «Акты КС»
// (файлы предъявленных актов просмотра), «Скачать все документы» справа сверху. ПДЦ вкладке не нужна.
import { useState } from 'react'
import { saveAs } from 'file-saver'
import { downloadS3File } from '../../../components/FileDownload'
import { IconDownload } from '../../../components/icons/ActionIcons'
import { ActionButton } from '../../../shared/ui/action-button'
import { LoadingState } from '../../../shared/ui/loading-state'
import { fetchFileBytes } from '../../../services/s3'
import { amendmentLabel } from '../../../utils/dcRequestContracts'
import { pluralRu } from '../../../utils/tenderScreenModel'
import { scanMarks } from '../model/contracts'
import { useFiles } from '../model/data'
import { Block, EmptyBlock, Files, LoadError, agreementsOf, asFileRow } from './parts'

const filesCount = (n) => `${n} ${pluralRu(n, 'файл', 'файла', 'файлов')}`

// Файл портала скачивается обычным порядком, файл акта — тот же File, что приложили.
const download = (file) => (file.file ? saveAs(file.file, file.file_name) : downloadS3File(file.s3Key, file.file_name))

// Архив по папкам блоков; не скачавшиеся файлы названы в «Не скачано.txt».
async function zip(contract, blocks, onProgress) {
  const archive = await import('../../../utils/tenderFilesArchive.js')
  const entries = blocks.flatMap((block) => {
    const folder = archive.safeName(block.title)
    const used = new Set()
    return block.files.map((f) => ({
      path: `${folder}/${archive.uniqueName(archive.safeFileName(f.file_name), used, { isFile: true })}`,
      s3Key: f.s3Key || null, createdAt: f.createdAt, section: block.title, fileName: f.file_name,
      ...(f.file ? { fetch: async () => new Uint8Array(await f.file.arrayBuffer()) } : {}),
    }))
  })
  const { bytes, added, failed } = await archive.buildTenderArchive(entries, (entry) => fetchFileBytes(entry.s3Key), {
    onProgress, failedHint: 'В архив не попали файлы — скачайте их по одному во вкладке «Документы» договора:',
  })
  if (!added) return { tone: 'warn', title: 'Не удалось скачать ни одного файла', hint: failed[0]?.error || 'нет ответа хранилища' }
  saveAs(new Blob([bytes], { type: 'application/zip' }), archive.safeFileName(`Документы — договор ${contract.number ? `№ ${contract.number}` : 'без номера'}.zip`))
  return failed.length
    ? { tone: 'warn', title: `Архив неполный: не скачано ${failed.length} из ${entries.length}`, hint: `Список — в файле «${archive.FAILED_LIST_NAME}» внутри архива.` }
    : { tone: 'ok', title: `Архив скачан: ${filesCount(added)}` }
}

function ZipBar({ contract, blocks }) {
  const [progress, setProgress] = useState(null) // null — свободна
  const [result, setResult] = useState(null)
  const busy = progress != null

  const start = async () => {
    if (busy) return
    setResult(null)
    setProgress({ done: 0, total: 0 })
    try {
      setResult(await zip(contract, blocks, setProgress))
    } catch (e) {
      setResult({ tone: 'warn', title: 'Не удалось собрать архив', hint: e?.message || String(e) })
    } finally {
      setProgress(null)
    }
  }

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
      <ActionButton className="ctp-zip" trailingIcon={<IconDownload size={14} />} onClick={start}
        aria-disabled={busy || undefined} aria-busy={busy || undefined}>
        {busy ? (progress.total ? `Собираем архив: ${progress.done} из ${progress.total}…` : 'Собираем архив…') : 'Скачать все документы'}
      </ActionButton>
    </div>
  )
}

export default function DocsTab({ contract, drafts }) {
  const { status, files, error, retry } = useFiles(contract)
  const row = (f) => ({ id: f.id, file_name: f.fileName, s3Key: f.s3Key, createdAt: f.createdAt })
  const documents = [contract.docs[0], ...agreementsOf(contract)].map((doc, i) => ({
    id: i ? `docs-ds-${doc.id}` : 'docs-contract',
    title: i ? amendmentLabel({ contract_number: doc.number }) : 'Договор',
    empty: 'файлов нет',
    files: files.filter((f) => f.ownerId === doc.id).map(row),
  }))
  const acts = {
    id: 'docs-acts',
    title: 'Акты КС',
    empty: 'в предъявленных актах файлов нет',
    files: drafts.acts.filter((a) => a.state === 'presented').reverse().flatMap((a) => {
      const marks = scanMarks(a)
      return a.files.map((f, i) => ({ ...asFileRow(f, undefined, marks[i]), id: `act-${a.number}-${f.id}`, file_name: `Акт № ${a.number} — ${f.name}` }))
    }),
  }
  const blocks = status === 'ready' ? [...documents, acts] : [acts]
  const total = blocks.reduce((sum, b) => sum + b.files.length, 0)

  return (
    <>
      {/* Без списка файлов портала архив был бы неполным — кнопки нет, пока он не прочитан. */}
      {status === 'ready' && total > 0 && <ZipBar contract={contract} blocks={blocks.filter((b) => b.files.length)} />}
      {status === 'loading' && <LoadingState label="Загружаем список файлов…" />}
      {status === 'error' && <LoadError text={`Не удалось загрузить список файлов: ${error?.message || 'нет ответа сервера'}`} onRetry={retry} />}
      <div className="ctp-blocks">
        {blocks.map((block) => (block.files.length
          ? <Block key={block.id} id={block.id} title={block.title} count={filesCount(block.files.length)}><Files label={block.title} files={block.files} onDownload={download} /></Block>
          : <EmptyBlock key={block.id} name={block.id} title={block.title} text={block.empty} />))}
      </div>
    </>
  )
}

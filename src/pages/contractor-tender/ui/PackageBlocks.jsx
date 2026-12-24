import { pluralRu } from '../../../utils/tenderScreenModel'
import { PACKAGE_BLOCK_TITLES } from '../model/contractorTenderModel'
import ContractorFiles from './ContractorFiles'
import { IconChevron } from './icons'

const FILE_WORDS = ['файл', 'файла', 'файлов']

// Блоки «Тендерного пакета» (вид — утверждённое превью П2): «ВОР · 2 файла», «Рабочая документация · N файлов», «Документы · N файлов».
// Все свёрнуты (решения 24.12.2026, В3.1 — и единственный блок учётки с регистрации), раскрытие — <details>/<summary> (с клавиатуры).
// Пустой блок — только заголовок «ещё не опубликовано», раскрывать нечего. blocks: [{ key, files, loading }]; loading — список ещё
// читается (файлов пока нет).
export default function PackageBlocks({ blocks, open, onToggle, onDownload }) {
  return (
    <div className="ctp-blocks">
      {blocks.map(({ key, files, loading }) => {
        const title = PACKAGE_BLOCK_TITLES[key]
        if (!files.length) {
          return (
            <div key={key} className="ctp-block is-empty" data-block={key}>
              <div className="ctp-block-head">
                <span className="ctp-chev" aria-hidden="true" />
                <span className="ctp-block-title">{title}</span> <span className="ctp-block-count">· {loading ? 'загрузка…' : 'ещё не опубликовано'}</span>
              </div>
            </div>
          )
        }
        return (
          <details key={key} className="ctp-block" data-block={key} open={open.includes(key)} onToggle={(e) => onToggle(key, e.currentTarget.open)}>
            <summary>
              <span className="ctp-chev"><IconChevron /></span>
              <span className="ctp-block-title">{title}</span> <span className="ctp-block-count">· {files.length} {pluralRu(files.length, ...FILE_WORDS)}</span>
            </summary>
            <div className="ctp-block-body">
              <ContractorFiles files={files} onDownload={onDownload} label={title} />
            </div>
          </details>
        )
      })}
    </div>
  )
}

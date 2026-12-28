import { pluralRu } from '../../../utils/tenderScreenModel'
import { PACKAGE_BLOCK_TITLES } from '../model/contractorTenderModel'
import ContractorFiles from './ContractorFiles'
import { IconChevron } from './icons'

const FILE_WORDS = ['файл', 'файла', 'файлов']

// Блоки «Тендерного пакета» (вид — утверждённое превью П2): «ВОР · 2 файла», «Рабочая документация · N файлов», «Документы · N файлов».
// Все раскрыты (решение владельца 28.12.2026), свёрнутые запоминаются (closed); сворачивание — <details>/<summary> (с клавиатуры).
// Пустой блок — только заголовок «ещё не опубликовано», раскрывать нечего. blocks: [{ key, files, loading, failed }]; loading — список ещё
// читается (файлов пока нет), failed — не прочитался («не удалось загрузить»: это не «не опубликовано»).
export default function PackageBlocks({ blocks, closed, onToggle, onDownload }) {
  return (
    <div className="ctp-blocks">
      {blocks.map(({ key, files, loading, failed }) => {
        const title = PACKAGE_BLOCK_TITLES[key]
        if (!files.length) {
          return (
            <div key={key} className="ctp-block is-empty" data-block={key}>
              <div className="ctp-block-head">
                <span className="ctp-chev" aria-hidden="true" />
                <span className="ctp-block-title">{title}</span> <span className="ctp-block-count">· {loading ? 'загрузка…' : failed ? 'не удалось загрузить' : 'ещё не опубликовано'}</span>
              </div>
            </div>
          )
        }
        return (
          <details key={key} className="ctp-block" data-block={key} open={!closed.includes(key)} onToggle={(e) => onToggle(key, e.currentTarget.open)}>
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

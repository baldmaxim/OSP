import { Block, EmptyBlock, Files } from '../../../components/contractor/cabinet-files'
import { pluralRu } from '../../../utils/tenderScreenModel'
import { PACKAGE_BLOCK_TITLES } from '../model/contractorTenderModel'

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
          return <EmptyBlock key={key} name={key} title={title} text={loading ? 'загрузка…' : failed ? 'не удалось загрузить' : 'ещё не опубликовано'} />
        }
        return (
          <Block key={key} name={key} title={title} count={`${files.length} ${pluralRu(files.length, ...FILE_WORDS)}`}
            open={!closed.includes(key)} onToggle={(open) => onToggle(key, open)}>
            <Files files={files} onDownload={onDownload} label={title} />
          </Block>
        )
      })}
    </div>
  )
}

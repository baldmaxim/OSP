import { IconAction } from '../../../shared/ui/icon-action'
import { IconDownload, IconTrash } from '../../icons/ActionIcons'
import { fileExt } from './fileExt.js'

// Список файлов подрядчику: имя и «Скачать» — без предпросмотра, веса, автора и даты (решение В6, 2026-12-18). Скачивание —
// только через onDownload(файл) (downloadS3File / downloadVorFile, экран решает какой). files: [{ id, file_name, onRemove?, note? }];
// onRemove — «Убрать» у файла, приложенного к черновику: такому списку нужна колонка действий шире. note — пометка под именем
// (узел экрана со своими стилями).
export default function Files({ files, onDownload, label }) {
  const removable = files.some((f) => f.onRemove)
  return (
    <table className="ctp-files" aria-label={label}>
      <colgroup><col /><col className={removable ? 'ctp-c-act2' : 'ctp-c-act'} /></colgroup>
      <tbody>
        {files.map((f) => {
          const ext = fileExt(f.file_name)
          const download = (
            <button type="button" className="ctp-dl" aria-label={`Скачать «${f.file_name}»`} onClick={() => onDownload(f)}>
              <IconDownload size={14} />Скачать
            </button>
          )
          return (
            <tr key={f.id}>
              <td>
                <span className="ctp-fname">
                  <span className={`ctp-ext${ext === 'pdf' ? ' is-pdf' : /^xls/.test(ext) ? ' is-xls' : ''}`} aria-hidden="true">{ext ? ext.toUpperCase() : 'ФАЙЛ'}</span>
                  <span className="ctp-fname-text" title={f.file_name}>{f.file_name}</span>
                </span>
                {f.note}
              </td>
              <td>
                {f.onRemove
                  ? (
                    <span className="ctp-file-acts">
                      {download}
                      <IconAction label={`Убрать «${f.file_name}»`} title="Убрать" tone="danger" icon={<IconTrash size={15} />} onClick={f.onRemove} />
                    </span>
                  )
                  : download}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

import { IconDownload } from '../../../components/icons/ActionIcons'
import { fileExt } from '../model/contractorTenderModel'

// Список файлов тендера подрядчику: имя и «Скачать» — без предпросмотра, веса, автора и даты (решение В6, 2026-12-18). Скачивание —
// только через onDownload(файл) (downloadS3File / downloadVorFile, страница решает какой). files: [{ id, file_name }].
export default function ContractorFiles({ files, onDownload, label }) {
  return (
    <table className="ctp-files" aria-label={label}>
      <colgroup><col /><col className="ctp-c-act" /></colgroup>
      <tbody>
        {files.map((f) => {
          const ext = fileExt(f.file_name)
          return (
            <tr key={f.id}>
              <td>
                <span className="ctp-fname">
                  <span className={`ctp-ext${ext === 'pdf' ? ' is-pdf' : /^xls/.test(ext) ? ' is-xls' : ''}`} aria-hidden="true">{ext ? ext.toUpperCase() : 'ФАЙЛ'}</span>
                  <span className="ctp-fname-text" title={f.file_name}>{f.file_name}</span>
                </span>
              </td>
              <td>
                <button type="button" className="ctp-dl" aria-label={`Скачать «${f.file_name}»`} onClick={() => onDownload(f)}>
                  <IconDownload size={14} />Скачать
                </button>
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

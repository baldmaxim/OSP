import { ROOT_KEY } from './signalExplorerData'
import { ExtBadge, FolderIcon, fileTypeText } from './SignalExplorerParts'
import { uploadNameKey } from '../../utils/signalUpload'

// Содержимое выбранной папки справа в проводнике окна «Экспорт в Signal»: подпапки (нажатие открывает), затем файлы из снимка Signal
// (значок расширения и подпись типа; открыть или выбрать файл нельзя — у строки файла нет ни действия, ни идентификатора). Файл с тем же
// именем, что в поле «Имя в Signal», подсвечен. Новая папка — строка ввода в начале списка; у новой папки содержимого нет.
//   <SignalExplorerList data folder chain fileName draft onOpen locked />
// draft — { adding, value, error, onChange, onConfirm, onCancel } (состояние держит окно: Escape и фокус).
export default function SignalExplorerList({ data, folder, chain, fileName, draft, onOpen, locked }) {
  const key = folder ? folder.nodeId : ROOT_KEY
  const kids = chain.length ? null : data.children(key)
  const files = folder && !chain.length ? data.files(folder.nodeId) : null
  const same = uploadNameKey(fileName)
  const rows = []

  if (draft.adding) {
    rows.push(
      <tr key="new" className="sgx-new-row">
        <td colSpan={2}>
          <div className="sgx-new-form">
            <FolderIcon />
            <input
              ref={draft.inputRef}
              type="text"
              className="srd-input"
              value={draft.value}
              maxLength={255}
              placeholder="Имя новой папки"
              aria-label="Имя новой папки"
              aria-invalid={draft.error ? true : undefined}
              spellCheck={false}
              onChange={(e) => draft.onChange(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); draft.onConfirm() } }}
            />
            <button type="button" className="srd-btn" disabled={!draft.value.trim() || !!draft.error} onClick={draft.onConfirm}>Добавить</button>
            <button type="button" className="srd-btn is-quiet" onClick={draft.onCancel}>Отмена</button>
            {draft.error && <span className="srd-up-err sgx-new-err">{draft.error}</span>}
          </div>
        </td>
      </tr>,
    )
  }

  if (chain.length) {
    if (!draft.adding) {
      rows.push(<tr key="chain"><td colSpan={2} className="sgx-empty">Новая папка «{chain[chain.length - 1]}» пуста. Она будет создана при загрузке.</td></tr>)
    }
  } else {
    for (const node of kids?.items || []) {
      rows.push(
        <tr key={node.nodeId} className="sgx-row-folder" onClick={() => { if (!locked) onOpen(node) }}>
          <td>
            <button type="button" className="sgx-open" disabled={locked} title={node.path}>
              <span className="sgx-name"><FolderIcon /><span>{node.name}</span></span>
            </button>
          </td>
          <td>Папка</td>
        </tr>,
      )
    }
    if (kids?.next && !kids.loading && !kids.error) {
      rows.push(<tr key="more"><td colSpan={2} className="sgx-note"><button type="button" className="srd-btn" onClick={() => data.moreChildren(key)}>Показать ещё папки</button></td></tr>)
    }
    if (!kids || kids.loading) rows.push(<tr key="loading"><td colSpan={2} className="sgx-note" role="status">Загрузка…</td></tr>)
    if (kids?.error) {
      rows.push(
        <tr key="error"><td colSpan={2} className="sgx-note">
          <span role="alert">{kids.error}</span>{' '}
          <button type="button" className="srd-btn" onClick={() => data.retryChildren(key)}>Повторить</button>
        </td></tr>,
      )
    }
    if (files?.status === 'ready') {
      files.items.forEach((f, i) => {
        const hit = uploadNameKey(f.name) === same
        rows.push(
          <tr key={`f${i}-${f.name}`} className={`sgx-row-file${hit ? ' is-same' : ''}`} aria-disabled="true" title="Файл в Signal: открыть или выбрать нельзя">
            <td>
              <span className="sgx-name"><ExtBadge ext={f.ext} /><span>{f.name}</span>{hit && <span className="sgx-same">то же имя</span>}</span>
            </td>
            <td>{fileTypeText(f.ext)}</td>
          </tr>,
        )
      })
      if (files.more) rows.push(<tr key="files-more"><td colSpan={2} className="sgx-note">Показаны первые 500 файлов папки — остальные не видны, совпадение имени проверит сервер при загрузке.</td></tr>)
    }
    if (folder && (!files || files.status === 'loading')) rows.push(<tr key="files-loading"><td colSpan={2} className="sgx-note" role="status">Загрузка списка файлов…</td></tr>)
    if (files?.status === 'unavailable') rows.push(<tr key="files-off"><td colSpan={2} className="sgx-note">Список файлов недоступен</td></tr>)
    const settled = kids && !kids.loading && !kids.error && (!folder || (files && files.status !== 'loading'))
    if (settled && !kids.items.length && !(files?.items?.length) && files?.status !== 'unavailable' && !draft.adding) {
      rows.push(<tr key="empty"><td colSpan={2} className="sgx-empty">{folder ? 'Папка пуста' : 'В объекте нет папок Signal'}</td></tr>)
    }
  }

  return (
    <table>
      <colgroup><col /><col className="sgx-c-type" /></colgroup>
      <thead><tr><th scope="col">Имя</th><th scope="col">Тип</th></tr></thead>
      <tbody>{rows}</tbody>
    </table>
  )
}

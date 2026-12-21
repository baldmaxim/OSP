import { useEffect, useRef, useState } from 'react'
import { UPLOAD_MAX_CHAIN } from '../../utils/signalUpload'
import { ROOT_KEY } from './signalExplorerData'
import SignalExplorerTree from './SignalExplorerTree'
import SignalExplorerList from './SignalExplorerList'
import { UpIcon } from './SignalExplorerParts'
import './SignalExplorer.css'

// «Проводник» окна «Экспорт в Signal» (SignalUploadDialog): строка пути («Вверх», крошки, «Новая папка»), слева — дерево папок объекта договора,
// справа — содержимое выбранной папки: подпапки, затем файлы (их показывает снимок Signal; выбрать файл нельзя). Папка, в которую вошли, и есть
// папка назначения; «Новая папка» добавляет звено черновой цепочки (до пяти) внутри неё, «✕» убирает последнее. На телефоне — одна панель
// (содержимое папки), вверх — кнопкой и крошками. Состояние (папка, цепочка, поле новой папки) держит окно; данные — useExplorerData.
// Не использует SignalTree.jsx и стили srd- окна сверки (кроме кнопок и полей ввода окна).
//   <SignalExplorer data folder chain fileName draft locked onFolder onDropLink />
// folder — { nodeId, name, path } | null; draft — { adding, value, error, onStart, onChange, onConfirm, onCancel, inputRef }.
export default function SignalExplorer({ data, folder, chain, fileName, draft, locked, onFolder, onDropLink }) {
  const [expanded, setExpanded] = useState(() => new Set())
  const listRef = useRef(null)
  const crumbsRef = useRef(null)
  const trail = folder ? data.ancestors(folder.nodeId) : []

  // Верхний уровень объекта — при открытии; содержимое выбранной папки (подпапки и файлы) — при входе в неё. epoch растёт, когда данные
  // перечитываются заново (data.reset): тогда то и другое читается снова.
  const { ensureChildren, ensureFiles, epoch } = data
  useEffect(() => { ensureChildren(ROOT_KEY) }, [ensureChildren, epoch])
  const folderId = folder?.nodeId ?? null
  useEffect(() => {
    if (!folderId) return
    ensureChildren(folderId)
    ensureFiles(folderId)
  }, [folderId, epoch, ensureChildren, ensureFiles])
  // Путь длиннее строки — видна его правая часть (текущая папка).
  const crumbKey = `${folderId}|${chain.length}`
  useEffect(() => { const el = crumbsRef.current; if (el) el.scrollLeft = el.scrollWidth }, [crumbKey])

  const open = (node, { focusList = false } = {}) => {
    if (locked) return
    setExpanded((prev) => {
      const next = new Set(prev)
      for (const a of data.ancestors(node.nodeId)) next.add(a.nodeId)
      next.add(node.nodeId)
      return next
    })
    onFolder(node)
    if (focusList) setTimeout(() => listRef.current?.focus({ preventScroll: true }), 0)
  }
  const toggle = (node) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(node.nodeId)) next.delete(node.nodeId)
      else { next.add(node.nodeId); ensureChildren(node.nodeId) }
      return next
    })
  }
  const up = () => {
    if (locked) return
    if (chain.length) { onDropLink(); return }
    if (!folder) return
    const parent = trail.length > 1 ? trail[trail.length - 2] : null
    if (parent) open(parent)
    else onFolder(null)
  }

  const canUp = !locked && (chain.length > 0 || folder != null)
  const lastCrumb = trail.length - 1
  return (
    <>
      <div className="sgx-bar">
        <button type="button" className="srd-btn sgx-up" aria-label="На уровень вверх" title="На уровень вверх" disabled={!canUp} onClick={up}><UpIcon /></button>
        <nav className="sgx-crumbs" aria-label="Путь в Signal" ref={crumbsRef}>
          {!folder && <span className="sgx-crumb-hint">Выберите папку</span>}
          {trail.map((node, i) => (
            <span key={node.nodeId} className="sgx-crumb-item">
              {i > 0 && <span className="sgx-crumb-sep" aria-hidden="true">/</span>}
              <button
                type="button"
                className="sgx-crumb"
                title={node.name}
                disabled={locked}
                aria-current={i === lastCrumb && !chain.length ? 'location' : undefined}
                onClick={() => open(node)}
              >{node.name}</button>
            </span>
          ))}
          {chain.map((name, i) => {
            const last = i === chain.length - 1
            return (
              <span key={`${i}-${name}`} className="sgx-crumb-item">
                <span className="sgx-crumb-sep" aria-hidden="true">/</span>
                <span className="sgx-crumb-new">
                  <span className="sgx-crumb" aria-current={last ? 'location' : undefined}>{name}</span>
                  <span className="srd-up-new">новая</span>
                  {last && <button type="button" className="srd-btn is-quiet sgx-crumb-drop" aria-label={`Убрать новую папку ${name}`} disabled={locked} onClick={onDropLink}>✕</button>}
                </span>
              </span>
            )
          })}
        </nav>
        <button type="button" className="srd-btn sgx-new-btn" disabled={!folder || draft.adding || locked || chain.length >= UPLOAD_MAX_CHAIN} onClick={draft.onStart}>Новая папка</button>
      </div>
      <div className="sgx-panes">
        <div className="sgx-tree" role="region" aria-label="Папки Signal">
          <SignalExplorerTree data={data} currentId={chain.length ? null : folderId} expanded={expanded} onToggle={toggle} onOpen={(n) => open(n)} locked={locked} />
        </div>
        <div className="sgx-list" role="region" aria-label="Содержимое папки" tabIndex={-1} ref={listRef}>
          <SignalExplorerList data={data} folder={folder} chain={chain} fileName={fileName} draft={draft} locked={locked} onOpen={(n) => open(n, { focusList: true })} />
        </div>
      </div>
      {chain.length >= UPLOAD_MAX_CHAIN && <p className="srd-muted">Не больше {UPLOAD_MAX_CHAIN} новых папок</p>}
    </>
  )
}

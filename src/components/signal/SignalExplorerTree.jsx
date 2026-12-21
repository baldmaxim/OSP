import { useEffect } from 'react'
import { ROOT_KEY } from './signalExplorerData'
import { ChevronIcon, FolderIcon } from './SignalExplorerParts'

// Дерево папок слева в проводнике окна «Экспорт в Signal»: ветка раскрывается по требованию (список папок читается при раскрытии),
// «Показать ещё» — следующая страница. Нажатие на имя открывает папку справа (она же — папка назначения), стрелка только раскрывает.
//   <SignalExplorerTree data currentId expanded onToggle onOpen locked />
export default function SignalExplorerTree({ data, currentId, expanded, onToggle, onOpen, locked }) {
  return <Branch data={data} parentKey={ROOT_KEY} currentId={currentId} expanded={expanded} onToggle={onToggle} onOpen={onOpen} locked={locked} />
}

function Branch({ data, parentKey, currentId, expanded, onToggle, onOpen, locked }) {
  const list = data.children(parentKey)
  const { ensureChildren } = data
  // Ветка открыта, а список не прочитан (данные перечитываются после reset) — читаем.
  useEffect(() => { if (!list) ensureChildren(parentKey) }, [list, parentKey, ensureChildren])
  if (!list) return <p className="sgx-tree-note" role="status">Загрузка…</p>
  return (
    <ul aria-busy={list.loading}>
      {list.items.map((node) => {
        const open = expanded.has(node.nodeId)
        return (
          <li key={node.nodeId}>
            <div className="sgx-node">
              <button
                type="button"
                className="sgx-twisty"
                aria-expanded={open}
                aria-label={`${open ? 'Свернуть' : 'Развернуть'} «${node.name}»`}
                disabled={node.hasChildren === false}
                onClick={() => onToggle(node)}
              ><ChevronIcon /></button>
              <button
                type="button"
                className={`sgx-tree-btn${node.nodeId === currentId ? ' is-current' : ''}`}
                title={node.path}
                disabled={locked}
                onClick={() => onOpen(node)}
              ><FolderIcon /><span>{node.name}</span></button>
            </div>
            {open && <Branch data={data} parentKey={node.nodeId} currentId={currentId} expanded={expanded} onToggle={onToggle} onOpen={onOpen} locked={locked} />}
          </li>
        )
      })}
      {list.loading && <li className="sgx-tree-note" role="status">Загрузка…</li>}
      {list.error && (
        <li className="sgx-tree-note">
          <span role="alert">{list.error}</span>{' '}
          <button type="button" className="srd-btn" onClick={() => data.retryChildren(parentKey)}>Повторить</button>
        </li>
      )}
      {list.next && !list.loading && !list.error && (
        <li className="sgx-tree-note"><button type="button" className="srd-btn" onClick={() => data.moreChildren(parentKey)}>Показать ещё</button></li>
      )}
    </ul>
  )
}

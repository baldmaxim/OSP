import { useCallback, useEffect, useRef, useState } from 'react'

// Ленивое дерево Signal — общее для окна сверки (SignalReviewDialog: папки и файлы объекта договора) и окна загрузки файла заявки
// (SignalUploadDialog: только папки). Источник данных — параметром:
//   loadPage({ q, view, parentId, after }) → { items: [{ nodeId, kind?, name, path, hasChildren, selectable? }], next }
// loadPage должен быть стабильным (useCallback): по нему перечитывается страница. Ветка подгружается при раскрытии, «Показать ещё» —
// следующая страница по курсору next. canPick(node) — можно ли выбрать узел (по умолчанию — selectable из ответа); selectedId — выбранный
// узел (строка отмечена, кнопка «Выбрано»). Стили — srd- (SignalReviewDialog.css).

export const TreeSvg = ({ children }) => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
)

const defaultCanPick = (node) => Boolean(node.selectable)

// Страница списка: первая — при смене условий (поиск — с задержкой 300 мс), следующие — run(next). Ответ устаревшего запроса не применяется.
export function useTargetPage(loadPage, { q, view, parentId }) {
  const [list, setList] = useState({ items: [], next: null, loading: true, error: '' })
  const request = useRef({ sequence: 0 }).current
  const run = useCallback(async (after) => {
    const mine = ++request.sequence
    setList((l) => ({ ...l, loading: true, error: '' }))
    try {
      const res = await loadPage({ q, view, parentId, after })
      if (mine !== request.sequence) return
      setList((l) => ({ items: after ? [...l.items, ...(res.items || [])] : (res.items || []), next: res.next || null, loading: false, error: '' }))
    } catch (err) {
      if (mine !== request.sequence) return
      setList((l) => ({ ...l, loading: false, error: err.message || 'Не удалось загрузить данные Signal' }))
    }
  }, [loadPage, q, view, parentId, request])
  useEffect(() => {
    const t = setTimeout(() => run(), q ? 300 : 0)
    return () => { clearTimeout(t); request.sequence++ }
  }, [q, run, request])
  return { list, run }
}

export function TargetBranch({ loadPage, parentId, depth = 0, onPick, canPick = defaultCanPick, selectedId = null, emptyText = 'Нет папок и файлов' }) {
  const { list, run } = useTargetPage(loadPage, { view: 'tree', parentId })
  return (
    <ul className={`srd-tree-branch${depth > 0 && depth <= 6 ? ' is-nested' : ''}`} aria-busy={list.loading}>
      {list.items.map((node) => (
        <TargetRow key={node.nodeId} loadPage={loadPage} node={node} depth={depth} onPick={onPick} canPick={canPick} selectedId={selectedId} emptyText={emptyText} />
      ))}
      {list.error && <li className="srd-tree-status"><span role="alert">{list.error}</span> <button type="button" className="srd-btn" onClick={() => run()}>Повторить</button></li>}
      {list.loading && <li className="srd-tree-status" role="status">Загрузка…</li>}
      {!list.loading && !list.error && list.items.length === 0 && <li className="srd-tree-status">{emptyText}</li>}
      {list.next && !list.error && (
        <li className="srd-tree-status"><button type="button" className="srd-btn" disabled={list.loading} onClick={() => run(list.next)}>Показать ещё</button></li>
      )}
    </ul>
  )
}

export function TargetRow({ loadPage, node, depth, onPick, canPick = defaultCanPick, selectedId = null, emptyText }) {
  const [open, setOpen] = useState(false)
  const selected = selectedId != null && selectedId === node.nodeId
  if (node.kind === 'item') {
    return <li><button type="button" className="srd-tree-name" title={node.path} disabled={!canPick(node)} onClick={() => onPick(node)}>
      <TreeSvg><path d="M6 3h8l4 4v14H6zM14 3v5h4" /></TreeSvg><span>{node.name}</span>
    </button></li>
  }
  const label = <><TreeSvg><path d="M3 6h7l2 2h9v11H3z" /></TreeSvg><span>{node.name}</span></>
  return (
    <li>
      <div className={`srd-tree-row${selected ? ' is-selected' : ''}`}>
        {node.hasChildren ? (
          <button type="button" className="srd-tree-name" title={node.path} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            <TreeSvg><path d={open ? 'M6 9l6 6 6-6' : 'M9 6l6 6-6 6'} /></TreeSvg>{label}
          </button>
        ) : <span className="srd-tree-name" title={node.path}>{label}</span>}
        {canPick(node) && (
          <button
            type="button"
            className="srd-btn is-quiet"
            aria-label={`Выбрать папку ${node.name}`}
            aria-pressed={selectedId != null ? selected : undefined}
            onClick={() => onPick(node)}
          >{selected ? 'Выбрано' : 'Выбрать'}</button>
        )}
      </div>
      {open && <TargetBranch loadPage={loadPage} parentId={node.nodeId} depth={depth + 1} onPick={onPick} canPick={canPick} selectedId={selectedId} emptyText={emptyText} />}
    </li>
  )
}

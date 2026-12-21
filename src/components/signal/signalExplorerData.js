import { useCallback, useEffect, useReducer, useRef } from 'react'
import { signal } from '../../api'

// Данные проводника окна «Экспорт в Signal» (SignalExplorer): папки объекта договора и файлы выбранной папки из снимка Signal.
// Хранилище — в ref, а не в состоянии: загрузки идут параллельно (дерево слева и список справа читают одни и те же папки), а повторный
// вызов для уже прочитанной папки ничего не делает. Каждое изменение обновляет компонент (reducer-счётчик).
//   const data = useExplorerData(requestId, { filesEnabled })
//   data.children(key) → { items, next, loading, error } | undefined   (key — nodeId папки или ROOT_KEY — верхний уровень объекта)
//   data.files(nodeId) → { status: 'loading' | 'ready' | 'unavailable', items: [{ name, ext }], more } | undefined
//   data.ensureChildren(key) / data.moreChildren(key) / data.retryChildren(key) / data.ensureFiles(nodeId) / data.reset() / data.epoch (растёт при reset)
//   data.ancestors(nodeId) → [узел, …, узел] — путь от верхней папки до узла по уже прочитанным спискам
// Файлы приходят только именем и расширением (маршрут /upload/files): ни пути, ни id у строки файла нет, выбрать его нельзя.
// Базе без списка файлов (filesEnabled: false) окно не звонит: статус сразу «unavailable». Сбой чтения файлов — тоже «unavailable»:
// загрузка от этого не зависит, это только подсказка о совпадении имени.
export const ROOT_KEY = 'root'

export function useExplorerData(requestId, { filesEnabled }) {
  const store = useRef({ children: new Map(), files: new Map(), parents: new Map(), epoch: 0 }).current
  const [, bump] = useReducer((n) => n + 1, 0)
  const alive = useRef(true)
  const filesOn = useRef(filesEnabled)
  useEffect(() => { filesOn.current = filesEnabled }, [filesEnabled])
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const refresh = useCallback(() => { if (alive.current) bump() }, [])

  const loadChildren = useCallback(async (key, { more = false } = {}) => {
    const prev = store.children.get(key)
    if (prev?.loading) return
    if (!more && prev && !prev.error) return
    const epoch = store.epoch
    const keep = more ? prev : null
    store.children.set(key, { items: keep?.items ?? [], next: keep?.next ?? null, loading: true, error: '' })
    refresh()
    const read = (after) => signal.upload.folders(requestId, { parentId: key === ROOT_KEY ? undefined : key, after })
    try {
      let res
      let appended = more
      try {
        res = await read(more ? prev.next : undefined)
      } catch (err) {
        // Курсор прежнего вида (база обновилась, пока окно было открыто) — 400: список читается с начала.
        if (!(more && err?.status === 400)) throw err
        res = await read(undefined)
        appended = false
      }
      if (epoch !== store.epoch) return
      const items = res.items || []
      for (const node of items) store.parents.set(node.nodeId, { node, parentKey: key })
      store.children.set(key, { items: appended ? [...(keep?.items ?? []), ...items] : items, next: res.next || null, loading: false, error: '' })
    } catch (err) {
      if (epoch !== store.epoch) return
      store.children.set(key, { items: keep?.items ?? [], next: keep?.next ?? null, loading: false, error: err?.message || 'Не удалось загрузить папки Signal' })
    }
    refresh()
  }, [requestId, store, refresh])

  const loadFiles = useCallback(async (nodeId) => {
    if (store.files.has(nodeId)) return
    if (!filesOn.current) {
      store.files.set(nodeId, { status: 'unavailable', items: [], more: false })
      refresh()
      return
    }
    const epoch = store.epoch
    store.files.set(nodeId, { status: 'loading', items: [], more: false })
    refresh()
    try {
      const res = await signal.upload.files(requestId, { parent: nodeId })
      if (epoch !== store.epoch) return
      store.files.set(nodeId, { status: 'ready', items: (res.items || []).map((f) => ({ name: String(f.name ?? ''), ext: String(f.ext ?? '') })), more: Boolean(res.more) })
    } catch {
      if (epoch !== store.epoch) return
      store.files.set(nodeId, { status: 'unavailable', items: [], more: false })
    }
    refresh()
  }, [requestId, store, refresh])

  const ancestors = useCallback((nodeId) => {
    const out = []
    for (let id = nodeId, guard = 0; id && guard < 64; guard++) {
      const row = store.parents.get(id)
      if (!row) break
      out.unshift(row.node)
      id = row.parentKey === ROOT_KEY ? null : row.parentKey
    }
    return out
  }, [store])

  // Данные устарели (контекст перечитан после «Данные изменились»): всё читается заново, ответы запросов в пути отбрасываются.
  const reset = useCallback(() => {
    store.epoch++
    store.children.clear()
    store.files.clear()
    refresh()
  }, [store, refresh])

  const ensureChildren = useCallback((key) => loadChildren(key), [loadChildren])
  const moreChildren = useCallback((key) => loadChildren(key, { more: true }), [loadChildren])
  const retryChildren = useCallback((key) => loadChildren(key, { more: Boolean(store.children.get(key)?.next) }), [loadChildren, store])
  return {
    children: (key) => store.children.get(key),
    files: (nodeId) => store.files.get(nodeId),
    epoch: store.epoch,
    ensureChildren,
    moreChildren,
    retryChildren,
    ensureFiles: loadFiles,
    ancestors,
    reset,
  }
}

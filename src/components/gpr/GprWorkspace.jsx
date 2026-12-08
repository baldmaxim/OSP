// Вкладка «ГПР» карточки объекта (миграция 20270313, только tender.su10.ru): график производства работ по ДГП и этапы подрядчиков.
// Просмотр: действующая редакция, шкала, поиск и фильтры, окно работы, договоры подряда, история редакций, выгрузка Excel.
// Правка (этап 3в) — окнами GprEditHost одним свойством editing = { onAddGraph, onAddContract, onEditContract, onDeleteContract, onAddStage,
// onReviseDates, onNewRevision, onChangeSheetSource, onDeleteGraph } (вид обработчиков — gprView.js, GPR_EDITING). Обработчики строятся здесь
// (состояние окна win и reload()) и один раз сводятся с правом правки «Объектов»: без права — null, и ни одна кнопка правки не выводится; с правом
// кнопка появляется, только если есть её обработчик. Проверку прав делает база: функции записи отказывают и при выведенной кнопке.
// onDocumentsChanged — страница карточки перечитывает «Документы», когда окно создало документ (ДС, приложение с листами): список в памяти страницы иначе устаревает.
// Здесь — загрузка и состояния вкладки: нет таблиц (прежний портал), ошибка, график не добавлен, чтение показанной редакции.
// Ответы запросов принимаются только последние (номер запроса): поздний ответ прежнего запроса свежий не затирает.
// Запросы — services/gpr.js; правила графика — gprModel.js; показ — GprBoard.jsx. Право правки — canEdit('objects') (и в базе: функции записи).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRole } from '../../contexts/RoleContext'
import { GPR_MISSING_TEXT, gprErrorText, loadContracts, loadGprInfo, loadRows, loadSheets, loadSourceLines } from '../../services/gpr'
import GprBoard from './GprBoard'
import GprEditHost from './GprEditHost'
import './GprWorkspace.css'

const NO_VIEW = null

export default function GprWorkspace({ objectId, objectName = '', editing: editingProp = null, onDocumentsChanged = null }) {
  const { canEdit } = useRole()
  const canEditGpr = canEdit('objects')
  const [info, setInfo] = useState({ loading: true, missing: false, error: '', revisions: [], active: null })
  const [viewId, setViewId] = useState(NO_VIEW) // прежняя редакция, открытая для просмотра; null — действующая
  const [data, setData] = useState(null)
  const [dataError, setDataError] = useState('')
  const [tick, setTick] = useState(0)
  const [refreshing, setRefreshing] = useState(false) // «Обновить» идёт: кнопка выключена, второй запрос не уходит
  const [win, setWin] = useState(null) // открытое окно правки: { kind }
  const infoReq = useRef(0)
  const refreshingRef = useRef(false)
  const shownIdRef = useRef(null)
  const viewIdRef = useRef(NO_VIEW)

  // Список редакций. Возвращает прочитанное или null (ошибка либо ответ устарел: за время запроса ушёл новый, объект сменился, вкладку закрыли).
  const loadInfo = useCallback(async () => {
    const req = ++infoReq.current
    try {
      const res = await loadGprInfo(objectId)
      if (req !== infoReq.current) return null
      setInfo({ loading: false, error: '', ...res })
      return res
    } catch (e) {
      if (req !== infoReq.current) return null
      setInfo((i) => ({ ...i, loading: false, error: gprErrorText(e) }))
      return null
    }
  }, [objectId])
  useEffect(() => {
    setViewId(NO_VIEW)
    setData(null)
    loadInfo()
    return () => { infoReq.current += 1 }
  }, [loadInfo])

  const revisionsById = useMemo(() => new Map(info.revisions.map((r) => [r.id, r])), [info.revisions])
  const shown = (viewId && revisionsById.get(viewId)) || info.active
  const shownId = shown?.id ?? null
  const shownActive = shown?.status === 'active'
  useEffect(() => {
    shownIdRef.current = shownId
    viewIdRef.current = viewId
  })

  const reloadRef = useRef(null)
  const reloadAgain = useRef(false)
  const finishRefresh = useCallback(() => {
    refreshingRef.current = false
    setRefreshing(false)
    // Запись окна правки пришла, пока шло чтение, — читаем ещё раз: прочитанное раньше записи устарело.
    if (reloadAgain.current) { reloadAgain.current = false; reloadRef.current?.({ queue: true }) }
  }, [])

  // Строки показанной редакции, строки MD договора и этапы (только у действующей: этапы привязаны к её строкам), листы файлами.
  // Смена редакции или «Обновить» снимают прежнее чтение (cancelled): в данные попадает только последнее.
  useEffect(() => {
    if (!shownId) return undefined
    let cancelled = false
    setDataError('')
    ;(async () => {
      try {
        const [rows, sourceLines, contracts] = await Promise.all([
          loadRows(shownId),
          loadSourceLines(shownId),
          shownActive ? loadContracts(objectId) : Promise.resolve([]),
        ])
        const sheets = await loadSheets([shownId, ...rows.map((r) => r.sheet_revision_id)])
        if (cancelled) return
        setData({ revisionId: shownId, rows, sourceLines, contracts, sheets })
        finishRefresh()
      } catch (e) {
        if (cancelled) return
        setDataError(gprErrorText(e))
        finishRefresh()
      }
    })()
    return () => { cancelled = true }
  }, [shownId, shownActive, objectId, tick, finishRefresh])

  // «Обновить» (и после записи окном правки, и после отказа stale_revision / stale_contract): редакции и данные читаются заново, открытые ветки остаются.
  // Действующая редакция сменилась (коллега или это окно загрузили новую) — строки прочтёт эффект выше по смене редакции, второй раз не читаются.
  // queue — запись окна правки: чтение уже идёт, но оно могло начаться раньше записи, поэтому после него читаем ещё раз; «Обновить» во время чтения игнорируется.
  const reload = useCallback(async ({ queue = false } = {}) => {
    if (refreshingRef.current) { if (queue) reloadAgain.current = true; return }
    refreshingRef.current = true
    setRefreshing(true)
    const res = await loadInfo()
    const next = res ? ((viewIdRef.current && res.revisions.find((r) => r.id === viewIdRef.current)) || res.active) : null
    if (next && next.id === shownIdRef.current) setTick((t) => t + 1)
    else if (!next) finishRefresh()
  }, [loadInfo, finishRefresh])
  useEffect(() => { reloadRef.current = reload }, [reload])

  const retryInfo = () => {
    setInfo((i) => ({ ...i, loading: true, error: '' }))
    loadInfo()
  }

  // Обработчики окон правки — одно свойство editing; без права «Объекты» его нет, и кнопок нет. Передать своё свойство можно для стенда.
  const builtIn = useMemo(() => ({
    onAddGraph: () => setWin({ kind: 'upload' }),
    onNewRevision: () => setWin({ kind: 'upload' }),
    onReviseDates: () => setWin({ kind: 'revise' }),
    onChangeSheetSource: () => setWin({ kind: 'sheets' }),
    onDeleteGraph: () => setWin({ kind: 'delete' }),
    onAddContract: () => setWin({ kind: 'contract' }),
    onEditContract: (c) => setWin({ kind: 'contract', contractId: c.id }),
    onDeleteContract: (c) => setWin({ kind: 'contract-delete', contractId: c.id }),
    onAddStage: (info) => setWin({ kind: 'contract', preset: { row_key: info.row.row_key } }),
  }), [])
  const editing = canEditGpr ? (editingProp || builtIn) : null

  const content = (() => {
    if (info.loading) return <section className="gpr-root gpr-root--empty"><p className="gpr-muted">Загрузка графика производства работ…</p></section>
    if (info.missing) {
      return (
        <section className="gpr-root gpr-root--empty" aria-label="График производства работ" data-gpr-state="missing">
          <h3 className="gpr-h">{GPR_MISSING_TEXT}</h3>
          <p className="gpr-muted">На этом портале график ДГП не хранится: откройте объект на tender.su10.ru.</p>
        </section>
      )
    }
    if (info.error && !info.active) {
      return (
        <section className="gpr-root gpr-root--empty" aria-label="График производства работ" data-gpr-state="error">
          <p className="gpr-error" role="alert">График не загрузился: {info.error}</p>
          <button type="button" className="gpr-btn" onClick={retryInfo}>Повторить</button>
        </section>
      )
    }
    if (!info.active) {
      return (
        <section className="gpr-root gpr-root--empty" aria-label="График производства работ" data-gpr-state="empty" data-can-edit={canEditGpr ? '1' : '0'}>
          <h3 className="gpr-h">График ДГП не добавлен</h3>
          <p className="gpr-muted">Графика производства работ по ДГП для этого объекта пока нет.</p>
          {editing?.onAddGraph && (
            <div className="gpr-empty-actions">
              <button type="button" className="gpr-btn gpr-btn--primary" onClick={() => editing.onAddGraph()}>Добавить график ДГП</button>
            </div>
          )}
        </section>
      )
    }
    if (dataError) {
      return (
        <section className="gpr-root gpr-root--empty" aria-label="График производства работ" data-gpr-state="error">
          <p className="gpr-error" role="alert">Строки графика не загрузились: {dataError}</p>
          <button type="button" className="gpr-btn" disabled={refreshing} onClick={() => reload()}>Повторить</button>
        </section>
      )
    }
    if (!shown || !data || data.revisionId !== shown.id) {
      return <section className="gpr-root gpr-root--empty"><p className="gpr-muted">Загрузка графика производства работ…</p></section>
    }
    return (
      <GprBoard
        key={shown.id}
        objectId={objectId}
        objectName={objectName}
        canEdit={canEditGpr}
        editing={editing}
        revisions={info.revisions}
        revisionsById={revisionsById}
        active={info.active}
        shown={shown}
        data={data}
        refreshError={info.error}
        refreshing={refreshing}
        onReload={() => reload()}
        onView={setViewId}
      />
    )
  })()

  return (
    <>
      {content}
      {win && editing && !info.loading && !info.missing && (
        <GprEditHost
          win={win}
          onClose={() => setWin(null)}
          ctx={{ objectId, objectName, active: info.active, data, revisions: info.revisions, reload: () => reload({ queue: true }), onDocumentsChanged }}
        />
      )}
    </>
  )
}

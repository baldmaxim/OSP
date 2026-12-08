// Вкладка «ГПР» карточки объекта (миграция 20270313, только tender.su10.ru): график производства работ по ДГП и этапы подрядчиков.
// Этап 3б — просмотр: действующая редакция, шкала, поиск и фильтры, окно работы, договоры подряда, история редакций, выгрузка Excel.
// Окна правки (загрузка графика, ДС, редактор договора, смена документа листов, удаление) подключает этап 3в: у GprBoard для них
// заготовлены необязательные обработчики (onAddGraph, onEditContract, onDeleteContract, onAddStage …) — без обработчика кнопок нет.
// Здесь — загрузка и состояния вкладки: нет таблиц (прежний портал), ошибка, график не добавлен, чтение показанной редакции.
// Запросы — services/gpr.js; правила графика — gprModel.js; показ — GprBoard.jsx. Право правки — canEdit('objects') (и в базе: функции записи).
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRole } from '../../contexts/RoleContext'
import { GPR_MISSING_TEXT, gprErrorText, loadContracts, loadGprInfo, loadRows, loadSheets, loadSourceLines } from '../../services/gpr'
import GprBoard from './GprBoard'
import './GprWorkspace.css'

const NO_VIEW = null

export default function GprWorkspace({ objectId, objectName = '' }) {
  const { canEdit } = useRole()
  const canEditGpr = canEdit('objects')
  const [info, setInfo] = useState({ loading: true, missing: false, error: '', revisions: [], active: null })
  const [viewId, setViewId] = useState(NO_VIEW) // прежняя редакция, открытая для просмотра; null — действующая
  const [data, setData] = useState(null)
  const [dataError, setDataError] = useState('')
  const [tick, setTick] = useState(0)

  const loadInfo = useCallback(async () => {
    try {
      const res = await loadGprInfo(objectId)
      setInfo({ loading: false, error: '', ...res })
    } catch (e) {
      setInfo((i) => ({ ...i, loading: false, error: gprErrorText(e) }))
    }
  }, [objectId])
  useEffect(() => {
    setViewId(NO_VIEW)
    setData(null)
    loadInfo()
  }, [loadInfo])

  const revisionsById = useMemo(() => new Map(info.revisions.map((r) => [r.id, r])), [info.revisions])
  const shown = (viewId && revisionsById.get(viewId)) || info.active
  const shownId = shown?.id ?? null
  const shownActive = shown?.status === 'active'

  // Строки показанной редакции, строки MD договора и этапы (только у действующей: этапы привязаны к её строкам), листы файлами.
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
        if (!cancelled) setData({ revisionId: shownId, rows, sourceLines, contracts, sheets })
      } catch (e) {
        if (!cancelled) setDataError(gprErrorText(e))
      }
    })()
    return () => { cancelled = true }
  }, [shownId, shownActive, objectId, tick])

  // «Обновить» (и после отказа stale_revision / stale_contract этапа 3в): редакции и данные читаются заново, открытые ветки остаются.
  const reload = useCallback(async () => {
    await loadInfo()
    setTick((t) => t + 1)
  }, [loadInfo])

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
        <button type="button" className="gpr-btn" onClick={loadInfo}>Повторить</button>
      </section>
    )
  }
  if (!info.active) {
    return (
      <section className="gpr-root gpr-root--empty" aria-label="График производства работ" data-gpr-state="empty" data-can-edit={canEditGpr ? '1' : '0'}>
        <h3 className="gpr-h">График ДГП не добавлен</h3>
        <p className="gpr-muted">Графика производства работ по ДГП для этого объекта пока нет.</p>
      </section>
    )
  }
  if (dataError) {
    return (
      <section className="gpr-root gpr-root--empty" aria-label="График производства работ" data-gpr-state="error">
        <p className="gpr-error" role="alert">Строки графика не загрузились: {dataError}</p>
        <button type="button" className="gpr-btn" onClick={reload}>Повторить</button>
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
      revisions={info.revisions}
      revisionsById={revisionsById}
      shown={shown}
      data={data}
      refreshError={info.error}
      onReload={reload}
      onView={setViewId}
    />
  )
}

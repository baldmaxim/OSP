import { useCallback, useEffect, useMemo, useState } from 'react'
import { db } from '../../api'
import FilterDropdown from '../FilterDropdown'
import AutoGrowTextarea from '../AutoGrowTextarea'
import { fetchAllRows } from '../../utils/fetchAllRows'
import { appendixResponsibleOptions, optionsWithCurrent } from '../../utils/appendixResponsible'
import {
  buildAppendixTree,
  reorderSiblings,
  nextSortOrder,
  indentUpdates,
  outdentUpdates,
} from '../../utils/appendixTree'
import './ContractAppendices.css'

// «Приложения к Договору» / «Приложения к ДС» одного документа — вкладка «Работа юриста» карточки договора (task 419; до
// 18.12.2026 это была область раскрытой строки реестра, теперь реестр её не показывает). Вся прежняя функциональность
// реестра: строки двух уровней (приложение и его подпункты), ручной или автоматический номер, наименование, ответственный
// (ФИО из справочника «Сотрудники»), отметки согласования с объектом и с контрагентом, примечание строки, сдвиг уровня
// (← → +), перетаскивание внутри уровня, удаление строки (с подпунктами), выбор строк и «Удалить выбранные».
// Записи в «Историю» договора приложения не пишут — как и в реестре.
//
//   contractId  — документ (договор или ДС);
//   isAmendment — подпись блока: «Приложения к ДС» вместо «Приложения к Договору»;
//   canEdit     — право правки раздела «Договоры» и документ не удалён; без него — всё только чтением;
//   hideNotes   — примечание строки скрыто (руководитель строительства — как и примечание юриста).
// Засев приложений при создании договора (из приложений объекта) остаётся в форме реестра.

export default function ContractAppendices({ contractId, isAmendment = false, canEdit = false, hideNotes = false }) {
  const [rows, setRows] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [contacts, setContacts] = useState([])
  const [dragged, setDragged] = useState(null) // id перетаскиваемой строки
  const [dragOver, setDragOver] = useState(null) // { id, position }
  const [selected, setSelected] = useState(() => new Set())
  const ro = !canEdit

  const load = useCallback(async () => {
    try {
      const data = await fetchAllRows((from, to) => db
        .from('contract_appendices')
        .select('*')
        .eq('contract_id', contractId)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to))
      setRows(data || [])
    } catch (err) {
      console.warn('Не удалось загрузить приложения договора:', err.message)
      setRows([])
    } finally {
      setLoaded(true)
    }
  }, [contractId])
  useEffect(() => { load() }, [load])

  // «Ответственный» — сотрудники из справочника; сбой загрузки не мешает остальному (список остаётся с «Не назначен»).
  // Справочник может быть длиннее потолка PostgREST (1000 строк на запрос) — читаем страницами, с устойчивым порядком.
  useEffect(() => {
    let alive = true
    fetchAllRows((from, to) => db
      .from('contacts')
      .select('id, full_name')
      .order('full_name', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to))
      .then((data) => { if (alive) setContacts(data) })
      .catch((err) => { if (alive) console.warn('Не удалось загрузить сотрудников для приложений:', err.message) })
    return () => { alive = false }
  }, [])
  const responsibleOptions = useMemo(() => appendixResponsibleOptions(contacts), [contacts])

  // ── Строки ──────────────────────────────────────────────────────────────
  // Добавление строки на нужном уровне. parentId=null → верхний уровень.
  const addRow = async (parentId) => {
    try {
      const { data, error } = await db
        .from('contract_appendices')
        .insert([{
          contract_id: contractId,
          parent_id: parentId || null,
          appendix_number: null, // номер считается автоматически
          number_manual: false,
          name: '', responsible: '', status: '',
          sort_order: nextSortOrder(rows, parentId),
        }])
        .select('*')
        .single()
      if (error) throw error
      setRows(prev => [...prev, data])
    } catch (err) {
      console.error('Ошибка добавления приложения:', err.message)
      alert('Не удалось добавить приложение: ' + err.message)
    }
  }

  // Обновление одного/нескольких полей строки (оптимистично + запись).
  const patchRow = async (id, patch) => {
    setRows(prev => prev.map(a => (a.id === id ? { ...a, ...patch } : a)))
    try {
      const { error } = await db
        .from('contract_appendices')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', id)
      if (error) throw error
    } catch (err) {
      console.error('Ошибка сохранения приложения:', err.message)
      alert('Ошибка сохранения приложения: ' + err.message)
    }
  }

  const updateField = (id, field, rawValue) => {
    const value = (rawValue ?? '').toString()
    const ap = rows.find(a => a.id === id)
    if (!ap) return
    // Ручной номер: непустое значение → override (number_manual=true), пусто → снова авто.
    if (field === 'appendix_number') {
      const trimmed = value.trim()
      if ((ap.appendix_number || '') === trimmed && !!ap.number_manual === !!trimmed) return
      patchRow(id, { appendix_number: trimmed || null, number_manual: !!trimmed })
      return
    }
    if ((ap[field] || '') === value) return
    patchRow(id, { [field]: value })
  }

  // Вложить строку подпунктом / поднять на верхний уровень.
  const persistUpdates = async (updates) => {
    if (!updates || updates.length === 0) return
    setRows(prev => prev.map(a => {
      const u = updates.find(x => x.id === a.id)
      return u ? { ...a, ...u } : a
    }))
    try {
      const results = await Promise.all(updates.map(u => {
        const { id, ...fields } = u
        return db.from('contract_appendices').update({ ...fields, updated_at: new Date().toISOString() }).eq('id', id)
      }))
      // Адаптер базы при отказе не бросает исключение, а возвращает { error }: без проверки экран остался бы с несохранённым сдвигом.
      const failed = results.find(r => r?.error)
      if (failed) throw failed.error
    } catch (err) {
      alert('Не удалось изменить структуру приложений: ' + (err.message || err))
      load()
    }
  }
  const indent = (id) => { const upd = indentUpdates(rows, id); if (upd) persistUpdates(upd) }
  const outdent = (id) => { const upd = outdentUpdates(rows, id); if (upd) persistUpdates(upd) }

  // DnD-переупорядочивание внутри одного уровня.
  const dropOn = async (draggedId, targetId) => {
    const position = dragOver?.position || 'before'
    setDragged(null)
    setDragOver(null)
    const pairs = reorderSiblings(rows, draggedId, targetId, position)
    if (!pairs) return
    setRows(prev => prev.map(a => {
      const p = pairs.find(x => x.id === a.id)
      return p ? { ...a, sort_order: p.sort_order } : a
    }))
    try {
      const results = await Promise.all(pairs.map(p =>
        db.from('contract_appendices').update({ sort_order: p.sort_order }).eq('id', p.id)
      ))
      // То же: отказ базы приходит как { error }, а не исключением.
      const failed = results.find(r => r?.error)
      if (failed) throw failed.error
    } catch (err) {
      alert('Не удалось сохранить порядок приложений: ' + (err.message || err))
      load()
    }
  }

  const removeRow = async (id) => {
    const childCount = rows.filter(a => a.parent_id === id).length
    const msg = childCount > 0
      ? `Удалить приложение и его ${childCount} подпункт(а)?`
      : 'Удалить это приложение?'
    if (!window.confirm(msg)) return
    try {
      // ON DELETE CASCADE удалит подпункты в БД; локально убираем строку и её детей.
      const { error } = await db.from('contract_appendices').delete().eq('id', id)
      if (error) throw error
      setRows(prev => prev.filter(a => a.id !== id && a.parent_id !== id))
    } catch (err) {
      console.error('Ошибка удаления приложения:', err.message)
      alert('Не удалось удалить приложение: ' + err.message)
    }
  }

  // ── Множественный выбор ─────────────────────────────────────────────────
  const toggleSelected = (id) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  // «Выбрать все» — по всем строкам документа (родители и подпункты).
  const toggleAll = (checked) => {
    setSelected(prev => {
      const next = new Set(prev)
      for (const a of rows) {
        if (checked) next.add(a.id)
        else next.delete(a.id)
      }
      return next
    })
  }

  // Массовое удаление выбранных. Подпункты выбранного родителя уходят каскадом в БД, поэтому их не нужно удалять отдельно —
  // но в подсчёт и локальную чистку включаем.
  const removeSelected = async () => {
    const picked = rows.filter(a => selected.has(a.id))
    if (picked.length === 0) return
    const pickedIds = new Set(picked.map(a => a.id))
    // Реально исчезнут выбранные + дети выбранных родителей (ON DELETE CASCADE).
    const doomed = new Set(pickedIds)
    rows.forEach(a => { if (a.parent_id && pickedIds.has(a.parent_id)) doomed.add(a.id) })
    // Запрос шлём только по «корневым» — дети удалятся каскадом.
    const rootIds = [...pickedIds].filter(id => {
      const row = rows.find(a => a.id === id)
      return !(row?.parent_id && pickedIds.has(row.parent_id))
    })
    const extra = doomed.size - pickedIds.size
    const msg = extra > 0
      ? `Удалить выбранные приложения (${pickedIds.size}) и их подпункты (${extra})?`
      : `Удалить выбранные приложения (${pickedIds.size})?`
    if (!window.confirm(msg)) return
    try {
      // Чанкуем: длинный список id в .in() раздувает URL до отказа (задача 402).
      const CHUNK = 100
      for (let i = 0; i < rootIds.length; i += CHUNK) {
        const { error } = await db
          .from('contract_appendices')
          .delete()
          .in('id', rootIds.slice(i, i + CHUNK))
        if (error) throw error
      }
      setRows(prev => prev.filter(a => !doomed.has(a.id)))
      setSelected(prev => new Set([...prev].filter(id => !doomed.has(id))))
    } catch (err) {
      console.error('Ошибка удаления приложений:', err.message)
      alert('Не удалось удалить приложения: ' + err.message)
      load()
    }
  }

  const pickedCount = rows.reduce((n, a) => n + (selected.has(a.id) ? 1 : 0), 0)
  const tree = useMemo(() => buildAppendixTree(rows, { numberField: 'appendix_number' }), [rows])

  return (
    <section className="cla-block" aria-label={isAmendment ? 'Приложения к ДС' : 'Приложения к Договору'}>
      <div className="ce-block-title">
        {isAmendment ? 'Приложения к ДС' : 'Приложения к Договору'}
        {rows.length > 0 && <span className="ce-count">{rows.length} шт.</span>}
        {!ro && pickedCount > 0 && (
          <button type="button" className="ce-del-selected" onClick={removeSelected}>
            Удалить выбранные ({pickedCount})
          </button>
        )}
        {!ro && (
          <button type="button" className="ce-add-appendix" onClick={() => addRow(null)}>
            + Добавить приложение
          </button>
        )}
      </div>
      {!loaded ? (
        <div className="ce-empty">Загрузка…</div>
      ) : rows.length === 0 ? (
        <div className="ce-empty">
          Приложения не добавлены.{!ro ? ' Нажмите «+ Добавить приложение».' : ''}
        </div>
      ) : (
        <div className="ce-appendix-wrap">
          <table className="ce-appendix-table">
            <thead>
              <tr>
                {!ro && (
                  <th className="ce-ap-pick">
                    <input
                      type="checkbox"
                      className="ce-ap-check"
                      title="Выбрать все приложения"
                      aria-label="Выбрать все приложения"
                      checked={rows.length > 0 && pickedCount === rows.length}
                      ref={(el) => {
                        if (el) el.indeterminate = pickedCount > 0 && pickedCount < rows.length
                      }}
                      onChange={(e) => toggleAll(e.target.checked)}
                    />
                  </th>
                )}
                {!ro && <th className="ce-ap-drag" aria-label="Порядок"></th>}
                <th className="ce-ap-num">№</th>
                <th>Наименование приложения</th>
                <th>Ответственный</th>
                <th className="ce-ap-appr">Согл. с объектом</th>
                <th className="ce-ap-appr">Согл. с контрагентом</th>
                {!hideNotes && <th className="ce-ap-notes">Примечание</th>}
                {!ro && <th className="ce-ap-actions" aria-label="Действия"></th>}
              </tr>
            </thead>
            <tbody>
              {tree.map(node => {
                const ap = node.row
                const isChild = node.level === 1
                const dragOverCls = dragOver?.id === ap.id ? `ce-ap-drop-${dragOver.position}` : ''
                const fullyApproved = !!ap.approved_object && !!ap.approved_counterparty
                const picked = selected.has(ap.id)
                const options = optionsWithCurrent(responsibleOptions, ap.responsible)
                return (
                  <tr
                    key={ap.id}
                    data-appendix-id={ap.id}
                    className={`${isChild ? 'ce-ap-child' : ''} ${dragged === ap.id ? 'ce-ap-dragging' : ''} ${dragOverCls} ${fullyApproved ? 'ce-ap-approved' : ''} ${picked ? 'ce-ap-picked' : ''}`}
                    onDragOver={ro ? undefined : (e) => {
                      e.preventDefault()
                      e.dataTransfer.dropEffect = 'move'
                      const rect = e.currentTarget.getBoundingClientRect()
                      const isAbove = (e.clientY - rect.top) < rect.height / 2
                      const position = isAbove ? 'before' : 'after'
                      if (ap.id === dragged) { setDragOver(null); return }
                      setDragOver(prev => (prev?.id === ap.id && prev?.position === position) ? prev : { id: ap.id, position })
                    }}
                    onDragLeave={ro ? undefined : () => setDragOver(prev => (prev?.id === ap.id ? null : prev))}
                    onDrop={ro ? undefined : (e) => {
                      e.preventDefault()
                      const draggedId = e.dataTransfer.getData('text/plain')
                      dropOn(draggedId, ap.id)
                    }}
                  >
                    {!ro && (
                      <td className="ce-ap-pick">
                        <input
                          type="checkbox"
                          className="ce-ap-check"
                          title="Выбрать приложение"
                          aria-label="Выбрать приложение"
                          checked={picked}
                          onChange={() => toggleSelected(ap.id)}
                        />
                      </td>
                    )}
                    {!ro && (
                      <td className="ce-ap-drag">
                        <span
                          className="ce-ap-handle"
                          role="button"
                          tabIndex={-1}
                          draggable
                          title="Перетащите для изменения порядка"
                          onDragStart={(e) => {
                            e.dataTransfer.effectAllowed = 'move'
                            e.dataTransfer.setData('text/plain', ap.id)
                            setDragged(ap.id)
                          }}
                          onDragEnd={() => { setDragged(null); setDragOver(null) }}
                        >⋮⋮</span>
                      </td>
                    )}
                    <td className="ce-ap-num">
                      <input
                        className="ce-ap-input ce-ap-input-num"
                        defaultValue={node.displayNumber}
                        key={`num-${ap.id}-${node.displayNumber}`}
                        readOnly={ro}
                        aria-label="№ приложения"
                        title="№ приложения (авто; можно вписать вручную)"
                        onBlur={(e) => updateField(ap.id, 'appendix_number', e.target.value)}
                      />
                    </td>
                    <td className="ce-ap-name-cell">
                      <div className="ce-ap-name-inner">
                        {isChild && <span className="ce-ap-child-marker" aria-hidden>└</span>}
                        <input
                          className="ce-ap-input ce-ap-name"
                          defaultValue={ap.name || ''}
                          placeholder="Наименование приложения"
                          aria-label="Наименование приложения"
                          readOnly={ro}
                          onBlur={(e) => updateField(ap.id, 'name', e.target.value)}
                        />
                      </div>
                    </td>
                    <td className="ce-ap-resp">
                      <FilterDropdown
                        label=""
                        value={ap.responsible || ''}
                        onChange={(v) => updateField(ap.id, 'responsible', v)}
                        options={options}
                        searchable
                        searchPlaceholder="Поиск сотрудника…"
                        allLabel="Не назначен"
                        disabled={ro}
                      />
                    </td>
                    <td className="ce-ap-appr">
                      <input
                        type="checkbox"
                        className="ce-ap-check"
                        checked={!!ap.approved_object}
                        disabled={ro}
                        title="Согласовано с объектом"
                        aria-label="Согласовано с объектом"
                        onChange={(e) => patchRow(ap.id, { approved_object: e.target.checked })}
                      />
                    </td>
                    <td className="ce-ap-appr">
                      <input
                        type="checkbox"
                        className="ce-ap-check"
                        checked={!!ap.approved_counterparty}
                        disabled={ro}
                        title="Согласовано с контрагентом"
                        aria-label="Согласовано с контрагентом"
                        onChange={(e) => patchRow(ap.id, { approved_counterparty: e.target.checked })}
                      />
                    </td>
                    {!hideNotes && (
                      <td className="ce-ap-notes">
                        {ro ? (
                          <div className="ce-ap-notes-ro">{ap.notes || '—'}</div>
                        ) : (
                          <AutoGrowTextarea
                            className="ce-ap-input ce-ap-textarea"
                            minHeight={32}
                            defaultValue={ap.notes || ''}
                            placeholder="Примечание по статусу приложения"
                            onBlur={(e) => updateField(ap.id, 'notes', e.target.value)}
                          />
                        )}
                      </td>
                    )}
                    {!ro && (
                      <td className="ce-ap-actions">
                        <div className="ce-ap-actions-inner">
                          {isChild ? (
                            <button type="button" className="ce-ap-hier" title="Поднять на верхний уровень"
                              aria-label="Поднять на верхний уровень" onClick={() => outdent(ap.id)}>←</button>
                          ) : (
                            <button type="button" className="ce-ap-hier" title="Сделать подпунктом предыдущего приложения"
                              aria-label="Сделать подпунктом предыдущего приложения"
                              disabled={node.isFirstTopLevel || node.hasChildren}
                              onClick={() => indent(ap.id)}>→</button>
                          )}
                          {!isChild && (
                            <button type="button" className="ce-ap-hier" title="Добавить подпункт"
                              aria-label="Добавить подпункт" onClick={() => addRow(ap.id)}>+</button>
                          )}
                          <button
                            type="button"
                            className="ce-ap-del"
                            title="Удалить приложение"
                            aria-label="Удалить приложение"
                            onClick={() => removeRow(ap.id)}
                          >×</button>
                        </div>
                      </td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

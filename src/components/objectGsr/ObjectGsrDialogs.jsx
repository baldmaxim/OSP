// ГПР объекта — общие окна: рамка окна (Esc закрывает только верхнее), история (позиции или всего ГПР, порциями по 100),
// новая позиция, название новой группы, подтверждение, «В группу…». Тексты ошибок базы — gsrErrorText.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import FilterDropdown from '../FilterDropdown'
import { describeGsrLog, dayOf, fmtDay, nextSortOrder, nodePath } from '../../utils/objectGsr'
import { GSR_LOG_PAGE, createGsrItem, loadGsrLog } from '../../services/objectGsr'
import { IconClose, IconHistory } from '../icons/ActionIcons'

// ── Ошибки базы → текст для человека ─────────────────────────────────────────────────────────────────
export function gsrErrorText(e) {
  const msg = String(e?.message || e || '')
  if (/object_gsr_depth/.test(msg)) return 'Не больше 8 уровней вложенности.'
  if (/object_gsr_cycle/.test(msg)) return 'Позицию нельзя вложить в её же подпозицию.'
  if (/object_gsr_not_empty/.test(msg)) return 'ГПР уже заполнен: загрузка из Excel — только в пустой ГПР.'
  if (/object_gsr_parent_missing|object_gsr_item_missing/.test(msg)) return 'Позиция уже удалена — список обновлён.'
  if (/object_gsr_tender_object/.test(msg)) return 'Тендер — другого объекта.'
  if (/object_gsr_import_/.test(msg)) return `Загрузка отклонена: ${msg.replace(/^.*object_gsr_import_\w+:\s*/, '')}`
  if (/object_gsr_admin/.test(msg) || e?.code === '42501' || /row-level security|permission denied/i.test(msg)) return 'Менять ГПР может только администратор.'
  if (e?.code === '23514' || /check constraint/i.test(msg)) return 'Проверьте даты: окончание не раньше начала, хотя бы подрядчик или тендер.'
  return msg || 'Не удалось сохранить'
}

export function fmtLogTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

// Черновик даты в поле: '' — пусто; в базу — null.
export const dateOrNull = (v) => (v ? v : null)
export const badRange = (a, b) => !!a && !!b && b < a

// ── Окно ─────────────────────────────────────────────────────────────────────────────────────────────
const modalStack = []

// hue — оттенок раздела позиции (gsr-hue-N): им рисуются мини-диаграмма и метки подрядчиков окна.
export function GsrModal({ title, crumbs = null, headExtra = null, headActs = null, onClose, children, footer = null, size = '', label, hue = null }) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const boxRef = useRef(null)
  useEffect(() => {
    const token = {}
    modalStack.push(token)
    const onKey = (e) => {
      if (e.key !== 'Escape' || modalStack[modalStack.length - 1] !== token) return
      if (document.querySelector('.fdrop-panel')) return // открыт список выбора — Esc закрывает его, не окно
      e.stopPropagation()
      closeRef.current()
    }
    window.addEventListener('keydown', onKey)
    const prev = document.activeElement
    // Поле с autoFocus уже в фокусе — не перебивать.
    if (boxRef.current && !boxRef.current.contains(document.activeElement)) boxRef.current.focus({ preventScroll: true })
    return () => {
      window.removeEventListener('keydown', onKey)
      const i = modalStack.indexOf(token)
      if (i >= 0) modalStack.splice(i, 1)
      if (prev && typeof prev.focus === 'function' && document.contains(prev)) prev.focus({ preventScroll: true })
    }
  }, [])
  return (
    <div className={`gsr-ov${hue !== null ? ` gsr-hue-${hue}` : ''}`} role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) closeRef.current() }}>
      <div
        ref={boxRef} tabIndex={-1}
        className={`gsr-modal${size ? ` is-${size}` : ''}`}
        role="dialog" aria-modal="true" aria-label={label || (typeof title === 'string' ? title : undefined)}
      >
        <div className="gsr-dlg-h">
          <div className="gsr-dlg-t">
            {crumbs}
            <h2>{title}</h2>
            {headExtra}
          </div>
          <div className="gsr-dlg-acts">
            {headActs}
            <button type="button" className="gsr-ibtn" aria-label="Закрыть" title="Закрыть" onClick={() => closeRef.current()}>
              <IconClose size={16} />
            </button>
          </div>
        </div>
        <div className="gsr-dlg-b">{children}</div>
        {footer && <div className="gsr-dlg-f">{footer}</div>}
      </div>
    </div>
  )
}

// ── История ──────────────────────────────────────────────────────────────────────────────────────────
// itemId — история одной позиции (и её подрядчиков); без него — всего ГПР объекта (в том числе удалённые позиции и загрузка).
export function GsrLogList({ objectId, itemId = null, onOpenItem = null, canOpen = null }) {
  const [items, setItems] = useState([])
  const [done, setDone] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const more = useCallback(async (before = null) => {
    setLoading(true)
    setError('')
    try {
      const page = await loadGsrLog(objectId, { itemId, beforeId: before })
      setItems((prev) => (before ? [...prev, ...page] : page))
      setDone(page.length < GSR_LOG_PAGE)
    } catch (e) {
      setError(e?.message || String(e))
    } finally {
      setLoading(false)
    }
  }, [objectId, itemId])
  useEffect(() => { more(null) }, [more])
  return (
    <>
      {error && <p className="gsr-err">История не загрузилась: {error}</p>}
      <ul className="gsr-hist">
        {items.map((e) => {
          const d = describeGsrLog(e)
          const showSubject = d.subject && (!itemId || e.entity === 'contractor')
          const openable = onOpenItem && e.item_id && (!canOpen || canOpen(e.item_id))
          return (
            <li key={e.id}>
              <span className="gsr-hist-when gsr-num">{fmtLogTime(e.changed_at)}</span>
              <span>
                <span className="gsr-hist-title">{d.title}</span>
                {showSubject && (
                  <>
                    {' · '}
                    {openable
                      ? <button type="button" className="gsr-link-btn gsr-hist-subj" onClick={() => onOpenItem(e.item_id)}>{d.subject}</button>
                      : <span className="gsr-hist-subj">{d.subject}</span>}
                  </>
                )}
                {d.lines.map((l, i) => <div key={i} className="gsr-hist-line gsr-num">{l}</div>)}
                <div className="gsr-hist-who">{e.changed_by_name || '—'}</div>
              </span>
            </li>
          )
        })}
        {!items.length && !loading && !error && <li className="gsr-none">Изменений пока нет.</li>}
      </ul>
      {loading && <p className="gsr-hint">Загрузка истории…</p>}
      {!done && !loading && items.length > 0 && (
        <button type="button" className="gsr-btn" onClick={() => more(items[items.length - 1]?.id)}>Показать ещё</button>
      )}
    </>
  )
}

export function GsrLogDialog({ objectId, tree, onClose, onOpenItem }) {
  return (
    <GsrModal
      title="История изменений ГПР"
      crumbs={<div className="gsr-crumbs"><IconHistory size={12} />ГПР</div>}
      onClose={onClose}
    >
      <div className="gsr-sec">
        <GsrLogList objectId={objectId} onOpenItem={onOpenItem} canOpen={(id) => tree.byId.has(id)} />
      </div>
    </GsrModal>
  )
}

// ── Новая позиция ────────────────────────────────────────────────────────────────────────────────────
export function GsrNewItemDialog({ objectId, tree, parentId = null, onClose, onCreated }) {
  const parent = parentId ? tree.byId.get(parentId) : null
  const [form, setForm] = useState({ name: '', code: '', start: '', end: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (patch) => setForm((f) => ({ ...f, ...patch }))
  const invalid = !form.name.trim() || badRange(form.start, form.end)
  const submit = async (e) => {
    e?.preventDefault()
    if (invalid || busy) return
    setBusy(true)
    setError('')
    try {
      const row = await createGsrItem(objectId, {
        parent_id: parentId, sort_order: nextSortOrder(tree, parentId), name: form.name.trim(), code: form.code.trim() || null,
        customer_start: dateOrNull(form.start), customer_end: dateOrNull(form.end),
      })
      await onCreated(row)
    } catch (err) {
      setError(gsrErrorText(err))
      setBusy(false)
    }
  }
  return (
    <GsrModal
      title={parent ? 'Новая подпозиция' : 'Новая позиция'}
      crumbs={<div className="gsr-crumbs">{parent ? `В группе: ${parent.name}` : 'Верхний уровень ГПР'}</div>}
      size="narrow"
      onClose={onClose}
      footer={(
        <>
          <span className="gsr-sp" />
          <button type="button" className="gsr-btn" onClick={onClose}>Отмена</button>
          <button type="submit" form="gsr-new-item" className="gsr-btn is-primary" disabled={invalid || busy}>{busy ? 'Добавляем…' : 'Добавить'}</button>
        </>
      )}
    >
      <form id="gsr-new-item" className="gsr-form gsr-sec" onSubmit={submit}>
        <label className="gsr-form-row">
          <span>Наименование</span>
          <input className="gsr-input" value={form.name} maxLength={2000} autoFocus onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label className="gsr-form-row">
          <span>Шифр (необязательно)</span>
          <input className="gsr-input gsr-code-input" value={form.code} maxLength={60} onChange={(e) => set({ code: e.target.value })} />
        </label>
        <div className="gsr-form-2">
          <label className="gsr-form-row">
            <span>Начало заказчика</span>
            <input type="date" className="gsr-input" value={form.start} onChange={(e) => set({ start: e.target.value })} />
          </label>
          <label className="gsr-form-row">
            <span>Окончание заказчика</span>
            <input type="date" className={`gsr-input${badRange(form.start, form.end) ? ' is-invalid' : ''}`} value={form.end} onChange={(e) => set({ end: e.target.value })} />
          </label>
        </div>
        <p className="gsr-hint">Одна дата — веха. Сроки станут и исходным графиком позиции.</p>
        {badRange(form.start, form.end) && <p className="gsr-err">Окончание раньше начала.</p>}
        {error && <p className="gsr-err">{error}</p>}
      </form>
    </GsrModal>
  )
}

// ── Название новой группы («Выбрать» → «Сгруппировать») ─────────────────────────────────────────────
export function GsrNameDialog({ title, count, onClose, onSubmit }) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async (e) => {
    e?.preventDefault()
    if (!name.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      await onSubmit(name.trim())
    } catch (err) {
      setError(gsrErrorText(err))
      setBusy(false)
    }
  }
  return (
    <GsrModal
      title={title}
      size="narrow"
      onClose={onClose}
      footer={(
        <>
          <span className="gsr-sp" />
          <button type="button" className="gsr-btn" onClick={onClose}>Отмена</button>
          <button type="submit" form="gsr-name" className="gsr-btn is-primary" disabled={!name.trim() || busy}>{busy ? 'Группируем…' : 'Сгруппировать'}</button>
        </>
      )}
    >
      <form id="gsr-name" className="gsr-form gsr-sec" onSubmit={submit}>
        <label className="gsr-form-row">
          <span>Название группы</span>
          <input className="gsr-input" value={name} maxLength={2000} autoFocus onChange={(e) => setName(e.target.value)} />
        </label>
        <p className="gsr-hint">В группу войдут выбранные позиции ({count}), группа встанет на место первой из них.</p>
        {error && <p className="gsr-err">{error}</p>}
      </form>
    </GsrModal>
  )
}

// ── Подтверждение (с выбором варианта или без) ─────────────────────────────────────────────────────
// choices: [{ value, label }] — радиокнопки; onConfirm(value).
export function GsrConfirmDialog({ title, text, choices = null, confirmLabel = 'Удалить', danger = true, onClose, onConfirm }) {
  const [choice, setChoice] = useState(choices?.[0]?.value ?? null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const go = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await onConfirm(choice)
    } catch (err) {
      setError(gsrErrorText(err))
      setBusy(false)
    }
  }
  return (
    <GsrModal
      title={title}
      size="narrow"
      onClose={onClose}
      footer={(
        <>
          <span className="gsr-sp" />
          <button type="button" className="gsr-btn" onClick={onClose}>Отмена</button>
          <button type="button" className={`gsr-btn ${danger ? 'is-danger' : 'is-primary'} keep-tx`} disabled={busy} onClick={go}>
            <span className="gsr-tx">{busy ? 'Выполняем…' : confirmLabel}</span>
          </button>
        </>
      )}
    >
      <div className="gsr-sec">
        {text && <p style={{ margin: 0 }}>{text}</p>}
        {choices && (
          <div className="gsr-choice" role="radiogroup" style={{ marginTop: text ? 10 : 0 }}>
            {choices.map((c) => (
              <label key={c.value}>
                <input type="radio" name="gsr-choice" checked={choice === c.value} onChange={() => setChoice(c.value)} />
                <span>{c.label}</span>
              </label>
            ))}
          </div>
        )}
        {error && <p className="gsr-err">{error}</p>}
      </div>
    </GsrModal>
  )
}

// ── «В группу…» ──────────────────────────────────────────────────────────────────────────────────────
// Куда можно перенести: не сама позиция и не её подпозиции; ветка после переноса — не глубже 8 уровней.
function branchHeight(n) {
  return n.kids.reduce((m, k) => Math.max(m, 1 + branchHeight(k)), 0)
}
export function moveTargets(tree, node) {
  const below = branchHeight(node)
  const banned = new Set()
  const mark = (n) => { banned.add(n.id); n.kids.forEach(mark) }
  mark(node)
  return tree.list.filter((n) => !banned.has(n.id) && n.level + 1 + below <= 7)
}

export function GsrMoveDialog({ tree, node, onClose, onMove }) {
  const current = node.parent ? node.parent.id : ''
  const [target, setTarget] = useState(current)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const options = useMemo(() => moveTargets(tree, node).map((n) => ({
    value: n.id, label: [n.code, n.name].filter(Boolean).join(' '), level: n.level,
  })), [tree, node])
  const renderOption = (o) => (
    <span className="fdrop-option-text" style={{ paddingLeft: (o.level || 0) * 12 }}>{o.label}</span>
  )
  const go = async () => {
    if (busy) return
    if ((target || '') === current) { onClose(); return }
    setBusy(true)
    setError('')
    try {
      await onMove(target || null)
    } catch (err) {
      setError(gsrErrorText(err))
      setBusy(false)
    }
  }
  const path = target ? [...nodePath(tree.byId.get(target)), tree.byId.get(target)].filter(Boolean) : []
  return (
    <GsrModal
      title="Перенести в группу"
      crumbs={<div className="gsr-crumbs">{node.name}</div>}
      size="narrow"
      onClose={onClose}
      footer={(
        <>
          <span className="gsr-sp" />
          <button type="button" className="gsr-btn" onClick={onClose}>Отмена</button>
          <button type="button" className="gsr-btn is-primary" disabled={busy} onClick={go}>{busy ? 'Переносим…' : 'Перенести'}</button>
        </>
      )}
    >
      <div className="gsr-form gsr-sec">
        <div className="gsr-form-row">
          <span>Группа</span>
          <FilterDropdown
            label="" searchable searchPlaceholder="Шифр или наименование…" allLabel="Верхний уровень"
            value={target} onChange={(v) => setTarget(v || '')} options={options} renderOption={renderOption}
          />
        </div>
        <p className="gsr-hint">
          {target ? `Позиция встанет последней в «${path.map((p) => p.name).join(' › ')}».` : 'Позиция встанет последней на верхнем уровне.'}
          {' '}Позиция с подпозициями переносится вместе с ними.
        </p>
        {error && <p className="gsr-err">{error}</p>}
      </div>
    </GsrModal>
  )
}

// Подпись срока «дд.мм.гггг — дд.мм.гггг» из черновиков ISO.
export const isoRangeText = (a, b) => `${fmtDay(dayOf(a))} — ${fmtDay(dayOf(b))}`

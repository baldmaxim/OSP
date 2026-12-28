// ГПР объекта — форма линии подрядчика в окне позиции (только администратор): тендер этого объекта (победитель встаёт
// подрядчиком), подрядчик из реестра контрагентов (поиск по названию, ИНН и «№») или названием вручную, сроки, примечание.
// Справочники читаются при открытии формы. Имя подрядчика и «№ тендера» база хранит слепком (их ставит триггер по id).
import { useEffect, useMemo, useState } from 'react'
import FilterDropdown from '../FilterDropdown'
import { fetchPickerCounterparties } from '../../services/counterpartyPicker'
import { useFormerNames } from '../../hooks/useFormerNames'
import { counterpartyNumbers } from '../../utils/counterpartyFilters'
import { counterpartyOptionMeta, counterpartyPickerOptions, filterCounterpartyOptions, isPickableCounterparty } from '../../utils/counterpartyPicker'
import { createGsrContractor, loadGsrTenderPickers, updateGsrContractor } from '../../services/objectGsr'
import { isoOf } from '../../utils/objectGsr'
import { badRange, dateOrNull, gsrErrorText } from './ObjectGsrDialogs'

const tenderTitle = (t) => {
  const d = String(t.work_description || '').replace(/\s+/g, ' ').trim()
  return `№ ${t.public_tender_number ?? '—'}${d ? ` · ${d.length > 90 ? `${d.slice(0, 88)}…` : d}` : ''}`
}

function CounterpartyOption(option) {
  const meta = counterpartyOptionMeta(option)
  return (
    <span className="fdrop-option-text gsr-cp-option">
      <span>{option.label}</span>
      {meta && <span className="gsr-cp-option-meta">{meta}</span>}
    </span>
  )
}

// k — линия подрядчика (узел дерева) или null для новой; draftDates — несохранённые даты из окна позиции.
export default function ObjectGsrContractorForm({ objectId, node, k = null, draftDates = null, onCancel, onSaved }) {
  const [pickers, setPickers] = useState(null)
  const [cps, setCps] = useState(null)
  const [cpFailed, setCpFailed] = useState(false)
  const [form, setForm] = useState(() => ({
    tenderId: k?.tenderId || '',
    tenderLabel: k?.tender || '',
    cpId: k?.counterpartyId || '',
    cpName: k && !k.counterpartyId ? k.name : '',
    start: draftDates?.start_date ?? (k ? isoOf(k.s) : isoOf(node.cs)) ?? '',
    end: draftDates?.end_date ?? (k ? isoOf(k.e) : isoOf(node.ce ?? node.cs)) ?? '',
    note: k?.note || '',
  }))
  const [autoCp, setAutoCp] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (patch) => setForm((f) => ({ ...f, ...patch }))

  useEffect(() => {
    let alive = true
    loadGsrTenderPickers(objectId).then((p) => { if (alive) setPickers(p) }).catch(() => { if (alive) setPickers({ tenders: [], winners: [], winnerNames: new Map() }) })
    fetchPickerCounterparties()
      .then((rows) => { if (alive) setCps(rows || []) })
      .catch(() => { if (alive) { setCps([]); setCpFailed(true) } })
    return () => { alive = false }
  }, [objectId])

  const tenderOptions = useMemo(() => {
    const list = (pickers?.tenders || []).map((t) => ({ value: t.id, label: tenderTitle(t), short: `№ ${t.public_tender_number ?? '—'}` }))
    if (form.tenderId && !list.some((o) => o.value === form.tenderId)) list.unshift({ value: form.tenderId, label: form.tenderLabel || 'Тендер', short: form.tenderLabel })
    return list
  }, [pickers, form.tenderId, form.tenderLabel])

  const formerNames = useFormerNames(!!cps)
  const cpOptions = useMemo(() => {
    const all = cps || []
    const opts = counterpartyPickerOptions(all.filter(isPickableCounterparty), counterpartyNumbers(all), formerNames)
    // Выбранный (или победитель тендера) не из «Активных» реестра — всё равно показать его название.
    if (form.cpId && !opts.some((o) => o.value === form.cpId)) {
      const name = all.find((c) => c.id === form.cpId)?.name || pickers?.winnerNames?.get(form.cpId) || k?.name || 'Контрагент'
      opts.unshift({ value: form.cpId, label: name, inn: '', no: null, text: '' })
    }
    return opts
  }, [cps, form.cpId, pickers, k, formerNames])

  const winnersOf = (tenderId) => (pickers?.winners || []).filter((w) => w.tender_id === tenderId && w.counterparty_id)

  const pickTender = (id) => {
    const opt = tenderOptions.find((o) => o.value === id)
    const patch = { tenderId: id || '', tenderLabel: id ? (opt?.short || '') : '' }
    const ws = id ? winnersOf(id) : []
    // Победитель — подрядчиком по умолчанию, если подрядчик не выбран вручную.
    if (ws.length && (!form.cpId || autoCp) && !form.cpName.trim()) {
      patch.cpId = ws[0].counterparty_id
      setAutoCp(true)
    } else if (!id && autoCp) {
      patch.cpId = ''
      setAutoCp(false)
    }
    set(patch)
  }

  const multiWinners = form.tenderId ? winnersOf(form.tenderId).length > 1 : false
  const hasWho = !!(form.cpId || form.cpName.trim() || form.tenderId)
  const rangeBad = badRange(form.start, form.end)
  const invalid = !hasWho || rangeBad

  const save = async () => {
    if (invalid || busy) return
    setBusy(true)
    setError('')
    const cpOption = cpOptions.find((o) => o.value === form.cpId)
    const cpName = form.cpId ? (cpOption?.name || cpOption?.label || null) : (form.cpName.trim() || null)
    const fields = {
      counterparty_id: form.cpId || null,
      counterparty_name: cpName,
      tender_id: form.tenderId || null,
      tender_label: form.tenderId ? (form.tenderLabel || null) : null,
      start_date: dateOrNull(form.start),
      end_date: dateOrNull(form.end),
      note: form.note.trim() || null,
    }
    try {
      if (k) await updateGsrContractor(k.id, fields)
      else await createGsrContractor(objectId, node.id, { ...fields, sort_order: node.ctrs.reduce((m, c) => Math.max(m, c.sortOrder || 0), 0) + 1 })
      await onSaved(k?.id || null)
    } catch (err) {
      setError(gsrErrorText(err))
      setBusy(false)
    }
  }

  return (
    <div className="gsr-ctr-form">
      <div className="gsr-form-row">
        <span>Тендер объекта</span>
        <FilterDropdown
          label="" searchable searchPlaceholder="Номер или описание тендера…"
          allLabel={pickers ? '— Без тендера —' : 'Загрузка тендеров…'}
          value={form.tenderId} onChange={(v) => pickTender(v || '')} options={tenderOptions} disabled={!pickers}
        />
      </div>
      <div className="gsr-form-row">
        <span>Подрядчик</span>
        <FilterDropdown
          label="" searchable searchPlaceholder="Название, ИНН или №"
          allLabel={cps ? 'Не выбран' : 'Загрузка контрагентов…'}
          value={form.cpId} onChange={(v) => { setAutoCp(false); set({ cpId: v || '', cpName: v ? '' : form.cpName }) }}
          options={cpOptions} filterOptions={filterCounterpartyOptions} renderOption={CounterpartyOption} disabled={!cps}
        />
        {multiWinners && <span className="gsr-hint">У тендера несколько победителей — подставлен первый, выберите нужного.</span>}
        {cpFailed && <span className="gsr-hint">Реестр контрагентов не загрузился — укажите подрядчика названием.</span>}
      </div>
      {!form.cpId && (
        <label className="gsr-form-row">
          <span>Или названием, если подрядчика нет в реестре</span>
          <input className="gsr-input" value={form.cpName} maxLength={300} onChange={(e) => set({ cpName: e.target.value })} />
        </label>
      )}
      <div className="gsr-form-2">
        <label className="gsr-form-row">
          <span>Начало подрядчика</span>
          <input type="date" className="gsr-input" value={form.start} onChange={(e) => set({ start: e.target.value })} />
        </label>
        <label className="gsr-form-row">
          <span>Окончание подрядчика</span>
          <input type="date" className={`gsr-input${rangeBad ? ' is-invalid' : ''}`} value={form.end} onChange={(e) => set({ end: e.target.value })} />
        </label>
      </div>
      <label className="gsr-form-row">
        <span>Примечание</span>
        <textarea className="gsr-input" rows={2} value={form.note} maxLength={2000} onChange={(e) => set({ note: e.target.value })} />
      </label>
      {!hasWho && <p className="gsr-err" style={{ margin: 0 }}>Укажите подрядчика или тендер.</p>}
      {rangeBad && <p className="gsr-err" style={{ margin: 0 }}>Окончание раньше начала.</p>}
      {error && <p className="gsr-err" style={{ margin: 0 }}>{error}</p>}
      <div className="gsr-ctr-form-acts">
        <button type="button" className="gsr-btn" onClick={onCancel} disabled={busy}>Отмена</button>
        <button type="button" className="gsr-btn is-primary" onClick={save} disabled={invalid || busy}>
          {busy ? 'Сохраняем…' : k ? 'Сохранить подрядчика' : 'Добавить подрядчика'}
        </button>
      </div>
    </div>
  )
}

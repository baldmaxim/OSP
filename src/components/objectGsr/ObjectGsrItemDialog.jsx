// ГПР объекта — окно позиции по нажатию на строку: путь, шифр, наименование, сроки заказчика и исходный график
// («сдвинуто на N дн.»), подрядчики (тендер — ссылкой на карточку, отклонение начала и окончания), подпись, история.
// Администратор правит всё: даты — черновиком, запись по «Сохранить» (только изменённые поля); подрядчики — своей формой;
// «Сделать текущие сроки исходными», «Подпозиция», «В группу…», ↑/↓, «Удалить». Права проверяет база (is_admin).
import { Suspense, lazy, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  contractorDeviation, contractorSegments, customerSegments, dayOf, daysWord, fmtDay, isoOf, lineDots, moveWithinSiblings, nodePath, plural,
  signedDays, siblingsOf, ungroupPlan,
} from '../../utils/objectGsr'
import { applyGsrPlacement, deleteGsrContractor, deleteGsrItem, updateGsrContractor, updateGsrItem } from '../../services/objectGsr'
import {
  IconArrowDown, IconArrowUp, IconArrowUpRight, IconBaseline, IconChevronRight, IconFolder, IconHistory, IconLink, IconPencil,
  IconShift, IconSubItem, IconTrash,
} from '../icons/ActionIcons'
import { GsrConfirmDialog, GsrLogList, GsrModal, GsrMoveDialog, badRange, dateOrNull, gsrErrorText } from './ObjectGsrDialogs'

// Форма подрядчика — только администратору и по нажатию: выбор контрагента (поиск по реестру) грузится с ней.
const ObjectGsrContractorForm = lazy(() => import('./ObjectGsrContractorForm'))
const FormFallback = () => <p className="gsr-hint">Открываем форму…</p>

const ITEM_KEYS = ['pos_no', 'work_type', 'code', 'name', 'caption', 'customer_start', 'customer_end', 'baseline_start', 'baseline_end']
const TEXT_KEYS = new Set(['pos_no', 'work_type', 'code', 'name', 'caption'])
const norm = (k, v) => {
  if (v === null || v === undefined) return ''
  return TEXT_KEYS.has(k) ? String(v).trim() : String(v)
}

function serverItem(n) {
  return {
    pos_no: n.posNo || '', work_type: n.workType || '', code: n.code || '', name: n.name || '', caption: n.caption || '',
    customer_start: isoOf(n.cs) || '', customer_end: isoOf(n.ce) || '',
    baseline_start: isoOf(n.bs) || '', baseline_end: isoOf(n.be) || '',
  }
}

const dur = (s, e) => (s !== null && e !== null ? <span className="gsr-dur gsr-num">{e - s + 1} {daysWord(e - s + 1)}</span> : null)

function DevBadge({ days }) {
  if (days === null || days === undefined) return null
  if (days > 0) return <span className="gsr-badge-late gsr-num"><IconArrowUpRight size={13} />+{days} {daysWord(days)}</span>
  if (days < 0) return <span className="gsr-badge-early gsr-num">{signedDays(days)} {daysWord(days)}</span>
  return <span className="gsr-badge-early">в срок</span>
}

// Мини-диаграмма позиции: заказчик (с исходным графиком), исходный, подрядчики — на своей шкале в %.
function MiniChart({ n }) {
  const pts = [n.cs, n.ce, n.bs, n.be, ...n.ctrs.flatMap((k) => [k.s, k.e])].filter((v) => v !== null && v !== undefined)
  if (!pts.length || n.cs === null || n.ce === null) return null
  const a = Math.min(...pts)
  const b = Math.max(...pts)
  const span = Math.max(1, b - a + 1)
  const pc = (d) => `${((d - a) / span) * 100}%`
  const wpc = (s, e) => `${Math.max(1, ((e - s + 1) / span) * 100)}%`
  // !!: без сдвига (0) React вывел бы «0», и подписи мини-диаграммы съезжали на столбец (до 15.12.2026).
  const shifted = !!(n.shiftS || n.shiftE) && n.bs !== null && n.be !== null
  const cust = customerSegments(n)
  const custDots = lineDots(cust, n.cs, n.ce)
  return (
    <div className="gsr-mini" aria-hidden="true">
      <div className="gsr-k">Заказчик</div>
      <div className="gsr-mini-tr">
        {cust.map((s, i) => <div key={`${s.kind}${s.a}`} className={`gsr-b gsr-ln is-${s.kind}${custDots[i]}`} style={{ left: pc(s.a), width: wpc(s.a, s.b) }} />)}
      </div>
      {shifted && (
        <>
          <div className="gsr-k">Исходный</div>
          <div className="gsr-mini-tr"><div className="gsr-b gsr-ln is-base dot-s dot-e" style={{ left: pc(n.bs), width: wpc(n.bs, n.be) }} /></div>
        </>
      )}
      {n.ctrs.map((k) => {
        const segs = contractorSegments(n, k)
        const dots = lineDots(segs)
        return (
          <span key={k.id} style={{ display: 'contents' }}>
            <div className="gsr-k" title={k.name || k.tender}>{k.name || k.tender || 'Подрядчик'}</div>
            <div className="gsr-mini-tr">
              <div className="gsr-b is-win" style={{ left: pc(n.cs), width: wpc(n.cs, n.ce) }} />
              {segs.map((s, j) => (
                <div
                  key={s.kind}
                  className={`gsr-b gsr-ln is-${s.kind}${dots[j]}`}
                  style={{ left: pc(s.a), width: wpc(s.a, s.b) }}
                />
              ))}
            </div>
          </span>
        )
      })}
      <div className="gsr-mini-ax gsr-num"><span>{fmtDay(a)}</span><span>{fmtDay(b)}</span></div>
    </div>
  )
}

// Узел для мини-диаграммы администратора — с датами черновика (несохранённые сроки видны сразу).
function draftNode(n, get, ctrGet) {
  const cs = dayOf(get('customer_start'))
  const ce = dayOf(get('customer_end'))
  const bs = dayOf(get('baseline_start'))
  const be = dayOf(get('baseline_end'))
  return {
    ...n, cs, ce, bs, be,
    due: ce ?? cs,
    shiftS: cs !== null && bs !== null ? cs - bs : 0,
    shiftE: ce !== null && be !== null ? ce - be : 0,
    ctrs: n.ctrs.map((k) => ({ ...k, s: dayOf(ctrGet(k, 'start_date')), e: dayOf(ctrGet(k, 'end_date')) })),
  }
}

function TenderRef({ k }) {
  if (!k.tender && !k.tenderId) return null
  const text = `Тендер ${k.tender || ''}`.trim()
  if (!k.tenderId) return <span className="gsr-num" title="Тендер удалён — номер сохранён">{text}</span>
  return <Link className="gsr-tender gsr-num" to={`/tenders/${k.tenderId}`} title="Открыть тендер"><IconLink size={13} />{text}</Link>
}

const countBranch = (n) => n.kids.reduce((a, k) => a + 1 + countBranch(k), 0)

// positions: false — база ещё без 20270321: полей «№ п/п» и «Вид работ» у администратора нет (записать их негде).
export default function ObjectGsrItemDialog({ objectId, tree, nodeId, hue = null, admin, positions = true, initialHistory = false, onClose, reload, notify, onAddChild }) {
  const node = tree.byId.get(nodeId) || null
  const [draft, setDraft] = useState({})
  const [ctrDraft, setCtrDraft] = useState({})
  const [showHist, setShowHist] = useState(initialHistory)
  const [histKey, setHistKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ctrForm, setCtrForm] = useState(null) // { id: null } — новый подрядчик, { id } — правка
  const [sub, setSub] = useState(null) // 'move' | 'delete' | { ctrDelete: id }

  // Позицию удалили (другой администратор или «Разгруппировать») — окно закрывается.
  useEffect(() => { if (!node) onClose() }, [node, onClose])

  const server = useMemo(() => (node ? serverItem(node) : null), [node])
  const val = (k) => (Object.hasOwn(draft, k) ? draft[k] : server?.[k] ?? '')
  const setVal = (k, v) => setDraft((d) => ({ ...d, [k]: v }))

  const itemPatch = useMemo(() => {
    if (!server) return {}
    const out = {}
    for (const k of ITEM_KEYS) {
      if (!Object.hasOwn(draft, k)) continue
      if (norm(k, draft[k]) === norm(k, server[k])) continue
      out[k] = k === 'name' ? String(draft[k]).trim() : TEXT_KEYS.has(k) ? (String(draft[k]).trim() || null) : dateOrNull(draft[k])
    }
    return out
  }, [draft, server])

  const ctrPatches = useMemo(() => {
    if (!node) return []
    const out = []
    for (const k of node.ctrs) {
      const d = ctrDraft[k.id]
      if (!d) continue
      const patch = {}
      if (Object.hasOwn(d, 'start_date') && (d.start_date || '') !== (isoOf(k.s) || '')) patch.start_date = dateOrNull(d.start_date)
      if (Object.hasOwn(d, 'end_date') && (d.end_date || '') !== (isoOf(k.e) || '')) patch.end_date = dateOrNull(d.end_date)
      if (Object.keys(patch).length) out.push([k.id, patch])
    }
    return out
  }, [ctrDraft, node])

  if (!node) return null

  const dirty = Object.keys(itemPatch).length > 0 || ctrPatches.length > 0
  const path = nodePath(node)
  const sibs = siblingsOf(tree, node)
  const idx = sibs.indexOf(node)
  const isGroup = node.isGroup
  const ms = node.isMilestone
  // У группы — только если подрядчики заданы ей самой; у вехи зрителю пустой раздел не нужен.
  const showContractors = node.ctrs.length > 0 || (!isGroup && (!ms || admin))

  const ctrVal = (k, key) => {
    const d = ctrDraft[k.id]
    if (d && Object.hasOwn(d, key)) return d[key]
    return (key === 'start_date' ? isoOf(k.s) : isoOf(k.e)) || ''
  }
  const setCtrVal = (id, key, v) => setCtrDraft((all) => ({ ...all, [id]: { ...(all[id] || {}), [key]: v } }))

  const nameBad = admin && !String(val('name')).trim()
  const custBad = badRange(val('customer_start'), val('customer_end'))
  const ctrBad = node.ctrs.some((k) => badRange(ctrVal(k, 'start_date'), ctrVal(k, 'end_date')))
  const invalid = nameBad || custBad || ctrBad

  const confirmDiscard = () => !dirty || window.confirm('Есть несохранённые изменения. Продолжить без сохранения?')
  const close = () => { if (confirmDiscard()) onClose() }

  const run = async (fn, done) => {
    setBusy(true)
    setError('')
    try {
      await fn()
      await reload()
      if (done) done()
    } catch (e) {
      setError(gsrErrorText(e))
      await reload().catch(() => {})
    } finally {
      setBusy(false)
    }
  }

  // Сохранение — несколько запросов (позиция, подрядчики): при ошибке посередине ГПР перечитывается, черновик остаётся.
  const save = () => {
    if (invalid || !dirty || busy) return
    run(async () => {
      if (Object.keys(itemPatch).length) await updateGsrItem(node.id, itemPatch)
      for (const [id, patch] of ctrPatches) await updateGsrContractor(id, patch)
    }, () => { setDraft({}); setCtrDraft({}); setHistKey((x) => x + 1); notify('Сохранено'); onClose() })
  }

  const makeBaseline = () => {
    setDraft((d) => ({ ...d, baseline_start: val('customer_start'), baseline_end: val('customer_end') }))
  }
  const baselineSame = (val('baseline_start') || '') === (val('customer_start') || '') && (val('baseline_end') || '') === (val('customer_end') || '')

  const move = (dir) => {
    const updates = moveWithinSiblings(tree, node.id, dir)
    if (!updates.length) return
    run(() => applyGsrPlacement(updates))
  }

  const kidsCount = countBranch(node)

  // ── Шапка ──
  const crumbs = (
    <div className="gsr-crumbs">
      {['ГПР', ...path.map((p) => (p.name.length > 42 ? `${p.name.slice(0, 40)}…` : p.name))].map((t, i) => (
        <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {i > 0 && <IconChevronRight size={12} />}{t}
        </span>
      ))}
    </div>
  )
  // № п/п, шифр и вид работ (если он не совпадает с шифром) — как в графике договора: «№ 66 · 06.02-24».
  const refText = [node.posNo && `№ ${node.posNo}`, node.code, node.workType && node.workType !== node.code && `вид ${node.workType}`]
    .filter(Boolean).join(' · ')
  const title = (
    <>
      {!admin && refText && <span className="gsr-code gsr-num">{refText}</span>}
      {admin ? (isGroup ? 'Группа' : ms ? 'Веха' : 'Позиция') : node.name}
    </>
  )
  const headExtra = admin ? (
    <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
      {positions && (
        <input
          className="gsr-input gsr-pos-input" value={val('pos_no')} maxLength={50} placeholder="№ п/п" aria-label="№ п/п"
          title="№ п/п в графике договора" onChange={(e) => setVal('pos_no', e.target.value)}
        />
      )}
      <input
        className="gsr-input gsr-code-input" value={val('code')} maxLength={60} placeholder="Шифр" aria-label="Шифр"
        title="N по расчёту стоимости (шифр)" onChange={(e) => setVal('code', e.target.value)}
      />
      {positions && (
        <input
          className="gsr-input gsr-code-input" value={val('work_type')} maxLength={300} placeholder="Вид работ" aria-label="Вид работ"
          title="Вид работ в графике договора" onChange={(e) => setVal('work_type', e.target.value)}
        />
      )}
      <input
        className={`gsr-input${nameBad ? ' is-invalid' : ''}`} style={{ flex: '1 1 14rem' }} value={val('name')} maxLength={2000}
        aria-label="Наименование" placeholder="Наименование" onChange={(e) => setVal('name', e.target.value)}
      />
    </div>
  ) : null
  const headActs = (
    <button
      type="button" className="gsr-ibtn" title="История изменений" aria-label="История изменений" aria-pressed={showHist}
      onClick={() => setShowHist((v) => !v)}
    >
      <IconHistory size={16} />
    </button>
  )

  // ── Сроки заказчика ──
  let datesSec
  if (admin) {
    const kidsS = isGroup ? Math.min(...node.kids.map((k) => k.S).filter((v) => v !== null), Infinity) : null
    const kidsE = isGroup ? Math.max(...node.kids.map((k) => k.E ?? k.S).filter((v) => v !== null), -Infinity) : null
    datesSec = (
      <div className="gsr-sec">
        <div className="gsr-sec-h">Сроки заказчика</div>
        <div className="gsr-fld">
          <span className="gsr-k0" /><span className="gsr-kh">Начало</span><span className="gsr-kh">Окончание</span>
          <span className="gsr-k">{isGroup ? 'Свои даты группы' : 'Текущие'}</span>
          <input type="date" className="gsr-input" aria-label="Начало заказчика" value={val('customer_start')} onChange={(e) => setVal('customer_start', e.target.value)} />
          <input type="date" className={`gsr-input${custBad ? ' is-invalid' : ''}`} aria-label="Окончание заказчика" value={val('customer_end')} onChange={(e) => setVal('customer_end', e.target.value)} />
          {!isGroup && (
            <>
              <span className="gsr-k">Исходные</span>
              <input type="date" className="gsr-input" aria-label="Исходное начало" value={val('baseline_start')} onChange={(e) => setVal('baseline_start', e.target.value)} />
              <input type="date" className="gsr-input" aria-label="Исходное окончание" value={val('baseline_end')} onChange={(e) => setVal('baseline_end', e.target.value)} />
            </>
          )}
        </div>
        {custBad && <p className="gsr-err">Окончание раньше начала.</p>}
        {isGroup ? (
          <p className="gsr-hint">
            Пусто — полоса группы по подпозициям{Number.isFinite(kidsS) ? `: ${fmtDay(kidsS)} — ${fmtDay(Number.isFinite(kidsE) ? kidsE : kidsS)}` : ''}.
          </p>
        ) : (
          <>
            <p className="gsr-hint">Одна дата — веха. Исходный график — договорной: обычная правка сроков его не меняет.</p>
            <div style={{ marginTop: 8 }}>
              <button type="button" className="gsr-btn keep-tx" disabled={baselineSame} onClick={makeBaseline} title="Например, после дополнительного соглашения">
                <IconBaseline size={16} /><span className="gsr-tx">Сделать текущие сроки исходными</span>
              </button>
            </div>
            <MiniChart n={draftNode(node, val, ctrVal)} />
          </>
        )}
      </div>
    )
  } else {
    const shifted = !isGroup && !!(node.shiftS || node.shiftE) && node.bs !== null && node.be !== null
    const shiftDays = node.shiftE || node.shiftS
    datesSec = (
      <div className="gsr-sec">
        <div className="gsr-sec-h">Сроки заказчика</div>
        <div className="gsr-dates">
          <span className="gsr-k">{ms ? 'Веха' : 'Начало — окончание'}</span>
          <span className="gsr-v gsr-num">
            {node.S === null ? <span className="gsr-none">не заданы</span> : ms ? fmtDay(node.msDay) : <>{fmtDay(node.S)} — {fmtDay(node.E ?? node.S)}{dur(node.S, node.E ?? node.S)}</>}
          </span>
          {shifted && (
            <>
              <span className="gsr-k">Исходный график</span>
              <span className="gsr-v gsr-num">
                {fmtDay(node.bs)} — {fmtDay(node.be)}
                <span className="gsr-shift"><IconShift size={13} />сдвинуто на {signedDays(shiftDays)} {daysWord(shiftDays)}</span>
              </span>
            </>
          )}
          {isGroup && (
            <>
              <span className="gsr-k">Подпозиций</span>
              <span className="gsr-v gsr-num">
                {node.leafN}
                {node.lateN > 0 && <> <span className="gsr-badge-late"><IconArrowUpRight size={13} />позже срока: {node.lateN}</span></>}
              </span>
            </>
          )}
        </div>
        {!isGroup && !ms && <MiniChart n={node} />}
      </div>
    )
  }

  // ── Подрядчики ──
  const ctrList = node.ctrs.map((k) => {
    if (ctrForm && ctrForm.id === k.id) {
      return (
        <Suspense key={k.id} fallback={<FormFallback />}>
          <ObjectGsrContractorForm
            objectId={objectId} node={node} k={k} draftDates={ctrDraft[k.id] || null}
            onCancel={() => setCtrForm(null)}
            onSaved={async () => {
              setCtrDraft((all) => { const next = { ...all }; delete next[k.id]; return next })
              setCtrForm(null)
              setHistKey((x) => x + 1)
              await reload()
              notify('Подрядчик сохранён')
            }}
          />
        </Suspense>
      )
    }
    const kd = { ...k, s: dayOf(ctrVal(k, 'start_date')), e: dayOf(ctrVal(k, 'end_date')) }
    const dv = contractorDeviation(node, kd)
    const bad = badRange(ctrVal(k, 'start_date'), ctrVal(k, 'end_date'))
    return (
      <div key={k.id} className="gsr-ctr">
        <i className="gsr-ctr-dot" />
        <div className="gsr-ctr-nm">{k.name || <span className="gsr-none">Подрядчик не выбран</span>}</div>
        <div><DevBadge days={dv.end} /></div>
        <div className="gsr-ctr-meta">
          <TenderRef k={k} />
          {!admin && <span className="gsr-num">{fmtDay(k.s)} — {fmtDay(k.e)}</span>}
          {dv.start ? <span className="gsr-num">начало {dv.start > 0 ? 'позже' : 'раньше'} на {Math.abs(dv.start)} {daysWord(dv.start)}</span> : null}
        </div>
        {k.note && <div className="gsr-ctr-note">{k.note}</div>}
        {admin && (
          <div className="gsr-ctr-dates">
            <input type="date" className="gsr-input" aria-label="Начало подрядчика" value={ctrVal(k, 'start_date')} onChange={(e) => setCtrVal(k.id, 'start_date', e.target.value)} />
            <input type="date" className={`gsr-input${bad ? ' is-invalid' : ''}`} aria-label="Окончание подрядчика" value={ctrVal(k, 'end_date')} onChange={(e) => setCtrVal(k.id, 'end_date', e.target.value)} />
            <span style={{ display: 'inline-flex', gap: 4 }}>
              <button type="button" className="gsr-ibtn" title="Сменить подрядчика, тендер или примечание" aria-label="Сменить подрядчика, тендер или примечание" disabled={busy} onClick={() => setCtrForm({ id: k.id })}>
                <IconPencil size={16} />
              </button>
              <button type="button" className="gsr-ibtn" title="Убрать подрядчика" aria-label="Убрать подрядчика" disabled={busy} onClick={() => setSub({ ctrDelete: k.id })}>
                <IconTrash size={16} />
              </button>
            </span>
          </div>
        )}
      </div>
    )
  })
  const contractorsSec = showContractors ? (
    <div className="gsr-sec">
      <div className="gsr-sec-h">
        Подрядчики{node.ctrs.length > 0 && <span className="gsr-num">{node.ctrs.length}</span>}
        <span className="gsr-sp" />
        {admin && !ctrForm && (
          <button type="button" className="gsr-btn keep-tx" disabled={busy} onClick={() => setCtrForm({ id: null })}>
            <span className="gsr-tx">+ Подрядчик</span>
          </button>
        )}
      </div>
      {ctrList.length ? ctrList : (!ctrForm && <div className="gsr-none">Не назначен</div>)}
      {ctrBad && <p className="gsr-err">У подрядчика окончание раньше начала.</p>}
      {ctrForm && ctrForm.id === null && (
        <Suspense fallback={<FormFallback />}>
          <ObjectGsrContractorForm
            objectId={objectId} node={node}
            onCancel={() => setCtrForm(null)}
            onSaved={async () => { setCtrForm(null); setHistKey((x) => x + 1); await reload(); notify('Подрядчик добавлен') }}
          />
        </Suspense>
      )}
    </div>
  ) : null

  // ── Подпись ──
  const captionSec = (
    <div className="gsr-sec">
      <div className="gsr-sec-h">Подпись</div>
      {admin ? (
        <textarea className="gsr-input" aria-label="Подпись" rows={3} maxLength={2000} value={val('caption')} onChange={(e) => setVal('caption', e.target.value)} />
      ) : node.caption ? <div className="gsr-caption">{node.caption}</div> : <div className="gsr-none">Нет</div>}
    </div>
  )

  const footer = admin ? (
    <>
      <button
        type="button" className="gsr-btn" disabled={busy || node.level >= 7} title={node.level >= 7 ? 'Не больше 8 уровней вложенности' : 'Добавить подпозицию'}
        aria-label="Подпозиция"
        onClick={() => { if (confirmDiscard()) onAddChild(node.id) }}
      >
        <IconSubItem size={16} /><span className="gsr-tx">Подпозиция</span>
      </button>
      <button type="button" className="gsr-btn" disabled={busy} onClick={() => setSub('move')} title="Перенести в другую группу" aria-label="В группу…">
        <IconFolder size={16} /><span className="gsr-tx">В группу…</span>
      </button>
      <button type="button" className="gsr-ibtn" disabled={busy || idx <= 0} onClick={() => move(-1)} aria-label="Выше" title="Выше"><IconArrowUp size={16} /></button>
      <button type="button" className="gsr-ibtn" disabled={busy || idx < 0 || idx >= sibs.length - 1} onClick={() => move(1)} aria-label="Ниже" title="Ниже"><IconArrowDown size={16} /></button>
      <button type="button" className="gsr-btn is-danger" disabled={busy} onClick={() => setSub('delete')} aria-label="Удалить" title="Удалить">
        <IconTrash size={16} /><span className="gsr-tx">Удалить</span>
      </button>
      <span className="gsr-sp" />
      <button type="button" className="gsr-btn" onClick={close}>Отмена</button>
      <button type="button" className="gsr-btn is-primary" disabled={!dirty || invalid || busy} onClick={save}>{busy ? 'Сохраняем…' : 'Сохранить'}</button>
    </>
  ) : null

  return (
    <>
      <GsrModal title={title} label={node.name} hue={hue} crumbs={crumbs} headExtra={headExtra} headActs={headActs} onClose={close} footer={footer}>
        {datesSec}
        {contractorsSec}
        {captionSec}
        {showHist && (
          <div className="gsr-sec">
            <div className="gsr-sec-h">История изменений</div>
            <GsrLogList key={histKey} objectId={objectId} itemId={node.id} />
          </div>
        )}
        {error && <p className="gsr-err">{error}</p>}
      </GsrModal>

      {sub === 'move' && (
        <GsrMoveDialog
          tree={tree} node={node} onClose={() => setSub(null)}
          onMove={async (parentId) => {
            const siblings = parentId ? tree.byId.get(parentId)?.kids || [] : tree.roots
            const sortOrder = siblings.filter((s) => s.id !== node.id).reduce((m, s) => Math.max(m, s.sortOrder), 0) + 1
            await applyGsrPlacement([{ id: node.id, parent_id: parentId, sort_order: sortOrder }])
            await reload()
            setSub(null)
            notify('Позиция перенесена')
          }}
        />
      )}
      {sub === 'delete' && (
        <GsrConfirmDialog
          title={isGroup ? 'Удалить группу' : 'Удалить позицию'}
          text={isGroup
            ? `«${node.name}» — в ней ${kidsCount} ${plural(kidsCount, 'подпозиция', 'подпозиции', 'подпозиций')}.`
            : `«${node.name}» удалится вместе с подрядчиками позиции. В истории ГПР запись останется.`}
          choices={isGroup ? [
            { value: 'lift', label: 'Поднять подпозиции на уровень выше, удалить только группу' },
            { value: 'all', label: `Удалить вместе с ${kidsCount} ${plural(kidsCount, 'подпозицией', 'подпозициями', 'подпозициями')}` },
          ] : null}
          onClose={() => setSub(null)}
          onConfirm={async (choice) => {
            // Не атомарно (подпозиции поднимаются по одной, потом удаляется группа): при ошибке — перечитать ГПР.
            try {
              if (isGroup && choice === 'lift') await applyGsrPlacement(ungroupPlan(tree, node.id))
              await deleteGsrItem(node.id)
            } catch (e) {
              await reload().catch(() => {})
              throw e
            }
            await reload()
            notify(isGroup ? 'Группа удалена' : 'Позиция удалена')
            onClose()
          }}
        />
      )}
      {sub && sub.ctrDelete && (
        <GsrConfirmDialog
          title="Убрать подрядчика"
          text={`${node.ctrs.find((k) => k.id === sub.ctrDelete)?.name || 'Подрядчик'} — линия подрядчика у позиции «${node.name}» удалится. В истории запись останется.`}
          confirmLabel="Убрать"
          onClose={() => setSub(null)}
          onConfirm={async () => {
            const id = sub.ctrDelete
            await deleteGsrContractor(id)
            setCtrDraft((all) => { const next = { ...all }; delete next[id]; return next })
            setHistKey((x) => x + 1)
            await reload()
            setSub(null)
            notify('Подрядчик убран')
          }}
        />
      )}
    </>
  )
}

// Окно строки сметы КП / ПЗ (13.11.2026 вместо панели справа). 27.11.2026 переделано (пользователь: «улучши визуальное
// оформление вкладки для внесения объёмов, она неудобная»; «не показываешь, что конкретно входит в позицию КП до
// перекидок относительно прямых затрат… сделать детальные данные мат и раб разбивки внутри позиций доступными при
// нажатии — окно сделай проработанным»):
//   • сверху — сводка строки одной полосой: объём (ГП и актуальный), цена, стоимость КП (материалы / работы), прямые
//     затраты (основные / вспомогательные материалы, работы) и наценка КП к ним, состояние распределения;
//   • вкладка «Объём и подрядчики» — актуальный объём и причина рядом с исходным, шкала распределения, таблица
//     распределений с объёмом и суммой, добавление (тендер, подрядчик-победитель, объём — по умолчанию весь остаток);
//     примечание и заливка («полностью забрано» / «частично забрано»); у администратора — цена;
//   • вкладка «Состав позиции» — ресурсы прямых затрат (мат / раб / суб-мат / суб-раб / комплекты: наименование, кол-во,
//     ед. изм., цена, сумма, примечание, источник цены), отбор «работы / материалы» и поиск, итоги; читается по запросу
//     (kp_estimate_rows.details, миграция 20270309);
//   • вкладка «История» — правки строки.
// Выбранная вкладка сохраняется при переходе ↑ ↓ к соседней строке. Всё сохраняется само.
// 09.12.2026 (владелец): без серых подсказок «Видят все, кто работает со сметой», «Пересчёт по РД, ведомость…» и «(если
// есть)» у тендера; единица — сразу за числом («2 570 м2», «2 778,88 ₽/м2»), в подписях её нет; объём в сводке — действующий
// (изменённый в окне — он же в столбце «Объём» таблицы), по КП — под ним; у стоимости КП материалы и работы — двумя
// строками разного цвета (как «мат» / «раб» в составе); «Паспорт и коэффициенты» сметы — во вкладке «Прямые затраты».
import { useEffect, useMemo, useState } from 'react'
import {
  FILL_COLORS, STATUS_LABELS, allocAmount, allocQty, allocationText, fillLabel, fmtMoney, fmtQty, hasVolume, isMoneyAlloc, isPosition,
  originalQty, pairKey, parseQtyInput, round2, round6, rowTotal, unitPrice,
} from '../../utils/kpEstimate'
import { describeLogEntry, fmtLogTime } from '../../utils/kpEstimateLog'
import { changePct, priceSourceText } from '../../utils/kpEstimatePrices'
import { Modal, SaveOnBlur, TenderContractorFields, qtyText } from './KpEstimateFields'

// Вкладка, открытая последней, — для соседних строк (↑ ↓) и следующего открытия окна.
let lastTab = 'main'

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const pctText = (v) => (v === null ? '' : `${v > 0 ? '+' : ''}${v.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} %`)
const plural = (n, one, few, many) => {
  const a = Math.abs(n) % 100
  const b = a % 10
  if (a > 10 && a < 20) return many
  if (b === 1) return one
  if (b >= 2 && b <= 4) return few
  return many
}

// Тип ресурса: подпись как в файлах выгрузки, полное значение — в подсказке.
const RES_TYPE_TITLE = {
  'раб': 'Работа (своими силами)',
  'мат': 'Материал',
  'суб-раб': 'Работа субподрядчика',
  'суб-мат': 'Материал субподрядчика',
  'раб-комп.': 'Работа — комплект',
  'мат-комп.': 'Материал — комплект',
  'работы': 'Работы (добавка ДС)',
  'материалы': 'Материалы (добавка ДС)',
}
const typeKey = (t) => String(t || '').toLowerCase().trim()
// Ссылка на источник цены — только http(s): состав пишется в базу и в обход разбора файлов (право правки сметы).
const safeUrl = (u) => (typeof u === 'string' && /^https?:\/\/[^\s]+$/i.test(u.trim()) ? u.trim() : null)
const isWorkRes = (t) => /^(суб-)?раб|^работ/.test(typeKey(t))

// Деньги частями: «мат. 1 000,00 · раб. 2 000,00» (пустые и нулевые части не пишутся).
const moneyParts = (list) => list.filter(([, v]) => v !== null && v !== undefined && v !== 0).map(([l, v]) => `${l} ${fmtMoney(v)}`).join(' · ')
const hasMoney = (v) => v !== null && v !== undefined && Number(v) !== 0
// Единица сразу за числом: «2 570 м2», «2 778,88 ₽/м2».
const Unit = ({ children }) => (children ? <span className="kpe-rd-u">{children}</span> : null)
// Материалы и работы стоимости КП — двумя строками, метками тех же цветов, что «мат» / «раб» в составе позиции.
function MatWork({ materials, works }) {
  if (!hasMoney(materials) && !hasMoney(works)) return null
  return (
    <span className="kpe-rd-mw">
      {hasMoney(materials) && <span className="kpe-rd-mw-line"><span className="kpe-rd-tag kpe-rd-tag--mat" title="Материалы">мат.</span><span className="kpe-rd-mw-v">{fmtMoney(materials)}</span></span>}
      {hasMoney(works) && <span className="kpe-rd-mw-line"><span className="kpe-rd-tag kpe-rd-tag--work" title="Работы">раб.</span><span className="kpe-rd-mw-v">{fmtMoney(works)}</span></span>}
    </span>
  )
}

// Карточка сводки строки. tone: kp — стоимость КП (акцент), pz — прямые затраты, распределение — по состоянию
// (full / partial / none / over), у каждой — свой цвет полосы слева, чтобы суммы не сливались (08.12.2026).
function Stat({ label, children, sub, hint, tone = '' }) {
  return (
    <div className={`kpe-rd-stat${tone ? ` kpe-rd-stat--${tone}` : ''}`} title={hint}>
      <span className="kpe-rd-stat-k">{label}</span>
      <span className="kpe-rd-stat-v">{children}</span>
      {sub ? <span className="kpe-rd-stat-sub">{sub}</span> : null}
    </div>
  )
}

// Новое распределение: тендер, подрядчик и объём (по умолчанию — весь свободный остаток) или сумма без объёма (09.12.2026,
// «добавь возможность забирать деньги без указания объёма»; по умолчанию — деньги остатка). Позиция без объёма — сразу
// суммой. Сумма — после миграции 20270314 (amountReady), без неё — только объём.
function AddAllocation({ pickers, freeQty, freeMoney, unit, existing, onAdd, amountReady, moneyFirst }) {
  const defQty = freeQty > 0 ? qtyText(freeQty) : ''
  const defMoney = freeMoney > 0 ? qtyText(round2(freeMoney)) : ''
  const [mode, setMode] = useState(amountReady && moneyFirst ? 'money' : 'qty')
  const [draft, setDraft] = useState({ tender_id: null, tender_label: null, counterparty_id: null, counterparty_name: null, qty: defQty, amount: defMoney })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { setDraft((d) => ({ ...d, qty: defQty, amount: defMoney })) }, [defQty, defMoney])
  const money = mode === 'money'
  const submit = async () => {
    const value = parseQtyInput(money ? draft.amount : draft.qty)
    if (!draft.tender_id && !(draft.tender_label || '').trim() && !draft.counterparty_id && !(draft.counterparty_name || '').trim()) { setError('Укажите тендер или подрядчика'); return }
    if (!value || Number.isNaN(value) || value < 0) { setError(money ? 'Сумма — положительное число' : 'Объём — положительное число'); return }
    if (existing.some((a) => pairKey(a) === pairKey(draft))) { setError(`Этот тендер с этим подрядчиком у позиции уже есть — поправьте ${money ? 'сумму' : 'объём'} в его строке`); return }
    setBusy(true)
    setError('')
    const ok = await onAdd({
      tender_id: draft.tender_id || null, tender_label: draft.tender_label || null,
      counterparty_id: draft.counterparty_id || null, counterparty_name: draft.counterparty_name || null,
      ...(money ? { pz_qty: 0, amount: round2(value) } : { pz_qty: value }),
    })
    setBusy(false)
    if (ok) setDraft({ tender_id: null, tender_label: null, counterparty_id: null, counterparty_name: null, qty: '', amount: '' })
  }
  const field = money ? 'amount' : 'qty'
  const preset = money ? defMoney : defQty
  return (
    <div className="kpe-rd-add" role="group" aria-label="Добавить распределение">
      <div className="kpe-rd-add-grid">
        <TenderContractorFields draft={draft} setDraft={setDraft} pickers={pickers} />
        <div className="kpe-f">
          <span className="kpe-rd-add-head">
            {amountReady ? (
              <span className="kpe-seg kpe-rd-mode" role="group" aria-label="Чем распределить">
                <button type="button" className={money ? '' : 'is-on'} aria-pressed={!money} onClick={() => setMode('qty')}>Объём</button>
                <button type="button" className={money ? 'is-on' : ''} aria-pressed={money} onClick={() => setMode('money')} title="Забрать деньги без указания объёма">Сумма</button>
              </span>
            ) : <>Объём</>}
          </span>
          <span className="kpe-rd-qty-wrap">
            <input className="kpe-field kpe-num" inputMode="decimal" aria-label={money ? 'Сумма, ₽' : 'Объём'} value={draft[field]}
              onChange={(e) => setDraft((d) => ({ ...d, [field]: e.target.value }))}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit() } }} />
            <Unit>{money ? '₽' : unit}</Unit>
            {preset && draft[field] !== preset && (
              <button type="button" className="kpe-text-btn kpe-rd-all" title={money ? 'Подставить деньги свободного остатка' : 'Подставить весь свободный остаток'}
                onClick={() => setDraft((d) => ({ ...d, [field]: preset }))}>весь остаток</button>
            )}
          </span>
        </div>
        <button type="button" className="kpe-btn kpe-btn--primary kpe-rd-add-btn" disabled={busy || pickers?.loading} onClick={submit}>Добавить</button>
      </div>
      {error && <div className="kpe-error-line">{error}</div>}
    </div>
  )
}

// Вкладка «Прямые затраты» (09.12.2026 вместо столбца таблицы и карточки сводки, владелец: «столбец прямых затрат из сметы
// убрать и засунуть их внутрь каждой позиции в отдельную вкладку»): свод прямых затрат, наценка КП к ним и ресурсы. У группы —
// сумма её позиций (group) и её собственные ресурсы, если они есть в файле («Событие 6.1»).
function ResourcesPanel({ row, detailsState, kpTotal, direct, unit, qty, group = null, onPassport = null }) {
  const [kind, setKind] = useState('all')
  const [q, setQ] = useState('')
  useEffect(() => { setKind('all'); setQ('') }, [row.id])
  const list = useMemo(() => (Array.isArray(detailsState?.details) ? detailsState.details : []), [detailsState])
  const counts = useMemo(() => ({ all: list.length, works: list.filter((r) => isWorkRes(r.t)).length, materials: list.filter((r) => !isWorkRes(r.t)).length }), [list])
  const shown = useMemo(() => {
    const tokens = q.toLowerCase().replace(/ё/g, 'е').split(/\s+/).filter(Boolean)
    return list.filter((r) => {
      if (kind === 'works' && !isWorkRes(r.t)) return false
      if (kind === 'materials' && isWorkRes(r.t)) return false
      if (!tokens.length) return true
      const hay = `${r.n} ${r.t} ${r.note || ''}`.toLowerCase().replace(/ё/g, 'е')
      return tokens.every((t) => hay.includes(t))
    })
  }, [list, kind, q])
  const sums = useMemo(() => {
    const s = { works: 0, main: 0, aux: 0, unpriced: 0, shown: 0 }
    for (const r of list) {
      if (r.s === undefined || r.s === null) { s.unpriced++; continue }
      if (isWorkRes(r.t)) s.works += r.s
      else if (r.m === 'вспом') s.aux += r.s
      else s.main += r.s
    }
    for (const r of shown) s.shown += r.s || 0
    return s
  }, [list, shown])

  // Свод прямых затрат — сверху вкладки (08.12.2026 перенесён сюда из шапки окна): из файла (осн. / вспом. материалы,
  // работы, без цены, ПЗ × коэфф.), а без них — по загруженному составу. Виден и до загрузки состава.
  const p = row.pz || {}
  const materials = sums.main + sums.aux
  const total = sums.works + materials
  const directShown = direct ?? (list.length && !group ? total : null)
  const markup = directShown && kpTotal ? changePct(kpTotal, directShown) : null
  const fileParts = group
    ? moneyParts([['осн. материалы', group.directMain], ['вспом.', group.directAux], ['работы', group.directWorks]])
    : moneyParts([['осн. материалы', p.direct_main], ['вспом.', p.direct_aux], ['работы', p.direct_works]])
  const listParts = list.length && !group ? `материалы ${fmtMoney(materials)}${sums.aux ? ` (осн. ${fmtMoney(sums.main)}, вспом. ${fmtMoney(sums.aux)})` : ''} + работы ${fmtMoney(sums.works)}` : ''
  const extra = [
    p.unpriced ? `без цены ${p.unpriced} из ${p.resources} ${plural(p.resources, 'ресурса', 'ресурсов', 'ресурсов')}`
      : sums.unpriced ? `без цены в расчёте: ${sums.unpriced} ${plural(sums.unpriced, 'ресурс', 'ресурса', 'ресурсов')}` : null,
    p.coef_total !== null && p.coef_total !== undefined ? `ПЗ × коэфф. ${fmtMoney(p.coef_total)}` : null,
  ].filter(Boolean)
  const summary = directShown || kpTotal || fileParts ? (
    <dl className="kpe-rd-res-sum">
      {directShown ? (
        <div><dt>{group ? 'Прямые затраты группы' : 'Прямые затраты'}</dt><dd><b>{fmtMoney(directShown)} ₽</b>{fileParts || listParts ? <span className="kpe-muted"> {fileParts || `= ${listParts}`}</span> : null}
          {group ? <span className="kpe-muted"> · позиций {group.positions}{group.directOwn ? `, в т. ч. собственные ресурсы ${fmtMoney(group.directOwn)}` : ''}</span> : null}</dd></div>
      ) : null}
      {kpTotal ? (
        <div><dt>КП до перекидок</dt><dd><b>{fmtMoney(kpTotal)} ₽</b>
          {markup !== null && <span className="kpe-muted"> {pctText(markup)} к ПЗ</span>}
          {qty ? <span className="kpe-muted"> · за {unit || 'ед.'}: КП {fmtMoney(kpTotal / qty)}{directShown ? `, ПЗ ${fmtMoney(directShown / qty)}` : ''}</span> : null}
        </dd></div>
      ) : null}
      {extra.length ? <div><dt aria-hidden="true" /><dd className="kpe-muted" title="Прямые затраты известных ресурсов, умноженные на коэффициенты файла">{extra.join(' · ')}</dd></div> : null}
    </dl>
  ) : null

  // Паспорт, коэффициенты, сверка формул и исходные файлы сметы (09.12.2026 — отсюда, не из шапки сметы).
  const passport = onPassport ? (
    <div className="kpe-rd-passport"><button type="button" className="kpe-text-btn" onClick={onPassport}>Паспорт и коэффициенты сметы</button></div>
  ) : null
  const top = <>{summary}{passport}</>
  const note = (text) => <div className="kpe-rd-res">{top}<p className="kpe-muted kpe-rd-empty">{text}</p></div>
  // Группа без собственных ресурсов: состав — у её позиций.
  if (group && !p.direct_own && !p.resources) return note('Состав прямых затрат — во вкладке «Прямые затраты» каждой позиции группы.')
  if (!detailsState || detailsState.loading) return note('Загружаем состав позиции…')
  if (detailsState.error) return <div className="kpe-rd-res">{top}<div className="kpe-warn">Состав не загрузился: {detailsState.error}</div></div>
  if (detailsState.missing) {
    return note('Состав позиций появится после обновления базы (миграция 20270309) и повторной загрузки файлов «КП до перекидок» и «прямые затраты» — отметки и распределения перейдут на новую версию сами.')
  }
  if (!list.length) {
    return note(p.resources
      ? 'У этой версии сметы состав позиций не сохранён (загружена до 27.11.2026). Загрузите файлы заново — новой версией: отметки и распределения перейдут сами.'
      : 'В прямых затратах у позиции нет ресурсов.')
  }
  return (
    <div className="kpe-rd-res">
      {top}
      <div className="kpe-rd-res-tools">
        <div className="kpe-seg" role="group" aria-label="Показать ресурсы">
          {[['all', 'Все'], ['works', 'Работы'], ['materials', 'Материалы']].map(([k, l]) => (
            <button key={k} type="button" className={kind === k ? 'is-on' : ''} aria-pressed={kind === k} onClick={() => setKind(k)}>{l} {counts[k]}</button>
          ))}
        </div>
        {list.length > 8 && <input type="search" className="kpe-field kpe-rd-res-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск в составе" aria-label="Поиск в составе позиции" />}
      </div>
      <div className="kpe-rd-res-wrap">
        <table className="kpe-rd-res-table">
          <colgroup><col className="kpe-rd-c-type" /><col /><col className="kpe-rd-c-qty" /><col className="kpe-rd-c-price" /><col className="kpe-rd-c-sum" /></colgroup>
          <thead>
            <tr><th>Тип</th><th>Наименование</th><th className="kpe-num">Кол-во</th><th className="kpe-num">Цена за ед., ₽</th><th className="kpe-num">Сумма, ₽</th></tr>
          </thead>
          <tbody>
            {shown.map((r, i) => {
              const work = isWorkRes(r.t)
              return (
                <tr key={i} className={work ? 'is-work' : 'is-mat'}>
                  <td>
                    <span className={`kpe-rd-tag ${work ? 'kpe-rd-tag--work' : 'kpe-rd-tag--mat'}`} title={RES_TYPE_TITLE[typeKey(r.t)] || r.t}>{r.t}</span>
                    {r.m && <span className="kpe-rd-mkind">{r.m === 'вспом' ? 'вспом.' : 'осн.'}</span>}
                  </td>
                  <td className="kpe-rd-res-name">
                    <span>{r.n}</span>
                    {safeUrl(r.url) && <a className="kpe-rd-src" href={safeUrl(r.url)} target="_blank" rel="noopener noreferrer" title="Источник цены" onClick={(e) => e.stopPropagation()}>источник</a>}
                    {r.note && <div className="kpe-muted kpe-rd-res-note">{r.note}</div>}
                  </td>
                  <td className="kpe-num" title={r.k ? `Коэффициент расхода ${String(r.k).replace('.', ',')}` : undefined}>{fmtQty(r.q)} <span className="kpe-unit">{r.u || ''}</span></td>
                  <td className="kpe-num" title={r.dl ? `Доставка ${fmtMoney(r.dl)} ₽ за ед.` : undefined}>{r.p !== undefined && r.p !== null ? fmtMoney(r.p) : ''}{r.dl ? <span className="kpe-unit"> +дост.</span> : null}</td>
                  <td className="kpe-num">{r.s !== undefined && r.s !== null ? fmtMoney(r.s) : <span className="kpe-muted">без цены</span>}</td>
                </tr>
              )
            })}
            {!shown.length && <tr><td colSpan={5} className="kpe-muted kpe-rd-empty">Ничего не найдено</td></tr>}
          </tbody>
          {shown.length > 1 && (
            <tfoot>
              <tr><td colSpan={4}>{shown.length === list.length ? 'Итого' : `Итого показанных (${shown.length} из ${list.length})`}</td><td className="kpe-num">{fmtMoney(sums.shown)}</td></tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  )
}

export default function KpEstimateRowDialog({
  tree, rowId, marks, allocsByRow, states, sums, canEdit, pickers, onNeedPickers, onMark, onAllocInsert, onAllocUpdate,
  onAllocDelete, onClose, loadRowLog, logVersion, onPrevNext, effPrice = null, priceDoc = null, canPrice = false, onPrice = null,
  detailsState = null, onNeedDetails = null, amountReady = false, onPassport = null, paused = false,
}) {
  const row = tree.byId.get(rowId)
  const mark = marks.get(rowId)
  const allocs = allocsByRow.get(rowId) || []
  const state = states.get(rowId)
  const sum = sums.get(rowId)
  const [log, setLog] = useState(null)
  const [actualError, setActualError] = useState('')
  const [priceError, setPriceError] = useState('')
  const [tab, setTab] = useState(lastTab)

  useEffect(() => { setActualError(''); setPriceError('') }, [rowId])
  useEffect(() => {
    let alive = true
    setLog(null)
    loadRowLog(rowId).then((list) => { if (alive) setLog(list) }).catch(() => { if (alive) setLog([]) })
    return () => { alive = false }
  }, [rowId, logVersion, loadRowLog])
  useEffect(() => { if (canEdit && isPosition(row)) onNeedPickers() }, [canEdit, row, onNeedPickers])

  const group = tree.children.has(rowId)
  const pos = isPosition(row)
  // Вкладка «Прямые затраты» — у позиции с планом затрат и у группы с прямыми затратами внутри. Состав (ресурсы) — у позиции и
  // у группы со своими ресурсами; читается сразу при открытии — счётчик вкладки уже известен.
  const ownDetails = !!row && (pos ? !!row.pz : !!(row.pz?.direct_own || row.pz?.resources))
  useEffect(() => { if (ownDetails && onNeedDetails) onNeedDetails(rowId) }, [ownDetails, rowId, onNeedDetails])
  const hasDirect = ownDetails || (group && (sum?.direct || 0) > 0)
  const tabs = [['main', group ? 'Сводка и примечание' : hasVolume(row) ? 'Объём и подрядчики' : 'Примечание']]
  if (hasDirect) tabs.push(['res', 'Прямые затраты'])
  tabs.push(['log', 'История'])
  const current = tabs.some(([k]) => k === tab) ? tab : 'main'
  const pickTab = (k) => { lastTab = k; setTab(k) }

  if (!row) return null
  const k = row.kp || {}
  const p = row.pz
  // Деньги окна — по действующей цене (с изменениями администратора), как в таблице.
  const filePrice = unitPrice(row)
  const price = state?.price ?? effPrice?.unit ?? filePrice
  const orig = originalQty(row)
  // Как задаётся цена строки: позиция с «Кол-вом (ГП)» — за единицу, группа и позиция без кол-ва — суммой.
  const priceKind = group ? 'group_total' : pos && orig ? 'price' : pos ? 'group_total' : null
  const fileTotal = group ? (sum?.total ?? 0) : rowTotal(row)
  const ownKey = priceKind === 'price' ? 'unit_price' : 'total'
  const ownValue = effPrice?.own && effPrice.own[ownKey] !== null && effPrice.own[ownKey] !== undefined ? qtyText(round2(Number(effPrice.own[ownKey]))) : ''
  const pctOf = (next, prev) => {
    const v = changePct(next, prev)
    return v === null ? '' : `, ${v > 0 ? '+' : ''}${v.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} %`
  }
  const unit = row.unit || ''
  const kpTotal = group ? (sum?.total ?? null) : num(k.total ?? p?.comm_total)
  const direct = group ? (sum?.direct || null) : num(p?.direct)
  const resCount = ownDetails ? (Array.isArray(detailsState?.details) ? detailsState.details.length : (p?.resources || 0)) : 0
  // Примечания из файла: короткая метка слева, полное название — в подсказке.
  const fileNotes = [
    ['Заказчик', 'Примечание заказчика', row.customer_note],
    ['ГП', 'Примечание ГП', row.gp_note],
    ['ПЗ', 'Примечание ПЗ', p?.note && p.note !== row.gp_note ? p.note : null],
    ['Объём', 'Основание объёма', k.qty_basis === 'customer' ? 'по кол-ву заказчика: «Кол-во ГП» в файле пусто, сумма строки — от кол-ва заказчика' : null],
    ['ПСДЦ', 'Ссылка ПСДЦ', k.psdc_ref],
  ].filter(([, , text]) => text)
  // Объём строки: изменённый в окне (отметка — и у укрупнённой позиции, у которой нет состояния) или по КП.
  const volSet = hasVolume(row) && mark?.actual_qty !== null && mark?.actual_qty !== undefined && mark?.actual_qty !== ''
  const vol = volSet ? Number(mark.actual_qty) : orig
  const volDiff = volSet ? round6(vol - orig) : 0
  const volChanged = volSet && Math.abs(vol - orig) > 1e-6 * Math.max(1, Math.abs(orig))
  const mw = group ? [sum?.materials, sum?.works] : [k.materials, k.works]
  const kpSub = hasMoney(mw[0]) || hasMoney(mw[1]) ? <MatWork materials={mw[0]} works={mw[1]} /> : (!row.kp && pos ? 'только в плане затрат' : null)
  // Доля распределённого: по объёму (суммы без объёма — долей по цене), у позиции без объёма — по деньгам.
  const distributedPct = state?.byMoney ? Math.min(100, Math.max(0, (state.amount / (state.budget || 1)) * 100))
    : state?.actual ? Math.min(100, Math.max(0, (state.distributed / state.actual) * 100)) : 0

  const title = (
    <span className="kpe-row-title">
      {(row.code || row.pos_no) && <span className="kpe-row-title-code">{row.code || `№ ${row.pos_no}`}</span>}
      <span className="kpe-row-title-name">{row.name}</span>
    </span>
  )
  const nav = (
    <span className="kpe-detail-nav">
      <button type="button" className="kpe-icon-btn" aria-label="Предыдущая строка" title="Предыдущая строка" onClick={() => onPrevNext(-1)}>↑</button>
      <button type="button" className="kpe-icon-btn" aria-label="Следующая строка" title="Следующая строка" onClick={() => onPrevNext(1)}>↓</button>
    </span>
  )

  return (
    <Modal title={title} ariaLabel="Строка сметы" onClose={onClose} wide extra={nav} className="kpe-row-dialog" paused={paused}>
      {/* Сводка строки (08.12.2026: отдельными карточками, у денег и распределения — свой цвет). Прямых затрат здесь нет
          (09.12.2026) — они во вкладке «Прямые затраты». */}
      <div className="kpe-rd-stats">
        {row.unit ? (
          <Stat label="Объём" hint={volChanged ? 'Изменён в окне позиции; по КП — «Кол-во ГП» файла' : '«Кол-во ГП» файла'}
            sub={volChanged ? <>по КП {fmtQty(orig)} {unit} (<span className={volDiff > 0 ? 'kpe-up' : 'kpe-down'}>{volDiff > 0 ? '+' : ''}{fmtQty(volDiff)}</span>)</> : null}>
            <span className={volChanged ? (volDiff > 0 ? 'kpe-up' : 'kpe-down') : undefined}>{fmtQty(vol)}</span><Unit>{unit}</Unit>
          </Stat>
        ) : group ? <Stat label="Позиций" sub={row.kind === 'section' ? 'раздел' : 'группа'}>{sum?.positions ?? 0}</Stat> : null}
        {row.unit && price ? <Stat label="Цена за ед.">{fmtMoney(price)}<Unit>{unit ? `₽/${unit}` : '₽'}</Unit></Stat> : null}
        <Stat label="Стоимость КП" tone="kp" sub={kpSub}>
          {kpTotal !== null ? <>{fmtMoney(kpTotal)}<Unit>₽</Unit></> : '—'}
        </Stat>
        {pos && state && state.status !== 'empty' ? (
          <Stat label="Распределено" tone={`dist-${state.status}`} sub={state.byMoney
            ? <>свободно <b className={state.status === 'over' ? 'kpe-over' : ''}>{fmtMoney(state.freeMoney)}</b> ₽</>
            : <>свободно <b className={state.status === 'over' ? 'kpe-over' : ''}>{fmtQty(state.free)}</b>{unit ? ` ${unit}` : ''}</>}>
            <span className={`kpe-status kpe-status--${state.status}`}>{STATUS_LABELS[state.status]}</span>
          </Stat>
        ) : group && sum ? (
          <Stat label="Распределено, ₽" tone={`dist-${sum.distributedMoney ? (sum.freeMoney > 0 ? 'partial' : 'full') : 'none'}`} sub={`свободно ${fmtMoney(sum.freeMoney)}`}>{fmtMoney(sum.distributedMoney)}</Stat>
        ) : null}
      </div>
      {fileNotes.length > 0 && (
        <dl className="kpe-rd-notes" aria-label="Примечания из файла">
          {fileNotes.map(([short, full, text]) => <div key={short}><dt title={full}>{short}</dt><dd>{text}</dd></div>)}
        </dl>
      )}

      <div className="kpe-rd-tabs" role="tablist" aria-label="Разделы окна строки">
        {tabs.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={current === key} className={`kpe-rd-tab${current === key ? ' is-on' : ''}`} onClick={() => pickTab(key)}>
            {label}
            {key === 'res' && resCount ? <span className="kpe-rd-tab-n">{resCount}</span> : null}
            {key === 'log' && log?.length ? <span className="kpe-rd-tab-n">{log.length}</span> : null}
          </button>
        ))}
      </div>

      {/* 08.12.2026 («всё сливается, непонятно что где, много текста»): две колонки — слева объём и распределение
          (то, что меняют чаще), справа цена и примечание; блоки — белыми карточками на сером фоне окна. */}
      {current === 'main' && (
        <div className={`kpe-rd-panel kpe-rd-cols${hasVolume(row) || pos ? '' : ' is-single'}`} role="tabpanel">
          {(hasVolume(row) || pos) && (
            <div className="kpe-rd-col">
              {hasVolume(row) && (
                <section className="kpe-rd-block" aria-label="Объём">
                  <h4>Объём</h4>
                  <div className="kpe-rd-vol">
                    <div className="kpe-rd-vol-orig" title="«Кол-во ГП» файла">
                      <span className="kpe-f">По КП</span>
                      <b>{fmtQty(orig)}<Unit>{unit}</Unit></b>
                    </div>
                    <label className="kpe-f"><span>Актуальный</span>
                      <span className="kpe-rd-unit-in">
                        <SaveOnBlur value={qtyText(mark?.actual_qty)} label="Актуальный объём" inputMode="decimal" disabled={!canEdit}
                          placeholder={fmtQty(orig)} invalid={!!actualError} className="kpe-num"
                          onSave={(v) => {
                            const n = parseQtyInput(v)
                            if (Number.isNaN(n) || (n !== null && n < 0)) { setActualError('Объём — неотрицательное число'); return }
                            setActualError('')
                            onMark(rowId, { actual_qty: n })
                          }} />
                        <Unit>{unit}</Unit>
                      </span>
                    </label>
                    <label className="kpe-f kpe-rd-vol-reason"><span>Причина изменения</span>
                      <SaveOnBlur value={mark?.actual_reason || ''} label="Причина изменения объёма" disabled={!canEdit} maxLength={2000}
                        onSave={(v) => onMark(rowId, { actual_reason: v })} />
                    </label>
                  </div>
                  {actualError && <div className="kpe-error-line">{actualError}</div>}
                  {pos && state?.changed && <p className="kpe-small">Разница с КП: <span className={state.diff > 0 ? 'kpe-up' : 'kpe-down'}>{state.diff > 0 ? '+' : ''}{fmtQty(state.diff)} {unit}</span> <span className="kpe-muted">({state.diff > 0 ? '+' : ''}{fmtMoney(state.diff * price)} ₽)</span></p>}
                  {!pos && <p className="kpe-small kpe-muted">Укрупнённая позиция: распределяются позиции внутри неё.</p>}
                </section>
              )}

              {pos && (
                <section className="kpe-rd-block" aria-label="Тендер и подрядчик">
                  <h4>Тендер и подрядчик</h4>
                  {state && state.status !== 'empty' && (
                    <div className="kpe-rd-meter-row">
                      <div className={`kpe-rd-meter is-${state.status}`} role="img" aria-label={state.byMoney ? `Распределено ${fmtMoney(state.amount)} из ${fmtMoney(state.budget)} ₽` : `Распределено ${fmtQty(state.distributed)} из ${fmtQty(state.actual)} ${unit}`}>
                        <span style={{ width: `${state.status === 'over' ? 100 : distributedPct}%` }} />
                      </div>
                      {state.byMoney ? <>
                        <span className="kpe-rd-meter-txt"><b>{fmtMoney(state.amount)}</b> из {fmtMoney(state.budget)} ₽</span>
                        <span className={state.status === 'over' ? 'kpe-over' : 'kpe-muted'}>свободно <b>{fmtMoney(state.freeMoney)}</b> ₽</span>
                      </> : <>
                        <span className="kpe-rd-meter-txt"><b>{fmtQty(state.distributed)}</b> из {fmtQty(state.actual)} {unit}
                          {state.amount > 0 && <span className="kpe-muted" title="Распределения суммой без объёма — долей объёма по цене за единицу"> (в т. ч. суммой {fmtMoney(state.amount)} ₽)</span>}</span>
                        <span className={state.status === 'over' ? 'kpe-over' : 'kpe-muted'}>свободно <b>{fmtQty(state.free)}</b>{price ? ` · ${fmtMoney(state.freeMoney)} ₽` : ''}</span>
                      </>}
                    </div>
                  )}
                  {state?.status === 'over' && <div className="kpe-warn">{state.byMoney ? `Распределено больше стоимости на ${fmtMoney(-state.freeMoney)} ₽.` : `Распределено больше актуального объёма на ${fmtQty(-state.free)} ${unit}.`} Распределения сами не меняются — проверьте {state.byMoney ? 'суммы' : 'объёмы'}.</div>}
                  {allocs.length > 0 && (
                    <table className="kpe-alloc-table">
                      <thead><tr><th>Тендер · подрядчик</th><th className="kpe-num">Объём{unit ? `, ${unit}` : ''}</th><th className="kpe-num">Сумма, ₽</th><th aria-label="Удалить" /></tr></thead>
                      <tbody>
                        {allocs.map((a) => (
                          <tr key={a.id} className={isMoneyAlloc(a) ? 'is-money' : undefined}>
                            <td className="kpe-alloc-who">{allocationText(a)}
                              {a.note && <div className="kpe-muted kpe-small">{a.note}</div>}
                              {a.contract_label && <div className="kpe-muted kpe-small">{a.contract_label}</div>}
                            </td>
                            {isMoneyAlloc(a) ? <>
                              {/* Суммой без объёма (09.12.2026): объём не задан, правится сумма. */}
                              <td className="kpe-num kpe-muted" title={price ? `Суммой, без объёма; в объёме ≈ ${fmtQty(allocAmount(a) / price)} ${unit}` : 'Суммой, без объёма'}>—</td>
                              <td className="kpe-alloc-qty">
                                <SaveOnBlur value={fmtMoney(allocAmount(a))} label={`Сумма: ${allocationText(a)}`} inputMode="decimal" disabled={!canEdit} className="kpe-num"
                                  onSave={(v) => {
                                    const n = parseQtyInput(v)
                                    if (!n || Number.isNaN(n) || n < 0) return
                                    onAllocUpdate(a, { amount: round2(n) })
                                  }} />
                              </td>
                            </> : <>
                              <td className="kpe-alloc-qty">
                                <SaveOnBlur value={qtyText(allocQty(a))} label={`Объём: ${allocationText(a)}`} inputMode="decimal" disabled={!canEdit} className="kpe-num"
                                  onSave={(v) => {
                                    const n = parseQtyInput(v)
                                    if (!n || Number.isNaN(n) || n < 0) return
                                    onAllocUpdate(a, { pz_qty: n, ...(Number(a.contract_qty) ? { contract_qty: 0 } : {}) })
                                  }} />
                              </td>
                              <td className="kpe-num kpe-muted">{price ? fmtMoney(allocQty(a) * price) : ''}</td>
                            </>}
                            <td className="kpe-alloc-del">
                              {canEdit && <button type="button" className="kpe-icon-btn" aria-label={`Удалить: ${allocationText(a)}`} title="Удалить" onClick={() => onAllocDelete(a)}>✕</button>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  {!allocs.length && !canEdit && <p className="kpe-small kpe-muted">Объём ещё не распределён.</p>}
                  {canEdit && <AddAllocation key={rowId} pickers={pickers} unit={unit} freeQty={state?.free > 0 ? state.free : 0}
                    freeMoney={state?.freeMoney > 0 ? state.freeMoney : 0} existing={allocs} amountReady={amountReady}
                    moneyFirst={!orig && rowTotal(row) > 0} onAdd={(payload) => onAllocInsert(rowId, payload)} />}
                </section>
              )}
            </div>
          )}

          <div className="kpe-rd-col">
            {priceKind && (effPrice?.changed || effPrice?.own || canPrice) && (
              <section className="kpe-rd-block" aria-label="Цена">
                <h4>Цена</h4>
                {effPrice?.changed && (
                  <div className="kpe-rd-line">
                    {priceKind === 'price' && <span>Действующая за ед.: <b>{fmtMoney(effPrice.unit)} ₽{unit ? `/${unit}` : ''}</b>
                      <span className="kpe-muted"> (в файле {fmtMoney(filePrice)}{pctOf(effPrice.unit, filePrice)})</span></span>}
                    <span>{group ? 'Сумма' : 'Стоимость'}: <b>{fmtMoney(effPrice.total)} ₽</b>
                      <span className="kpe-muted"> (в файле {fmtMoney(fileTotal)}{pctOf(effPrice.total, fileTotal)})</span></span>
                  </div>
                )}
                {effPrice?.unreached && <div className="kpe-warn">Заданная сумма {fmtMoney(effPrice.target)} ₽ не достигнута: позиции внутри со своей ценой дают {fmtMoney(effPrice.total)} ₽, пересчитывать нечего.</div>}
                {effPrice && (effPrice.own || effPrice.scaled) && (
                  <p className="kpe-small kpe-muted">Откуда: {priceSourceText(effPrice)}{priceDoc ? ` — «${priceDoc.title}»${priceDoc.stage ? `, ${priceDoc.stage}` : ''}` : ''}
                    {effPrice.own?.updated_by_name ? `; ${effPrice.own.updated_by_name}, ${fmtLogTime(effPrice.own.updated_at)}` : ''}</p>
                )}
                {canPrice && onPrice && (
                  <>
                    <div className="kpe-rd-price">
                      <label className="kpe-f"><span>{priceKind === 'price' ? 'Новая цена за ед.' : group ? 'Новая сумма' : 'Новая стоимость'}</span>
                        <span className="kpe-rd-unit-in">
                          <SaveOnBlur value={ownValue} label={priceKind === 'price' ? 'Новая цена за единицу' : 'Новая сумма'} inputMode="decimal" className="kpe-num"
                            placeholder={fmtMoney(priceKind === 'price' ? (effPrice?.unit ?? filePrice) : (effPrice ? effPrice.total : fileTotal))} invalid={!!priceError}
                            onSave={(v) => {
                              const n = parseQtyInput(v)
                              if (Number.isNaN(n)) { setPriceError('Цена — число'); return }
                              setPriceError('')
                              onPrice(rowId, priceKind, n)
                            }} />
                          <Unit>{priceKind === 'price' && unit ? `₽/${unit}` : '₽'}</Unit>
                        </span>
                      </label>
                      {effPrice?.own && <button type="button" className="kpe-btn" onClick={() => onPrice(rowId, priceKind, null)}>Вернуть цену файла</button>}
                    </div>
                    {priceError && <div className="kpe-error-line">{priceError}</div>}
                    {group && <p className="kpe-small kpe-muted">Позиции внутри пересчитаются пропорционально; со своей ценой — не меняются.</p>}
                  </>
                )}
              </section>
            )}

            <section className="kpe-rd-block" aria-label="Примечание">
              <h4>Примечание</h4>
              <SaveOnBlur multiline value={mark?.note || ''} label="Примечание к строке" disabled={!canEdit} maxLength={4000}
                onSave={(v) => onMark(rowId, { note: v })} />
              <div className="kpe-fill-row">
                <span className="kpe-muted">Заливка</span>
                <span className="kpe-palette" role="group" aria-label="Заливка строки">
                  {FILL_COLORS.map((c) => (
                    <button key={c.key} type="button" className={`kpe-fill-btn${mark?.fill === c.key ? ' is-on' : ''}`} style={{ '--sw': c.key }}
                      aria-pressed={mark?.fill === c.key} disabled={!canEdit} onClick={() => onMark(rowId, { fill: mark?.fill === c.key ? null : c.key })}>
                      <span className="kpe-fill-dot" aria-hidden="true" />{c.label}
                    </button>
                  ))}
                  {mark?.fill && !FILL_COLORS.some((c) => c.key === mark.fill) && (
                    <span className="kpe-fill-btn is-on" style={{ '--sw': mark.fill }}><span className="kpe-fill-dot" aria-hidden="true" />{fillLabel(mark.fill)}</span>
                  )}
                  {mark?.fill && <button type="button" className="kpe-fill-btn kpe-fill-btn--none" disabled={!canEdit} onClick={() => onMark(rowId, { fill: null })}>Снять</button>}
                </span>
              </div>
              {mark?.updated_by_name && <p className="kpe-small kpe-muted">Изменил(а): {mark.updated_by_name}, {fmtLogTime(mark.updated_at)}</p>}
            </section>
          </div>
        </div>
      )}

      {current === 'res' && (
        <div className="kpe-rd-panel" role="tabpanel">
          <ResourcesPanel row={row} detailsState={detailsState} kpTotal={kpTotal} direct={direct} unit={unit} qty={group ? 0 : orig} group={group ? sum : null} onPassport={onPassport} />
        </div>
      )}

      {current === 'log' && (
        <div className="kpe-rd-panel" role="tabpanel">
          {log === null ? <p className="kpe-small kpe-muted">Загрузка…</p> : !log.length ? <p className="kpe-small kpe-muted">Изменений не было.</p> : (
            <ul className="kpe-log kpe-log--tab">
              {log.map((e) => {
                const d = describeLogEntry(e)
                return (
                  <li key={e.id}>
                    <div className="kpe-log-head"><b>{d.title}</b> <span className="kpe-muted">{e.changed_by_name || '—'} · {fmtLogTime(e.changed_at)}</span></div>
                    {d.lines.map((l, i) => <div key={i} className="kpe-log-line">{l}</div>)}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </Modal>
  )
}

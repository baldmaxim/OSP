import { useEffect, useMemo, useRef, useState } from 'react'
import SupplyMoneyCell from '../supply/SupplyMoneyCell'
import VorTable from '../vor-table/VorTable'
import { nameMatches, searchWords } from '../vor-table/vorRows'
import { formatAmount, parseAmount } from '../../utils/money'
import { positionKopecks } from '../../utils/bidSitePricing'
import VatMissing from './VatMissing'
import { IconEye } from '../icons/ActionIcons'

// Список «Материалы» или «Работы» расценки подрядчика: уникальные позиции ведомостей тендера, цена за единицу с НДС и примечание.
// Решения пользователя 24.11.2026: не расценённая позиция — выделена; 27.11.2026 (просьба пользователя): как в «Тендерах на материалы» —
// жёлтым только поле цены, строка не заливается; наименование — тёмным и полужирнее подсказок, строки — через одну подложкой, под
// указателем и при вводе — заметнее (чтобы позиции не сливались); ведомость выбрана — объём и сумма по ней;
// что изменилось в новой версии ВОР — отметкой в строке («новая», «было …»), как в расценке снабжения; разрешены цены снабжения —
// колонка «Цена СУ-10» с кнопкой «взять»; у взятой цены снабжения — счёт (файл счёта / КП поставщика этой позиции, решение пользователя
// 25.11.2026): своя колонка «Счёт» рядом с «Ценой СУ-10», кнопка открывает окно просмотра (просьба пользователя 25.11.2026 «не вижу
// столбец со счётом и возможностью его посмотреть»).
// Таблица — общая основа ВОР (components/vor-table): слева закреплены № и наименование, справа — цена и сумма, комментарий крайний
// справа; на телефоне — карточки. «Только без цены» держит показанные позиции на месте, пока фильтр не переключат. Enter и
// Shift+Enter переходят к следующей и предыдущей цене (и за пределами смонтированных строк), Esc возвращает цену до правки.

const fmtVolume = (v) => (v == null ? '—' : Number(v).toLocaleString('ru-RU', { maximumFractionDigits: 4 }))
const priceFrom = (raw) => {
  const v = parseAmount(raw)
  return v == null || v < 0 ? null : Math.round(v * 100) / 100
}

// Изменения позиции по ведомостям: [{ id, title, op, oldVolume, oldUnit }] — только выбранной ведомости, если она выбрана.
function changesOf(p, changes, vorId, titleOf) {
  if (!changes?.size) return []
  const out = []
  for (const id of vorId ? [vorId] : p.files) {
    const c = changes.get(id)?.byKey.get(p.key)
    if (c) out.push({ id, title: titleOf.get(id) || '', ...c })
  }
  return out
}

// В каких ведомостях позиция (все ВОР в таблице): одна-две — названиями, больше — числом, названия — в подсказке (27.11.2026: под каждой
// позицией перечень всех ВОР занимал по три строки — «слишком много информации»). Позиции одной ведомости — выбором ВОР над таблицей.
function VorsOf({ ids, titleOf, total }) {
  const names = ids.map((id) => titleOf.get(id)).filter(Boolean)
  if (!names.length) return null
  if (names.length <= 2) return <span className="bid-docs">ВОР: {names.join(', ')}</span>
  return (
    <span className="bid-docs" title={names.join('\n')}>
      {names.length >= total ? `во всех ВОР (${names.length})` : `в ${names.length} ВОР из ${total}`}
    </span>
  )
}

function ChangeMark({ c, withTitle, unit }) {
  const where = withTitle && c.title ? ` в «${c.title}»` : ''
  if (c.op === 'unmatched') return <span className="bid-change">Состав по единицам не сопоставлен{where}</span>
  if (c.op === 'added') return <span className="bid-change is-added">новая{where}</span>
  if (c.op === 'unit') {
    return <span className="bid-change">ед. изм.{where}: было {c.oldUnit || '—'}{c.oldVolume != null ? `, ${fmtVolume(c.oldVolume)}` : ''}</span>
  }
  return <span className="bid-change">объём{where}: было {fmtVolume(c.oldVolume)}{unit ? ` ${unit}` : ''}</span>
}

export default function BidPositionsTable({ blockedKeys,
  kind, positions, rates, history, tenderNumbers, canEdit, vors, vorId = '', onVorChange, titleOf, changes = null,
  supply = null, supplyDocs = null, onSupplyDoc, onTakeSupply, supplyBusy = false, vatText = '', vatMissing = false, onPickVat, onCommit,
  onEditStart, onRevert,
}) {
  const [query, setQuery] = useState('')
  const [onlyEmpty, setOnlyEmpty] = useState(false)
  const [onlyChanged, setOnlyChanged] = useState(false)
  const [drafts, setDrafts] = useState(() => new Map())
  const tableRef = useRef(null)
  // Позиции, уже показанные под «Только без цены»: получив цену, остаются на месте до переключения фильтра или ведомости.
  const held = useRef({ scope: '', keys: new Set() })
  const multi = vors.length > 1
  const hasChanges = !!changes?.size && positions.some((p) => changesOf(p, changes, vorId, titleOf).length)
  const showSupply = kind === 'material' && !!supply
  // Колонка «Счёт» — пока счета загрузились (null — база раньше 20270302 или ответ не пришёл: колонки нет, как раньше ссылок).
  const showDocs = showSupply && !!supplyDocs

  const list = useMemo(() => {
    const words = searchWords(query)
    const scope = `${onlyEmpty}|${vorId}`
    if (held.current.scope !== scope) held.current = { scope, keys: new Set() }
    const { keys } = held.current
    return positions.filter((p) => {
      if (vorId && !p.files.includes(vorId)) return false
      if (onlyEmpty) {
        if (rates.get(p.key)?.price == null) keys.add(p.key)
        else if (!keys.has(p.key)) return false
      }
      if (onlyChanged && !changesOf(p, changes, vorId, titleOf).length) return false
      return nameMatches(p.name, words)
    })
  }, [positions, rates, query, onlyEmpty, onlyChanged, vorId, changes, titleOf])

  const volumeOf = (p) => (vorId ? p.vols[vorId] ?? null : p.volume)
  // Набранное, но ещё не записанное, уже видно в сумме строки и в итоге.
  const priceOf = (p) => (drafts.has(p.key) ? drafts.get(p.key) : rates.get(p.key)?.price ?? null)
  const draftOf = (key, raw) => setDrafts((prev) => {
    if (raw == null) {
      if (!prev.has(key)) return prev
      const next = new Map(prev)
      next.delete(key)
      return next
    }
    return new Map(prev).set(key, priceFrom(raw))
  })

  const totals = useMemo(() => {
    let kopecks = null
    let priced = 0
    let unknown = 0
    for (const p of list) {
      const price = drafts.has(p.key) ? drafts.get(p.key) : rates.get(p.key)?.price ?? null
      if (price == null) continue
      priced += 1
      const sum = positionKopecks(p, price, vorId)
      if (sum.kopecks != null) kopecks = (kopecks ?? 0) + sum.kopecks
      if (sum.unknown) unknown += 1
    }
    return { sum: kopecks == null ? null : kopecks / 100, priced, unknown }
  }, [list, rates, drafts, vorId])
  // «с НДС 22 %» / «без НДС» после подписи цены и суммы; ставка неизвестна — подпись без НДС-приставки и строка со ссылкой на анкету.
  const vatPart = vatText && !vatMissing ? ` ${vatText}` : ''

  const rows = useMemo(() => list.map((p, i) => ({
    id: p.key, kind: 'item', number: i + 1, p,
    className: `${rates.get(p.key)?.price != null ? 'is-priced' : 'is-unpriced'}${i % 2 ? ' is-alt' : ''}`,
  })), [list, rates])
  const allowedOf = (p) => canEdit && !blockedKeys?.has(p.key)
  // Enter / Shift+Enter: соседняя позиция, у которой цену можно править. Нет такой — остаёмся в поле.
  const move = (index, step) => {
    for (let i = index + step; i >= 0 && i < list.length; i += step) {
      if (allowedOf(list[i])) return tableRef.current?.focusRow(list[i].key, '.bid-money-input') ?? false
    }
    return false
  }

  const nameCell = (p) => {
    const marks = changesOf(p, changes, vorId, titleOf)
    const hist = priceOf(p) == null && history ? history.get(p.key) : null
    return (
      <>
        <span className="bid-name">{p.name}</span>
        {multi && !vorId && <VorsOf ids={p.files} titleOf={titleOf} total={vors.length} />}
        {marks.map((c) => <ChangeMark key={c.id} c={c} withTitle={multi && !vorId} unit={p.unit} />)}
        {hist && allowedOf(p) && (
          <span className="bid-hint">
            ваша цена{tenderNumbers?.get(hist.tender_id) ? ` в тендере № ${tenderNumbers.get(hist.tender_id)}` : ' в другом тендере'}:
            {' '}{formatAmount(hist.price)} ₽
            {' '}<button type="button" className="bid-link" onClick={() => onCommit(p, { price: hist.price, source: 'history' })}>подставить</button>
          </span>
        )}
      </>
    )
  }
  const supplyParts = (p) => {
    const sp = showSupply ? supply.get(p.key) ?? null : null
    const r = rates.get(p.key)
    const price = r?.price ?? null
    const fromSupply = price != null && r?.source === 'supply'
    // Счёт — только у цены снабжения, которую не меняли (база отдаёт счета так же; здесь — и до перечитывания после правки). В просмотре
    // от имени подрядчика база отдаёт счета всех открытых позиций (20270305): «взять» там — черновик страницы, отбор — здесь.
    const docs = fromSupply && supplyDocs && (sp == null || sp === price) ? supplyDocs.get(`${p.itemKey}|${p.unitKey}`) || null : null
    const take = sp != null && allowedOf(p) && !(fromSupply && price === sp) ? (
      <button type="button" className="bid-link bid-take" disabled={supplyBusy}
        aria-label={`Взять цену снабжения ${formatAmount(sp)} ₽: ${p.name}`} onClick={() => onTakeSupply(p)}>
        взять
      </button>
    ) : null
    const links = docs?.length ? docs.map((d, n) => (
      <button key={d.id} type="button" className="bid-link bid-doc-link" title={`Посмотреть: ${d.file_name}`}
        aria-label={`Счёт снабжения «${d.file_name}»: ${p.name}`} onClick={() => onSupplyDoc(d)}>
        <IconEye size={14} />{docs.length > 1 ? `счёт ${n + 1}` : 'счёт'}
      </button>
    )) : null
    return { sp, take, links, fromSupply }
  }
  const priceCell = (row) => {
    const { p } = row
    const allowed = allowedOf(p)
    return (
      <>
        <SupplyMoneyCell
          className="bid-money-input"
          value={rates.get(p.key)?.price ?? null}
          disabled={!allowed}
          label={`Цена за единицу: ${p.name}`}
          placeholder={allowed ? 'цена' : '—'}
          onDraft={(raw) => draftOf(p.key, raw)}
          onEditStart={onEditStart ? () => onEditStart(p) : undefined}
          onRevert={onRevert ? (snapshot) => onRevert(p, snapshot) : undefined}
          onMove={(step) => move(row.number - 1, step)}
          onCommit={(raw) => onCommit(p, { price: priceFrom(raw), source: 'manual' })}
        />
        {supplyParts(p).fromSupply && <span className="bid-source">цена снабжения</span>}
      </>
    )
  }
  const sumCell = (p) => {
    const price = priceOf(p)
    const amount = positionKopecks(p, price, vorId)
    return amount.kopecks != null
      ? <span title={amount.unknown ? 'У части строк ВОР нет объёма — сумма неполная' : undefined}>{formatAmount(amount.kopecks / 100)}</span>
      : <span className="bid-muted-cell" title={price == null ? 'Нет цены — нет суммы' : 'В ВОР нет объёма — нет суммы'}>—</span>
  }
  const noteCell = (p) => (
    <NoteInput value={rates.get(p.key)?.note || ''} disabled={!allowedOf(p)} label={`Комментарий контрагента: ${p.name}`}
      onCommit={(note) => onCommit(p, { note })} />
  )
  const cell = (row, column) => {
    const { p } = row
    switch (column.key) {
      case 'num': return row.number
      case 'name': return nameCell(p)
      case 'unit': return p.unit || '—'
      case 'vol': return fmtVolume(volumeOf(p))
      case 'supply': {
        const { sp, take } = supplyParts(p)
        return sp == null ? <span className="bid-muted-cell">—</span> : <><span>{formatAmount(sp)}</span>{take}</>
      }
      case 'docs': return supplyParts(p).links || <span className="bid-muted-cell">—</span>
      case 'price': return priceCell(row)
      case 'sum': return sumCell(p)
      default: return noteCell(p)
    }
  }
  const phoneRow = (row) => {
    const { p } = row
    const { sp, take, links } = supplyParts(p)
    return (
      <div className="bid-card">
        <div className="bid-card-main">
          {nameCell(p)}
          <span className="bid-card-volume"><span className="bid-card-num">№ {row.number}</span> · {fmtVolume(volumeOf(p))} {p.unit || ''}</span>
          {sp != null && <span className="bid-card-supply">СУ-10: {formatAmount(sp)} ₽ {take} {links}</span>}
        </div>
        <div className="bid-card-money">
          {priceCell(row)}
          <span className="bid-card-sum">{sumCell(p)}</span>
        </div>
        <div className="bid-card-note">{noteCell(p)}</div>
      </div>
    )
  }

  if (!positions.length) {
    return <div className="bid-state">В ведомостях ВОР нет позиций этого вида.</div>
  }

  const columns = [
    { key: 'num', title: '№', width: 3.6, pin: 'left', mobile: 'num', className: 'bid-col-n' },
    { key: 'name', title: 'Наименование', pin: 'left', offset: 3.6, align: 'left', minWidth: 15, mobile: 'name', className: 'bid-col-name' },
    { key: 'unit', title: 'Ед. изм.', width: 4.6, className: 'bid-col-unit' },
    { key: 'vol', title: vorId ? 'Объём в ВОР' : 'Объём', width: 6.6, align: 'num', className: 'bid-col-vol' },
    ...(showSupply ? [{ key: 'supply', title: 'Цена СУ-10, ₽', hint: 'Цена снабжения СУ-10 с НДС и доставкой — отдел разрешил её взять', width: 7.4, align: 'num', className: 'bid-col-supply' }] : []),
    ...(showDocs ? [{ key: 'docs', title: 'Счёт', hint: 'Счёт или КП поставщика, по которому снабжение поставило цену, — у позиций, где вы взяли цену снабжения', width: 5.6, className: 'bid-col-supdoc' }] : []),
    { key: 'price', title: `Цена за ед.${vatPart}, ₽`, width: 9.6, pin: 'right', offset: 9, className: 'bid-col-price' },
    { key: 'sum', title: `Итого${vatPart}, ₽`, width: 9, pin: 'right', offset: 0, align: 'num', className: 'bid-col-sum' },
    { key: 'note', title: 'Комментарий контрагента', width: 15, align: 'left', className: 'bid-col-note' },
  ]
  const missing = list.length - totals.priced
  const incomplete = missing > 0 || totals.unknown > 0
  const totalText = totals.sum == null ? '—' : formatAmount(totals.sum)
  const noun = kind === 'material' ? 'материал' : 'работу'
  return (
    <div className="bid-table-block">
      <div className="bid-filters">
        <input type="search" className="bid-search" placeholder={`Найти ${noun}…`} value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Поиск по наименованию" />
        {multi && (
          <select className="bid-select" value={vorId} onChange={(e) => onVorChange(e.target.value)} aria-label="Ведомость ВОР">
            <option value="">Все ВОР ({vors.length})</option>
            {vors.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
          </select>
        )}
        {/* Плашками с подложкой (просьба пользователя 25.11.2026: «только без цены недостаточно выделено»). */}
        <label className={`bid-chip is-missing${onlyEmpty ? ' is-on' : ''}`}>
          <input type="checkbox" checked={onlyEmpty} onChange={(e) => setOnlyEmpty(e.target.checked)} /> только без цены
        </label>
        {hasChanges && (
          <label className={`bid-chip is-changes${onlyChanged ? ' is-on' : ''}`}>
            <input type="checkbox" checked={onlyChanged} onChange={(e) => setOnlyChanged(e.target.checked)} /> только изменения ВОР
          </label>
        )}
        <span className={`bid-filters-total${incomplete ? ' is-incomplete' : ''}`}>
          с ценой {totals.priced} из {list.length}{missing > 0 ? ` · без цены ${missing}` : ''}{totals.unknown > 0 ? ` · без объёма ${totals.unknown}` : ''}
          {totals.sum == null ? ' · суммы нет' : ` · ${formatAmount(totals.sum)} ₽`}
        </span>
        {vatMissing && <VatMissing onPick={onPickVat} />}
      </div>
      {list.length === 0
        ? <div className="bid-state">{onlyEmpty && !searchWords(query).length && !onlyChanged ? 'Все позиции с ценой.' : 'Ничего не нашлось.'}</div>
        : (
          <VorTable
            apiRef={tableRef}
            className="bid-vor"
            label={kind === 'material' ? 'Расценка материалов' : 'Расценка работ'}
            columns={columns}
            rows={rows}
            cell={cell}
            phoneRow={phoneRow}
            footerRows={[{ id: 'total', label: `Итого${vatPart}`, cells: { sum: totalText } }]}
            phoneFooter={<div className="bid-card-foot"><span>Итого{vatPart}</span><span>{totalText} ₽</span></div>}
          />
        )}
    </div>
  )
}

// Примечание участника: пишется при уходе из поля, если изменилось.
function NoteInput({ value, disabled, label, onCommit }) {
  const [draft, setDraft] = useState(null)
  const cancel = useRef(false)
  const shown = draft ?? value
  const typed = useRef(null)
  typed.current = draft
  const flush = () => {
    const text = typed.current
    typed.current = null
    if (text != null && text.trim() !== value.trim()) onCommit(text.trim())
  }
  const flushRef = useRef(flush)
  flushRef.current = flush
  // Строка ушла из разметки (окно строк, поворот телефона) — набранное не теряется.
  useEffect(() => () => flushRef.current(), [])
  return (
    <input
      type="text"
      className="bid-note-input"
      value={shown}
      disabled={disabled}
      maxLength={2000}
      placeholder={disabled ? '' : 'комментарий'}
      aria-label={label}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (!cancel.current) flush()
        typed.current = null
        cancel.current = false
        setDraft(null)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') { cancel.current = true; e.currentTarget.blur() }
      }}
    />
  )
}

// Общие части экранов раздела «Договоры»: подписи и итоги, сводка, шаги, окна, блоки файлов. Денег части не считают: суммы
// приходят из модели (derive, totalsOf, sumTotals), здесь — только то, как они названы.
import { useCallback, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { saveAs } from 'file-saver'
import DocTree from '../../../components/DocTree'
import { Block as CabinetBlock, IconChevron } from '../../../components/contractor/cabinet-files'
import { KpSteps } from '../../../components/contractor/KpSteps'
import { IconCheck, IconChevronDown } from '../../../components/icons/ActionIcons'
import { useMediaQuery } from '../../../hooks/useMediaQuery'
import { ActionButton } from '../../../shared/ui/action-button'
import { Dialog } from '../../../shared/ui/dialog'
import { currencySymbol } from '../../../utils/estimateImport'
import { gapName, gapText, signedChange } from '../model/contracts'
import { money, pct, share } from '../model/format'

export { EmptyBlock, Files } from '../../../components/contractor/cabinet-files'
export { gapText }

export const usePhone = () => useMediaQuery('(max-width: 768px)')
export const Chip = ({ label, cls = '' }) => <span className={`cab-chip ${cls}`}>{label}</span>
export const DmMark = () => <span className="cab-chip is-accent ccn-dm" title="Давальческий материал СУ-10: в цену договора не входит">ДМ</span>
export const ChangeMark = ({ text }) => <span className="ccn-changed" title={`Изменено дополнительным соглашением ${text.replace(/^ДС\s*/, '')}`}>{text}</span>

// ── Подписи договора ────────────────────────────────────────────────────────

export const contractNo = (number) => (number ? `№\u00a0${number}` : 'без номера')

const COLLATOR = new Intl.Collator('ru', { numeric: true })
// ДС договора по номерам: в портале они идут в порядке изменения друг друга.
export const agreementsOf = (contract) => contract.docs.slice(1).sort((a, b) => COLLATOR.compare(a.number, b.number))

export function statusOf(contract, derived) {
  if (contract.status === 'signing') return { label: 'На подписании', cls: 'is-wait' }
  if (contract.status === 'paused') return { label: 'Приостановлен', cls: 'is-off' }
  return derived.finished ? { label: 'Работы выполнены', cls: 'is-accent' } : { label: 'Заключён', cls: 'is-done' }
}

// ── НДС, валюта, итоги ──────────────────────────────────────────────────────

const VAT_WORDS = { with: 'с НДС', without: 'без НДС' }
// Ставка 0 — «без НДС» при любом признаке, как в итогах модели.
export const vatMode = ({ rate, included }) => (included && rate !== 0 ? 'with' : 'without')
// Режим цен словами; при разных режимах — пусто: он назван у части.
export const vatWords = (mode) => VAT_WORDS[mode] || ''
// Единицу, начинающуюся с цифры («100 м3»), отделяет знак умножения: «1 × 100 м3» не читается как «1 100».
export const withUnit = (text, unit) => `${text}${/^\d/.test(unit) ? '\u00a0×\u00a0' : ' '}${unit}`
// Заголовок денежного столбца: «Общая стоимость с НДС, ₽».
export const moneyTitle = (name, mode, currency) => `${name}${vatWords(mode) ? ` ${vatWords(mode)}` : ''}${currency ? `, ${currencySymbol(currency)}` : ''}`

// Главная сумма итогов: в режиме цен, при разных режимах — без НДС. Ей же соответствует totals.done.
export const mainOf = (totals) => (totals.mode === 'mixed' ? totals.net : totals.own)
// Подсказка к прочерку вместо суммы.
export const totalsHint = (totals) => {
  if (totals.currency == null) return 'Договоры в разных валютах'
  return totals.unknown.length ? `Не указана ставка НДС: ${totals.unknown.map((n) => contractNo(n)).join(', ')}` : undefined
}

// Столбцы сводки: материалы, работы, итого и доля предъявленного.
export function totalSums(totals) {
  if (!totals) return []
  const hint = totalsHint(totals)
  const main = mainOf(totals)
  const unit = totals.currency ? `, ${currencySymbol(totals.currency)}` : ''
  return [
    { key: 'material', label: `Материалы${unit}`, value: money(totals.materials), title: hint },
    { key: 'work', label: `Работы${unit}`, value: money(totals.works), title: hint },
    { key: 'total', label: moneyTitle('Итого', totals.mode === 'mixed' ? 'without' : totals.mode, totals.currency), value: money(main), title: hint },
    { key: 'count', label: 'предъявлено', value: pct(totals.done, main), title: `Предъявлено по КС: ${money(totals.done)}` },
  ]
}

// Строка итога под карточками на телефоне: заголовков с валютой там нет, поэтому символ стоит у суммы. line — строка footTotals;
// currency пустая (договоры в разных валютах) — без символа.
export const phoneTotal = (line, currency) => (
  <div className="bid-card-foot"><span>{line.label}</span><span>{money(line.value)}{line.value != null && currency ? ` ${currencySymbol(currency)}` : ''}</span></div>
)

// Строки подвала таблицы: итог в режиме цен и вторая сумма с НДС (при ставке 0 её нет).
// → [{ id: 'main' | 'vat', label, value }], value — копейки или null.
export function footTotals(totals, label = 'ИТОГО') {
  const vatWithRate = totals.rate == null ? 'НДС' : `НДС ${String(totals.rate).replace('.', ',')}\u00a0%`
  const vat = totals.unknown.length ? 'НДС: ставка не указана' : null
  if (totals.mode === 'with') {
    return [
      { id: 'main', label: `${label} с НДС`, value: totals.own },
      { id: 'vat', label: vat ? `Без НДС; ${vat}` : `Без НДС; ${vatWithRate} — ${money(totals.vat)}`, value: totals.net },
    ]
  }
  const main = { id: 'main', label: `${label} без НДС`, value: totals.net }
  if (totals.rate === 0) return [main]
  const rate = totals.rate == null ? '' : ` ${String(totals.rate).replace('.', ',')}\u00a0%`
  return [main, { id: 'vat', label: vat ? `Всего с НДС; ${vat}` : `Всего с НДС${rate}, в том числе НДС ${money(totals.vat)}`, value: totals.gross }]
}

// ── «ПДЦ неполная» ──────────────────────────────────────────────────────────

// «ПДЦ неполная: ДС № 1» — в строке реестра и в смете.
export const gapShort = (contract) => `ПДЦ неполная: ${[...new Set(contract.gaps.map((g) => gapName(g.number)))].join(', ')}`

export function GapsNote({ contract }) {
  if (!contract.gaps.length) return null
  return <p className="ctp-note is-warn ccn-gaps" role="note"><b>ПДЦ неполная:</b> {contract.gaps.map(gapText).join('; ')}.</p>
}

// ── Доля и сводка ───────────────────────────────────────────────────────────

// Доля со шкалой: заполнено — сплошной полосой, draft — штриховкой (черновики заявок).
export function Meter({ value, of, draft = 0, title, children }) {
  const done = Math.max(0, Math.min(100, share(value, of)))
  return (
    <span className={`ccn-meter${done >= 99.95 ? ' is-full' : ''}`} title={title}>
      <span className="ccn-meter-text"><b>{pct(value, of)}</b>{children}</span>
      <span className="ccn-meter-bar" aria-hidden="true"><i style={{ width: `${done}%` }} />{draft > 0 && <s style={{ width: `${Math.min(100 - done, share(draft, of))}%` }} />}</span>
    </span>
  )
}

const Sums = ({ sums }) => (
  <span className="bid-sums">
    {sums.map((s) => <span key={s.label} className={`bid-sum is-${s.key}`} title={s.title}><i>{s.label}</i> <b>{s.value}</b></span>)}
  </span>
)

// Полоса сводки — общим деревом документов, как «Объединённый ВОР»: столбцы сумм справа, действия — своей колонкой.
// sums и items[].sums — [{ key: 'material' | 'work' | 'total' | 'count', label, value, title }]; items — части таблицы
// [{ key, label, sums } | { key, label, note }]: две и больше — плашки выбирают часть, note — вместо сумм.
export function SummaryBand({ title, label, count = null, sums, action, actionWidth = '9.5rem', items = [], selected = 'all', onSelect }) {
  const phone = usePhone()
  const [open, setOpen] = useState(false)
  const single = items.length < 2
  return (
    <section className={`bid-vs-wrap${phone && !single && !open ? ' is-folded' : ''}`} aria-label={label} style={{ '--doc-tree-act': actionWidth }}>
      <DocTree
        dense arrowKeys single={single} label={label} selected={selected} onSelect={onSelect}
        parent={{ label: title, count: single ? null : count, hint: <Sums sums={sums} />, addonNear: true, action }}
        items={single ? [{ key: 'one', label: '' }] : items.map((it) => ({
          key: it.key, label: it.label, title: it.label, meta: it.sums ? <Sums sums={it.sums} /> : <span className="ccn-part-note">{it.note}</span>,
        }))}
      />
      {phone && !single && (
        <button type="button" className="bid-vs-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Свернуть' : `Выбрать часть: ${items.length}`} <IconChevronDown size={14} />
        </button>
      )}
    </section>
  )
}

// ── Инструменты, действия, окна ─────────────────────────────────────────────

export const Tools = ({ children }) => <div className="bid-pricing"><div className="bid-tools">{children}</div></div>
export function FilterChip({ on, onChange, count, tone = 'is-changes', children, title }) {
  return <label className={`bid-chip ${tone}${on ? ' is-on' : ''}`} title={title}><input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} /> {children} {count != null && <b>{count}</b>}</label>
}
export const Saved = ({ text }) => <span className="bid-save" role="status"><IconCheck size={14} />{text}</span>
export const ToolButton = ({ icon, children, ...rest }) => <button type="button" className="cab-btn ccn-tool" {...rest}>{icon}<span>{children}</span></button>

// Кнопка текущего шага; чего не хватает — в подсказке недоступной кнопки и текстом для диктора.
export function StepAction({ hint, children, onClick }) {
  return (
    <span className="kp-confirm" title={hint || undefined}>
      <ActionButton onClick={onClick} disabled={!!hint}>{children}</ActionButton>
      {hint && <small className="kp-left">{hint}</small>}
    </span>
  )
}

export function FilePicker({ accept, multiple = false, label, onFiles, className = 'sh-action-button sh-action-button--accent', children }) {
  const ref = useRef(null)
  return (
    <>
      <button type="button" className={className} onClick={() => ref.current.click()}>{children}</button>
      <input ref={ref} type="file" hidden accept={accept} multiple={multiple} aria-label={label}
        onChange={(e) => { const files = [...e.target.files]; e.target.value = ''; if (files.length) onFiles(files) }} />
    </>
  )
}

// Путь документа: на компьютере строкой, на телефоне — нижней панелью с окном шагов (как «Отправка КП»).
export function Steps({ label, steps, action }) {
  const phone = usePhone()
  const [open, setOpen] = useState(false)
  if (!phone) return <section className="kp-line" aria-label={label}><KpSteps steps={steps} /></section>
  const found = steps.findIndex((s) => s.now)
  const at = found < 0 ? steps.length - 1 : found
  return (
    <div className="kp-bar">
      <button type="button" className="kp-bar-main" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <span className="kp-bar-seg" aria-hidden="true">{steps.map((s) => <i key={s.key} className={s.done ? 'is-done' : s.now ? 'is-now' : undefined} />)}</span>
        <span className="kp-bar-text"><small>Шаг {at + 1} из {steps.length}</small><b>{steps[at].title}</b></span>
        <span className="kp-bar-up" aria-hidden="true"><IconChevronDown size={16} /></span>
      </button>
      {action}
      {open && <Dialog title={label} className="kp-dialog" sheet dismissOnBackdrop onClose={() => setOpen(false)}><KpSteps steps={steps} column /></Dialog>}
    </div>
  )
}
// Первый невыполненный шаг — текущий; последний (отправка) выполненным не бывает.
export const withNow = (steps) => {
  const at = steps.findIndex((s) => !s.done)
  return steps.map((s, i) => ({ ...s, now: i === at }))
}

export function ConfirmDialog({ title, confirm, danger = false, onConfirm, onClose, children }) {
  return (
    <Dialog title={title} className="kp-dialog" sheet onClose={onClose}
      footer={<><button type="button" className="cab-btn" onClick={onClose}>Отмена</button><button type="button" data-autofocus className={`cab-btn ${danger ? 'ccn-danger' : 'cab-btn-primary'}`} onClick={onConfirm}>{confirm}</button></>}>
      {children}
    </Dialog>
  )
}

// Заголовок документа внутри вкладки: возврат к списку, название, состояние, действия справа.
export function DocHead({ back, backLabel, title, chip, note, children }) {
  return (
    <div className="ccn-dochead">
      <Link className="ccn-back" to={back}><IconChevron size={14} />{backLabel}</Link>
      <h2>{title}</h2>
      {chip}
      {note && <span className="ccn-note">{note}</span>}
      {children && <span className="ccn-dochead-acts">{children}</span>}
    </div>
  )
}

// ── Файлы и ошибки ──────────────────────────────────────────────────────────

// Сворачиваемый блок «Тендерного пакета»; свёрнутые запоминаются в браузере.
export function Block({ id, title, count, children }) {
  const key = `contractor-contracts:closed:${id}`
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(key) !== '1' } catch { return true } })
  const toggle = (next) => {
    setOpen(next)
    try { if (next) localStorage.removeItem(key); else localStorage.setItem(key, '1') } catch { /* память браузера недоступна */ }
  }
  return <CabinetBlock name={id} title={title} count={count} open={open} onToggle={toggle}>{children}</CabinetBlock>
}

// Приложенный к черновику файл (AttachedFile хранилища) → строка списка Files; скачивается тот же File. mark — отличие акта от
// подписанного этим сканом (scanMarks): есть — под именем отметка.
export function asFileRow(item, onRemove, mark) {
  const change = mark ? signedChange([mark]) : ''
  return { id: item.id, file_name: item.name, file: item.file, onRemove, note: change ? <Chip label={change} cls="is-wait ccn-scan-mark" /> : null }
}
export const saveFileRow = (row) => saveAs(row.file, row.file_name)

export function LoadError({ text, onRetry }) {
  return (
    <div className="ccn-load-error" role="alert">
      <p>{text}</p>
      <button type="button" className="cab-btn" onClick={onRetry}>Повторить</button>
    </div>
  )
}

// Выгрузки возвращают обещание: → [run(task), сообщение об отказе или null].
export function useExport() {
  const [error, setError] = useState('')
  const run = useCallback(async (task) => {
    setError('')
    try { await task() } catch (e) {
      console.error('Договоры: выгрузка', e)
      setError(e?.message || String(e))
    }
  }, [])
  return [run, error ? <p className="ctp-note is-warn" role="alert">Не удалось скачать файл: {error}</p> : null]
}

// Раскрытие строк дерева: уровень по умолчанию и то, что открыли или закрыли руками. Объект меняется только вместе с ручным
// выбором (и reset) — по нему можно запоминать построенные строки.
export function useFolds(openByDefault) {
  const [own, setOwn] = useState({})
  const fallback = useRef(openByDefault)
  fallback.current = openByDefault
  return useMemo(() => ({
    isOpen: (key) => own[key] ?? fallback.current(key),
    toggle: (key) => setOwn((prev) => ({ ...prev, [key]: !(prev[key] ?? fallback.current(key)) })),
    reset: () => setOwn({}),
  }), [own])
}

// ── Ширины числовых колонок ─────────────────────────────────────────────────

// Число не переносится (ContractorContracts.css), а ширины колонок таблица получает заранее, поэтому под длинное значение колонка
// расширяется. Ширины знаков Inter в кегле таблицы, rem: без форматирования тысяч строк, один раз на прочитанную часть ПДЦ.
const DIGIT = 0.53
const MARK = 0.22 // пробел, запятая, точка
const numberRem = (whole, decimals, minus) => {
  const digits = String(Math.floor(whole)).length
  return (digits + decimals + (minus ? 1 : 0)) * DIGIT + (Math.floor((digits - 1) / 3) + (decimals ? 1 : 0)) * MARK
}
const moneyRem = (kopecks) => numberRem(Math.abs(kopecks) / 100, 2, kopecks < 0)
// units — стотысячные; min — знаков после запятой не меньше стольких: остаток дробнее объёма, когда вводят дробное.
function qtyRem(units, min = 0) {
  let tail = Math.abs(units) % 1e5
  let decimals = tail ? 5 : 0
  for (; tail && tail % 10 === 0; tail /= 10) decimals -= 1
  return numberRem(Math.abs(units) / 1e5, Math.max(decimals, min), units < 0)
}
const wordRem = (word) => [...word].reduce((sum, ch) => sum + (ch === '.' || ch === ',' ? MARK : DIGIT), 0)

const measured = new WeakMap() // часть ПДЦ → самые широкие значения и суммы модулей
function measure(part) {
  let found = measured.get(part)
  if (found) return found
  found = { unit: 0, volume: 0, need: 0, rest: 0, needRest: 0, norm: 0, matPrice: 0, workPrice: 0, unitPrice: 0, matUnitPrice: 0, total: 0, materials: 0 }
  const widen = (key, rem) => { if (rem > found[key]) found[key] = rem }
  for (const row of part.rows) {
    for (const word of row.unit.split(' ')) widen('unit', wordRem(word))
    widen('volume', qtyRem(row.volumeUnits))
    widen('need', qtyRem(row.needUnits))
    widen('rest', qtyRem(row.volumeUnits, 3))
    widen('needRest', qtyRem(row.needUnits, 3))
    widen('norm', qtyRem(Math.round(row.norm * 1e5)))
    for (const key of ['matPrice', 'workPrice', 'unitPrice', 'matUnitPrice']) widen(key, moneyRem(row[key]))
    found.total += Math.abs(row.total)
    found.materials += Math.abs(row.matCost)
  }
  measured.set(part, found)
  return found
}

/**
 * Самые широкие значения частей, rem: unit … matUnitPrice — по строкам; sum — любая сумма раздела и подвала (сумма модулей строк
 * или gross, «всего с НДС»). groups — строки свода материалов: их количество больше, чем у одной позиции.
 */
export function widest(parts, gross, groups = []) {
  const list = parts.map(measure)
  const out = {}
  for (const key of ['unit', 'volume', 'need', 'rest', 'needRest', 'norm', 'matPrice', 'workPrice', 'unitPrice', 'matUnitPrice']) {
    out[key] = list.reduce((max, m) => Math.max(max, m[key]), 0)
  }
  for (const group of groups) out.need = Math.max(out.need, qtyRem(group.needUnits))
  const sum = (key) => list.reduce((all, m) => all + m[key], 0)
  out.sum = moneyRem(Math.max(sum('total'), sum('materials'), Math.abs(gross || 0)))
  return out
}

/**
 * Самое длинное в самом документе, rem: набранное и снимок строк бывают длиннее всего, что есть в ПДЦ.
 * facts — строки документа { limit, before, now, rest: стотысячные; typed: набранный текст; price: копейки; line };
 * total — его Totals.
 */
export function docWidest(facts, total) {
  const out = { limit: 0, before: 0, own: 0, rest: 0, price: 0, sum: 0 }
  const widen = (key, rem) => { if (rem > out[key]) out[key] = rem }
  let amounts = 0
  for (const f of facts) {
    widen('limit', qtyRem(f.limit))
    widen('before', qtyRem(f.before))
    widen('rest', qtyRem(f.rest))
    widen('price', moneyRem(f.price))
    // Не число остаётся таким, каким набрано: колонку под него не растим.
    if (!Number.isNaN(f.value)) widen('own', Math.max(qtyRem(f.now), wordRem(f.typed)))
    amounts += Math.abs(f.line?.amount || 0)
  }
  out.sum = moneyRem(Math.max(amounts, Math.abs(total.own || 0), Math.abs(total.gross || 0)))
  return out
}

// Колонка держит свою ширину, пока значение входит в неё с левым отступом и линией; иначе растёт до значения с обоими отступами.
export const fit = (base, rem) => (rem + 0.5625 <= base ? base : Math.ceil((rem + 1.0625) * 4) / 4)

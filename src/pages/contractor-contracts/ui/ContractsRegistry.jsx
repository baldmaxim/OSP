// Реестр договоров — вид «Открытых тендеров»: вкладки со счётчиками, поиск, плотная таблица с сортировкой. Договоры собраны по
// объектам: строка объекта сворачивается, её итоги стоят под своими столбцами, справа — «Смета по объекту». ПДЦ реестр не
// читает: цена, «неполная», статус и НДС — из договоров.
import { Fragment, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import IconTile from '../../../components/IconTile'
import { IconContracts } from '../../../components/icons/NavIcons'
import { IconSearch } from '../../../components/icons/ToolbarIcons'
import { IconChevron } from '../../../components/contractor/cabinet-files'
import { TenderDescCell, TenderOpenCell } from '../../../components/tender-registry'
import { nameMatches, searchWords } from '../../../components/vor-table/vorRows'
import { LoadingState } from '../../../shared/ui/loading-state'
import { amendmentLabel } from '../../../utils/dcRequestContracts'
import { currencySymbol } from '../../../utils/estimateImport'
import { pluralRu } from '../../../utils/tenderScreenModel'
import { derive, sumTotals } from '../model/contracts'
import { useDrafts, useParts } from '../model/data'
import { money, ruDate, share } from '../model/format'
import { contractLink, objectLink, useGo } from './links'
import { Chip, LoadError, Meter, contractNo, gapShort, mainOf, statusOf, totalsHint, vatWords } from './parts'

const TABS = [['active', 'Действующие'], ['done', 'Завершённые'], ['all', 'Все']]
const EMPTY = { active: 'Действующих договоров нет.', done: 'Завершённых договоров нет.', all: 'Договоров пока нет.' }
const inTab = (tab) => (item) => tab === 'all' || item.derived.finished === (tab === 'done')
const COLLATOR = new Intl.Collator('ru', { numeric: true })
// Пустое значение — в конце при любом направлении.
const SORTERS = {
  num: (x) => x.contract.number,
  subject: (x) => x.contract.subject,
  term: (x) => x.contract.end,
  price: (x) => x.price,
  done: (x) => (x.derived.pdc ? share(x.derived.done, mainOf(x.derived.pdc)) : null),
  status: (x) => x.chip.label,
}
const isEmpty = (v) => v == null || v === ''
const compare = (a, b) => (typeof a === 'number' ? a - b : COLLATOR.compare(a, b))

const symbol = (currency) => (currency === 'RUB' ? '' : ` ${currencySymbol(currency)}`)

// Подпись режима НДС под ценой: у договора без ПДЦ — что это сумма договора.
function priceNote({ derived }) {
  if (!derived.pdc) return 'сумма договора, ПДЦ не загружена'
  const words = vatWords(derived.pdc.mode === 'mixed' ? 'without' : derived.pdc.mode)
  return derived.pdc.unknown.length ? `${words}, ставка НДС не указана` : words
}

// unit — «, ₽» в подписях карточки телефона, как в заголовках столбцов.
function ContractRow({ item, unit }) {
  const { contract, derived, price, chip } = item
  const agreements = contract.docs.length - 1
  const pending = contract.pending.map((d) => `${amendmentLabel({ contract_number: d.number })} ${d.status === 'signing' ? 'на подписании' : 'приостановлено'}`)
  const main = derived.pdc ? mainOf(derived.pdc) : null
  return (
    <tr data-contract={contract.id}>
      <td data-label="Договор">
        <div className="row-link primary rg-object-name">{contract.number ? `№ ${contract.number}` : 'Без номера'}</div>
        <div className="tp-sub-line ui-num">{contract.date ? `от ${ruDate(contract.date)}` : 'без даты'}{agreements > 0 ? ` · ДС: ${agreements}` : ''}</div>
        {pending.length > 0 && <div className="tp-sub-line">{pending.join('; ')}</div>}
      </td>
      <TenderDescCell label="Предмет работ" text={contract.subject} textClassName="rg-desc" />
      <td data-label="Срок работ" className="ui-num">{ruDate(contract.start) || '—'} –<br />{ruDate(contract.end) || '—'}</td>
      <td data-label={`Цена по ПДЦ${unit}`} className="ccn-num" title={derived.pdc && main == null ? totalsHint(derived.pdc) : undefined}>
        {money(price)}{price != null && symbol(contract.currency)}
        <div className="tp-sub-line">{priceNote(item)}</div>
        {contract.gaps.length > 0 && <div className="tp-sub-line ccn-gap-line">{gapShort(contract)}</div>}
      </td>
      <td data-label={`Предъявлено по КС${unit}`} className={`ccn-num${derived.pdc ? '' : ' is-none'}`}>
        {derived.pdc ? <Meter value={derived.done} of={main}><span>{money(derived.done)}</span></Meter> : <span className="tp-dash">—</span>}
      </td>
      <td data-label="Статус"><Chip {...chip} /></td>
      <TenderOpenCell to={contractLink(contract.id)} ariaLabel={`Перейти к договору ${contractNo(contract.number)}`}>Перейти к договору</TenderOpenCell>
    </tr>
  )
}

function ObjectRows({ object, items, unit, open, onToggle }) {
  const priced = items.filter((x) => x.derived.pdc)
  const totals = sumTotals(priced.map((x) => x.derived.pdc))
  const main = totals ? mainOf(totals) : null
  const gaps = items.filter((x) => x.contract.gaps.length > 0)
  const hint = totals ? totalsHint(totals) : undefined
  return (
    <Fragment>
      <tr className="ccn-object" data-object={object.id || ''}>
        <td colSpan={3}>
          <button type="button" className="ccn-object-btn" aria-expanded={open} onClick={onToggle}>
            <IconChevron size={16} /><span><b>{object.name}</b><small>{object.address}</small></span>
          </button>
        </td>
        <td className={`ccn-num${totals ? '' : ' is-none'}`} data-label={`Цена по ПДЦ${unit}`} title={hint}>
          {totals?.currency == null && totals ? <span className="tp-sub-line">Договоры в разных валютах</span> : money(main)}
          {main != null && symbol(totals.currency)}
          {main != null && <div className="tp-sub-line">{vatWords(totals.mode === 'mixed' ? 'without' : totals.mode)}</div>}
          {totals?.unknown.length > 0 && <div className="tp-sub-line">ставка НДС не указана</div>}
          {gaps.length > 0 && <div className="tp-sub-line ccn-gap-line">ПДЦ неполная: {gaps.map((x) => contractNo(x.contract.number)).join(', ')}</div>}
        </td>
        <td className={`ccn-num${totals ? '' : ' is-none'}`} data-label={`Предъявлено по КС${unit}`}>
          {totals && main != null ? <Meter value={totals.done} of={main}><span>{money(totals.done)}</span></Meter> : <span title={hint}>—</span>}
        </td>
        <td className="ccn-count" data-label="Договоров">{items.length} {pluralRu(items.length, 'договор', 'договора', 'договоров')}</td>
        <td className="rg-open-cell">
          {object.id && priced.length > 0 && <Link className="rg-open-btn" to={objectLink(object.id)} aria-label={`Смета по объекту ${object.name}`}>Смета по объекту</Link>}
        </td>
      </tr>
      {open && items.map((item) => <ContractRow key={item.contract.id} item={item} unit={unit} />)}
    </Fragment>
  )
}

export default function ContractsRegistry({ status, contracts, error, onRetry }) {
  const go = useGo()
  const [params] = useSearchParams()
  const tab = TABS.some(([key]) => key === params.get('list')) ? params.get('list') : 'active'
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState({ key: 'num', dir: 'asc' })
  const [closed, setClosed] = useState({})

  // «Предъявлено» и «Завершённые» считаются по актам просмотра. У договора с актом ПДЦ уже в памяти (без неё акт не создать),
  // поэтому чтение здесь ничего не запрашивает.
  const drafts = useDrafts()
  const acted = useMemo(() => contracts.filter((c) => drafts[c.id]?.acts.length), [contracts, drafts])
  const parts = useParts(acted)
  const all = useMemo(() => contracts.map((contract) => {
    const derived = derive(contract, parts.get(contract.id)?.parts || null, drafts[contract.id])
    return { contract, derived, price: derived.pdc ? mainOf(derived.pdc) : contract.amount, chip: statusOf(contract, derived) }
  }), [contracts, parts, drafts])

  const inThisTab = useMemo(() => all.filter(inTab(tab)), [all, tab])
  const groups = useMemo(() => {
    const words = searchWords(query)
    const value = SORTERS[sort.key]
    const sign = sort.dir === 'asc' ? 1 : -1
    const list = inThisTab
      .filter(({ contract: c }) => nameMatches(`${c.number} ${c.subject} ${c.object.name} ${c.object.address}`, words))
      .sort((a, b) => {
        const [x, y] = [value(a), value(b)]
        if (isEmpty(x) !== isEmpty(y)) return isEmpty(x) ? 1 : -1
        return (isEmpty(x) ? 0 : sign * compare(x, y)) || COLLATOR.compare(a.contract.number, b.contract.number)
      })
    const byObject = new Map()
    for (const item of list) {
      const key = item.contract.object.id || ''
      if (!byObject.has(key)) byObject.set(key, { key, object: item.contract.object, items: [] })
      byObject.get(key).items.push(item)
    }
    return [...byObject.values()]
  }, [inThisTab, query, sort])
  const shown = groups.reduce((n, g) => n + g.items.length, 0)

  const th = (key, label, className) => {
    const active = sort.key === key
    return (
      <th className={`sortable-th${active ? ' is-sorted' : ''}${className ? ` ${className}` : ''}`} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
        title={`${label}. Нажмите для сортировки`} onClick={() => setSort({ key, dir: active && sort.dir === 'asc' ? 'desc' : 'asc' })}>
        <button type="button" className="cab-sort-btn">{label}<span aria-hidden="true">{active ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}</span></button>
      </th>
    )
  }
  const unit = contracts.every((c) => c.currency === 'RUB') ? ', ₽' : ''

  return (
    <div className="tenders-page ui-work tp-dense cab-registry ccn-registry" data-status={status}>
      <div className="page-header page-header-tenders hdr-tone--sand cab-head">
        <h2><IconTile tone="sand" className="page-icon-tile"><IconContracts /></IconTile>Договоры</h2>
      </div>
      {status === 'loading' && <LoadingState label="Загружаем договоры…" />}
      {status === 'error' && <LoadError text={`Не удалось загрузить договоры: ${error?.message || 'нет ответа сервера'}`} onRetry={onRetry} />}
      {status === 'ready' && (
        <>
          <div className="tender-tabs" role="tablist" aria-label="Договоры">
            {TABS.map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={key === tab} className={`tender-tab${key === tab ? ' active' : ''}`}
                onClick={() => go(key === 'active' ? {} : { list: key }, true)}>
                {label}<span className={`tender-tab-count${key === 'done' ? ' completed' : ''}`}>{all.filter(inTab(key)).length}</span>
              </button>
            ))}
          </div>
          <div className="tp-filters">
            <div className="tenders-search-wrap ui-search">
              <IconSearch />
              <input type="search" className="tp-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="№, предмет, объект, адрес"
                aria-label="Поиск по номеру договора, предмету, объекту и адресу" />
            </div>
            <span className="cab-shown">Показано {shown} из {inThisTab.length}</span>
          </div>
          <div className="table-container">
            <table className="data-table tenders-registry tp-grid rg-grid ccn-grid">
              <colgroup><col className="ccn-c-num" /><col /><col className="ccn-c-term" /><col className="ccn-c-price" /><col className="ccn-c-done" /><col className="ccn-c-status" /><col className="ccn-c-open" /></colgroup>
              <thead>
                <tr>
                  {th('num', 'Договор')}{th('subject', 'Предмет работ')}{th('term', 'Срок работ')}{th('price', `Цена по ПДЦ${unit}`, 'ccn-num')}
                  {th('done', `Предъявлено по КС${unit}`, 'ccn-num')}{th('status', 'Статус')}<th><span className="ui-sr-only">Открыть</span></th>
                </tr>
              </thead>
              <tbody>
                {!shown && <tr><td colSpan={7} className="no-data">{query.trim() ? 'По запросу ничего не найдено.' : EMPTY[contracts.length ? tab : 'all']}</td></tr>}
                {groups.map(({ key, object, items }) => {
                  const open = !closed[key] || !!query.trim()
                  return <ObjectRows key={key} object={object} items={items} unit={unit} open={open} onToggle={() => setClosed((prev) => ({ ...prev, [key]: open }))} />
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}

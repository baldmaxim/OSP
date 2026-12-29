// Смета по объекту — тем же каркасом: два вида сметы стоят вкладками корешками, договоры — деревом над таблицей. ПДЦ договоров
// читаются при входе; пока прочитаны не все, названы какие, итог помечен «Итог неполный», смету не скачать.
import { useDeferredValue, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import TenderScreen from '../../../components/tender-screen/TenderScreen'
import VorTable from '../../../components/vor-table/VorTable'
import VorSearch from '../../../components/vor-table/VorSearch'
import { IconFileDown } from '../../../components/icons/ActionIcons'
import { IconDocsStack, IconFolderTree } from '../../../components/icons/ToolbarIcons'
import { ActionButton } from '../../../shared/ui/action-button'
import { LoadingState } from '../../../shared/ui/loading-state'
import { currencySymbol } from '../../../utils/estimateImport'
import { pluralRu } from '../../../utils/tenderScreenModel'
import { derive, dmTotalsOf, sumTotals, totalsOf } from '../model/contracts'
import { useDrafts, useParts } from '../model/data'
import { money, pct, qty } from '../model/format'
import { fromQtyUnits } from '../model/money'
import { saveEstimate } from '../model/xlsx'
import { contractLink, registryLink, useGo } from './links'
import { ChangeMark, DmMark, FilterChip, LoadError, Meter, SummaryBand, Tools, contractNo, fit, footTotals, gapText, mainOf, moneyTitle, phoneTotal, totalSums, totalsHint, useExport, useFolds, vatMode, vatWords, widest, withUnit } from './parts'
import { groupLabel, pushSection, searchRows, treeRows } from './rows'

const numbers = (items) => items.map((x) => contractNo(x.contract.number)).join(', ')
// Итог договоров: правила смешанного НДС и валют — у модели.
const grandOf = (items) => sumTotals(items.map((x) => totalsOf(x.derived, x.derived.rows)))
// Главная сумма итогов с символом валюты; разные валюты общим итогом не складываются.
const amount = (totals, value) => {
  if (totals.currency == null) return 'Договоры в разных валютах'
  return value == null ? <span title={totalsHint(totals)}>—</span> : `${money(value)} ${currencySymbol(totals.currency)}`
}

export default function ObjectEstimate({ contracts, organization }) {
  const go = useGo()
  const [params] = useSearchParams()
  const view = params.get('view') === 'sections' ? 'sections' : 'contracts'
  const { object } = contracts[0]
  const reads = useParts(contracts)
  const drafts = useDrafts()
  const items = useMemo(() => contracts.map((contract) => {
    const read = reads.get(contract.id)
    return { contract, read, derived: derive(contract, read.parts, drafts[contract.id]) }
  }), [contracts, reads, drafts])

  const loading = items.filter((x) => x.derived.pdc && x.read.status === 'loading')
  const failed = items.filter((x) => x.derived.pdc && x.read.status === 'error')
  const empty = items.filter((x) => !x.derived.pdc)
  const ready = useMemo(() => items.filter((x) => x.derived.pdc && x.read.status === 'ready'), [items])
  const incomplete = loading.length > 0 || failed.length > 0
  const grand = useMemo(() => grandOf(ready), [ready])
  const main = grand ? mainOf(grand) : null
  const partial = incomplete ? ' (итог неполный)' : ''

  const sectionNames = useMemo(() => new Set(ready.flatMap((x) => x.derived.parts.flatMap((part) => part.rows.map((r) => sectionName(part, r))))).size, [ready])
  // Материалы СУ-10 — тоже через модель: суммы с НДС и без него не складываются.
  const dm = useMemo(() => sumTotals(ready.filter((x) => x.derived.rows.some((r) => r.dm)).map((x) => dmTotalsOf(x.derived, x.derived.rows))), [ready])
  const dmMain = dm && mainOf(dm)

  const render = () => {
    if (ready.length) return <Estimate key={view} view={view} items={items} ready={ready} incomplete={incomplete} object={object} organization={organization} />
    if (loading.length) return <LoadingState label="Загружаем ПДЦ…" />
    return <div className="bid-state">{failed.length ? 'ПДЦ договоров объекта не загрузились.' : 'ПДЦ по договорам объекта ещё не загружены.'}</div>
  }
  const gaps = items.filter((x) => x.contract.gaps.length > 0)
  const alert = (loading.length > 0 || failed.length > 0 || empty.length > 0 || gaps.length > 0) && (
    <>
      {loading.length > 0 && <p className="ctp-note is-warn" role="status"><b>Итог неполный.</b> Загружаются договоры: {numbers(loading)}.</p>}
      {failed.length > 0 && (
        <p className="ctp-note is-warn" role="alert">
          <b>Итог неполный.</b> Не загрузилась ПДЦ договоров: {numbers(failed)}.{' '}
          <button type="button" className="ctp-dl" onClick={() => failed.forEach((x) => x.read.retry())}>Повторить</button>
        </p>
      )}
      {empty.length > 0 && <p className="ctp-note is-off">Без ПДЦ, в смету не входят: {numbers(empty)}.</p>}
      {gaps.map((x) => <p key={x.contract.id} className="ctp-note is-warn ccn-gaps"><b>{contractNo(x.contract.number)}, ПДЦ неполная:</b> {x.contract.gaps.map(gapText).join('; ')}.</p>)}
    </>
  )
  const facts = [
    { key: 'count', label: 'Договоров', content: contracts.length },
    { key: 'price', label: `Цена по ПДЦ${partial}`, className: 'ui-num', content: grand ? <>{amount(grand, main)} {main != null && vatWords(grand.mode === 'mixed' ? 'without' : grand.mode)}</> : '—' },
    { key: 'done', label: 'Предъявлено', className: 'ui-num', content: grand ? <>{amount(grand, grand.done)} ({pct(grand.done, main)})</> : '—' },
    // Остаток — разность двух итогов модели в одном режиме (копейки, целые числа).
    { key: 'rest', label: 'Остаток', className: 'ui-num', content: grand ? amount(grand, main == null || grand.done == null ? null : main - grand.done) : '—' },
    dm && dm.currency != null && dmMain !== 0 && { key: 'dm', label: 'Материалы СУ-10', className: 'ui-num', content: <>{amount(dm, dmMain)} {dmMain != null && vatWords(dm.mode === 'mixed' ? 'without' : dm.mode)}</> },
  ].filter(Boolean)

  return (
    <TenderScreen
      className="ctp-screen ccn-screen"
      tabsLabel="Виды сметы"
      view={{
        audience: 'contractor', id: object.id, title: object.name, address: object.address, status: {}, facts: { works: contracts.map((c) => c.subject).filter(Boolean).join('; ') },
        crumbs: [{ key: 'contracts', label: 'Договоры', to: registryLink() }, { key: 'object', label: 'Смета по объекту', current: true }],
      }}
      alert={alert || null}
      facts={facts}
      tabs={[
        { key: 'contracts', title: 'По договорам', icon: <IconDocsStack size={18} />, summary: { parts: [{ text: String(contracts.length), strong: true }, { text: ` ${pluralRu(contracts.length, 'договор', 'договора', 'договоров')}` }] }, subs: [], render },
        { key: 'sections', title: 'Общая по разделам', icon: <IconFolderTree size={18} />, summary: { parts: [{ text: String(sectionNames), strong: true }, { text: ` ${pluralRu(sectionNames, 'раздел', 'раздела', 'разделов')}` }] }, subs: [], render },
      ]}
      active={{ tab: view, sub: null }}
      onTab={(next) => go({ object: object.id, ...(next === 'sections' ? { view: next } : {}) }, true)}
      onSub={() => {}}
    />
  )
}

// Раздел позиции по названию: по нему собирается «Общая по разделам».
const sectionIndex = new WeakMap()
function sectionName(part, row) {
  let names = sectionIndex.get(part)
  if (!names) sectionIndex.set(part, names = new Map(part.sections.map((s) => [s.id, s.name])))
  return names.get(row.sectionId)
}

// Выбранный в сводке договор, которого нет среди прочитанных: вместо «нет позиций» — что с его ПДЦ.
function Absent({ item: { derived, read } }) {
  if (!derived.pdc) return <div className="bid-state">У договора нет ПДЦ.</div>
  if (read.status === 'error') return <LoadError text="ПДЦ не загрузилась." onRetry={read.retry} />
  return <LoadingState label="Загружаем ПДЦ…" />
}

function Estimate({ view, items, ready, incomplete, object, organization }) {
  const [picked, setPicked] = useState('all')
  const [query, setQuery] = useState('')
  const [state, setState] = useState('') // '' — все, active, done
  const [run, exportError] = useExport()
  const folds = useFolds(() => false)
  const search = useDeferredValue(query)
  const bySections = view === 'sections'
  const list = useMemo(() => ready.filter((x) => (picked === 'all' || x.contract.id === picked) && (!state || x.derived.finished === (state === 'done'))), [ready, picked, state])
  const absent = items.find((x) => x.contract.id === picked && !ready.includes(x))
  const owner = useMemo(() => new Map(list.flatMap((x) => x.derived.rows.map((r) => [r.id, x]))), [list])

  const tree = useMemo(() => {
    const open = search.trim() ? { isOpen: () => true } : folds
    const out = []
    if (bySections) {
      const byName = new Map()
      for (const x of list) {
        for (const part of x.derived.parts) {
          for (const row of part.rows) {
            const name = sectionName(part, row)
            if (!byName.has(name)) byName.set(name, [])
            byName.get(name).push(row)
          }
        }
      }
      let num = 0
      for (const [name, rows] of byName) pushSection(out, { key: name, num: String(num += 1), name, rows, folds: open })
    } else {
      for (const x of list) {
        out.push({ id: `c:${x.contract.id}`, kind: 'doc', className: 'bid-kp-doc', item: x, rows: x.derived.rows })
        for (const row of treeRows(x.derived.parts, { folds: open, docs: false })) out.push(row)
      }
    }
    return out
  }, [list, bySections, folds, search])
  const rows = useMemo(() => searchRows(tree, search, ({ r }) => `${r.code} ${r.name} ${owner.get(r.id).contract.number}`), [tree, search, owner])

  // Без отбора в смету идут все договоры объекта, и без ПДЦ тоже — они в ней названы; отбор пишется в шапку файла.
  const selection = [
    picked !== 'all' && `договор ${contractNo(items.find((x) => x.contract.id === picked).contract.number)}`,
    state && `${state === 'done' ? 'завершённые' : 'действующие'} договоры`,
  ].filter(Boolean).join(', ')
  const save = () => saveEstimate(object, (selection ? list : items).map(({ contract, derived }) => ({ contract, derived })), organization, selection)

  // Итоги строк, в том числе из нескольких договоров: по договору — totalsOf, вместе — sumTotals.
  const totalsFor = useMemo(() => {
    const cache = new WeakMap()
    return (picks) => {
      let sum = cache.get(picks)
      if (sum) return sum
      const byContract = new Map()
      for (const row of picks) {
        const x = owner.get(row.id)
        if (!byContract.has(x)) byContract.set(x, [])
        byContract.get(x).push(row)
      }
      sum = sumTotals([...byContract].map(([x, own]) => totalsOf(x.derived, own)))
      cache.set(picks, sum)
      return sum
    }
  }, [owner])
  const whole = useMemo(() => grandOf(ready), [ready])
  const shownTotals = useMemo(() => grandOf(list), [list])
  const perContract = useMemo(() => new Map(ready.map((x) => [x.contract.id, totalsOf(x.derived, x.derived.rows)])), [ready])

  const mode = whole.mode
  const mixed = mode === 'mixed'
  const head = moneyTitle('Стоимость', mode, whole.currency)
  const sizes = widest(ready.flatMap((x) => x.derived.parts), whole.gross)
  const columns = [
    { key: 'num', title: '№ п/п', width: 4, pin: 'left', mobile: 'num' },
    { key: 'name', title: 'Раздел, позиция', pin: 'left', offset: 4, align: 'left', minWidth: 17, mobile: 'name', className: 'bid-col-name' },
    bySections && { key: 'contract', title: 'Договор', width: 8.25, align: 'left' },
    { key: 'unit', title: 'Ед. изм.', width: fit(3.5, sizes.unit), mobile: 'hidden' },
    { key: 'vol', title: 'Объём', width: fit(4.75, sizes.volume), align: 'num' },
    { key: 'materials', title: 'Материалы', label: `${head}: материалы`, head, width: fit(7.75, sizes.sum), align: 'num' },
    { key: 'works', title: 'Работы', label: `${head}: работы`, head, width: fit(7.75, sizes.sum), align: 'num' },
    { key: 'total', title: 'Итого', label: `${head}: итого`, head, width: fit(7.75, sizes.sum), align: 'num', className: 'bid-col-sum', mobile: 'side' },
    { key: 'done', title: 'Предъ\u00adявлено', label: 'Предъявлено', width: 5.75, align: 'num' },
  ].filter(Boolean)
  const vatOfRow = (x, r) => vatWords(vatMode(x.derived.vatOf(r.partKey)))
  // Когда общий итог не называет режим НДС или валюту, их называют договор и раздел — словами выгрузки.
  const oneCurrency = whole.currency != null
  const named = mixed || !oneCurrency
  const symbolOf = (currency) => (oneCurrency ? '' : `, ${currencySymbol(currency)}`)
  const pricesNote = ({ mode, currency }) => ` · ${mode === 'mixed' ? 'суммы без НДС' : `цены ${vatWords(mode)}`}${symbolOf(currency)}`
  const cell = ({ r }, { key }) => {
    const x = owner.get(r.id)
    switch (key) {
      case 'num': return r.code
      case 'name': return <>{r.name}{r.changed && <> <ChangeMark text={r.changed} /></>}</>
      case 'contract': return <><Link className="vor-link" to={contractLink(x.contract.id)}>{x.contract.number || 'без номера'}</Link>{named && <span className="vor-sub">{vatOfRow(x, r)}{symbolOf(x.contract.currency)}</span>}</>
      case 'unit': return r.unit
      case 'vol': return qty(r.volume)
      case 'materials': return r.dm ? <DmMark /> : money(r.matCost)
      case 'works': return money(r.workCost)
      case 'total': return money(r.total)
      case 'done': return <Meter value={fromQtyUnits(x.derived.presentedUnits(r.id))} of={r.volume} title={`Предъявлено ${qty(x.derived.presented(r.id))} из ${withUnit(qty(r.volume), r.unit)}`} />
      default: return null
    }
  }
  const hinted = (sum, value) => <span title={totalsHint(sum)}>{money(value)}</span>
  const cells = (sum) => ({
    materials: hinted(sum, sum.materials), works: hinted(sum, sum.works), total: hinted(sum, mainOf(sum)), done: pct(sum.done, mainOf(sum)),
  })
  const contractTitle = (x) => (
    <>
      {x.contract.number ? `№ ${x.contract.number}` : 'Без номера'}. {x.contract.subject}
      {named && pricesNote(perContract.get(x.contract.id))}
    </>
  )
  // У раздела из разных валют суммы «—»: называть нечего.
  const sectionTitle = (row) => {
    const sum = totalsFor(row.rows)
    return <>{groupLabel(row)}{named && sum.currency && pricesNote(sum)}</>
  }
  const foot = shownTotals ? footTotals(shownTotals) : []
  const pick = (key) => (on) => setState(on ? key : '')
  const count = (done) => ready.filter((x) => x.derived.finished === done).length
  const bandItems = items.map((x) => {
    const sums = perContract.get(x.contract.id)
    const note = !x.derived.pdc ? 'без ПДЦ' : x.read.status === 'error' ? 'не загрузился' : 'загружается…'
    // При разных режимах общий итог — «без НДС», а суммы договора — в его режиме: он назван у договора. При разных валютах
    // у договора названы и режим, и валюта.
    const own = sums && (!oneCurrency || (mixed && sums.mode !== 'mixed')) ? ` · ${vatWords(sums.mode === 'mixed' ? 'without' : sums.mode)}${symbolOf(x.contract.currency)}` : ''
    return { key: x.contract.id, label: `${contractNo(x.contract.number)}${own}. ${x.contract.subject}`, ...(sums ? { sums: totalSums(sums) } : { note }) }
  })

  return (
    <div className="bid-ws">
      <SummaryBand title={incomplete ? 'Все договоры · итог неполный' : 'Все договоры'} label="Договоры объекта" count={items.length} selected={picked} onSelect={setPicked}
        sums={totalSums(whole)} items={bandItems}
        action={(
          <ActionButton onClick={() => run(save)}
            disabled={incomplete || !list.length} title={incomplete ? 'Смету можно скачать, когда загружены все договоры объекта' : undefined}>
            <IconFileDown size={14} />Скачать смету
          </ActionButton>
        )} />
      {exportError}
      <Tools>
        <VorSearch value={query} onChange={setQuery} label="Работа, №, договор" />
        <FilterChip on={state === 'active'} onChange={pick('active')} count={count(false)}>Действующие</FilterChip>
        <FilterChip on={state === 'done'} onChange={pick('done')} count={count(true)}>Завершённые</FilterChip>
      </Tools>
      {absent ? <Absent item={absent} /> : rows.length ? (
        <VorTable className="bid-vor bid-kp-table ccn-table" label="Смета по объекту" columns={columns} rows={rows} cell={cell} onToggle={folds.toggle}
          groupCells={(row) => cells(totalsFor(row.rows))}
          group={(row) => (row.item ? contractTitle(row.item) : bySections ? sectionTitle(row) : groupLabel(row))}
          groupAside={(row) => (row.item ? <Link className="vor-link" to={contractLink(row.item.contract.id)}>К договору</Link> : null)}
          footerRows={foot.map((line) => ({
            id: line.id, label: line.label,
            cells: line.id === 'main'
              ? { ...cells(shownTotals), total: hinted(shownTotals, line.value) }
              : { materials: '', works: '', total: hinted(shownTotals, line.value), done: '' },
          }))}
          phoneFooter={foot.length > 0 && phoneTotal(foot[0], shownTotals.currency)} />
      ) : <div className="vor-void">Нет позиций по запросу</div>}
    </div>
  )
}

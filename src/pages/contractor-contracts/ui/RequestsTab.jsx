// «Заявки»: материалы по ПДЦ — по РП или силами СУ-10. Реестр и документ по адресу &request=N: черновик — RequestDraft,
// отправленная заявка — снимок строк только для чтения. Свойства — как у всех вкладок договора.
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { IconFileDown, IconPlus } from '../../../components/icons/ActionIcons'
import { ActionButton } from '../../../shared/ui/action-button'
import { FieldList } from '../../../shared/ui/field-list'
import { RegistryTable } from '../../../shared/ui/registry-table'
import { currencySymbol } from '../../../utils/estimateImport'
import { WAYS, requestBlock, requestTitle, sumTotals } from '../model/contracts'
import { money, parseQty, ruDate } from '../model/format'
import { createRequest } from '../model/store'
import { saveRequest } from '../model/xlsx'
import { contractLink, useGo } from './links'
import { Block, Chip, DocHead, Files, StepAction, SummaryBand, asFileRow, moneyTitle, saveFileRow, totalsHint, useExport, useFolds } from './parts'
import QtyTable from './QtyTable'
import RequestDraft, { requestSums } from './RequestDraft'
import { treeRows } from './rows'
import './Requests.css'

export default function RequestsTab({ contract, derived, drafts, organization }) {
  const go = useGo()
  const [params] = useSearchParams()
  const [sort, setSort] = useState({ key: 'num', dir: 'desc' })
  const request = drafts.requests.find((q) => String(q.number) === params.get('request'))
  if (request) {
    const View = request.state === 'draft' ? RequestDraft : RequestView
    return <View key={request.number} contract={contract} derived={derived} request={request} organization={organization} />
  }

  const { mode, of: amountOf } = requestSums(derived)
  const priceTitle = moneyTitle('По ценам ПДЦ', mode, contract.currency)
  const all = drafts.requests.map((q) => ({ q, lines: derived.requestLines(q), totals: derived.requestTotals(q), date: q.sentAt || q.savedAt }))
  const sent = all.filter((x) => x.q.state === 'sent')
  const sentTotals = sumTotals(sent.map((x) => x.totals))
  const value = { num: (x) => x.q.number, date: (x) => x.date, way: (x) => x.q.way || '', sum: (x) => amountOf(x.totals) ?? 0 }[sort.key]
  const rows = [...all].sort((a, b) => {
    const order = value(a) > value(b) ? 1 : value(a) < value(b) ? -1 : a.q.number - b.q.number
    return sort.dir === 'asc' ? order : -order
  })
  const open = (number) => contractLink(contract.id, { view: 'requests', request: number })
  const byWay = (way) => sent.filter((x) => x.q.way === way).length

  const supply = ({ way, fields }) => {
    if (way === 'rp') {
      return <>{fields.supplier || '—'}{fields.invoice && <div className="tp-sub-line ui-num">счёт № {fields.invoice}{fields.invoiceDate ? ` от ${ruDate(fields.invoiceDate)}` : ''}</div>}</>
    }
    if (!way) return '—'
    return <>{fields.due ? <span className="ui-num">к {ruDate(fields.due)}</span> : '—'}{fields.place && <div className="tp-sub-line">{fields.place}</div>}</>
  }
  const materials = (lines) => (lines.length
    ? <>{lines.slice(0, 2).map((line) => <div key={line.psdcRowId}>{line.material}</div>)}{lines.length > 2 && <div className="tp-sub-line">и ещё {lines.length - 2}</div>}</>
    : <span className="cab-muted">не выбраны</span>)

  const columns = [
    { key: 'num', header: '№', headerTitle: 'Номер заявки', sortKey: 'num', firstDir: 'desc', colClassName: 'ccn-w-n', align: 'center', numeric: true, cell: ({ q }) => q.number },
    { key: 'date', header: 'Дата', sortKey: 'date', firstDir: 'desc', colClassName: 'ccn-w-date', cell: ({ q, date }) => <Link className="link ccn-open ui-num" to={open(q.number)}>{ruDate(date)}</Link> },
    { key: 'way', header: 'Способ', sortKey: 'way', colClassName: 'ccn-w-status', cell: ({ q }) => (q.way ? WAYS[q.way].short : <span className="cab-muted">не выбран</span>) },
    { key: 'materials', header: 'Материалы', cellClassName: 'is-wide', cell: ({ lines }) => materials(lines) },
    { key: 'supply', header: 'Поставка', cellClassName: 'is-wide', colClassName: 'ccn-w-supply', cell: ({ q }) => supply(q) },
    { key: 'sum', header: priceTitle, sortKey: 'sum', firstDir: 'desc', colClassName: 'ccn-w-sum', align: 'end', numeric: true, cell: ({ totals }) => <b title={totalsHint(totals)}>{money(amountOf(totals))}</b> },
    { key: 'status', header: 'Статус', colClassName: 'ccn-w-status', cell: ({ q }) => (q.state === 'draft' ? <Chip label="Черновик" cls="is-wait" /> : <Chip label="Отправлена" cls="is-done" />) },
    {
      key: 'open', header: <span className="ui-sr-only">Открыть</span>, phoneLabel: null, colClassName: 'ccn-w-open',
      cell: ({ q }) => <Link className="rg-open-btn" to={open(q.number)} aria-label={`${q.state === 'draft' ? 'Продолжить' : 'Открыть'}: ${requestTitle(q)}`}>{q.state === 'draft' ? 'Продолжить' : 'Открыть заявку'}</Link>,
    },
  ]

  return (
    <div className="bid-ws">
      <SummaryBand title="Заявки на материалы" label="Заявки на материалы" actionWidth="9.5rem"
        sums={[
          { key: 'count', label: 'отправлено', value: sent.length },
          { key: 'material', label: 'по РП', value: byWay('rp') },
          { key: 'work', label: 'силами СУ-10', value: byWay('su10') },
          { key: 'total', label: priceTitle, value: money(sentTotals ? amountOf(sentTotals) : 0), title: sentTotals ? totalsHint(sentTotals) : undefined },
        ]}
        action={(
          <StepAction hint={requestBlock(contract, derived)} onClick={() => go({ contract: contract.id, view: 'requests', request: createRequest(contract.id) })}>
            <IconPlus size={14} />Новая заявка
          </StepAction>
        )} />
      <RegistryTable label="Заявки на материалы" className="ccn-list" density="dense" phone="cards" columns={columns} rows={rows} rowKey={(x) => x.q.number}
        rowProps={(x) => ({ 'data-request': x.q.number })} sort={sort}
        onSort={(key, first) => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 'asc' ? 'desc' : 'asc') : first }))} empty="Заявок пока нет." />
    </div>
  )
}

function RequestView({ contract, derived, request, organization }) {
  const folds = useFolds(() => true)
  const [run, exportError] = useExport()
  const { way, fields } = request
  const ordered = new Set(request.lines.map((line) => line.psdcRowId))
  const rp = way === 'rp'
  const invoiceSum = parseQty(fields.invoiceSum)
  const details = rp
    ? [
      ['Поставщик', [fields.supplier, fields.inn && `ИНН ${fields.inn}`].filter(Boolean).join(', ')],
      ['Счёт', `№ ${fields.invoice}${fields.invoiceDate ? ` от ${ruDate(fields.invoiceDate)}` : ''}`],
      ['Сумма счёта с НДС', `${money(Math.round(invoiceSum * 100))} ${currencySymbol(contract.currency)}`],
      ['Оплатить до', ruDate(fields.payTo)], ['Условия отгрузки', fields.shipping], ['Место поставки', fields.place],
    ]
    : [['Поставка к', ruDate(fields.due)], ['Место поставки', fields.place], ['Комментарий', fields.note]]
  return (
    <div className="bid-ws">
      <DocHead back={contractLink(contract.id, { view: 'requests' })} backLabel="Заявки" title={requestTitle(request)} chip={<Chip label="Отправлена" cls="is-done" />}
        note={`${ruDate(request.sentAt)} · ${WAYS[way].title}`}>
        <ActionButton onClick={() => run(() => saveRequest(contract, derived, request, organization))}><IconFileDown size={14} />Скачать заявку</ActionButton>
      </DocHead>
      {exportError}
      <QtyTable derived={derived} doc={request} kind="request" rows={treeRows(derived.parts, { folds, keep: (r) => ordered.has(r.id) })} onToggle={folds.toggle} />
      <Block id="request" title={rp ? 'Поставщик и счёт' : 'Поставка'}>
        <div className="ccn-fields"><FieldList emptyText="—" fields={details.map(([label, value]) => ({ label, value }))} /></div>
        {request.files.length > 0 && <Files label="Счёт поставщика" files={request.files.map((f) => asFileRow(f))} onDownload={saveFileRow} />}
      </Block>
    </div>
  )
}

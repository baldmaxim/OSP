// «Акты КС»: сводка по договору с действиями и реестр актов; открытый акт — в адресе (&act=8), неизвестный номер оставляет
// реестр. Акт один на договор вместе с его ДС (решение 29.12). Свойства — как у всех вкладок договора (ContractScreen).
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { IconFileDown, IconPlus } from '../../../components/icons/ActionIcons'
import { ActionButton } from '../../../shared/ui/action-button'
import { RegistryTable } from '../../../shared/ui/registry-table'
import { actBlock, actTitle, sumTotals } from '../model/contracts'
import { money, pct, periodLabel, ruDate } from '../model/format'
import { createAct } from '../model/store'
import { saveKs2, saveKs2Template, saveKs3 } from '../model/xlsx'
import ActDraft from './ActDraft'
import ActView from './ActView'
import { contractLink, useGo } from './links'
import { Chip, StepAction, SummaryBand, mainOf, moneyTitle, totalsHint, useExport } from './parts'
import './Acts.css'

const SORT = { num: (x) => x.act.number, period: (x) => x.act.periodFrom, sum: (x) => x.sum ?? -Infinity }

export default function ActsTab({ contract, derived, drafts, organization }) {
  const go = useGo()
  const [params] = useSearchParams()
  const [sort, setSort] = useState({ key: 'num', dir: 'desc' })
  const [run, exportError] = useExport()
  const act = drafts.acts.find((a) => String(a.number) === params.get('act'))
  if (act) {
    const View = act.state === 'draft' ? ActDraft : ActView
    return <View key={act.number} contract={contract} derived={derived} act={act} organization={organization} />
  }

  const { currency } = contract
  // У договора с разными режимами НДС все суммы списка — без НДС, даже если в акте строки только одной части.
  const main = (totals) => mainOf({ ...totals, mode: derived.pdc.mode })
  const mode = derived.pdc.mode === 'mixed' ? 'without' : derived.pdc.mode
  const pdc = mainOf(derived.pdc)

  const ordered = [...drafts.acts].sort((a, b) => a.number - b.number)
  const totals = ordered.map((a) => derived.actTotals(a))
  const list = ordered.map((a, i) => ({
    act: a, sum: main(totals[i]), hint: totalsHint(totals[i]), start: main(sumTotals(totals.slice(0, i + 1))),
  }))
  const dir = sort.dir === 'asc' ? 1 : -1
  list.sort((a, b) => dir * (SORT[sort.key](a) > SORT[sort.key](b) ? 1 : -1))

  const open = (number) => contractLink(contract.id, { view: 'acts', act: number })
  const columns = [
    { key: 'num', header: '№', headerTitle: 'Номер акта', sortKey: 'num', firstDir: 'desc', colClassName: 'ccn-w-n', align: 'center', numeric: true, cell: ({ act: a }) => a.number },
    {
      key: 'period', header: 'Период', sortKey: 'period', firstDir: 'desc', colClassName: 'ccn-w-period',
      cell: ({ act: a }) => <Link className="link ccn-open" to={open(a.number)}>{periodLabel(a.periodFrom)}</Link>,
    },
    {
      key: 'docs', header: 'Документы', cellClassName: 'is-wide', cell: ({ act: a }) => (a.state === 'draft' && !a.formed
        ? <span className="cab-muted">КС-2 и КС-3 ещё не сформированы</span>
        : (
          <span className="ccn-forms">
            <button type="button" className="ctp-dl" onClick={() => run(() => saveKs2(contract, derived, a, organization))}><IconFileDown size={14} />КС-2</button>
            <button type="button" className="ctp-dl" onClick={() => run(() => saveKs3(contract, derived, a, organization))}><IconFileDown size={14} />КС-3</button>
            <span className="cab-muted">{a.files.length ? `сканов: ${a.files.length}` : 'без сканов'}</span>
          </span>
        )),
    },
    {
      key: 'sum', header: moneyTitle('За период', mode, currency), sortKey: 'sum', firstDir: 'desc', colClassName: 'ccn-w-sum', align: 'end', numeric: true,
      cell: ({ sum, hint }) => <b title={hint}>{money(sum)}</b>,
    },
    { key: 'start', header: moneyTitle('С начала работ', mode, currency), colClassName: 'ccn-w-sum', align: 'end', numeric: true, cell: ({ start }) => money(start) },
    { key: 'share', header: '% ПДЦ', colClassName: 'ccn-w-pct', align: 'end', numeric: true, cell: ({ start }) => pct(start, pdc) },
    {
      key: 'status', header: 'Статус', colClassName: 'ccn-w-status', cell: ({ act: a }) => (a.state === 'draft'
        ? <Chip label="Черновик" cls="is-wait" />
        : <><Chip label="Предъявлен" cls="is-done" /><div className="tp-sub-line ui-num">{ruDate(a.presentedAt)}</div></>),
    },
    {
      key: 'open', header: <span className="ui-sr-only">Открыть</span>, phoneLabel: null, colClassName: 'ccn-w-open',
      cell: ({ act: a }) => <Link className="rg-open-btn" to={open(a.number)} aria-label={`${a.state === 'draft' ? 'Продолжить' : 'Открыть'}: ${actTitle(a)}`}>{a.state === 'draft' ? 'Продолжить' : 'Открыть акт'}</Link>,
    },
  ]

  const block = actBlock(contract, derived)
  const create = () => {
    const number = createAct(contract.id)
    if (number) go({ contract: contract.id, view: 'acts', act: number })
  }
  return (
    <div className="bid-ws">
      <SummaryBand
        title="Предъявлено по КС" label="Предъявлено по договору" actionWidth="19.5rem"
        sums={[
          { key: 'count', label: 'актов', value: drafts.acts.filter((a) => a.state === 'presented').length },
          { key: 'work', label: moneyTitle('Остаток ПДЦ', null, currency), value: money(pdc == null || derived.done == null ? null : pdc - derived.done), title: totalsHint(derived.pdc) },
          { key: 'total', label: moneyTitle('Предъявлено', mode, currency), value: money(derived.done), title: totalsHint(derived.pdc) },
          { key: 'count', label: 'от ПДЦ', value: pct(derived.done, pdc) },
        ]}
        action={(
          <>
            <ActionButton onClick={() => run(() => saveKs2Template(contract, derived, derived.draftAct))} title="Пустая КС-2 с позициями и остатками ПДЦ: заполните объёмы и загрузите в акт">
              <IconFileDown size={14} />Шаблон КС-2
            </ActionButton>
            <StepAction hint={block} onClick={create}><IconPlus size={14} />Новый акт</StepAction>
          </>
        )}
      />
      {exportError}
      {/* На подписании причина видна и без наведения на кнопку: других актов здесь не будет. */}
      <RegistryTable
        label="Акты КС" className="ccn-list" density="dense" phone="cards" columns={columns} rows={list} rowKey={(x) => x.act.number}
        rowProps={({ act: a }) => ({ 'data-act': a.number })} sort={sort}
        onSort={(key, first) => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 'asc' ? 'desc' : 'asc') : first }))}
        empty={contract.status === 'signing' ? `${block}.` : 'Актов пока нет.'}
      />
    </div>
  )
}

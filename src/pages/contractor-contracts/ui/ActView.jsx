// Предъявленный акт: строки из снимка, КС-3 и подписанные сканы. Изменить его нельзя. «Предъявлено ранее» — актами до этого.
import { useMemo } from 'react'
import { IconFileDown } from '../../../components/icons/ActionIcons'
import { ActionButton } from '../../../shared/ui/action-button'
import { actTitle, scanMarks } from '../model/contracts'
import { money, periodLabel, periodRange, ruDate } from '../model/format'
import { saveKs2, saveKs3 } from '../model/xlsx'
import { contractLink } from './links'
import { Block, Chip, DocHead, Files, asFileRow, gapShort, moneyTitle, saveFileRow, totalsHint, useExport, useFolds } from './parts'
import QtyTable from './QtyTable'
import { treeRows } from './rows'

// Суммы акта по §3.7: при ставке 0 строки НДС нет, неизвестная ставка названа. key — поле Totals.
export function vatSums(totals) {
  const zero = totals.rate === 0
  let vat = totals.rate == null ? 'НДС' : `НДС ${String(totals.rate).replace('.', ',')}\u00a0%`
  if (totals.unknown.length) vat = 'НДС: ставка не указана'
  return [
    { key: 'net', name: 'Без НДС' },
    !zero && { key: 'vat', name: vat },
    { key: 'gross', name: zero ? 'Всего' : 'Всего с НДС' },
  ].filter(Boolean)
}

export default function ActView({ contract, derived, act, organization }) {
  const folds = useFolds(() => true)
  const [run, exportError] = useExport()
  const ks = useMemo(() => derived.ks3(act), [derived, act])
  const marks = scanMarks(act)
  const rows = useMemo(() => {
    const ids = new Set(act.lines.map((line) => line.psdcRowId))
    return treeRows(derived.parts, { folds, keep: (r) => ids.has(r.id) })
  }, [derived.parts, act, folds])
  const { currency } = contract
  return (
    <div className="bid-ws">
      <DocHead
        back={contractLink(contract.id, { view: 'acts' })} backLabel="Акты КС" title={`${actTitle(act)}, ${periodLabel(act.periodFrom)}`}
        chip={<Chip label="Предъявлен" cls="is-done" />} note={`${ruDate(act.presentedAt)} · период ${periodRange(act.periodFrom)}`}
      >
        <ActionButton onClick={() => run(() => saveKs2(contract, derived, act, organization))}><IconFileDown size={14} />КС-2</ActionButton>
        <ActionButton onClick={() => run(() => saveKs3(contract, derived, act, organization))}><IconFileDown size={14} />КС-3</ActionButton>
      </DocHead>
      {contract.gaps.length > 0 && <p className="ctp-note is-warn ccn-act-note" role="note">{gapShort(contract)}</p>}
      {exportError}
      <QtyTable derived={derived} doc={act} kind="act" rows={rows} onToggle={folds.toggle} />
      <Block id="ks3" title="КС-3. Справка о стоимости выполненных работ">
        <div className="ccn-ks3-wrap">
          <table className="ccn-ks3" aria-label="КС-3">
            <thead>
              <tr>
                <td />
                {['С начала работ', 'С начала года', 'За период'].map((name) => <th key={name} scope="col">{moneyTitle(name, null, currency)}</th>)}
              </tr>
            </thead>
            <tbody>
              {vatSums(ks.start).map(({ key, name }) => (
                <tr key={key}>
                  <th scope="row">{name}</th>
                  {[ks.start, ks.year, ks.period].map((totals, i) => <td key={i} title={totalsHint(totals)}>{money(totals[key])}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Block>
      <Block id="scans" title="Подписанные сканы" count={String(act.files.length)}>
        <Files label="Подписанные сканы" files={act.files.map((item, i) => asFileRow(item, undefined, marks[i]))} onDownload={saveFileRow} />
      </Block>
    </div>
  )
}

// Договор — на каркасе экрана тендера: путь и номер, статус, объект с адресом, предмет, сведения строкой, вкладки корешками.
// Шапка показывается сразу, вкладки с ПДЦ ждут её прочтения; «Документы» от ПДЦ не зависят.
import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import TenderScreen, { periodFact } from '../../../components/tender-screen/TenderScreen'
import { IconUser, IconDocsStack, IconFileText } from '../../../components/icons/ToolbarIcons'
import { IconFileCheck, IconFolder } from '../../../components/icons/ActionIcons'
import { IconPackage, IconCalculator } from '../../../components/icons/TenderHubIcons'
import { LoadingState } from '../../../shared/ui/loading-state'
import { amendmentLabel } from '../../../utils/dcRequestContracts'
import { currencySymbol } from '../../../utils/estimateImport'
import { phoneHref } from '../../../utils/siteContacts'
import { pluralRu } from '../../../utils/tenderScreenModel'
import { derive } from '../model/contracts'
import { useDrafts, useFiles, useParts } from '../model/data'
import { money, pct, ruDate } from '../model/format'
import { objectLink, registryLink, useGo } from './links'
import { Chip, GapsNote, LoadError, agreementsOf, mainOf, statusOf, totalsHint, vatWords } from './parts'
import PdcTab from './PdcTab'
import MaterialsTab from './MaterialsTab'
import RequestsTab from './RequestsTab'
import ActsTab from './ActsTab'
import DocsTab from './DocsTab'

const NO_PDC = 'Откроется, когда СУ-10 загрузит ПДЦ договора'
const NO_DRAFT = { acts: [], requests: [] }
const strong = (value) => ({ text: String(value), strong: true })
const plain = (value) => ({ text: value })
const PENDING = { signing: 'на подписании', paused: 'приостановлено' }

function Loaded({ view, children }) {
  if (view.status === 'error') return <LoadError text={`Не удалось загрузить ПДЦ: ${view.error?.message || 'нет ответа сервера'}`} onRetry={view.retry} />
  if (view.status !== 'ready') return <LoadingState label="Загружаем ПДЦ…" />
  return children
}

// Сводки вкладок: пока ПДЦ не прочитана, вместо чисел — ход чтения.
function summaries(derived, view, drafts, files) {
  const waiting = plain(view.status === 'error' ? 'не загрузилась' : 'загружается…')
  let pdc = [plain('не загружена')]
  let materials = [plain('нет ПДЦ')]
  if (derived.pdc) {
    pdc = [waiting]
    materials = [waiting]
    if (derived.loaded) {
      const rows = derived.parts.flatMap((part) => part.rows)
      const named = new Map(rows.filter((r) => r.hasMaterial).map((r) => [JSON.stringify([r.material, r.unit, r.dm]), r.dm]))
      pdc = [strong(rows.length), plain(` ${pluralRu(rows.length, 'позиция', 'позиции', 'позиций')}`)]
      materials = [strong(named.size), plain(', из них ДМ '), strong([...named.values()].filter(Boolean).length)]
    }
  }
  const sent = drafts.requests.filter((q) => q.state === 'sent').length
  const requests = drafts.requests.length
    ? [strong(sent), plain(` отправлено${drafts.requests.length > sent ? `, черновик ${drafts.requests.length - sent}` : ''}`)]
    : [plain('заявок нет')]
  const presented = drafts.acts.filter((a) => a.state === 'presented')
  const acts = drafts.acts.length
    ? [strong(presented.length), plain(` предъявлено${derived.draftAct ? ', черновик 1' : ''}`)]
    : [plain('актов нет')]
  let docs = [plain(files.status === 'error' ? 'не загрузились' : 'загружаются…')]
  if (files.status === 'ready') {
    const count = files.files.length + presented.reduce((sum, a) => sum + a.files.length, 0)
    docs = count ? [strong(count), plain(` ${pluralRu(count, 'файл', 'файла', 'файлов')}`)] : [plain('ещё нет')]
  }
  return { pdc, materials, requests, acts, docs }
}

export default function ContractScreen({ contract, contracts, organization }) {
  const go = useGo()
  const [params] = useSearchParams()
  const single = useMemo(() => [contract], [contract])
  const view = useParts(single).get(contract.id)
  const drafts = useDrafts()[contract.id] || NO_DRAFT
  const files = useFiles(contract)
  const derived = useMemo(() => derive(contract, view.parts, drafts), [contract, view.parts, drafts])
  // Причину закрытой вкладки на телефоне не увидеть подсказкой: по касанию она встаёт текстом под вкладками.
  const [explain, setExplain] = useState(false)
  const noPdc = derived.pdc == null
  const props = { contract, contracts, derived, drafts, organization }
  const person = contract.engineer
  const agreements = agreementsOf(contract)

  const price = () => {
    if (noPdc) return contract.amount == null ? '—' : `${money(contract.amount)} ${currencySymbol(contract.currency)}`
    const main = mainOf(derived.pdc)
    if (main == null) return <span title={totalsHint(derived.pdc)}>—</span>
    return `${money(main)} ${currencySymbol(derived.pdc.currency)} ${vatWords(derived.pdc.mode === 'mixed' ? 'without' : derived.pdc.mode)}`
  }
  const facts = [
    {
      key: 'contract', label: 'Договор', className: 'ui-num',
      content: `${contract.date ? `от ${ruDate(contract.date)}` : 'без даты'}${agreements.length ? `, ${agreements.map((d) => amendmentLabel({ contract_number: d.number })).join(', ')}` : ''}`,
    },
    periodFact({ start: ruDate(contract.start), end: ruDate(contract.end) }),
    { key: 'price', label: noPdc ? 'Сумма договора' : 'Цена по ПДЦ', className: 'ui-num', content: price() },
    !noPdc && { key: 'done', label: 'Предъявлено', className: 'ui-num', content: pct(derived.done, mainOf(derived.pdc)) },
    {
      key: 'responsible', label: 'Ответственный СУ-10', icon: <IconUser size={14} />,
      content: person
        ? (
          <>
            <span className="tsc-person">{person.name}</span>
            {person.phone && <> {phoneHref(person.phone) ? <a className="tsc-phone ui-num" href={phoneHref(person.phone)}>{person.phone}</a> : <span className="tsc-phone ui-num">{person.phone}</span>}</>}
          </>
        )
        : <span className="tsc-muted">—</span>,
    },
  ].filter(Boolean)

  const caption = summaries(derived, view, drafts, files)
  const tabs = [
    { key: 'pdc', title: 'ПДЦ', icon: <IconCalculator size={18} />, render: () => <Loaded view={view}><PdcTab {...props} /></Loaded> },
    { key: 'materials', title: 'Материалы', icon: <IconPackage size={18} />, render: () => <Loaded view={view}><MaterialsTab {...props} /></Loaded> },
    { key: 'requests', title: 'Заявки', icon: <IconDocsStack size={18} />, render: () => <Loaded view={view}><RequestsTab {...props} /></Loaded> },
    { key: 'acts', title: 'Акты КС', icon: <IconFileCheck size={18} />, render: () => <Loaded view={view}><ActsTab {...props} /></Loaded> },
    { key: 'docs', title: 'Документы', icon: <IconFolder size={18} />, render: () => <DocsTab {...props} /> },
  ].map((t) => ({
    ...t, subs: [], summary: { parts: caption[t.key] },
    disabled: noPdc && ['materials', 'requests', 'acts'].includes(t.key), disabledReason: NO_PDC,
    render: () => <>{explain && noPdc && <p className="ctp-note is-off" role="status">{NO_PDC}.</p>}{t.render()}</>,
  }))
  const wanted = tabs.find((t) => t.key === params.get('view') && !t.disabled)

  const pending = contract.pending.map((d) => `${amendmentLabel({ contract_number: d.number })} ${PENDING[d.status]}`)
  const alert = (contract.gaps.length > 0 || pending.length > 0) && (
    <>
      <GapsNote contract={contract} />
      {pending.length > 0 && <p className="ctp-note is-off ccn-pending">{pending.join('; ')} — в суммы не входит.</p>}
    </>
  )
  const estimate = contract.object.id && contracts.some((c) => c.object.id === contract.object.id && c.refs.some((ref) => ref.psdcId))

  return (
    <TenderScreen
      className="ctp-screen ccn-screen"
      tabsLabel="Разделы договора"
      view={{
        audience: 'contractor', id: contract.id, title: contract.object.name, address: contract.object.address, status: {}, facts: { works: contract.subject },
        crumbs: [{ key: 'contracts', label: 'Договоры', to: registryLink() }, { key: 'num', label: contract.number ? `№ ${contract.number}` : 'Без номера', current: true }],
      }}
      lead={<Chip {...statusOf(contract, derived)} />}
      actions={estimate && <Link className="ctp-how" to={objectLink(contract.object.id)}><IconFileText size={16} />Смета по объекту</Link>}
      alert={alert || null}
      facts={facts}
      tabs={tabs}
      active={{ tab: wanted?.key || 'pdc', sub: null }}
      onTab={(next) => { setExplain(false); go({ contract: contract.id, view: next }, true) }}
      onDisabledTab={() => setExplain(true)}
      onSub={() => {}}
    />
  )
}

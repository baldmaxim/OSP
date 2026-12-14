import { useState } from 'react'
import PersonName from '../PersonName'
import BlacklistMark from '../BlacklistMark'
import { IconTrophy, IconCalendar, IconFlag, IconClock } from '../icons/ActionIcons'
import { IconUser } from '../icons/ToolbarIcons'
import { IconHardHat } from '../icons/TenderHubIcons'
import TenderHead from './TenderHead'
import TenderFacts from './TenderFacts'
import TenderTabCards from './TenderTabCards'
import TenderSubTabs from './TenderSubTabs'
import TenderArchive from './TenderArchive'

// Столбцы таблицы сведений из view.facts (toTenderView). «Победитель/Победители» — только когда победитель назначен.
function factColumns(facts) {
  const { responsible, winners, countdown } = facts
  const dash = <span className="tsc-muted">—</span>
  const columns = [
    { key: 'works', label: 'Выполняемые работы', icon: <IconHardHat size={14} />, width: 30, content: facts.works || dash },
    { key: 'start', label: 'Начало работ', icon: <IconCalendar size={14} />, width: 12, className: 'ui-num', content: facts.start || dash },
    { key: 'end', label: 'Окончание работ', icon: <IconFlag size={14} />, width: 13, className: 'ui-num', content: facts.end || dash },
    {
      key: 'tenderEnd',
      label: 'Окончание тендера',
      icon: <IconClock size={14} />,
      width: 17,
      content: facts.tenderEnd
        ? (
          <>
            <span className="ui-num">{facts.tenderEnd}</span>
            {countdown && <> <span className={`tsc-soon${countdown.kind === 'today' ? ' is-today' : ''}`}>{countdown.text}</span></>}
          </>
        )
        : dash,
    },
    {
      key: 'responsible',
      label: 'Ответственный по тендеру',
      icon: <IconUser size={14} />,
      width: 28,
      content: responsible.name
        ? (
          <>
            <PersonName full={responsible.name} titlePrefix={responsible.position} />
            {responsible.phone && <> <a className="tsc-phone ui-num" href={`tel:${responsible.tel}`}>{responsible.phone}</a></>}
          </>
        )
        : <span className="tsc-muted">не назначен</span>,
    },
  ]
  if (winners.length > 0) {
    // С победителем таблице нужна ширина: остальные столбцы чуть уже.
    const widths = [22, 10, 12, 15, 21]
    widths.forEach((w, i) => { columns[i].width = w })
    columns.push({
      key: 'winners',
      label: winners.length > 1 ? 'Победители' : 'Победитель',
      icon: <IconTrophy size={14} />,
      width: 20,
      className: 'tsc-winners',
      content: winners.map((w) => (
        <span key={w.id} className="tsc-winner">
          {w.name}<BlacklistMark status={w.status} />{w.scope ? ` — ${w.scope}` : ''}
        </span>
      )),
    })
  }
  return columns
}

// Каркас экрана тендера: шапка (путь, заголовок, сведения, примечание), вкладки-карточки со сводкой, панель вкладки с
// подвкладками и архивом. Без обращений к серверу: данные и содержимое вкладок — от страницы (props).
//
//   view      — toTenderView() из модели;
//   marks     — отметка перезапуска (узел); links — плашки документов («ПЗ ↗», «Сводная КП ↗»); actions — значки справа от
//               названия; notes — блок примечания (узел);
//   tabs      — [{ key, title, summary, subs: [{ key, label, count }], archive: [строки], render(sub) → узел }];
//   active    — { tab, sub }; onTab(tab), onSub(tab, sub); onDisabledTab(tab) — щелчок по недоступной вкладке (disabled у
//               элемента tabs; у сотрудника таких нет);
//   keepAlive — [{ tab, sub, mounted, node }]: подвкладка, которая после первого открытия остаётся смонтированной (скрытой),
//               чтобы возврат не грузил всё заново и не терял незаконченный ввод;
//   onArchiveDocs(row) — «Документы (N)» архивной строки; children — окна, им нужен корень экрана (стили ui-work).
export default function TenderScreen({
  view, marks = null, links = null, actions = null, notes = null, tabs, active, onTab, onDisabledTab, onSub, keepAlive = [], onArchiveDocs, children,
}) {
  const [archiveOpen, setArchiveOpen] = useState({})
  const tab = tabs.find((t) => t.key === active.tab && !t.disabled) || tabs.find((t) => !t.disabled) || tabs[0]
  const subs = tab.subs || []
  const archive = tab.archive || []
  const isKept = (sub) => keepAlive.some((k) => k.tab === tab.key && k.sub === sub)
  const content = tab.render(active.sub)

  return (
    <div className="tender-detail-page tsc ui-work" data-audience={view.audience}>
      <header className="tsc-head">
        <TenderHead view={view} marks={marks} links={links} actions={actions} />
        <TenderFacts columns={factColumns(view.facts)} />
        {notes}
      </header>

      <TenderTabCards tabs={tabs} active={tab.key} onSelect={onTab} onDisabledSelect={onDisabledTab} />

      <section className="tsc-panel" id={`tsc-panel-${tab.key}`} role="tabpanel" aria-labelledby={`tsc-tab-${tab.key}`} data-panel={tab.key}>
        {(subs.length > 0 || archive.length > 0) && (
          <div className="tsc-bar">
            {subs.length > 0 && (
              <TenderSubTabs
                tabKey={tab.key}
                subs={subs}
                active={active.sub}
                onSelect={(sub) => onSub(tab.key, sub)}
                label={`Разделы: ${tab.title}`}
              />
            )}
            <TenderArchive
              id={`tsc-archive-${tab.key}`}
              rows={archive}
              open={!!archiveOpen[tab.key]}
              onToggle={() => setArchiveOpen((prev) => ({ ...prev, [tab.key]: !prev[tab.key] }))}
              onDocs={onArchiveDocs}
            />
          </div>
        )}
        {/* Панель подвкладки: у вкладок с подвкладками — role="tabpanel", связанная с выбранной подвкладкой (aria-labelledby). */}
        {content != null && !(subs.length && isKept(active.sub)) && (
          <div
            className="tsc-pane"
            data-sub={active.sub || undefined}
            {...(subs.length ? { id: `tsc-pane-${tab.key}-${active.sub}`, role: 'tabpanel', 'aria-labelledby': `tsc-sub-${tab.key}-${active.sub}` } : {})}
          >{content}</div>
        )}
        {keepAlive.filter((k) => k.mounted).map((k) => (
          <div
            key={`${k.tab}:${k.sub}`}
            className="tsc-pane"
            data-sub={k.sub}
            id={`tsc-pane-${k.tab}-${k.sub}`}
            role="tabpanel"
            aria-labelledby={`tsc-sub-${k.tab}-${k.sub}`}
            hidden={!(k.tab === tab.key && k.sub === active.sub)}
          >{k.node}</div>
        ))}
      </section>

      {children}
    </div>
  )
}

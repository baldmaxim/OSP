import { useState } from 'react'
import ClampText from '../ClampText'
import BlacklistMark from '../BlacklistMark'
import { IconTrophy, IconCalendar, IconClock, IconChevronDown } from '../icons/ActionIcons'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import { IconUser } from '../icons/ToolbarIcons'
import { IconHardHat } from '../icons/TenderHubIcons'
import TenderHead from './TenderHead'
import TenderFacts from './TenderFacts'
import TenderTabCards from './TenderTabCards'
import TenderSubTabs from './TenderSubTabs'
import TenderArchive from './TenderArchive'

const dash = <span className="tsc-muted">—</span>

// «Сроки проведения работ»: начало и окончание одним сведением (общее для сотрудника и подрядчика).
export function periodFact({ start, end }) {
  const content = start && end ? `${start} – ${end}` : start ? `с ${start}` : end ? `до ${end}` : dash
  return { key: 'period', label: 'Сроки проведения работ', icon: <IconCalendar size={14} />, className: 'ui-num', content }
}

// Срок и отсчёт «через N дн.»: prefix — «до» у подрядчика.
export function deadlineFact({ label, prefix = '', date, countdown }) {
  return {
    key: 'tenderEnd',
    label,
    icon: <IconClock size={14} />,
    content: date
      ? (
        <>
          <span className="ui-num">{prefix}{date}</span>
          {countdown && <> <span className={`tsc-soon${countdown.kind === 'today' ? ' is-today' : ''}`}>{countdown.text}</span></>}
        </>
      )
      : dash,
  }
}

// Сведения сотрудника из view.facts (toTenderView): срок — первым, «Победитель/Победители» — только когда назначен, «Создан» — последним.
function factColumns(facts, createdAt) {
  const { responsible, winners, countdown } = facts
  return [
    deadlineFact({ label: 'Окончание тендера', date: facts.tenderEnd, countdown }),
    periodFact(facts),
    {
      key: 'responsible',
      label: 'Ответственный',
      icon: <IconUser size={14} />,
      // Телефон и почта — общая, см. TENDER_RESPONSIBLE_EMAIL в модели.
      content: responsible.name
        ? (
          <>
            {/* ФИО целиком, без инициалов (решение владельца 28.12.2026); должность — в подсказке. */}
            <span className="tsc-person" title={responsible.position || undefined}>{responsible.name}</span>
            {responsible.phone && <> <a className="tsc-phone ui-num" href={`tel:${responsible.tel}`}>{responsible.phone}</a></>}
            {responsible.email && <> <a className="tsc-mail" href={`mailto:${responsible.email}`}>{responsible.email}</a></>}
          </>
        )
        : <span className="tsc-muted">не назначен</span>,
    },
    winners.length > 0 && {
      key: 'winners',
      label: winners.length > 1 ? 'Победители' : 'Победитель',
      icon: <IconTrophy size={14} />,
      className: 'tsc-winners',
      content: winners.map((w, i) => (
        <span key={w.id} className="tsc-winner">
          {i > 0 && '; '}{w.name}<BlacklistMark status={w.status} />{w.scope ? ` — ${w.scope}` : ''}
        </span>
      )),
    },
    createdAt && { key: 'created', label: 'Создан', className: 'ui-num tsc-created', content: createdAt },
  ].filter(Boolean)
}

// «Выполняемые работы» — строкой под названием: значок каски вместо подписи (подпись — для диктора и в подсказке), длинный текст —
// одной строкой (на телефоне двумя) с «Показать полностью».
function TenderWorks({ works }) {
  const phone = useMediaQuery('(max-width: 768px)')
  return (
    <div className="tsc-works" title="Выполняемые работы">
      <span className="tsc-fi" aria-hidden="true"><IconHardHat size={14} /></span>
      <span className="ui-sr-only">Выполняемые работы: </span>
      {works ? <ClampText text={works} lines={phone ? 2 : 1} /> : dash}
    </div>
  )
}

// Примечание тендера (решение владельца 25.12.2026): заполнено — текст виден целиком, пустое — одной строкой. Фокус в поле открывает
// его для правки, уголок сворачивает текст до строки и обратно. Само не сворачивается: сдвиг страницы при уходе из поля сбивал бы
// щелчок по тому, что ниже.
function TenderNotes({ filled, children }) {
  const [state, setState] = useState(null) // null — по заполненности, 'edit' — правка, true / false — выбор уголком
  const open = state === null ? filled : !!state
  return (
    <div className={`tsc-notes${open ? ' is-open' : ''}${state === 'edit' ? ' is-edit' : ''}`} onFocus={(e) => { if (e.target.tagName === 'TEXTAREA') setState('edit') }}>
      {children}
      <button type="button" className="tsc-notes-toggle" aria-expanded={open} aria-label={open ? 'Свернуть примечание' : 'Развернуть примечание'}
        onClick={() => setState(!open)}>
        <IconChevronDown size={14} />
      </button>
    </div>
  )
}

// Каркас экрана тендера: шапка (путь, заголовок, выполняемые работы, сведения, примечание), вкладки-карточки со сводкой, панель вкладки с
// подвкладками и архивом. Без обращений к серверу: данные и содержимое вкладок — от страницы (props).
//
//   view      — toTenderView() из модели;
//   lead      — плашка между номером и названием объекта (статус участия подрядчика);
//   marks     — отметка перезапуска (узел); links — плашки документов («ПЗ ↗», «Сводная КП ↗»); actions — значки справа от
//               названия; notes — поле примечания, notesFilled — в нём есть текст (раскрыто), alert — строка состояния под ним (узел);
//   tabs      — [{ key, title, summary, subs: [{ key, label, count }], archive: [строки], render(sub) → узел }];
//   active    — { tab, sub }; onTab(tab), onSub(tab, sub); onDisabledTab(tab) — щелчок по недоступной вкладке (disabled у
//               элемента tabs; у сотрудника таких нет);
//   keepAlive — [{ tab, sub, mounted, node }]: подвкладка, которая после первого открытия остаётся смонтированной (скрытой),
//               чтобы возврат не грузил всё заново и не терял незаконченный ввод. Без sub — вся верхняя вкладка без подвкладок
//               (экран подрядчика, «Отправка КП»): пока она выбрана, обычный рендер tabs[i].render() подавлен — иначе в панели
//               были бы два экземпляра (своя очередь записи у каждого); node показывается после первого открытия, скрытый
//               (hidden), пока выбрана другая вкладка;
//   facts     — сведения шапки строкой (TenderFacts variant="line"); без них — сведения сотрудника (factColumns из view.facts);
//   className — класс корня сверх базовых (стили экрана подрядчика);
//   tabsLabel — имя списка вкладок для диктора; без него — «Разделы тендера»;
//   onArchiveDocs(row) — «Документы (N)» архивной строки; children — окна, им нужен корень экрана (стили ui-work).
export default function TenderScreen({
  view, lead = null, marks = null, links = null, actions = null, notes = null, notesFilled = false, alert = null, tabs, active, onTab, onDisabledTab, onSub, keepAlive = [], onArchiveDocs, children,
  facts = null, className = '', tabsLabel,
}) {
  const [archiveOpen, setArchiveOpen] = useState({})
  const tab = tabs.find((t) => t.key === active.tab && !t.disabled) || tabs.find((t) => !t.disabled) || tabs[0]
  const subs = tab.subs || []
  const archive = tab.archive || []
  const isKept = (sub) => keepAlive.some((k) => k.tab === tab.key && k.sub === sub)
  // Верхняя вкладка без подвкладок, сохраняемая целиком: её узел рисует список keepAlive, обычный рендер — нет.
  const topKept = keepAlive.some((k) => k.tab === tab.key && k.sub == null)
  const content = topKept ? null : tab.render(active.sub)

  return (
    <div className={`tender-detail-page tsc ui-work${className ? ` ${className}` : ''}`} data-audience={view.audience}>
      <header className="tsc-head">
        <TenderHead view={view} lead={lead} marks={marks} links={links} actions={actions} />
        <TenderWorks works={view.facts.works} />
        <TenderFacts variant="line" columns={facts || factColumns(view.facts, view.createdAt)} />
        {notes && <TenderNotes key={view.id} filled={notesFilled}>{notes}</TenderNotes>}
        {alert}
        {/* Вкладки — корешками у нижнего края шапки, панель примыкает к ним. */}
        <TenderTabCards tabs={tabs} active={tab.key} onSelect={onTab} onDisabledSelect={onDisabledTab} label={tabsLabel} />
      </header>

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
        {keepAlive.filter((k) => k.mounted).map((k) => (k.sub == null ? (
          <div
            key={`${k.tab}:`}
            className="tsc-pane"
            data-kept-tab={k.tab}
            hidden={k.tab !== tab.key}
          >{k.node}</div>
        ) : (
          <div
            key={`${k.tab}:${k.sub}`}
            className="tsc-pane"
            data-sub={k.sub}
            id={`tsc-pane-${k.tab}-${k.sub}`}
            role="tabpanel"
            aria-labelledby={`tsc-sub-${k.tab}-${k.sub}`}
            hidden={!(k.tab === tab.key && k.sub === active.sub)}
          >{k.node}</div>
        )))}
      </section>

      {children}
    </div>
  )
}

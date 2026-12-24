import { useRef, useState } from 'react'
import TenderDocumentsTab from '../../TenderDocumentsTab'
import TenderProposalsCompare from '../../TenderProposalsCompare'
import { IconChevronDown } from '../../icons/ActionIcons'
import KpSummaryLinkControl from './KpSummaryLinkControl'
import KpFinalDocControl from './KpFinalDocControl'

// Кнопки строки «Сравнение КП»: «Сводная КП» (окошко со ссылкой) и «Итоговый документ · N ▾» (при «Завершен»). Какое окошко
// открыто, помнит этот компонент, а не раздел: открытие и закрытие окошка не перерисовывает таблицы сравнения.
// Пока владелец открытого окошка занят (идёт запись ссылки или загрузка файла), окошки не закрываются и не переключаются:
// контрол сообщает занятость через onBusyChange, а запрос onOpenChange получает false — и ответ сервера не теряется.
function KpToolbarActions({ tenderId, canEdit, completed, summary, docs }) {
  const [openPop, setOpenPop] = useState(null)
  const openRef = useRef(null) // то же значение для проверок «прямо сейчас»: запрос может прийти раньше перерисовки
  const busyRef = useRef({})
  const request = (name) => (open) => {
    const cur = openRef.current
    if (cur && busyRef.current[cur] && !(open && cur === name)) return false
    // Закрыть можно только своё окошко: запоздалое закрытие прежнего не гасит уже открытое другое.
    const next = open ? name : (cur === name ? null : cur)
    openRef.current = next
    setOpenPop(next)
    return true
  }
  const busy = (name) => (value) => { busyRef.current[name] = !!value }
  return (
    <>
      <KpSummaryLinkControl
        link={summary.link}
        canEdit={canEdit}
        open={openPop === 'summary'}
        onOpenChange={request('summary')}
        onBusyChange={busy('summary')}
        onSave={summary.onSave}
      />
      {completed && (
        <KpFinalDocControl
          tenderId={tenderId}
          canEdit={canEdit}
          docs={docs}
          open={openPop === 'final'}
          onOpenChange={request('final')}
          onBusyChange={busy('final')}
        />
      )}
    </>
  )
}

// Вкладка «Сводные КП» (2.3) экрана тендера сотрудника: «Прочие документы тендера» свёрнуто, ниже сравнение КП, а в его строке
// инструментов — кнопки «Сводная КП» и «Итоговый документ». Разметка перенесена из TenderDetailPage; данные и права — у страницы (props):
//   tenderId; canEdit — правка «Тендеров» (она же ставит цвет шапок компаний в сравнении); status — статус тендера;
//   summary — { link, canEdit, onSave }: tenders.summary_proposal_link, право правки ссылки и итогового документа (правка «Тендеров»
//     у неудалённого тендера), onSave(value | null) → Promise<{ ok, message }> — запись, история и сводка карточки — у страницы;
//   docs — { version, onChange, count, sectionsSupported }: карточки документов; count — число «Прочих» для заголовка (лёгкая
//     выборка страницы), version / onChange связывают таблицу, итоговое окошко и сводки страницы;
//   other — { open, mounted, onToggle(open) }: «Прочие документы» раскрыты ли и открывали ли (таблицу грузим при первом раскрытии);
//   compare — props TenderProposalsCompare (estimateItems — текущая, allEstimateItems — для истории КП, docNames, tenderCounterparties, onCountChange, supplyRatesMap).
// Итоговая карточка (is_final) — одна запись для «Прочих» и окошка «Итоговый документ»: до «Завершен» она видна строкой в «Прочих»,
// после него — только в окошке (includeFinal = status !== 'Завершен'; кнопка «Итоговый документ» — только при «Завершен»).
export default function TenderProposalsSection({ tenderId, canEdit, status, summary, docs, other, compare }) {
  const completed = status === 'Завершен'
  return (
    <>
      <details
        className="tsc-other"
        open={other.open}
        onToggle={(e) => other.onToggle(e.currentTarget.open)}
      >
        <summary>
          <IconChevronDown size={14} />
          Прочие документы тендера
          <span className="tender-tab-count">{docs.count}</span>
        </summary>
        {/* Таблица документов грузится при первом раскрытии блока и дальше остаётся смонтированной: число (N) в заголовке
            берётся из лёгкой выборки страницы. */}
        {other.mounted && (
          <TenderDocumentsTab
            tenderId={tenderId}
            canEdit={canEdit}
            version={docs.version}
            onChange={docs.onChange}
            section={null}
            includeFinal={!completed}
            sectionsSupported={docs.sectionsSupported}
          />
        )}
      </details>
      {compare.confirmed===false ? <div className="proposals-section"><div className="proposals-toolbar"><h3 className="proposals-title">Сравнение КП</h3><div className="proposals-actions"><KpToolbarActions tenderId={tenderId} canEdit={summary.canEdit} completed={completed} summary={summary} docs={docs}/></div></div><div className="lv-note">Состав ВОР не подтверждён. Сравнение КП недоступно до повторного чтения.</div></div> : <>
        {/* После первой готовности сравнение не размонтируется: при сбое чтения — заблокировано, выбор сохраняется. */}
        {compare.blocked && <div className="lv-note" role="status">Состав ВОР не подтверждён. Сравнение КП недоступно до повторного чтения.</div>}
        <div className="tsc-kept-pane" style={{ display: 'contents' }} inert={compare.blocked ? '' : undefined} aria-busy={compare.blocked || undefined}><TenderProposalsCompare
        tenderId={tenderId}
        canEdit={canEdit}
        canMark={canEdit}
        estimateItems={compare.estimateItems}
        allEstimateItems={compare.allEstimateItems}
        docNames={compare.docNames}
        tenderCounterparties={compare.tenderCounterparties}
        onCountChange={compare.onCountChange}
        supplyRatesMap={compare.supplyRatesMap}
        toolbarActions={(
          <KpToolbarActions tenderId={tenderId} canEdit={summary.canEdit} completed={completed} summary={summary} docs={docs} />
        )}
      /></div>
      </>}
    </>
  )
}

import TenderDocumentsTab from '../../TenderDocumentsTab'
import TenderFinalDocBlock from '../../TenderFinalDocBlock'
import TenderProposalsCompare from '../../TenderProposalsCompare'
import { IconChevronDown } from '../../icons/ActionIcons'

// Вкладка «Сводные КП» (2.3) экрана тендера сотрудника: итоговый документ (при «Завершен»), «Прочие документы тендера» свёрнуто,
// ссылка на сводную КП (только чтение), сравнение КП. Разметка перенесена из TenderDetailPage; данные и права — у страницы (props):
//   tenderId; canEdit — правка «Тендеров»; status — статус тендера; summaryLink — tenders.summary_proposal_link;
//   docs — { version, onChange, count, sectionsSupported }: карточки документов; count — число «Прочих» для заголовка (лёгкая
//     выборка страницы), version / onChange связывают таблицу, итоговый блок и сводки страницы;
//   other — { open, mounted, onToggle(open) }: «Прочие документы» раскрыты ли и открывали ли (таблицу грузим при первом раскрытии);
//   compare — props TenderProposalsCompare (estimateItems, docNames, tenderCounterparties, onCountChange, supplyRatesMap).
// Итоговая карточка (is_final) — одна запись для «Прочих» и итогового блока: до «Завершен» она видна строкой в «Прочих», после
// него — только блоком «Итоговый документ» (includeFinal = status !== 'Завершен').
export default function TenderProposalsSection({ tenderId, canEdit, status, summaryLink, docs, other, compare }) {
  const completed = status === 'Завершен'
  return (
    <>
      {completed && (
        <div className="tsc-final-wrap">
          {/* Итоговый документ (решение о выборе подрядчика) — при завершённом тендере. Взаимосвязан с «Прочими
              документами»: одна и та же запись tender_docs (is_final). */}
          <TenderFinalDocBlock tenderId={tenderId} canEdit={canEdit} version={docs.version} onChange={docs.onChange} />
        </div>
      )}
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
      {summaryLink && (
        <p className="tsc-sumlink">
          <span className="tsc-muted">Сводная КП:</span>{' '}
          {/^https?:\/\/\S+$/i.test(summaryLink)
            ? <a href={summaryLink} target="_blank" rel="noopener noreferrer">Открыть документ</a>
            : <span className="tsc-path" title={summaryLink}>{summaryLink}</span>}
        </p>
      )}
      <TenderProposalsCompare
        tenderId={tenderId}
        canEdit={canEdit}
        estimateItems={compare.estimateItems}
        docNames={compare.docNames}
        tenderCounterparties={compare.tenderCounterparties}
        onCountChange={compare.onCountChange}
        supplyRatesMap={compare.supplyRatesMap}
      />
    </>
  )
}

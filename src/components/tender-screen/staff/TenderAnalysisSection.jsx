import PersonName from '../../PersonName'
import SupplyPricingPanel from '../../supply/SupplyPricingPanel'
import WorkPricingPanel from '../../pricing/WorkPricingPanel'
import TenderDocumentsTab from '../../TenderDocumentsTab'
import TenderFacts from '../TenderFacts'
import { IconCalendar, IconFile, IconFlag } from '../../icons/ActionIcons'
import { IconCoins, IconUser } from '../../icons/ToolbarIcons'
import { TenderDocLink } from './TenderDocLinks'
import { safeHttpUrl } from '../../../utils/tenderScreenModel'

// Вкладка «Анализ расценок и ПЗ» (2.2) экрана тендера сотрудника. Разметка перенесена из TenderDetailPage; данные и права — у
// страницы (props). Подвкладки: «План затрат» (карточка из cost_plan_*), «Работы» (расценка работ ВОР, WorkPricingPanel) и «Материалы»
// (расценка снабжения): обе таблицы после первого открытия остаются смонтированными (keepAlive экрана). «Прочие документы» —
// карточки документов тендера раздела analysis (миграция 20270412) для промежуточных расчётов, как «ТЗ» пакета; docs — те же
// свойства, что у подвкладок пакета (version, onChange, sectionsSupported).
// «Тендер на материалы» — строка архива вкладки (TenderArchive, строки считает модель).

// План затрат — полоса сведений, как в шапке: статус-капсула, срок, ответственный, документ (плашка «ПЗ ↗»). Своего заголовка нет:
// «План затрат» — уже подпись подвкладки. Без данных — «План затрат не заполнен».
// costPlan — view.costPlan из tenderScreenModel (costPlanView).
export default function TenderAnalysisSection({ sub, costPlan: cp, tenderId, canEdit, docs }) {
  if (sub === 'docs') {
    return (
      <TenderDocumentsTab
        key="analysis"
        tenderId={tenderId}
        canEdit={canEdit}
        version={docs.version}
        onChange={docs.onChange}
        section="analysis"
        includeFinal={false}
        addLabel="Добавить документ"
        sectionsSupported={docs.sectionsSupported}
      />
    )
  }
  if (sub !== 'pz') return null
  const dash = <span className="tsc-muted">—</span>
  return (
    <div className="tsc-pz">
      {cp.empty ? (
        <p className="tsc-empty tsc-muted">План затрат не заполнен</p>
      ) : (
        <TenderFacts
          className="is-inner"
          columns={[
            { key: 'status', label: 'Статус', icon: <IconFlag size={14} />, width: 22, content: <span className={cp.tone}>{cp.statusText}</span> },
            { key: 'term', label: 'Срок', icon: <IconCalendar size={14} />, width: 28, className: cp.term ? 'ui-num' : undefined, content: cp.term || dash },
            { key: 'who', label: 'Ответственный', icon: <IconUser size={14} />, width: 25, content: cp.who ? <PersonName full={cp.who} /> : dash },
            {
              key: 'doc',
              label: 'Документ',
              icon: <IconFile size={14} />,
              width: 25,
              // Прежнее значение-путь (не http) — текстом целиком: в карточке его надо видеть, а не только в подсказке.
              content: cp.link
                ? (safeHttpUrl(cp.link)
                  ? <TenderDocLink kind="pz" label="ПЗ" what="план затрат" icon={<IconCoins size={14} />} value={cp.link} />
                  : <span className="tsc-path" title={cp.link}>{cp.link}</span>)
                : <span className="tsc-muted">Нет ссылки</span>,
            },
          ]}
        />
      )}
    </div>
  )
}

// Подвкладка «Материалы»: таблица расценки снабжения и импорт Excel карточки. После первого открытия остаётся смонтированной
// (скрытой, keepAlive экрана): возврат не грузит всё заново и не теряет незаконченный ввод.
//   fileRef / onFileSelect — скрытое поле файла импорта цен; excelImport — { onImport } или null (нет права правки);
//   estimateItems — только текущие строки ВОР; исторические объёмы в расценку не входят.
//   остальное — как у SupplyPricingPanel (onRatesChange, onCounts, refreshToken, active).
export function TenderMaterialsPane({
  tenderId, estimateItems, estimateConfirmed, active, onRatesChange, onCounts, refreshToken, excelImport, fileRef, onFileSelect,
}) {
  return (
    <div className="estimate-section">
      <div className="section-header">
        <h3>Расценки снабжения по материалам ВОР</h3>
      </div>
      <input ref={fileRef} type="file" accept=".xlsx,.xls" onChange={onFileSelect} style={{ display: 'none' }} />
      <SupplyPricingPanel
        key={tenderId}
        tenderId={tenderId}
        estimateItems={estimateItems}
        estimateConfirmed={estimateConfirmed}
        variant="card"
        active={active}
        onRatesChange={onRatesChange}
        onCounts={onCounts}
        refreshToken={refreshToken}
        excelImport={excelImport}
      />
    </div>
  )
}

// Подвкладка «Работы»: расценка работ СУ-10 по позициям ВОР. Монтируется при первом открытии подвкладки (до того выборок цен работ нет)
// и дальше остаётся смонтированной, скрытой (keepAlive экрана): возврат не грузит всё заново и не теряет незаконченный ввод.
//   estimateItems — только текущие строки ВОР (история КП — во вкладке «Сводные КП»).
//   active — подвкладка открыта (возврат на неё перечитывает цены и заметки);
//   editable — право правки «Тендеров» и тендер не удалён: цены, суммы, комментарии, документы, загрузка из Excel и удаление;
//   без него таблица только читается; «Скачать Excel» и журнал доступны всем, кто видит тендер.
export function TenderWorksPane({ tenderId, estimateItems, tender, editable, active }) {
  return (
    <div className="estimate-section">
      <div className="section-header">
        <h3>Расценки по работам ВОР</h3>
      </div>
      <WorkPricingPanel key={tenderId} tenderId={tenderId} estimateItems={estimateItems} tender={tender} editable={editable} active={active} />
    </div>
  )
}

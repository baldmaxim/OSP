import PersonName from '../../PersonName'
import SupplyPricingPanel from '../../supply/SupplyPricingPanel'
import TenderFacts from '../TenderFacts'

// Вкладка «Анализ расценок и ПЗ» (2.2) экрана тендера сотрудника. Разметка перенесена из TenderDetailPage; данные и права — у
// страницы (props). Подвкладки: «План затрат» (карточка из cost_plan_*), «Материалы» (расценка снабжения; «Работы» — следующий этап).
// «Тендер на материалы» — строка архива вкладки (TenderArchive, строки считает модель).

// План затрат — карточка: статус-капсула, срок, ответственный, документ. Без данных — «План затрат не заполнен».
// costPlan — view.costPlan из tenderScreenModel (costPlanView).
export default function TenderAnalysisSection({ sub, costPlan: cp }) {
  if (sub !== 'pz') return null
  const dash = <span className="tsc-muted">—</span>
  return (
    <div className="tsc-pz">
      <div className="tsc-pz-head">
        <h3>План затрат</h3>
        {!cp.empty && <span className={cp.tone}>{cp.statusText}</span>}
      </div>
      {cp.empty ? (
        <p className="tsc-muted">План затрат не заполнен</p>
      ) : (
        <TenderFacts
          className="is-inner"
          columns={[
            { key: 'term', label: 'Срок', width: 30, className: cp.term ? 'ui-num' : undefined, content: cp.term || dash },
            { key: 'who', label: 'Ответственный', width: 30, content: cp.who ? <PersonName full={cp.who} /> : dash },
            {
              key: 'doc',
              label: 'Документ',
              width: 40,
              content: cp.link
                ? (/^https?:\/\/\S+$/i.test(cp.link)
                  ? <a href={cp.link} target="_blank" rel="noopener noreferrer">Открыть документ</a>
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
//   остальное — как у SupplyPricingPanel (onRatesChange, onCounts, refreshToken, active).
export function TenderMaterialsPane({
  tenderId, estimateItems, active, onRatesChange, onCounts, refreshToken, excelImport, fileRef, onFileSelect,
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

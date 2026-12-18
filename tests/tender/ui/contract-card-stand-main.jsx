// Стенд «Карточка договора и ДС» (18.12.2026, волна «Реестр договоров: ДС под договором»): карточка /contracts/<contract> с вкладками
// «Информация» и «Работа юриста». Своя точка входа (contract-card-stand.html): данные — seed.js (реестр договоров ?contracts=N),
// «сервер сверки» — signal-fake.js (подключается из seed.js при ?signal=…), файлы — подмена хранилища в fake-supabase.js.
//   contract=<id> — какая карточка (по умолчанию ctr-5); открывается маршрутом /contracts/<id> в MemoryRouter.
//   Параметры данных — как у реестра: contracts=30, contractsPaths=1, contractsLawyers=1, contractsDivision=1, signal=1,
//   signalPending=1, signalEdit=0; роль — fake-role.jsx (canEdit=0, noEdit=contracts, scope=obj-1 — руководитель строительства).
//   cardJournalDown=1 — запись в «Историю» (contract_audit_log) отвечает ошибкой базы: правка поля при этом проходит;
//   cardDupContact=1, cardContacts=N — справочник «Сотрудники» для «Ответственного» приложений (повтор ФИО; больше 1000 строк).
// Дополнения этого стенда к данным реестра (после seed.js):
//   ctr-5  договор ДП: «В работе», юрист law-1, принят 10.09.2026, план. подписания 15.01.2020 (просрочено), примечание, ДГП 1 250 000
//          при сумме 1 000 000 (% ГП = 125,0%), сведения (ген. директор, телефон, почта, БСМ, комментарии); приложения: 1 «Календарный
//          план» (+ подпункт 1.1 «График платежей») и 2 «Ведомость объёмов»;
//   ctr-6  ДС ctr-5: план. подписания 31.12.2999 (не просрочено), своё примечание и одно приложение;
//   ctr-7  договор «Завершено» с плановой датой в прошлом (просрочено не показывается);
//   ctr-1  три пути (Larix — карточка 4521) и файл «ПС 1/26.pdf»; ctr-8 — без путей, с файлом «ПС 8/26.pdf» (seed.js: понятийное
//          соглашение у каждого седьмого договора); ctr-10 — без путей и без ПС;
//   ctr-9  сумма по применённой ПСДЦ 900 000 при ручной 800 000, ДГП 990 000 (% ГП = 110,0%);
//   ctr-12 удалённый договор (deleted_at): ни правки, ни списка статуса — только показ.
import './seed.js'
import { lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import '../../../src/index.css'
import '../../../src/App.css'
import '../../../src/mobile.css'

const params = new URLSearchParams(window.location.search)
const fdb = window.__fakeDb
const contracts = fdb.contracts || []
const by = (id) => contracts.find((c) => c.id === id)

Object.assign(by('ctr-5') || {}, {
  status: 'in_work', responsible_user_id: 'law-1', accepted_date: '2026-09-10', signed_date: '2020-01-15',
  notes: 'Ждём подпись подрядчика', contract_amount: 1000000, gp_amount: 1250000,
  gen_director_name: 'Иванов Иван Иванович', phone: '+7 701 000-00-00', email: 'dir@example.invalid', bsm: 'БСМ-5', comments: 'Комментарий к договору',
})
Object.assign(by('ctr-6') || {}, { signed_date: '2999-12-31', notes: 'Примечание ДС', accepted_date: null })
Object.assign(by('ctr-7') || {}, { status: 'completed', signed_date: '2020-02-01' })
Object.assign(by('ctr-9') || {}, { psdc_total: 900000, contract_amount: 800000, gp_amount: 990000 })
Object.assign(by('ctr-12') || {}, { deleted_at: '2026-11-01T10:00:00Z', responsible_user_id: 'law-1', signed_date: '2020-03-01' })

const ap = (id, contractId, over) => ({
  id, contract_id: contractId, parent_id: null, appendix_number: null, number_manual: false, name: '', responsible: '', status: '',
  sort_order: 10, approved_object: false, approved_counterparty: false, notes: null, created_at: '2026-09-02T10:00:00Z', ...over,
})
fdb.contract_appendices = [
  ap('ap-1', 'ctr-5', { name: 'Календарный план', sort_order: 10, notes: 'Нужна правка сроков' }),
  ap('ap-1-1', 'ctr-5', { parent_id: 'ap-1', name: 'График платежей', sort_order: 10 }),
  ap('ap-2', 'ctr-5', { name: 'Ведомость объёмов', sort_order: 20, responsible: 'Сидоров С. С.' }),
  ap('ap-ds-1', 'ctr-6', { name: 'Дополнительная смета', sort_order: 10 }),
]
fdb.contract_audit_log = []
// cardDupContact=1 — в справочнике «Сотрудники» ещё одна запись того же ФИО (с лишними пробелами): в «Ответственном» приложений
// вариант один (регистр — в юнит-тесте appendix-responsible). Данные кладутся до первого показа страницы.
if (params.get('cardDupContact') === '1') fdb.contacts.push({ id: 'ct-3', full_name: '  Архипов  Антон   Михайлович ' })
// cardContacts=N — ещё N сотрудников «Алфавитов NNNN Иван» и последний по алфавиту «Ярцев Яков Яковлевич»; с maxRows=1000 («потолок»
// PostgREST) последний виден, только если справочник читается страницами.
const manyContacts = Number(params.get('cardContacts') || 0)
if (manyContacts > 0) {
  for (let i = 0; i < manyContacts; i++) fdb.contacts.push({ id: `ctm-${i}`, full_name: `Алфавитов ${String(i).padStart(4, '0')} Иван` })
  fdb.contacts.push({ id: 'ctm-last', full_name: 'Ярцев Яков Яковлевич' })
}
if (params.get('cardJournalDown') === '1') {
  window.__fakeHold = (q) => (q.table === 'contract_audit_log' ? { error: { code: '42501', message: 'Журнал недоступен' } } : {})
}

const ContractDetailPage = lazy(() => import('../../../src/pages/ContractDetailPage'))
const start = `/contracts/${params.get('contract') || 'ctr-5'}`

createRoot(document.getElementById('root')).render(
  <MemoryRouter initialEntries={[start]}>
    <Suspense fallback={null}>
      <Routes>
        <Route path="/contracts/registry" element={<div data-testid="stand-registry">Реестр договоров</div>} />
        <Route path="/contracts/:contractId" element={<ContractDetailPage />} />
        <Route path="*" element={<div data-testid="stand-location">{start}</div>} />
      </Routes>
    </Suspense>
  </MemoryRouter>,
)

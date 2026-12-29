// Стенд тендеров в браузере (данные в памяти).
//   route   — начальный адрес: /tenders/tender-1 (карточка, по умолчанию), /tenders/construction или
//             /tenders/materials (реестры), /reports (отчёты; kpStats=1 — файлы КП для статистики),
//             /general (разделы «Общей информации» и порталы компании), /public/tenders (страница без входа;
//             publicNoContact=1 — колонок ответственного ещё нет, как до миграции 20261101);
//             /general/departments (отделы; departments=missing — таблицы ещё нет), /tasks?task=task-1 (карточка
//             задачи с чек-листом; taskChecklist=N — ещё N пунктов, taskList=N — ещё N задач), /reports&dcStats=1 (заявки на ДС),
//             /contracts/registry&contracts=N (реестр договоров, понятийные соглашения; contractsDivision=1 — колонка
//             подразделения, миграция 20261112, и три ДС у договора ctr-2; contractsEstimat=1 — колонки отметки Estimat,
//             миграция 20261211 (плашки в реестре нет — это проверяет contracts-estimat); contractsPaths=1 — пути документа у 1/26, 2/26,
//             4/26 (показывает карточка договора, значков путей в реестре нет); signal=… — сервер сверки с SIGNAL, подмена
//             /api/signal/* в signal-fake.js: 1 — включён (ссылки Signal у ctr-1, 4, 5, 7, 11; метки: ctr-2, 3, 8 — предложены
//             папки, ctr-4 — папка не видна, ctr-6 — противоречие, ctr-7 — файл удалён; их видно в карточке договора и в окне сверки,
//             в реестре меток Signal и фильтра «Сверка Signal» нет с 18.12.2026),
//             off — выключено ({ enabled: false }), missing — маршрутов нет (404), down — метки и окно читаются, а /match и решения
//             отвечают 503, slow — /match отвечает через signalDelay мс (по умолчанию 4500); signalEdit=0 — у человека только
//             просмотр, signalConfirm=0 — адрес папок Signal не настроен, signalDupe=1 — /match повторяет строки ответа,
//             signalLatency=N — задержка ответов, мс; signalStale=1 — данные Signal устарели (полоса и оповещение вкладки «Signal» администрирования, дата данных в
//             подсказках карточки; над реестром полосы нет), signalExtra=1 — ещё состояния волны исправлений (ссылка принята, предупреждение корпуса, файл не виден, ДС /
//             вид / сторона противоречат, недоступна, нет объекта), signalPending=1 — смена ссылки до пересчёта даёт «не сверялась»;
//             состояние и журнал запросов — window.__signal; договору, созданному формой или импортом, сервер назначает состояние по
//             номеру: «ПРЕД…» — предложена папка, «ПРОТ…» — противоречие, «ВНИМ…» — папка не видна, «СВЕР…» — сверено, «ПРИН…» — ссылка
//             принята без номера, «ОЖИД…» — ждёт обработки; у ДП root_contract_id = id, как в базе), /tenders/other&tendersDept=other
//             («Тендеры — Прочее»: переход в общий реестр с выбором «Прочее», тендеры без объекта; /tenders/warranty и
//             /tenders/joint — так же), /tenders (хаб), tendersDept=mixed — направления строк по кругу ОС, ГО, совместные, прочее,
//             /dc-requests&dcStats=1 (реестр заявок на ДС с файлами; dcNumbers=1 — номера заявок из базы, миграция 20261106;
//             dcSubmission=1 — столбцы «Статус ОКС» и «Комментарий», миграция 20261108; с dcSubResp=1 —
//             ответственный за статус ОКС из «Отдела по удорожанию» и фильтр по нему, миграция 20261117;
//             dcContracts=1 — договор, ДС и подразделение заявок, миграция 20261109;
//             dcNotes=1 — примечание заявки, миграция 20261230;
//             dcMany=N — ещё N заявок; dcOldFiles=N — ещё N старых файлов, с maxRows=1000 — потолок строк PostgREST;
//             раздел открывается реестром, dcBoard=1 — как на портале (доской, выбор из хранилища); dcDone=N — ещё N
//             завершённых; dcSto=1 — колонки «Статуса СТО»; dcOrder=1 — колонки места на доске и триггер миграции 20270423
//             (dcClock=<секунды> — часы «сервера» относительно браузера); dcTalk=1 — обсуждение заявок, миграция 20270424
//             (dcTalkMany=N — сообщений у d1, dcTalkSince=<мс> — граница «прочитано»), без параметра таблицы нет;
//             /dc-requests?file=<id> — ссылка на файл из выгрузки в Excel),
//             /kp-review&kpReview=1 («Проверка КП»; kpReviewMany=N — длинный список, kpRole — роль, см. seed.js),
//             /cost-plans («Планы затрат», «Документы» → «Экономисты ОСП»),
//             /doc-check-requests&docCheck=1 («Заявки на проверку ДП/ДС»: доска; docCheckLegacy=1 — колонок
//             миграции 20261113 ещё нет; dcFolded=1 — заявки в «Отмене заявки» и «Нет визы ИВ»; docCheckNoCard=1 — нет миграции 20261124: обсуждения и ссылки на письмо;
//             dcComments=N — длинная переписка у dcr-3; dcBadLink=1 — не адрес вместо письма; dcNoChat=1 — нет
//             миграции 20270216: ни файлов в переписке, ни ПСДЦ, история — от страницы; dcChatFiles=1 — у dcr-3
//             сообщение с файлом; dcTalkSince=<мс> — отметки «прочитано» вошедшего уже в «базе»; docCheckMd=1 — маршруты
//             «.md» к PDF заявки, =missing — 503, см. doc-check-md-fake.js; docCheckAi=1 — «ИИ-анализ» в карточке,
//             =missing / notfound / forbidden / offline — отказы, см. doc-check-ai-fake.js),
//             /stand/api-keys («Администрирование» → «Доступ к API»; apiKeys=missing — раздела у сервера нет,
//             apiKeysMany=N — ещё N ключей),
//             /stand/su10-orgs («Администрирование» → «Организации СУ-10», заявки, карточка контрагента, карточка пользователя;
//             su10View=tab|requests|card|drawer, su10Mode=own, su10Super=1, su10Down=1, su10Off=1),
//             /admin («Администрирование» целиком; adminUsers=N — пользователей; refExchange=1 — вкладка «Обмен справочников»: данные, журнал и функции
//             базы в ref-exchange-stand.js; rxLegacy=1 — прежний портал, rxJournal=N — длинный журнал),
//             /stand/add-user («Администрирование» → «Добавить пользователя»; addUserNoGuest=1 — роли «Гость» нет),
//             /stand/access-rights («Администрирование» → «Права доступа»: роли, права, просмотр от имени роли),
//             /stand/file-list&dcStats=1 (список файлов с окном просмотра: переименование; canEdit=0 — без права правки),
//             /stand/tab-cards (вкладки-карточки экрана тендера с недоступными вкладками и окошко под кнопкой, без страницы),
//             /rates-registry (реестр расценок, вкладка КП: ручные расценки, «Документ (ВОР)», проверка по файлу;
//             kpRegistryLegacy=1 — колонок миграции 20261122 ещё нет);
//             /notifications (уведомления; с asRole=construction_manager&scope=… — вид рукстроя: свои тендеры и заявки;
//             с docCheck=1 — переход в заявку на проверку ДП/ДС), см. notifications-stand.jsx;
//             /__shared-ui (общие UI-примитивы src/shared/ui: баннер-ссылка с декором grid и site, список ссылок с чипами-счётчиками
//             всех тонов и состояний, в обёртках 20rem, 35.9rem, 36.1rem и 60rem; вне среза хаба), см. shared-ui-stand.jsx;
//   items   — позиций ВОР (по умолчанию 5000, три документа, разделы),
//   cps     — подрядчиков с КП (по умолчанию 10),
//   tenders — тендеров в реестре (по умолчанию 40),
//   latency — задержка «сети» на запрос, мс;
//   cpContacts=1 — у контрагентов контакты с телефонами и один в чёрном списке;
//   shell=1 — страница внутри обвязки приложения (.layout / .main-content и полоса меню телефона):
//             на телефоне прокрутка зависит от неё, без обвязки стенд прокручивает окно;
//             sidebar=1 (с shell=1) — с настоящим боковым меню (Sidebar) вместо полосы: сворачивание меню.
//   callReminder=1 — показать вторничное напоминание об обзвоне (TenderCallReminder); без него оно
//             отмечено закрытым на эту неделю: во вторник окно открывалось поверх реестра и
//             перекрывало строки — тесты реестра падали раз в неделю.
//   realCard=1 — маршрут /contracts/<id> открывает настоящую карточку договора (ContractDetailPage), а не текст с адресом: так проверяется
//             возврат из карточки в реестр («←», «Назад»); «Назад» браузера — window.__navigate(-1).
//   dpAlert=1 — большое окно по заявкам (DpRequestAlert) поверх любой страницы, как в App.jsx;
//   strict=1 — приложение в StrictMode, как в src/main.jsx: эффекты при построении выполняются дважды;
// window.__navigate(путь) — переход между разделами без перезагрузки (данные в памяти сохраняются):
//             так проверяется, что правка в одном разделе видна в другом (/tenders/construction ↔ /vors).
//   gpr     — вкладка «ГПР» карточки объекта: /general/objects/obj-gpr?tab=gpr и gpr=sample | empty | missing | history | big (src=docx | deleted —
//             документ с листами; список режимов и данные — gpr-stand.js).
//   gsr     — вкладка «ГСР» карточки объекта: /general/objects/obj-gsr?tab=gsr и gsr=sample | empty | missing | denied (asRole=<роль> или
//             canEdit=0 — не администратор, только просмотр; режимы и данные — object-gsr-stand.js).
import './seed.js'
import { seedVersions as seedLiveVersions } from './fake-estimat.js'
// Данные вкладки «ГПР» карточки объекта — только при ?gpr=<режим> (gpr-stand.js; адрес — /general/objects/obj-gpr?tab=gpr).
import './gpr-stand.js'
// Данные вкладки «ГСР» карточки объекта — только при ?gsr=<режим> (object-gsr-stand.js; адрес — /general/objects/obj-gsr?tab=gsr).
import './object-gsr-stand.js'
import { lazy, StrictMode, Suspense, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Routes, Route, useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import '../../../src/index.css'
import '../../../src/App.css'
import '../../../src/mobile.css'
import TendersPage from '../../../src/pages/TendersPage'
import TendersDeptRedirect from '../../../src/pages/TendersDeptRedirect'
import TendersHubPage from '../../../src/pages/tenders-hub'
import TenderDetailPage from '../../../src/pages/TenderDetailPage'
import TenderDetailEntry from '../../../src/pages/TenderDetailEntry'
import CounterpartiesPage from '../../../src/pages/CounterpartiesPage'
import SupplyPricingPage from '../../../src/pages/SupplyPricingPage'
import VorsPage from '../../../src/pages/VorsPage'
import ReportsPage from '../../../src/pages/ReportsPage'
import GeneralInfoPage from '../../../src/pages/GeneralInfoPage'
import PublicTendersPage from '../../../src/pages/PublicTendersPage'
import DepartmentsPage from '../../../src/pages/DepartmentsPage'
import TasksPage from '../../../src/pages/TasksPage'
// «Смета КП / ПЗ» вкладки «Смета» объекта — по требованию и со своими данными (kp-estimate-stand.jsx): стили карточки
// объекта (ObjectDetailPage.css) не должны задеть другие стенды.
const KpEstimateStand = lazy(() => import('./kp-estimate-stand.jsx'))
// Реестр договоров — так же: его стили (ContractRegistry*.css, MobileCards.css) глобальные.
const ObjectsPage = lazy(() => import('../../../src/pages/ObjectsPage'))
const ContractsPage = lazy(() => import('../../../src/pages/ContractsPage'))
const ContractsHubPage = lazy(() => import('../../../src/pages/ContractsHubPage'))
// Карточка договора — только при ?realCard=1 (её стили и запросы другим тестам стенда не нужны).
const ContractDetailPage = lazy(() => import('../../../src/pages/ContractDetailPage'))
// «Проверка КП» — так же: стили страницы и рабочего слоя (workUi.css) не должны задеть другие стенды.
const KpReviewPage = lazy(() => import('../../../src/pages/KpReviewPage'))
// Реестр заявок на ДС — так же (DcRequestsPage.css, рабочий слой).
const DcRequestsPage = lazy(() => import('../../../src/pages/DcRequestsPage'))
// «+ Заявка на заключение ДП» реестра договоров и большое окно о новой заявке — так же (dp-stand.jsx, данные — seed.js ?dcDpc=1).
const DpStand = lazy(() => import('./dp-stand.jsx'))
const DpRequestAlert = lazy(() => import('../../../src/components/dpRequests/DpRequestAlert'))
// «Заявки на проверку ДП/ДС» — так же (DocCheckRequestsPage.css, рабочий слой).
const DocCheckRequestsPage = lazy(() => import('../../../src/pages/DocCheckRequestsPage'))
// «Планы затрат» — так же (CostPlansPage.css, рабочий слой).
const CostPlansPage = lazy(() => import('../../../src/pages/CostPlansPage'))
// «Доступ к API» — так же (AdminPage.css) и со своим «сервером» в памяти (api-keys-stand.jsx).
const ApiKeysStand = lazy(() => import('./api-keys-stand.jsx'))
// «Организации СУ-10» — так же, со своим «сервером» в памяти (su10-orgs-stand.jsx).
const Su10OrgsStand = lazy(() => import('./su10-orgs-stand.jsx'))
const AddUserStand = lazy(() => import('./add-user-stand.jsx'))
// «Администрирование» целиком — так же (AdminPage.css), пользователи — в admin-stand.jsx.
const AdminStand = lazy(() => import('./admin-stand.jsx'))
const AccessRightsStand = lazy(() => import('./access-rights-stand.jsx'))
const FileListStand = lazy(() => import('./file-list-stand.jsx'))
// Общие части экрана тендера без страницы: вкладки-карточки с недоступными вкладками и окошко под кнопкой (tab-cards-stand.jsx).
const TabCardsStand = lazy(() => import('./tab-cards-stand.jsx'))
// Боковое меню — так же (Sidebar.css: .nav-item и др. глобальные), с темой (переключатель темы в меню).
const SidebarStand = lazy(() => import('./sidebar-stand.jsx'))
// Карточка объекта — так же (ObjectDetailPage.css): переход по ссылке на подтверждающий ДС из «Расчёта ПЗ».
const ObjectDetailPage = lazy(() => import('../../../src/pages/ObjectDetailPage'))
// Реестр расценок (вкладка КП: ручные расценки, документ строки, проверка по файлу) — со своими данными (kp-registry-stand.jsx).
const KpRegistryStand = lazy(() => import('./kp-registry-stand.jsx'))
// «Уведомления» (провайдер и страница) — со своими данными (notifications-stand.jsx).
const NotificationsStand = lazy(() => import('./notifications-stand.jsx'))
// Общие UI-примитивы src/shared/ui — без страницы и её CSS (shared-ui-stand.jsx; адрес — /__shared-ui).
const SharedUiStand = lazy(() => import('./shared-ui-stand.jsx'))
import { weekKey } from '../../../src/utils/weeks'

const params = new URLSearchParams(window.location.search)
const route = params.get('route') || '/tenders/tender-1'

if (params.get('callReminder') !== '1') {
  try {
    for (const d of ['construction', 'other', 'all']) localStorage.setItem(`tenderCallReminder:${d}`, weekKey(new Date()))
  } catch { /* приватный режим */ }
}

// window.__location — текущий адрес стенда ({ pathname, search, hash }), window.__historyIdx — номер записи истории MemoryRouter
// (PUSH — на единицу больше, REPLACE — тот же): так проверяется, что вкладки карточки тендера переключаются без записи в историю
// и что открытие стенда с тем же адресом (F5) возвращает на то же место.
function NavBridge() {
  window.__navigate = useNavigate()
  const location = useLocation()
  const type = useNavigationType()
  useEffect(() => {
    window.__location = { pathname: location.pathname, search: location.search, hash: location.hash }
    if (window.__historyIdx == null) window.__historyIdx = 0
    else if (type === 'PUSH') window.__historyIdx += 1
  }, [location, type])
  return null
}

// Карточки договора на стенде нет: адрес, куда увела ссылка (окно исполнителю «Открыть договор»), — текстом.
function StandLocation() {
  const { pathname } = useLocation()
  return <div data-testid="stand-location">{pathname}</div>
}

const routes = (
  <Routes>
    <Route path="/vors" element={<VorsPage />} />
    <Route path="/reports" element={<ReportsPage />} />
    <Route path="/tenders" element={<TendersHubPage />} />
    <Route path="/tenders/construction" element={<TendersPage key="tenders-construction" tenderType="main" />} />
    {/* Прежние реестры направлений — как в App.jsx: переход в общий реестр с ?dept= (08.12.2026). */}
    <Route path="/tenders/warranty" element={<TendersDeptRedirect department="warranty" />} />
    <Route path="/tenders/joint" element={<TendersDeptRedirect department="joint" />} />
    <Route path="/tenders/other" element={<TendersDeptRedirect department="other" />} />
    <Route path="/tenders/materials" element={<TendersPage key="tenders-materials" tenderType="materials" />} />
    <Route path="/general" element={<GeneralInfoPage />} />
    <Route path="/general/departments" element={<DepartmentsPage />} />
    <Route path="/tasks" element={<TasksPage />} />
    <Route path="/stand/kp-estimate" element={<Suspense fallback={null}><KpEstimateStand /></Suspense>} />
    <Route path="/stand/api-keys" element={<Suspense fallback={null}><ApiKeysStand /></Suspense>} />
    <Route path="/stand/su10-orgs" element={<Suspense fallback={null}><Su10OrgsStand /></Suspense>} />
    <Route path="/stand/add-user" element={<Suspense fallback={null}><AddUserStand /></Suspense>} />
    <Route path="/admin" element={<Suspense fallback={null}><AdminStand /></Suspense>} />
    <Route path="/stand/access-rights" element={<Suspense fallback={null}><AccessRightsStand /></Suspense>} />
    <Route path="/stand/file-list" element={<Suspense fallback={null}><FileListStand /></Suspense>} />
    <Route path="/stand/tab-cards" element={<Suspense fallback={null}><TabCardsStand /></Suspense>} />
    <Route path="/public/tenders" element={<PublicTendersPage />} />
    <Route path="/general/counterparties" element={<CounterpartiesPage />} />
    <Route path="/general/objects" element={<Suspense fallback={null}><ObjectsPage /></Suspense>} />
    <Route path="/general/objects/:objectId" element={<Suspense fallback={null}><ObjectDetailPage /></Suspense>} />
    <Route path="/contracts" element={<Suspense fallback={null}><ContractsHubPage /></Suspense>} />
    <Route path="/contracts/registry" element={<Suspense fallback={null}><ContractsPage /></Suspense>} />
    <Route path="/contracts/:contractId" element={params.get('realCard') === '1' ? <Suspense fallback={null}><ContractDetailPage /></Suspense> : <StandLocation />} />
    <Route path="/kp-review" element={<Suspense fallback={null}><KpReviewPage /></Suspense>} />
    <Route path="/dc-requests" element={<Suspense fallback={null}><DcRequestsPage /></Suspense>} />
    <Route path="/stand/dp-create" element={<Suspense fallback={null}><DpStand button /></Suspense>} />
    <Route path="/stand/dp-alert" element={<Suspense fallback={null}><DpStand /></Suspense>} />
    <Route path="/doc-check-requests" element={<Suspense fallback={null}><DocCheckRequestsPage /></Suspense>} />
    <Route path="/cost-plans" element={<Suspense fallback={null}><CostPlansPage /></Suspense>} />
    <Route path="/rates-registry" element={<Suspense fallback={null}><KpRegistryStand /></Suspense>} />
    <Route path="/notifications" element={<Suspense fallback={null}><NotificationsStand /></Suspense>} />
    <Route path="/__shared-ui" element={<Suspense fallback={null}><SharedUiStand /></Suspense>} />
    <Route path="/tenders/materials/:tenderId/pricing" element={<SupplyPricingPage />} />
    <Route path="/tenders/:tenderId" element={params.has('liveVor') || params.has('deptGate') ? <Suspense fallback={null}><TenderDetailEntry /></Suspense> : <TenderDetailPage />} />
  </Routes>
)

// Полоса меню телефона — того же размера, что .mobile-topbar (Sidebar.css): fixed, 52px.
const phoneTopbar = (
  <div style={{ position: 'fixed', top: 0, left: 0, right: 0, height: 52, zIndex: 1250, background: '#0f172a' }} />
)

seedLiveVersions()
const app = (
  <MemoryRouter initialEntries={[route]}>
    <NavBridge />
    {params.get('dpAlert') === '1' && <Suspense fallback={null}><DpRequestAlert /></Suspense>}
    {params.get('shell') === '1' ? (
      <div className="layout">
        {params.get('sidebar') === '1'
          ? <Suspense fallback={null}><SidebarStand /></Suspense>
          : window.matchMedia('(max-width: 768px)').matches && phoneTopbar}
        <main className="main-content">{routes}</main>
      </div>
    ) : routes}
  </MemoryRouter>
)
createRoot(document.getElementById('root')).render(params.get('strict') === '1' ? <StrictMode>{app}</StrictMode> : app)

// Утверждённый список маршрутов, доступных без входа пользователя, — с обоснованием.
// Открытый маршрут не из этого списка сервер зарегистрировать откажется (src/lib/access.js), а тест
// tests/osp-api/access.test.mjs сверяет список со снимком в репозитории: новый открытый адрес — это
// решение, а не правка. Меняется вместе со снимком tests/osp-api/baseline/routes.json.
import { GATEWAY_METHODS, GATEWAY_URL, GATEWAY_REASON } from './routes/dbGateway.js'
import { COVERS_OPEN_REASON, COVER_THUMBS_OPEN_REASON } from './routes/covers.js'
import { AUTH_CONFIG_REASON, AUTH_LOGIN_REASON, AUTH_LOGOUT_REASON } from './routes/auth.js'
import { OIDC_LOGIN_REASON, OIDC_CALLBACK_REASON } from './routes/oidc.js'
import { SIGNUP_CHALLENGE_REASON, SIGNUP_REGISTER_REASON, SIGNUP_PREVIEW_REASON, SIGNUP_CONFIRM_REASON, SIGNUP_CLAIM_REASON, PASSWORD_FORGOT_REASON, PASSWORD_RESET_REASON } from './routes/signup.js'
import { ESTIMAT_LIST_URL, ESTIMAT_ATTACH_URL, ESTIMAT_LIST_REASON, ESTIMAT_ATTACH_REASON } from './routes/estimatIntegration.js'
import {
  DOC_REVIEW_ME_URL, DOC_REVIEW_INDEX_URL, DOC_REVIEW_REQUEST_URL, DOC_REVIEW_CONTRACT_URL, DOC_REVIEW_FILE_URL,
  DOC_REVIEW_ME_REASON, DOC_REVIEW_INDEX_REASON, DOC_REVIEW_REQUEST_REASON, DOC_REVIEW_CONTRACT_REASON, DOC_REVIEW_FILE_REASON,
  DOC_REVIEW_FILE_HEAD_REASON, DOC_REVIEW_PROCESSING_PUT_URL, DOC_REVIEW_PROCESSING_GET_URL, DOC_REVIEW_PROCESSING_LIST_URL,
  DOC_REVIEW_PROCESSING_PUT_REASON, DOC_REVIEW_PROCESSING_GET_REASON, DOC_REVIEW_PROCESSING_LIST_REASON, DOC_REVIEW_MESSAGE_PUT_URL,
  DOC_REVIEW_MESSAGE_PUT_REASON, DOC_REVIEW_MESSAGE_FILE_URL, DOC_REVIEW_MESSAGE_FILE_REASON, DOC_REVIEW_MD_URL, DOC_REVIEW_MD_PUT_REASON,
} from './routes/docReview.js'
import {
  DOC_REVIEW_ANALYSIS_QUEUE_URL, DOC_REVIEW_ANALYSIS_CLAIM_URL, DOC_REVIEW_ANALYSIS_FILE_URL, DOC_REVIEW_ANALYSIS_RESULT_URL,
  DOC_REVIEW_ANALYSIS_FAILURE_URL, DOC_REVIEW_ANALYSIS_QUEUE_REASON, DOC_REVIEW_ANALYSIS_CLAIM_REASON,
  DOC_REVIEW_ANALYSIS_FILE_REASON, DOC_REVIEW_ANALYSIS_RESULT_REASON, DOC_REVIEW_ANALYSIS_FAILURE_REASON,
} from './routes/docReviewAnalysis.js'
import {
  COUNTERPARTIES_LIST_URL, COUNTERPARTIES_ME_URL, COUNTERPARTIES_CARD_URL, COUNTERPARTIES_FOCUS_URL,
  COUNTERPARTIES_LIST_REASON, COUNTERPARTIES_ME_REASON, COUNTERPARTIES_CARD_REASON, COUNTERPARTIES_FOCUS_REASON,
} from './routes/counterparties.js'
import {
  COUNTERPARTIES_IMPORTS_URL, COUNTERPARTIES_IMPORT_JOB_URL, COUNTERPARTIES_IMPORTS_REASON, COUNTERPARTIES_IMPORT_JOB_REASON,
} from './routes/counterpartiesImports.js'
import { SERVICE_PROFILES } from './lib/serviceApi.js'
import { DC_REQUESTS_CREATE_ROUTES } from './lib/dcRequestsCreateApi.js'

export const OPEN_ROUTES = [
  // В-доп.8: владелец утвердил отдельный scope/key, только собственная БД + шлюз.
  { method: 'GET', url: ESTIMAT_LIST_URL, kind: 'apiKey', reason: ESTIMAT_LIST_REASON, newPortalOnly: true },
  { method: 'POST', url: ESTIMAT_ATTACH_URL, kind: 'apiKey', reason: ESTIMAT_ATTACH_REASON, newPortalOnly: true },
  // Выгрузка заявок ДП/ДС для программы на ПК (ТЗ «API выгрузки заявок ДП/ДС»): ключ API портала с разделом doc_review только в
  // заголовке X-API-Key, только чтение. Регистрируются всегда (снимок прав не зависит от настроек): выключенная выгрузка — 503.
  { method: 'GET', url: DOC_REVIEW_ME_URL, kind: 'apiKey', reason: DOC_REVIEW_ME_REASON },
  { method: 'GET', url: DOC_REVIEW_INDEX_URL, kind: 'apiKey', reason: DOC_REVIEW_INDEX_REASON },
  { method: 'GET', url: DOC_REVIEW_REQUEST_URL, kind: 'apiKey', reason: DOC_REVIEW_REQUEST_REASON },
  { method: 'GET', url: DOC_REVIEW_CONTRACT_URL, kind: 'apiKey', reason: DOC_REVIEW_CONTRACT_REASON },
  // Оригинал файла (ТЗ, п. 4.6): GET — содержимое потоком из хранилища с докачкой, HEAD — те же заголовки без тела. Единственный адрес
  // выгрузки с HEAD: клиент проверяет размер и ETag, не читая объект.
  { method: 'GET', url: DOC_REVIEW_FILE_URL, kind: 'apiKey', reason: DOC_REVIEW_FILE_REASON },
  { method: 'HEAD', url: DOC_REVIEW_FILE_URL, kind: 'apiKey', reason: DOC_REVIEW_FILE_HEAD_REASON },
  // Журнал обработки ИИ корпуса документов заявки (ТЗ, п. 4.10): PUT пишет только закрытый журнал (osp_private.doc_check_request_processing),
  // данные заявки не меняются; GET — чтение журнала заявки и сводки.
  { method: 'PUT', url: DOC_REVIEW_PROCESSING_PUT_URL, kind: 'apiKey', reason: DOC_REVIEW_PROCESSING_PUT_REASON },
  { method: 'GET', url: DOC_REVIEW_PROCESSING_GET_URL, kind: 'apiKey', reason: DOC_REVIEW_PROCESSING_GET_REASON },
  { method: 'GET', url: DOC_REVIEW_PROCESSING_LIST_URL, kind: 'apiKey', reason: DOC_REVIEW_PROCESSING_LIST_REASON },
  // Сообщение (только текст) в обсуждение карточки заявки от имени ключа выгрузки (ТЗ, п. 4.11): заявка, файлы и реестр не меняются.
  { method: 'PUT', url: DOC_REVIEW_MESSAGE_PUT_URL, kind: 'apiKey', reason: DOC_REVIEW_MESSAGE_PUT_REASON },
  // Черновик вложения к сообщению (до 25 МиБ, категория обсуждения): в выгрузку входит только после отправки сообщением.
  { method: 'PUT', url: DOC_REVIEW_MESSAGE_FILE_URL, kind: 'apiKey', reason: DOC_REVIEW_MESSAGE_FILE_REASON },
  // «.md» (распознанный текст) к PDF заявки, не больше одного на файл: сами файлы, поля заявки и реестр не меняются.
  { method: 'PUT', url: DOC_REVIEW_MD_URL, kind: 'apiKey', reason: DOC_REVIEW_MD_PUT_REASON },
  // «ИИ-анализ» заявок ДП/ДС (docs/DOC_CHECK_AI.md, разд. 3): тот же ключ выгрузки; записи — только в задание на анализ.
  { method: 'GET', url: DOC_REVIEW_ANALYSIS_QUEUE_URL, kind: 'apiKey', reason: DOC_REVIEW_ANALYSIS_QUEUE_REASON },
  { method: 'PUT', url: DOC_REVIEW_ANALYSIS_CLAIM_URL, kind: 'apiKey', reason: DOC_REVIEW_ANALYSIS_CLAIM_REASON },
  { method: 'PUT', url: DOC_REVIEW_ANALYSIS_FILE_URL, kind: 'apiKey', reason: DOC_REVIEW_ANALYSIS_FILE_REASON },
  { method: 'PUT', url: DOC_REVIEW_ANALYSIS_RESULT_URL, kind: 'apiKey', reason: DOC_REVIEW_ANALYSIS_RESULT_REASON },
  { method: 'PUT', url: DOC_REVIEW_ANALYSIS_FAILURE_URL, kind: 'apiKey', reason: DOC_REVIEW_ANALYSIS_FAILURE_REASON },
  // Внешний API «Контрагенты» (этап 2 «Контур.Фокус»): ключ API портала семейства counterparties только в заголовке X-API-Key;
  // чтение (четыре GET) и загрузка выгрузки (POST /imports, GET /imports/:jobId — ниже); данные — своя база нового портала, поэтому на старом портале (Supabase) адресов нет.
  { method: 'GET', url: COUNTERPARTIES_LIST_URL, kind: 'apiKey', reason: COUNTERPARTIES_LIST_REASON, newPortalOnly: true },
  { method: 'GET', url: COUNTERPARTIES_ME_URL, kind: 'apiKey', reason: COUNTERPARTIES_ME_REASON, newPortalOnly: true },
  { method: 'GET', url: COUNTERPARTIES_CARD_URL, kind: 'apiKey', reason: COUNTERPARTIES_CARD_REASON, newPortalOnly: true },
  { method: 'GET', url: COUNTERPARTIES_FOCUS_URL, kind: 'apiKey', reason: COUNTERPARTIES_FOCUS_REASON, newPortalOnly: true },
  // Загрузка выгрузки «Контур.Фокус» тем же ключом с правом counterparties_focus_import: POST принимает файл XLSX в очередь (тело — после проверок
  // ключа, флага приёма, границы выпуска и бюджета памяти), GET отдаёт ход и итог задания этого ключа. Приём включается флагом OSP_FOCUS_IMPORT.
  { method: 'POST', url: COUNTERPARTIES_IMPORTS_URL, kind: 'apiKey', reason: COUNTERPARTIES_IMPORTS_REASON, newPortalOnly: true },
  { method: 'GET', url: COUNTERPARTIES_IMPORT_JOB_URL, kind: 'apiKey', reason: COUNTERPARTIES_IMPORT_JOB_REASON, newPortalOnly: true },
  // Внешние API «Тендеры» (решение владельца 15.12.2026) и «Заявки на ДС» (25.12.2026): служебный ключ портала со своим разделом в заголовке
  // X-API-Key. Данные — шлюз /api/db/* (уже в списке), здесь — проверка ключа и файлы раздела. Регистрируются всегда; без шлюза (прежний
  // портал) — 503.
  ...SERVICE_PROFILES.flatMap((p) => [
    { method: 'GET', url: p.meUrl, kind: 'apiKey', reason: p.meReason },
    { method: 'POST', url: p.filesUrl, kind: 'apiKey', reason: p.filesReason },
  ]),
  // Клиентский ключ «Заявки на ДС: только создание» (решение владельца 28.12.2026): пять адресов, шлюза /api/db у ключа нет. Регистрируются
  // всегда; без шлюза (прежний портал) — 503.
  ...DC_REQUESTS_CREATE_ROUTES.map(({ method, url, reason }) => ({ method, url, kind: 'apiKey', reason })),
  {
    method: 'GET', url: '/api/health', kind: 'open',
    reason: 'Проверка «служба жива» для выкладки и мониторинга: отдаёт только признаки настройки, без данных',
  },
  {
    method: 'GET', url: '/api/ready', kind: 'open',
    reason: 'Проверка зависимостей при выкладке: отвечает только запросам с самого сервера, через nginx — 404',
  },
  {
    method: 'GET', url: '/api/rates', kind: 'apiKey',
    reason: 'Реестр расценок для смежного отдела: межсистемный ключ X-API-Key, только чтение, колонки перечислены в коде',
  },
  {
    method: 'GET', url: '/api/rates/*', kind: 'apiKey',
    reason: 'Реестр расценок для смежного отдела: межсистемный ключ X-API-Key, только чтение, колонки перечислены в коде',
  },
  {
    method: 'OPTIONS', url: '/api/rates', kind: 'open',
    reason: 'CORS-предзапрос к реестру расценок: данных не отдаёт',
  },
  {
    method: 'OPTIONS', url: '/api/rates/*', kind: 'open',
    reason: 'CORS-предзапрос к реестру расценок: данных не отдаёт',
  },
  // Свой вход (src/routes/auth.js): до входа сессии нет — эти три адреса открыты; остальные /api/auth/* — по сессии.
  { method: 'GET', url: '/api/auth/config', kind: 'open', reason: AUTH_CONFIG_REASON },
  { method: 'POST', url: '/api/auth/login', kind: 'open', reason: AUTH_LOGIN_REASON },
  { method: 'POST', url: '/api/auth/logout', kind: 'open', reason: AUTH_LOGOUT_REASON },
  // Вход через СУ-10 (src/routes/oidc.js): до входа сессии нет; в режимах, кроме keycloak, — 404.
  { method: 'GET', url: '/api/auth/oidc/login', kind: 'open', reason: OIDC_LOGIN_REASON },
  { method: 'GET', url: '/api/auth/oidc/callback', kind: 'open', reason: OIDC_CALLBACK_REASON },
  // Регистрация подрядчика (src/routes/signup.js): пока регистрация закрыта, адреса отвечают 404.
  { method: 'GET', url: '/api/auth/register/challenge', kind: 'open', reason: SIGNUP_CHALLENGE_REASON },
  { method: 'POST', url: '/api/auth/register', kind: 'open', reason: SIGNUP_REGISTER_REASON },
  { method: 'POST', url: '/api/auth/register/preview', kind: 'open', reason: SIGNUP_PREVIEW_REASON },
  { method: 'POST', url: '/api/auth/register/confirm', kind: 'open', reason: SIGNUP_CONFIRM_REASON },
  { method: 'POST', url: '/api/auth/register/claim', kind: 'open', reason: SIGNUP_CLAIM_REASON },
  { method: 'POST', url: '/api/auth/password/forgot', kind: 'open', reason: PASSWORD_FORGOT_REASON },
  { method: 'POST', url: '/api/auth/password/reset', kind: 'open', reason: PASSWORD_RESET_REASON },
  // Обложки объектов (src/routes/covers.js): адрес картинки для <img>, токен он не передаёт.
  { method: 'GET', url: '/api/covers/:name', kind: 'open', reason: COVERS_OPEN_REASON },
  { method: 'GET', url: '/api/covers/:name/thumb', kind: 'open', reason: COVER_THUMBS_OPEN_REASON },
  // Шлюз данных (src/routes/dbGateway.js): вход и права проверяет сам. Без входа — только чтение таблиц,
  // выданных анониму на проде (список allow.json); строки анониму отдаёт лишь публичная витрина.
  // HEAD отдельной строкой не ведётся — как и у остальных маршрутов, он следует за GET.
  ...GATEWAY_METHODS.filter((m) => m !== 'HEAD').map((method) => ({ method, url: GATEWAY_URL, kind: 'open', reason: GATEWAY_REASON })),
]

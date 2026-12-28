// Клиентский ключ «Заявки на ДС: только создание» (решения владельца 28.12.2026): внешний клиент создаёт заявку на ДС и прикладывает к ней
// файлы; править, удалять и читать реестр не может. Ключ API портала с единственным разделом dc_requests_create в заголовке X-API-Key.
//
//   • Шлюза /api/db у ключа нет вовсе: его не допускает resolveService (src/lib/apiKeys.js), а прав по карте разделов у профиля нет.
//   • Адреса — только перечисленные ниже (src/routes/dcRequestsCreate.js): проверка ключа, списки для выбора (объекты — название,
//     контрагенты — название и ИНН), создание заявки, загрузка файла.
//   • Файл — только upload и confirm и только к заявке, созданной этим же ключом, в течение UPLOAD_WINDOW_MS после создания
//     (osp_private.dc_request_api_origins, src/lib/dcRequestsCreate.js).
// Со страниц в браузере API не вызвать: заголовков CORS у этих адресов нет.
// Новый адрес, поле ответа или действие с файлом — решение о доступе.
import { DC_REQUESTS_CREATE_SCOPE } from './apiKeys.js'
import { serviceProfile } from './serviceProfile.js'

const BASE = '/api/dc-requests-create/v1'
export const UPLOAD_WINDOW_MS = 24 * 60 * 60 * 1000

export const DC_REQUESTS_CREATE_PROFILE = serviceProfile({
  scope: DC_REQUESTS_CREATE_SCOPE,
  title: '«Заявки на ДС: только создание»',
  base: BASE,
  decision: 'решение владельца 28.12.2026',
  kind: 'клиентский',
  gateway: false,
  rate: 'dcRequestsCreateRate',
  concurrent: 'dcRequestsCreateConcurrent',
  // Раздел нужен только общему обработчику файлов (право загрузки к владельцу dc_request).
  sections: ['dc_requests'],
  referenceTables: [],
  fileOwnerTables: { dc_request: ['dc_requests'] },
  filesWhat: 'загрузка файла к заявке, созданной этим же ключом; скачивания, списка, правки и удаления нет',
})

const { reasonOf, meUrl, meReason, filesUrl, filesReason } = DC_REQUESTS_CREATE_PROFILE
// what — имя вызова в журнале ключа: «dc_requests_create:<what>».
const ROUTES = {
  me: { method: 'GET', url: meUrl, reason: meReason },
  objects: { method: 'GET', url: `${BASE}/objects`, reason: reasonOf('список объектов для выбора — ID и название') },
  counterparties: { method: 'GET', url: `${BASE}/counterparties`, reason: reasonOf('список контрагентов для выбора — ID, название, ИНН') },
  requests: { method: 'POST', url: `${BASE}/requests`, reason: reasonOf('создание заявки на ДС; в ответе — ID и номер созданной заявки') },
  files: { method: 'POST', url: filesUrl, reason: filesReason },
}
export const DC_REQUESTS_CREATE_ROUTE = Object.freeze(ROUTES)
export const DC_REQUESTS_CREATE_ROUTES = Object.freeze(Object.values(ROUTES))

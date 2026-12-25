// Внешний API «Заявки на ДС» (решения владельца 25.12.2026): всё, что делает раздел /dc-requests веб-версии, — внешним процессам по ключу
// API портала с единственным разделом dc_requests в заголовке X-API-Key; допуск — src/lib/serviceApi.js, устройство — как у «Тендеров».
//
//   • Данные — шлюз /api/db/* (src/routes/dbGateway.js): заявки, их история, договоры и контрагенты для выбора (колонки — как у раздела).
//   • Файлы заявок — POST /api/dc-requests-api/v1/files (src/routes/s3Presign.js).
//   • Проверка ключа — GET /api/dc-requests-api/v1/me.
//
// Решения владельца: доступ полный, как у раздела; безвозвратного удаления заявки нет (правило карты — "admin", ключу не засчитывается),
// «в Удаленные» — правкой deleted_at. «Статус ОКС», комментарий и ответственного ключ менять может: в портале это делает только «Отдел
// по удорожанию», но триггер dc_requests_submission_stamp проверяет вошедшего, а у ключа его нет. Кто поставил статус — в заявке пусто.
import { DC_REQUESTS_SCOPE } from './apiKeys.js'
import { serviceProfile } from './serviceProfile.js'

export const DC_REQUESTS_PROFILE = serviceProfile({
  scope: DC_REQUESTS_SCOPE,
  title: '«Заявки на ДС»',
  base: '/api/dc-requests-api/v1',
  decision: 'решение владельца 25.12.2026',
  sections: ['dc_requests'],
  // Объект заявки и прежний ответственный-контакт. Контрагенты, договоры, сотрудники и шаблоны открыты разделу самой картой.
  // app_settings (ссылка на общую таблицу) не открыт: ключ читал бы настройки всех разделов.
  referenceTables: ['contacts', 'objects'],
  fileOwnerTables: { dc_request: ['dc_requests'] },
  filesWhat: 'файлы заявок на ДС — ссылки на загрузку и скачивание, список, описание, переименование, удаление',
})

// Внешний API «Тендеры» (решение владельца 15.12.2026): всё, что делает раздел «Тендеры» веб-версии, — для автоматизации
// внешними процессами. Ключ API портала с единственным разделом tenders в заголовке X-API-Key; допуск — src/lib/serviceApi.js.
//
//   • Данные — тот же шлюз /api/db/* (src/routes/dbGateway.js), язык запросов PostgREST, как у веб-версии.
//   • Файлы тендеров — POST /api/tenders-api/v1/files (src/routes/s3Presign.js): те же действия, что /api/fn/s3-presign, и list.
//   • Проверка ключа — GET /api/tenders-api/v1/me.
//
// Ключ СЛУЖЕБНЫЙ, без учётки (решение владельца после разбора последствий, 15.12.2026): запреты триггеров «без вошедшего — без
// проверки» (закрытие тендера ОС без понятийного соглашения, перенос раздела не администратором) не срабатывают, автор в журналах и у
// файлов пуст. Граница доступа — профиль ниже (что значат поля — src/lib/serviceProfile.js).
import { TENDERS_SCOPE } from './apiKeys.js'
import { serviceProfile } from './serviceProfile.js'

export const TENDERS_PROFILE = serviceProfile({
  scope: TENDERS_SCOPE,
  title: '«Тендеры»',
  base: '/api/tenders-api/v1',
  decision: 'решение владельца 15.12.2026',
  sections: ['tenders', 'tenders_materials', 'vors'],
  // Справочники (правило "employee"), которые читает раздел «Тендеры»: объекты, контрагенты и их контакты, сотрудники для выбора
  // ответственных, отделы, настройки папок и шаблоны раздела. Остальное, что открыто любому сотруднику (задачи, документы объектов,
  // кадры объекта), ключу не нужно: правил по строкам у служебного ключа нет, и он читал бы их целиком.
  referenceTables: [
    'app_settings', 'company_departments', 'contacts', 'cost_plan_economists', 'counterparties', 'counterparty_contacts',
    'departments', 'employee_directory', 'objects', 'public_open_tenders', 'section_templates',
  ],
  fileOwnerTables: { tender: ['tenders', 'tender_docs'], general: ['vor_requests'] },
  filesWhat: 'файлы тендеров и заявок на ВОР — ссылки на загрузку и скачивание, список, переименование, удаление',
})

// POST /api/fn/s3-presign — файлы документов через osp-api (заход Б, Р5-ядро). Его вызывают сборки с
// флагом ospApiFilesV2 и любой браузер с данными в базе Яндекса (ospDb, src/api/serverPath.js). Иначе
// файлы идут через Edge Function Supabase `s3-presign` — её протокол здесь не повторяется.
//
//   upload   { operation_id, owner_type, owner_id, file_name, mime_type, size_bytes, sha256? }
//            → { s3_key, presigned_url, expires_in } — ссылка на PUT; ключ объекта задан operation_id
//            → { already: true, document }          — документ этой операции уже есть
//   confirm  { те же поля, category?, notes?, folder_date? } → { document } — объект в бакете есть и того же
//            размера → строка s3_documents с id = operation_id; повтор — { already: true, document }.
//            folder_date ('ГГГГ-ММ-ДД') — папка с датой, куда файл положили явно (20270220; не позже завтрашнего дня);
//            база без колонки — 409 OSP_NO_FOLDER_DATE, файл не кладётся молча в папку сегодняшнего дня.
//            version_of (id файла того же списка) — новая версия этого файла (s3_documents.version_group_id, 20270307; только
//            списки с версиями — VERSIONED_CATEGORIES); база без колонки — 409 OSP_NO_VERSIONS, отдельным файлом молча не кладётся
//   version  { document_id, version_of }             → { document } — файл становится версией файла version_of (того же владельца
//            и категории) или, при version_of: null, самостоятельным. Право — как у удаления, на оба файла. Номер версии не
//            хранится: порядок по времени загрузки внутри группы (src/utils/docVersions.js)
//   download { s3_key, file_name?, download? }      → { presigned_url, expires_in }
//   delete   { s3_key }                             → { ok: true } — сначала строка, затем объект;
//            строки уже нет (повтор) — { ok: true, already: true }
//   rename   { s3_key, file_name }                  → { document } — новое имя в строке s3_documents (право — как у
//            удаления), расширение прежнее (shared/fileRename.js); объект в хранилище и его ключ не меняются
//   describe { s3_key, notes }                      → { document } — описание файла заявки на ДС (право — как у удаления);
//            пустое снимает описание. У других файлов notes — служебные данные (строки счёта, паспорт ДГП): 400
//   move     { document_id, category }              → { document } — файл заявки в другой раздел «Документов» (MOVE_PARTS). Проверка ДП/ДС:
//            category = 'doc_check_concept_agreement' («Понятийное соглашение») или 'general' («Загружаемые документы»); заявка на ДС:
//            'general' («Рабочие документы»), 'check_report' («Отчёт по документам»), 'final' («Итоговые документы»). «Из обсуждения» —
//            своя категория: у файла, отправленного в переписке, — категория обсуждения, у файла раздела — «…_moved» (в переписку он
//            не попадает). Право — правка файлов заявки; объект, имя и «.md» остаются. Файлы других владельцев не переносятся (400)
//   supply-notes { document_id, notes, only_if? }   → { ok, changed } — распознанные строки счёта или КП поставщика при файле
//            расценки снабжения (категория supply_doc тендера; право — правка «Тендеров» или «Тендеров на материалы»).
//            only_if: null — только если строк при файле ещё нет; строка — только если при файле ещё она (фоновое чтение
//            не затирает выбор человека). Прямая правка строк s3_documents через шлюз закрыта (src/data/db-sections.json).
//
// Перенос данных (шлюз включён, src/app.js):
//   • барьер записи — upload, confirm, delete, rename, describe и move отвечают 503 OSP_READONLY, скачивание работает;
//   • репетиция (копия за шлюзом не рабочая, src/lib/loadStatus.js) — хранилище у неё общее с рабочим
//     порталом: delete убирает строку, а объект — только если документ создан уже в репетиции. Объект,
//     который был до загрузки копии, принадлежит рабочим данным и остаётся: { ok, object_deleted: false };
//   • и после окончательной загрузки хранилище общее с прежним порталом (osp.root.sx на Supabase работает
//     дальше): объект документа, созданного до загрузки, остаётся — на него ссылается прежний портал
//     ({ ok, object_deleted: false, shared: true }). Выключается OSP_KEEP_PRE_TRANSFER_FILES=0, когда
//     прежнего портала нет.
//
// Ключ операции один на выбранный файл: повтор любого шага не создаёт второй документ и второй объект.
// Тот же operation_id с другим файлом (владелец, имя, тип, размер, sha256) — 409 OSP_KEY_REUSE.
//
// Отпечаток (20270216): confirm пишет ETag объекта в s3_documents.content_etag (база без колонки — строка без него); download
// файла заявки на проверку ДП/ДС сверяет его с хранилищем — объект, перезаписанный по ещё действующей ссылке на загрузку,
// не отдаётся (409 OSP_FILE_CHANGED).
//
// Права (11.11.2026): загрузка — WRITE_RULES (как было); изменение и удаление — CHANGE_RULES по таблице владельца и категории
// (правка раздела, а не просмотр); скачивание — строка видна, ключ в каталоге своего владельца, владелец виден и есть
// право чтения его раздела (READ_RULES). Предел размера — по категории; ссылка на загрузку подписывает тип и длину;
// выданные, но не подтверждённые загрузки учитываются (osp_private.s3_upload_intents) и убираются (cleanupUploadIntents).
//
// Доступ: токен пользователя Supabase; строки читаются и пишутся ПОД ЕГО токеном — действует RLS.
// Одобренный и не заблокированный; подрядчику — только скачивание: пакет, ВОР и РД тендера, которые ему показывает правило
// s3_documents. Файлов договоров подрядчику нет (миграция 20270301: раздела договоров в кабинете нет с 03.11.2026, а среди файлов
// договора есть внутренние — понятийное соглашение). Загрузка и удаление — если владелец существует и виден пользователю и есть право
// раздела (osp_can из Р2a, WRITE_RULES). Функции osp_can нет — 503: без проверки прав не пишем.
import { PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { randomUUID } from 'node:crypto'
import { sanitizeFileName } from '../lib/files.js'
import { fileNameProblem } from '../shared/fileRename.js'
import { z } from 'zod'
import { access } from '../lib/access.js'
import { isFinalLoad, createdAfterLoad } from '../lib/loadStatus.js'
import { READONLY_CODE, READONLY_TEXT } from '../lib/writeBarrier.js'
import { cleanupUploadIntents, createUploadIntents } from '../lib/uploadIntents.js'
import { SERVICE_PROFILES, createKeyRoutes } from '../lib/serviceApi.js'
import { registerDcRequestsCreateFiles } from './dcRequestsCreate.js'

// owner_type → каталог в бакете. Расширять вместе с OWNER_TABLES и WRITE_RULES.
export const FOLDER_BY_OWNER = {
  tender: 'tenders',
  contract: 'contracts',
  object: 'objects',
  counterparty: 'counterparties',
  dc_request: 'dc-requests',
  dp_request: 'dp-requests',
  doc_check_request: 'doc-check-requests',
  general: 'general',
  general_document: 'general-documents',
  task: 'tasks',
}

// Где искать владельца файла (uuid-сущность). 'tender' — и сам тендер, и документ вкладки «Документы»
// тендера (tender_docs: TenderDocumentsTab, TenderFinalDocBlock). 'general' — ПСДЦ, заявка на ВОР, шаблон
// раздела (section_templates: «Понятийное соглашение» тендеров, «Шаблон Было-Стало» заявок на ДС) или расценка
// реестра КП, добавленная вручную (kp_manual_rates, 20261122: документ, откуда взята расценка) или загрузка «Обмена справочников»
// (ref_exchange_imports, 20270316: загруженная книга xlsx, категория ref_exchange обязательна — REQUIRED_CATEGORY).
// 'customer' из функции Supabase нигде не используется — не поддерживается.
export const OWNER_TABLES = {
  tender: ['tenders', 'tender_docs'],
  contract: ['contracts'],
  object: ['objects'],
  counterparty: ['counterparties'],
  dc_request: ['dc_requests'],
  dp_request: ['dp_requests'],
  doc_check_request: ['doc_check_requests'],
  general: ['psdc', 'vor_requests', 'section_templates', 'kp_manual_rates', 'ref_exchange_imports'],
  general_document: ['general_documents'],
  task: ['tasks'],
}

// Право раздела на загрузку и удаление — по таблице владельца, достаточно любого правила
// ([раздел, 'view' | 'edit'] → osp_can). Сервер разрешает ровно то, что разрешает интерфейс
// (migration/rights-map.md, «s3_documents по owner_type»):
//   • тендер — с любой страницы тендеров: пакет тендера (VorDocsModal) открыт каждому, кто видит
//     «Тендеры», «Тендеры на материалы» или «ВОРы и РД»;
//   • договор — каждому, кто видит договоры (список файлов в карточке без гейта);
//   • ПСДЦ — правка договоров (как у psdc_create); заявка на ВОР — правка тендеров или ВОР;
//   • шаблон раздела — только администратор (osp_can('admin', …) = is_admin()): файл скачивают все разделы;
//   • документ ручной расценки реестра КП — правка «Реестра расценок» (как сама строка);
//   • книга загрузки «Обмена справочников» — только администратор (на загрузку, изменение и скачивание);
//   • задача — тому, кому она видна (RLS задач), без права раздела.
const TENDER_PAGES = [['tenders', 'view'], ['tenders_materials', 'view'], ['vors', 'view']]
export const WRITE_RULES = {
  tenders: TENDER_PAGES,
  tender_docs: TENDER_PAGES,
  contracts: [['contracts', 'view']],
  objects: [['objects', 'edit']],
  counterparties: [['counterparties', 'edit']],
  dc_requests: [['dc_requests', 'edit']],
  // Заявка на заключение ДП (20261227): автор — право создания, остальные — работа с заявками. Какую заявку можно менять, решает
  // триггер базы s3_documents_dp_request_guard: здесь нет разницы между своей заявкой и чужой.
  dp_requests: [['dp_requests', 'edit'], ['dp_requests_create', 'edit']],
  // Заявки на проверку ДП/ДС: право правки раздела; право создания (20270102) — автору, к своей заявке, пока она в «Новых»:
  // какую заявку можно, решает триггер базы s3_documents_doc_check_guard, как у заявки на ДП.
  doc_check_requests: [['doc_check_requests', 'edit'], ['doc_check_requests_create', 'edit']],
  general_documents: [['general_documents', 'edit']],
  tasks: [],
  psdc: [['contracts', 'edit']],
  vor_requests: [['tenders', 'edit'], ['vors', 'edit']],
  section_templates: [['admin', 'edit']],
  // Документ расценки, добавленной в реестр вручную (20261122): как сама строка — право правки «Реестра расценок».
  kp_manual_rates: [['rates_registry', 'edit']],
  // Книга загрузки «Обмена справочников» (20270316): только администратор.
  ref_exchange_imports: [['admin', 'edit']],
}
// Изменение и удаление существующего файла (delete, rename, describe) — правка раздела, а не просмотр. По таблице владельца и
// категории; чего нет здесь — как WRITE_RULES (там уже правка). Файлы тендера: ВОР и РД — ещё и правка «ВОРов и РД»
// (сметно-технический отдел); КП, пакет, документы участников, счета снабжения — правка «Тендеров» или «Тендеров на
// материалы»; «ВОРы и РД» прочие файлы тендера не меняют. Файл задачи — см. mayChangeDoc (загрузивший, автор задачи).
const TENDER_CHANGE = [['tenders', 'edit'], ['tenders_materials', 'edit']]
const VOR_CHANGE = [['tenders', 'edit'], ['tenders_materials', 'edit'], ['vors', 'edit']]
export const CHANGE_RULES = {
  tenders: { default: TENDER_CHANGE, vor: VOR_CHANGE, vor_statement: VOR_CHANGE, rd: VOR_CHANGE },
  tender_docs: { default: TENDER_CHANGE },
  contracts: { default: [['contracts', 'edit']] },
  vor_requests: { default: [['tenders', 'edit'], ['vors', 'edit']] },
  ref_exchange_imports: { default: [['admin', 'edit']] },
}
// Скачивание: право чтения раздела владельца (вторым замком к правилу базы по строкам s3_documents, 20270120). Пустой
// список — достаточно видеть владельца (задача, заявки: их строки режут свои правила; объект — справочник).
export const READ_RULES = {
  tenders: TENDER_PAGES,
  tender_docs: TENDER_PAGES,
  contracts: [['contracts', 'view']],
  objects: [],
  counterparties: [['counterparties', 'view']],
  dc_requests: [['dc_requests', 'view']],
  dp_requests: [],
  doc_check_requests: [],
  general_documents: [['general_documents', 'view']],
  tasks: [],
  psdc: [['contracts', 'view']],
  vor_requests: [['tenders', 'view'], ['vors', 'view']],
  section_templates: [],
  kp_manual_rates: [['rates_registry', 'view']],
  ref_exchange_imports: [['admin', 'view']],
}
// Категория, обязательная для файлов владельца (таблица владельца → doc_category): книга обмена справочников хранится с категорией
// ref_exchange — по ней правило чтения s3_documents в базе (20270316) открывает файл только администратору; без категории (её
// присылает браузер, и сервер её не подставляет) общий файл ушёл бы в «видно всем сотрудникам». Иначе — 400 на загрузке и подтверждении.
export const REQUIRED_CATEGORY = {
  ref_exchange_imports: 'ref_exchange',
}
// Предел размера (решение 11.11.2026): РД, ВОР и тендерный пакет — больше (PDF чертежей), остальное — общий.
export const LARGE_CATEGORIES = new Set(['vor', 'vor_statement', 'rd', 'tender_package', 'vor_request_rd', 'vor_request_vor'])
// Списки файлов с версиями (решение пользователя 26.11.2026): ведомости ВОР тендера и заявки на ВОР без тендера. Вид владельца →
// категории. Новая версия — та же группа s3_documents.version_group_id (20270307); прочие файлы версий не имеют.
export const VERSIONED_CATEGORIES = {
  tender: new Set(['vor_statement']),
  general: new Set(['vor_request_vor']),
}
export const isVersioned = (ownerType, category) => Boolean(VERSIONED_CATEGORIES[ownerType]?.has(category || ''))
const NO_VERSIONS = { error: 'Версии файлов появятся после обновления базы — загрузите файл кнопкой «Загрузить»', code: 'OSP_NO_VERSIONS' }
const VERSION_TARGET_MISSING = 'Файл, версию которого вы загружаете, не найден в этом списке — обновите окно'
// Строки распознанного документа поставщика: тело маршрута ограничено 2 МБ.
const SUPPLY_NOTES_MAX = 1_900_000
const SUPPLY_DOC = 'supply_doc'
const SUPPLY_NOTES_RULES = [['tenders', 'edit'], ['tenders_materials', 'edit']]
// Файлы обсуждения заявки на ДС (20270424).
const DC_CHAT = 'dc_request_chat'
// Разделы «Документов» заявки, между которыми переносят файл (action move): вид владельца → категории разделов и категория файлов
// обсуждения. 'general' — «Загружаемые» / «Рабочие документы» (значение колонки по умолчанию): туда же относится файл с любой другой
// категорией, как и на странице. «Из обсуждения» — две категории (20270428): chat — отправленный в переписке файл (это проверяет триггер
// базы: без сообщения такая категория — черновик вложения), «…_moved» — файл раздела, перенесённый туда без сообщения.
const MOVE_PARTS = {
  doc_check_request: { parts: new Set(['general', 'doc_check_concept_agreement', 'doc_check_chat_moved']), chat: 'doc_check_chat' },
  dc_request: { parts: new Set(['general', 'check_report', 'final', 'dc_request_chat_moved']), chat: DC_CHAT },
}
const movesTo = (rule, category) => rule.parts.has(category) || category === rule.chat
const partOfDoc = (rule, category) => (movesTo(rule, category) ? category : 'general')

// Строки с владельцем вне списка (старые типы) удаляет только администратор.
const UNKNOWN_OWNER_RULES = [['admin', 'edit']]
// Категории со своим правом вместо права раздела владельца (таблица владельца → doc_category → правила): документы
// «Расчёта ПЗ» объекта («Прямые затраты», «КП до перекидок» — «Планы затрат» → «Документы» → «Расчёт ПЗ») загружает и
// удаляет обладатель права cost_plan_docs (20261130: администратор и экономист ОСП). Правка «Объектов» для них не
// нужна и не даёт ничего, а это право не открывает прочие файлы объекта. Категорию присылает клиент (upload, confirm),
// при удалении она берётся из строки. Кто и когда — журнал cost_plan_calc_file_log, его пишет триггер базы.
export const CATEGORY_RULES = {
  objects: {
    cost_plan_direct_costs: [['cost_plan_docs', 'edit']],
    cost_plan_kp_before_transfers: [['cost_plan_docs', 'edit']],
    // Исходные файлы сметы КП / ПЗ (вкладка «Смета», 20270215): загружает тот, кто загружает смету, — право kp_estimate.
    kp_estimate_kp: [['kp_estimate', 'edit']],
    kp_estimate_pz: [['kp_estimate', 'edit']],
  },
  // Файл «+ документ» у цены работы позиции ВОР (экран тендера, «План затрат» → «Работы», 20270315): владелец — тендер, категория
  // work_doc. Загружает и удаляет только правка «Тендеров»: правка «Тендеров на материалы» и просмотр цен работ не меняют — это
  // сужение общего правила файлов тендера (TENDER_PAGES / TENDER_CHANGE), а не расширение. Скачивает файл просмотр «Тендеров»
  // (CATEGORY_READ_RULES ниже).
  // Строка комментария и документа позиции — tender_work_position_notes, её пишет та же правка «Тендеров» (правила базы).
  tenders: {
    work_doc: [['tenders', 'edit']],
  },
  // Файл work_doc, прикреплённый к строке tender_docs (владелец 'tender' с id карточки документов): то же право, а не общее правило карточки.
  tender_docs: {
    work_doc: [['tenders', 'edit']],
  },
  // Файл сообщения в обсуждении заявки на проверку ДП/ДС (20270216): прикладывает, кто видит раздел, — как пишет сообщение.
  // Отправленный файл не меняется и не удаляется никем, свой черновик (сообщение не ушло) автор убрать может — решает триггер
  // базы s3_documents_doc_check_guard: здесь нет разницы между своим файлом и чужим, отправленным и нет.
  doc_check_requests: {
    doc_check_chat: [['doc_check_requests', 'view'], ['doc_check_requests', 'edit']],
  },
  // Файл сообщения в обсуждении заявки на ДС (20270424): прикладывает, кто видит раздел, — как пишет сообщение; прочие файлы заявки —
  // правка раздела (WRITE_RULES). Свой или чужой, отправлен или нет, своего ли объекта заявка — решает триггер базы
  // s3_documents_dc_chat_guard, он держит и служебный ключ.
  dc_requests: {
    dc_request_chat: [['dc_requests', 'view']],
  },
}
// Скачивание файлов с категорией, у которой своё право чтения (таблица владельца → doc_category → правила). work_doc («+ документ» у
// цены работы, 20270315): цены работ читает только просмотр «Тендеров» (решение владельца 2026-12-08), поэтому файл к ним не открывает
// «Тендеры на материалы» и «ВОРы и РД», которым общее правило файлов тендера (READ_RULES) скачивание разрешает. Видимость самой строки
// s3_documents (имя файла) определяют правила базы — принятый риск, не расширение. Прочие категории читаются по READ_RULES.
export const CATEGORY_READ_RULES = {
  tenders: { work_doc: [['tenders', 'view']] },
  tender_docs: { work_doc: [['tenders', 'view']] },
}
const readRulesFor = (table, category) => {
  const own = CATEGORY_READ_RULES[table]
  return own && Object.hasOwn(own, category || '') ? own[category] : READ_RULES[table] || UNKNOWN_OWNER_RULES
}
const rulesFor = (table, category) => {
  const own = CATEGORY_RULES[table]
  return own && Object.hasOwn(own, category || '') ? own[category] : WRITE_RULES[table]
}
const changeRulesFor = (table, category) => {
  const own = CATEGORY_RULES[table]
  if (own && Object.hasOwn(own, category || '')) return own[category]
  const change = CHANGE_RULES[table]
  if (change) return Object.hasOwn(change, category || '') ? change[category] : change.default
  return WRITE_RULES[table]
}
const maxBytesFor = (category, limits) => (LARGE_CATEGORIES.has(category || '') ? limits.uploadMaxBytesRd : limits.uploadMaxBytes)
// Прежние каталоги владельца. Заявки на заключение ДП (20270219) перенесены на доску ДП/ДС с тем же id: строки файлов перешли к
// заявке доски, а объекты в хранилище остались в dp-requests/<id>/ (SQL их не переносит). Только этот каталог и только тот же
// id: файл чужой заявки так не открыть.
export const LEGACY_FOLDERS_BY_OWNER = {
  doc_check_request: ['dp-requests'],
}
// Общая проверка «ключ в каталоге владельца»: скачивание и загрузка файла заявки в SIGNAL (routes/signalUpload.js, К-1).
export const keyInOwnerFolder = (doc) => {
  if (!Object.hasOwn(FOLDER_BY_OWNER, doc.owner_type)) return false
  const key = String(doc.s3_key || '')
  const id = String(doc.owner_id || '').toLowerCase()
  const folders = [FOLDER_BY_OWNER[doc.owner_type], ...(LEGACY_FOLDERS_BY_OWNER[doc.owner_type] || [])]
  return folders.some((folder) => key.startsWith(`${folder}/${id}/`))
}

// Уборка незавершённых загрузок — src/lib/uploadIntents.js (cleanupUploadIntents), запускает служба по такту.
export { cleanupUploadIntents }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// Ключ операции — только UUIDv7 (его выдаёт портал, src/utils/uuid.js): ключи файлов прежнего портала содержат UUIDv4,
// и с v4 в operation_id можно было собрать ключ чужого файла и получить ссылку на перезапись его содержимого.
const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const SHA256_RE = /^[0-9a-f]{64}$/
const CATEGORY_RE = /^[a-z0-9_]{1,64}$/
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DAY_MS = 24 * 60 * 60 * 1000

// День папки ('ГГГГ-ММ-ДД'): настоящая дата с 2000 года и не позже завтрашнего (у браузера в поясе восточнее UTC уже завтра).
// Нет — null; ошибка — { error }.
export function readFolderDate(value, now = Date.now()) {
  if (value == null || value === '') return null
  const m = DAY_RE.exec(String(value))
  if (!m) return { error: 'Invalid folder_date' }
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  if (new Date(t).toISOString().slice(0, 10) !== m[0]) return { error: 'Invalid folder_date' }
  if (t < Date.UTC(2000, 0, 1) || t > now + DAY_MS) return { error: 'Папка с такой датой недоступна' }
  return m[0]
}
// Что должно совпасть у повтора с тем же operation_id.
const FINGERPRINT = ['owner_type', 'owner_id', 'file_name', 'mime_type', 'size_bytes', 'sha256']
// Ошибки PostgREST «функции нет»: osp_can появляется с миграцией Р2a.
const MISSING_FUNCTION = new Set(['PGRST202', '42883'])
// Таблицы владельца нет в базе (прежний портал: ref_exchange_imports — только база Яндекса): таблицу пропускаем, ищем дальше.
const MISSING_TABLE = new Set(['42P01', 'PGRST205'])
const isMissingTable = (err) => MISSING_TABLE.has(err?.code) || /Could not find the table/i.test(String(err?.message || ''))
// «Колонки нет» (content_etag — миграция 20270216): чтение — 42703, запись — PGRST204.
const MISSING_COLUMN = new Set(['42703', 'PGRST204'])
// Чьи файлы при скачивании сверяются с отпечатком подтверждённой загрузки: заявки на проверку ДП/ДС — документы и файлы
// переписки, подмена которых без ведома недопустима (решение пользователя 12.11.2026); заявки на ДС — только файлы переписки, в том
// числе перенесённые из неё в раздел «Документов» (sentInDcTalk).
const CHECKED_OWNERS = new Set(['doc_check_request'])
const isChecked = (doc) => CHECKED_OWNERS.has(doc.owner_type) || (doc.owner_type === 'dc_request' && doc.doc_category === DC_CHAT)
const FILE_POSTED_TEXT = 'Файл отправлен в обсуждении — удалить его нельзя: переписка хранится как есть'
const FILE_CHANGED_TEXT = 'Файл в хранилище изменён после загрузки — открыть его нельзя. Сообщите администратору.'

// Файлы тендера, которые подрядчику открывает правило s3_documents (портал: свой тендер или заявка не отклонена).
const CONTRACTOR_TENDER_CATEGORIES = new Set(['tender_package', 'vor', 'rd', 'vor_statement'])

const NO_RIGHT = 'Нет права на файлы этого раздела'
const KEY_REUSE = { error: 'Этот ключ операции уже использован для другого файла', code: 'OSP_KEY_REUSE' }

export const UPLOAD_TTL_SEC = 15 * 60
export const DOWNLOAD_TTL_SEC = 60 * 60
// Скачивание (не превью) — под исходным именем: filename= — ASCII, filename*= — UTF-8.
export const attachmentDisposition = (name) => `attachment; filename="${sanitizeFileName(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`

class RightsUnavailable extends Error {}

const optional = (v) => (v == null || v === '' ? null : String(v))

// Поля файла из запроса upload / confirm. Ошибка — текст ответа 400.
function readFile(body) {
  const ownerType = String(body.owner_type || '')
  if (!Object.hasOwn(FOLDER_BY_OWNER, ownerType)) return { error: `Unsupported owner_type: ${ownerType}` }
  const ownerId = String(body.owner_id || '').toLowerCase()
  if (!ownerId) return { error: 'Missing owner_id' }
  const fileName = String(body.file_name || '')
  if (!fileName) return { error: 'Missing file_name' }
  // owner_id — только uuid: ни составных значений, ни «путей» в ключе бакета.
  if (!UUID_RE.test(ownerId)) return { error: 'Invalid owner_id' }
  const operationId = String(body.operation_id || '').toLowerCase()
  if (!UUID_V7_RE.test(operationId)) return { error: 'Нет ключа операции (operation_id) — обновите страницу' }
  if (!Number.isSafeInteger(body.size_bytes) || body.size_bytes < 0) return { error: 'Invalid size_bytes' }
  const sha256 = optional(body.sha256)?.toLowerCase() ?? null
  if (sha256 !== null && !SHA256_RE.test(sha256)) return { error: 'Invalid sha256' }
  const category = optional(body.category)
  if (category !== null && !CATEGORY_RE.test(category)) return { error: 'Invalid category' }
  const folderDate = readFolderDate(body.folder_date)
  if (folderDate?.error) return { error: folderDate.error }
  const versionOf = optional(body.version_of)?.toLowerCase() ?? null
  if (versionOf !== null && !UUID_RE.test(versionOf)) return { error: 'Invalid version_of' }
  if (versionOf !== null && !isVersioned(ownerType, category)) return { error: 'У файлов этого списка нет версий' }
  return {
    file: {
      operation_id: operationId,
      owner_type: ownerType,
      owner_id: ownerId,
      file_name: fileName,
      mime_type: String(body.mime_type || 'application/octet-stream'),
      size_bytes: body.size_bytes,
      sha256,
    },
    category,
    notes: optional(body.notes),
    folderDate,
    versionOf,
  }
}

// Отпечаток SHA-256 сравнивается, только если клиент его заявил: пустой отпечаток досчитывает сервер (src/lib/docReviewHashes.js), и повтор
// подтверждения без отпечатка (файл больше 256 МБ, сбой расчёта в браузере) после этого остаётся тем же файлом. Заявленный иной — другой файл.
const sameFile = (row, file) => FINGERPRINT.every((k) => (k === 'sha256' && file.sha256 == null) || String(row[k] ?? '') === String(file[k] ?? ''))

// Ключ объекта задан ключом операции: повтор пишет в тот же объект, а не плодит новые.
const keyFor = (file) =>
  `${FOLDER_BY_OWNER[file.owner_type]}/${file.owner_id}/${file.operation_id}-${sanitizeFileName(file.file_name)}`

// Поля запроса — явным перечнем: остальное отбрасывается до обработчика. Значения проверяет обработчик
// (readFile и ветки действий; тексты отказов — как у прежней функции).
const any = z.unknown().optional()
export const PRESIGN_BODY = z.object({
  action: any,
  owner_type: any,
  owner_id: any,
  file_name: any,
  operation_id: any,
  size_bytes: any,
  sha256: any,
  category: any,
  mime_type: any,
  notes: any,
  folder_date: any,
  version_of: any,
  s3_key: any,
  download: any,
  document_id: any,
  only_if: any,
})

const WRITE_ACTIONS = new Set(['upload', 'confirm', 'delete', 'rename', 'describe', 'supply-notes', 'version', 'move'])
// Служебные ключи (src/lib/serviceApi.js): те же поля и ещё offset для действия list (список файлов владельца, по 500).
export const SERVICE_FILES_BODY = PRESIGN_BODY.extend({ offset: any })
const LIST_PAGE = 500
const DOC_NOTE_MAX = 500

export function registerS3Presign(app, { config, getS3, gatewayOn = false, isReadOnly = () => false, loadStatus = null, db = null, getServiceClient = null, security = null, serviceApi = null, dcRequestsCreate = null }) {
  const limits = {
    uploadMaxBytes: security?.uploadMaxBytes ?? 100 * 1024 * 1024,
    uploadMaxBytesRd: security?.uploadMaxBytesRd ?? 300 * 1024 * 1024,
  }
  // Учёт выданной ссылки на загрузку (src/lib/uploadIntents.js): незавершённых загрузок на пользователя — с пределом.
  const intents = createUploadIntents({ db })

  // Есть ли владелец вообще — без правил по строкам: «не виден пользователю» и «удалён» — разные случаи. Своя база —
  // служебной операцией, иначе — служебным клиентом. Проверить не удалось — считаем, что есть: отказ лучше, чем открыть.
  const ownerExists = async (ownerType, ownerId, log) => {
    const tables = OWNER_TABLES[ownerType] || []
    try {
      if (db) {
        return await db.read(null, async (tx) => {
          await tx.mark('internal')
          for (const t of tables) {
            // Нет таблицы (прежний портал) — не владелец и не ошибка: запрос к ней оборвал бы транзакцию.
            if (!(await tx.query('select to_regclass($1) is not null as ok', [`public.${t}`])).rows[0]?.ok) continue
            if ((await tx.query(`select 1 from public.${t} where id = $1`, [ownerId])).rows.length) return true
          }
          return false
        })
      }
      const service = getServiceClient ? getServiceClient() : null
      if (service) {
        for (const t of tables) {
          const { data, error } = await service.from(t).select('id').eq('id', ownerId).maybeSingle()
          if (error && isMissingTable(error)) continue
          if (error) throw error
          if (data) return true
        }
        return false
      }
    } catch (err) {
      log?.warn({ code: err?.code, msg: String(err?.message || err).slice(0, 120) }, 's3-presign owner check')
    }
    return true
  }

  // Обработчик — общий у /api/fn/s3-presign (вошедший) и маршрутов /files служебных ключей (request.auth.apiKey и apiProfile — «Тендеры»,
  // «Заявки на ДС»). Ключу видны только владельцы из fileOwnerTables его профиля; право раздела — разделы профиля (правил базы по строкам
  // у ключа нет).
  const presign = async (request, reply) => {
    const { supabase, user, roleRow, apiKey = null, apiProfile = null } = request.auth
    const ownerTablesOf = (ownerType) => (apiKey ? apiProfile.fileOwnerTables[ownerType] || [] : OWNER_TABLES[ownerType])
    // Подрядчик — по организации или по роли: учётка с ролью подрядчика без организации не получает
    // действий сотрудника (раньше её останавливала только проверка права раздела в базе).
    const isContractor = !!roleRow.counterparty_id || roleRow.role === 'contractor'

    const body = request.body
    if (isContractor && body.action !== 'download') {
      return reply.code(403).send({ error: 'Действие доступно только сотрудникам' })
    }
    if (WRITE_ACTIONS.has(body.action) && isReadOnly()) {
      return reply.code(503).send({ error: READONLY_TEXT, code: READONLY_CODE })
    }

    let s3
    try {
      s3 = getS3()
    } catch (e) {
      request.log.error({ msg: e.message }, 's3 config')
      return reply.code(500).send({ error: e.message })
    }
    const bucket = config.s3.bucket

    // Таблица владельца или null: нет такой строки или она не видна пользователю (RLS).
    const ownerTable = async (ownerType, ownerId) => {
      for (const table of ownerTablesOf(ownerType)) {
        const { data, error } = await supabase.from(table).select('id').eq('id', ownerId).maybeSingle()
        if (error && isMissingTable(error)) continue
        if (error) throw error
        if (data) return table
      }
      return null
    }
    // Право раздела: достаточно любого правила; пустой список — права раздела не нужно.
    const allowed = async (rules) => {
      if (apiKey) return rules.some(([section]) => apiProfile.sections.includes(section))
      if (!rules.length) return true
      const results = await Promise.all(rules.map(([section, kind]) =>
        supabase.rpc('osp_can', { p_section: section, p_kind: kind })))
      for (const { error } of results) {
        if (error) throw MISSING_FUNCTION.has(error.code) ? new RightsUnavailable() : error
      }
      return results.some(({ data }) => data === true)
    }
    // Право на существующий файл (удаление, переименование, описание): по таблице владельца и категории.
    //   • ключ объекта не в каталоге своего владельца — строку переставили на другого владельца (строки s3_documents
    //     меняет любой сотрудник через шлюз): только администратор;
    //   • владелец есть, но не виден пользователю — отказ (раньше считался удалённым, и у задачи правил не было вовсе);
    //   • владельца правда нет — право любой его таблицы, а если правил нет (задача) — администратор.
    const DENY = null
    const rulesForDoc = async (doc) => {
      if (!Object.hasOwn(OWNER_TABLES, doc.owner_type)) return UNKNOWN_OWNER_RULES
      if (apiKey && !Object.hasOwn(apiProfile.fileOwnerTables, doc.owner_type)) return UNKNOWN_OWNER_RULES
      if (!keyInOwnerFolder(doc)) return UNKNOWN_OWNER_RULES
      const table = await ownerTable(doc.owner_type, doc.owner_id)
      if (table) return { table, rules: changeRulesFor(table, doc.doc_category) }
      if (await ownerExists(doc.owner_type, doc.owner_id, request.log)) return DENY
      const union = ownerTablesOf(doc.owner_type).flatMap((t) => changeRulesFor(t, doc.doc_category))
      return union.length ? union : UNKNOWN_OWNER_RULES
    }
    // Файл задачи меняет загрузивший (uploaded_by ставит сервер, менять его нельзя — триггер базы), автор задачи или
    // администратор; просто видеть задачу мало.
    const mayChangeTaskDoc = async (doc) => {
      if (doc.uploaded_by && doc.uploaded_by === user.id) return true
      const { data, error } = await supabase.from('tasks').select('created_by_user_id').eq('id', doc.owner_id).maybeSingle()
      if (error) throw error
      if (data?.created_by_user_id === user.id) return true
      return allowed(UNKNOWN_OWNER_RULES)
    }
    const mayChangeDoc = async (doc) => {
      const found = await rulesForDoc(doc)
      if (found === DENY) return false
      if (Array.isArray(found)) return allowed(found)
      if (found.table === 'tasks') return mayChangeTaskDoc(doc)
      return allowed(found.rules)
    }
    // Загрузка и подтверждение: владелец виден и есть право его раздела (или категории). Иначе — [код, ответ].
    const uploadDenied = async (file, category) => {
      const table = await ownerTable(file.owner_type, file.owner_id)
      if (!table) return [404, { error: 'Владелец файла не найден' }]
      const need = REQUIRED_CATEGORY[table]
      if (need && category !== need) return [400, { error: `Для файла этого владельца нужна категория ${need}` }]
      if (!await allowed(rulesFor(table, category))) return [403, { error: NO_RIGHT }]
      return null
    }
    const findDocument = async (id) => {
      const { data, error } = await supabase.from('s3_documents').select('*').eq('id', id).maybeSingle()
      if (error) throw error
      return data
    }
    // Версии (20270307). Файл, к которому прикладывают версию или в чью группу переносят: виден пользователю, того же владельца и
    // категории, категория — с версиями. Ответ — строка или [код, ответ].
    const versionTarget = async (id, { ownerType, ownerId, category }) => {
      const doc = await findDocument(id)
      if (!doc || doc.owner_type !== ownerType || String(doc.owner_id).toLowerCase() !== ownerId
        || (doc.doc_category || null) !== (category || null)) return [400, { error: VERSION_TARGET_MISSING }]
      if (!Object.hasOwn(doc, 'version_group_id')) return [409, NO_VERSIONS]
      return doc
    }
    // Группа версий файла: есть — она; нет — новая. Ставится, только пока у файла группы нет: две одновременные загрузки версий
    // одного файла попадают в одну группу (вторая перечитывает строку). Ответ — id группы или [код, ответ].
    const ensureVersionGroup = async (doc) => {
      if (doc.version_group_id) return doc.version_group_id
      // У одиночной ВОР тендера id файла — будущий id живого слота.
      // Остальные списки не меняют своё правило случайного id группы.
      const groupId = doc.owner_type === 'tender' && ['vor', 'vor_statement'].includes(doc.doc_category) ? doc.id : randomUUID()
      const { data, error } = await supabase.from('s3_documents').update({ version_group_id: groupId })
        .eq('id', doc.id).is('version_group_id', null).select('version_group_id')
      if (error) {
        if (error.code === '42501') return [403, { error: NO_RIGHT }]
        if (MISSING_COLUMN.has(error.code)) return [409, NO_VERSIONS]
        throw error
      }
      if (data?.[0]?.version_group_id) return data[0].version_group_id
      const again = await findDocument(doc.id)
      return again?.version_group_id || [400, { error: VERSION_TARGET_MISSING }]
    }
    // Ссылку по «угаданному» ключу не выдаём: строка s3_documents должна быть видна пользователю, ключ — лежать в каталоге
    // своего владельца (иначе строку переставили на другого владельца — только администратор). Сотруднику ещё нужно видеть
    // владельца и иметь право чтения его раздела (READ_RULES).
    // Ответ — строка файла (id, владелец, категория), если скачивать можно, иначе null.
    const assertKeyAllowed = async (s3Key) => {
      const { data, error } = await supabase
        .from('s3_documents')
        .select('id, owner_type, owner_id, doc_category, s3_key')
        .eq('s3_key', s3Key)
        .maybeSingle()
      if (error) throw error
      if (!data) return null
      return await keyAllowed(data) ? data : null
    }
    // Объект в хранилище — тот же, что при подтверждении загрузки? Отпечаток (ETag) записан при confirm; нет его (файл
    // прежнего портала, база раньше 20270216) — сверять не с чем. 'missing' — объекта в хранилище нет.
    const contentChanged = async (doc) => {
      const { data, error } = await supabase.from('s3_documents').select('content_etag').eq('id', doc.id).maybeSingle()
      if (error) {
        if (MISSING_COLUMN.has(error.code)) return false
        throw error
      }
      if (!data?.content_etag) return false
      try {
        const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: doc.s3_key }))
        return head.ETag !== data.content_etag
      } catch (e) {
        if (e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404) return 'missing'
        throw e
      }
    }
    // Файл заявки на ДС, отправленный в обсуждении и стоящий теперь в разделе «Документов» (20270428). Нет таблицы сообщений (прежняя
    // база) — отправленных файлов нет.
    const sentInDcTalk = async (doc) => {
      if (doc.owner_type !== 'dc_request') return false
      const { data, error } = await supabase.from('dc_request_comments').select('id')
        .eq('request_id', doc.owner_id).contains('attachments', JSON.stringify([{ id: doc.id }])).limit(1)
      if (error && !isMissingTable(error)) throw error
      return !!data?.length
    }
    const keyAllowed = async (data) => {
      if (!keyInOwnerFolder(data) || !Object.hasOwn(OWNER_TABLES, data.owner_type)) return !isContractor && allowed(UNKNOWN_OWNER_RULES)
      if (!isContractor) {
        const table = await ownerTable(data.owner_type, data.owner_id)
        if (!table) return false
        return allowed(readRulesFor(table, data.doc_category))
      }
      // Подрядчик: строку файла тендера правила базы уже показали только ему; категории — вторым замком.
      return data.owner_type === 'tender' && CONTRACTOR_TENDER_CATEGORIES.has(data.doc_category)
    }

    try {
      switch (body.action) {
        case 'list': {
          // Только служебный ключ: вошедший читает список файлов шлюзом (s3_documents под правилами базы).
          if (!apiKey) return reply.code(400).send({ error: `Unknown action: ${body.action}` })
          const ownerType = String(body.owner_type || '')
          const ownerId = String(body.owner_id || '').toLowerCase()
          if (!Object.hasOwn(apiProfile.fileOwnerTables, ownerType) || !UUID_RE.test(ownerId)) {
            return reply.code(400).send({ error: `Нужны owner_type (${Object.keys(apiProfile.fileOwnerTables).join(' | ')}) и owner_id (uuid)` })
          }
          const table = await ownerTable(ownerType, ownerId)
          if (!table) return reply.code(404).send({ error: 'Владелец файла не найден' })
          if (!await allowed(readRulesFor(table, null))) return reply.code(403).send({ error: NO_RIGHT })
          const offset = Math.max(0, Math.trunc(Number(body.offset) || 0))
          const { data, error } = await supabase.from('s3_documents').select('*')
            .eq('owner_type', ownerType).eq('owner_id', ownerId)
            .order('created_at', { ascending: true }).order('id', { ascending: true })
            .range(offset, offset + LIST_PAGE - 1)
          if (error) throw error
          const files = (data || []).map(({ notes, ...rest }) => ({ ...rest, has_notes: notes != null && notes !== '' }))
          request.serviceCall && (request.serviceCall.rows = files.length)
          return { files, offset, next_offset: files.length === LIST_PAGE ? offset + LIST_PAGE : null }
        }

        case 'upload': {
          const req = readFile(body)
          if (req.error) return reply.code(400).send({ error: req.error })
          const { file, category } = req
          const max = maxBytesFor(category, limits)
          if (file.size_bytes > max) {
            return reply.code(413).send({ error: `Файл больше ${Math.round(max / 1024 / 1024)} МБ — такой загрузить нельзя`, code: 'OSP_FILE_TOO_LARGE' })
          }
          const denied = await uploadDenied(file, category)
          if (denied) return reply.code(denied[0]).send(denied[1])
          const existing = await findDocument(file.operation_id)
          if (existing) return sameFile(existing, file) ? { already: true, document: existing } : reply.code(409).send(KEY_REUSE)
          const s3Key = keyFor(file)
          const busy = await intents.note(s3Key, apiKey ? apiKey.id : user.id, file.size_bytes)
          if (busy) return reply.header('retry-after', '300').code(429).send({ error: busy, code: 'OSP_UPLOADS_PENDING' })
          // Тип и длина входят в подпись: загрузить по ссылке можно только заявленный файл (тип — как заявлен, размер — точно).
          const cmd = new PutObjectCommand({ Bucket: bucket, Key: s3Key, ContentType: file.mime_type, ContentLength: file.size_bytes })
          const presignedUrl = await getSignedUrl(s3, cmd, { expiresIn: UPLOAD_TTL_SEC, signableHeaders: new Set(['content-type', 'content-length']) })
          return { s3_key: s3Key, presigned_url: presignedUrl, expires_in: UPLOAD_TTL_SEC }
        }

        case 'confirm': {
          const req = readFile(body)
          if (req.error) return reply.code(400).send({ error: req.error })
          const { file, category, notes, folderDate, versionOf } = req
          if (file.size_bytes > maxBytesFor(category, limits)) return reply.code(413).send({ error: 'Файл слишком большой', code: 'OSP_FILE_TOO_LARGE' })
          const denied = await uploadDenied(file, category)
          if (denied) return reply.code(denied[0]).send(denied[1])
          const existing = await findDocument(file.operation_id)
          if (existing) return sameFile(existing, file) ? { already: true, document: existing } : reply.code(409).send(KEY_REUSE)

          // Новая версия файла: группа прежнего файла (нет — заводится, это правка прежнего файла — право как у удаления).
          let versionGroup = null
          if (versionOf) {
            const target = await versionTarget(versionOf, { ownerType: file.owner_type, ownerId: file.owner_id, category })
            if (Array.isArray(target)) return reply.code(target[0]).send(target[1])
            if (!target.version_group_id && !await mayChangeDoc(target)) return reply.code(403).send({ error: NO_RIGHT })
            versionGroup = await ensureVersionGroup(target)
            if (Array.isArray(versionGroup)) return reply.code(versionGroup[0]).send(versionGroup[1])
          }

          const s3Key = keyFor(file)
          let stored
          try {
            stored = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: s3Key }))
          } catch (e) {
            if (e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404) {
              return reply.code(409).send({ error: 'Файла ещё нет в хранилище — загрузка не завершилась', code: 'OSP_NOT_UPLOADED' })
            }
            throw e
          }
          if (Number(stored.ContentLength) !== file.size_bytes) {
            return reply.code(409).send({ error: 'Размер файла в хранилище не совпадает с выбранным', code: 'OSP_SIZE_MISMATCH' })
          }
          // Отпечаток объекта на момент подтверждения: ссылка на загрузку действует ещё до 15 минут, и объект по ней можно
          // перезаписать другим содержимым того же размера. Скачивание файла заявки на проверку сверяет отпечаток (download).
          const etag = typeof stored.ETag === 'string' && stored.ETag ? stored.ETag.slice(0, 200) : null

          const row = {
            id: file.operation_id,
            owner_type: file.owner_type,
            owner_id: file.owner_id,
            s3_key: s3Key,
            file_name: file.file_name,
            mime_type: file.mime_type,
            size_bytes: file.size_bytes,
            sha256: file.sha256,
            notes,
            uploaded_by: user.id,
            uploaded_by_name: roleRow.full_name || null,
            ...(category ? { doc_category: category } : {}),
            ...(etag ? { content_etag: etag } : {}),
            ...(folderDate ? { folder_date: folderDate } : {}),
            ...(versionGroup ? { version_group_id: versionGroup } : {}),
          }
          const insert = (values) => supabase.from('s3_documents').insert(values).select('*').single()
          let { data, error } = await insert(row)
          // База без колонки отпечатка (раньше миграции 20270216) — строка без неё, как прежде.
          if (error && etag && MISSING_COLUMN.has(error.code) && /content_etag/.test(error.message || '')) {
            const plain = { ...row }
            delete plain.content_etag
            ;({ data, error } = await insert(plain))
          }
          // База без колонки папки (раньше 20270220): файл не кладётся молча в папку сегодняшнего дня — отказ с причиной.
          if (error && folderDate && MISSING_COLUMN.has(error.code) && /folder_date/.test(error.message || '')) {
            return reply.code(409).send({ error: 'Папки с датой появятся после обновления базы — загрузите файл кнопкой «Загрузить»', code: 'OSP_NO_FOLDER_DATE' })
          }
          if (error && versionGroup && MISSING_COLUMN.has(error.code) && /version_group_id/.test(error.message || '')) {
            return reply.code(409).send(NO_VERSIONS)
          }
          if (error) {
            // Параллельный повтор успел первым — та же строка; другой файл с этим ключом — отказ.
            if (error.code === '23505') {
              const again = await findDocument(file.operation_id)
              if (again && sameFile(again, file)) return { already: true, document: again }
              return reply.code(409).send(KEY_REUSE)
            }
            if (error.code === '42501') return reply.code(403).send({ error: NO_RIGHT })
            throw error
          }
          await intents.drop(s3Key)
          return { document: data }
        }

        case 'download': {
          const s3Key = String(body.s3_key || '')
          if (!s3Key) return reply.code(400).send({ error: 'Missing s3_key' })
          const doc = await assertKeyAllowed(s3Key)
          if (!doc) return reply.code(404).send({ error: 'Файл не найден' })
          if (isChecked(doc) || await sentInDcTalk(doc)) {
            const changed = await contentChanged(doc)
            if (changed === 'missing') return reply.code(404).send({ error: 'Файла нет в хранилище' })
            if (changed) {
              request.log.error({ document: doc.id, owner_type: doc.owner_type }, 's3 object differs from the confirmed upload')
              return reply.code(409).send({ error: FILE_CHANGED_TEXT, code: 'OSP_FILE_CHANGED' })
            }
          }
          const rawName = String(body.file_name || '')
          const wantDownload = body.download === true || body.download === 'true'
          const params = { Bucket: bucket, Key: s3Key }
          if (wantDownload && rawName) params.ResponseContentDisposition = attachmentDisposition(rawName)
          const presignedUrl = await getSignedUrl(s3, new GetObjectCommand(params), { expiresIn: DOWNLOAD_TTL_SEC })
          return { presigned_url: presignedUrl, expires_in: DOWNLOAD_TTL_SEC }
        }

        case 'delete': {
          const s3Key = String(body.s3_key || '')
          if (!s3Key) return reply.code(400).send({ error: 'Missing s3_key' })
          const { data: doc, error } = await supabase
            .from('s3_documents')
            .select('id, owner_type, owner_id, doc_category, created_at, s3_key, uploaded_by')
            .eq('s3_key', s3Key)
            .maybeSingle()
          if (error) throw error
          // Строки нет (или не видна): повтор удаления — уже сделано; объект без строки не трогаем.
          if (!doc) return { ok: true, already: true }
          if (!await mayChangeDoc(doc)) return reply.code(403).send({ error: NO_RIGHT })

          // Перенос данных: решаем до удаления строки, остаётся ли объект в хранилище. Документ пришёл с
          // данными прежнего портала — объект его, пока тот работает (в репетиции — всегда).
          let keepObject = false
          let final = false
          if (gatewayOn) {
            const load = loadStatus ? await loadStatus.current() : null
            final = isFinalLoad(load)
            keepObject = !createdAfterLoad(doc.created_at, load?.loadedAt) && (!final || config.keepPreTransferFiles !== false)
          }

          // Сначала строка: документа, указывающего на удалённый файл, не бывает. Сбой хранилища
          // оставляет только объект без строки.
          const { data: gone, error: deleteError } = await supabase
            .from('s3_documents')
            .delete()
            .eq('id', doc.id)
            .select('id')
          if (deleteError) {
            if (deleteError.code === '42501') return reply.code(403).send({ error: deleteError.hint === 'request_file_posted' ? FILE_POSTED_TEXT : NO_RIGHT })
            throw deleteError
          }
          if (!gone?.length) return { ok: true, already: true } // параллельный запрос удалил раньше
          if (keepObject && !final) {
            request.log.info({ document: doc.id }, 'rehearsal: s3 object kept')
            return { ok: true, object_deleted: false, rehearsal: true }
          }
          if (keepObject) {
            request.log.info({ document: doc.id }, 'shared with the previous portal: s3 object kept')
            return { ok: true, object_deleted: false, shared: true }
          }
          try {
            await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: s3Key }))
          } catch (e) {
            request.log.warn({ document: doc.id, msg: e?.message }, 's3 object left without row')
            return { ok: true, object_deleted: false }
          }
          return { ok: true }
        }

        case 'rename':
        case 'describe': {
          const s3Key = String(body.s3_key || '')
          if (!s3Key) return reply.code(400).send({ error: 'Missing s3_key' })
          const { data: doc, error } = await supabase
            .from('s3_documents')
            .select('id, owner_type, owner_id, doc_category, file_name, s3_key, uploaded_by')
            .eq('s3_key', s3Key)
            .maybeSingle()
          if (error) throw error
          if (!doc) return reply.code(404).send({ error: 'Файл не найден' })
          if (!await mayChangeDoc(doc)) return reply.code(403).send({ error: NO_RIGHT })
          let patch
          if (body.action === 'rename') {
            const fileName = String(body.file_name ?? '')
            const problem = fileNameProblem(fileName, doc.file_name)
            if (problem) return reply.code(400).send({ error: problem })
            patch = { file_name: fileName }
          } else {
            if (doc.owner_type !== 'dc_request') return reply.code(400).send({ error: 'У этого файла нет описания' })
            const notes = String(body.notes ?? '').trim()
            if (notes.length > DOC_NOTE_MAX) return reply.code(400).send({ error: `Описание длиннее ${DOC_NOTE_MAX} знаков` })
            patch = { notes: notes || null }
          }
          const { data: saved, error: updateError } = await supabase
            .from('s3_documents')
            .update(patch)
            .eq('id', doc.id)
            .select('*')
          if (updateError) {
            if (updateError.code === '42501') return reply.code(403).send({ error: NO_RIGHT })
            throw updateError
          }
          // Правка, не задевшая строку (правило базы, файл только что удалили), — ошибка, а не молчание.
          if (!saved?.length) return reply.code(404).send({ error: 'Файл не найден' })
          return { document: saved[0] }
        }

        // Файл — версия другого файла того же списка или самостоятельный (перетаскивание в окне «ВОРы и РД», 26.11.2026).
        // Переносится один файл: остальные версии его прежней группы остаются вместе. Самостоятельный получает свою, новую
        // группу из одного файла, а не пустую: так видно, что связь сняли явно, и отметка снабжения «прежняя версия»
        // (prior_document_ids) на него больше не действует (bid_vor_superseded, supplyAutoImport.targetNameForFile).
        case 'version': {
          const id = String(body.document_id || '').toLowerCase()
          if (!UUID_RE.test(id)) return reply.code(400).send({ error: 'Missing document_id' })
          const targetId = body.version_of == null || body.version_of === '' ? null : String(body.version_of).toLowerCase()
          if (targetId !== null && !UUID_RE.test(targetId)) return reply.code(400).send({ error: 'Invalid version_of' })
          if (targetId === id) return reply.code(400).send({ error: 'Файл не может быть версией самого себя' })
          const doc = await findDocument(id)
          if (!doc) return reply.code(404).send({ error: 'Файл не найден' })
          if (!isVersioned(doc.owner_type, doc.doc_category)) return reply.code(400).send({ error: 'У файлов этого списка нет версий' })
          if (!Object.hasOwn(doc, 'version_group_id')) return reply.code(409).send(NO_VERSIONS)
          if (!await mayChangeDoc(doc)) return reply.code(403).send({ error: NO_RIGHT })
          let group
          if (targetId === null) {
            // Уже самостоятельный: без группы или один в своей.
            if (!doc.version_group_id) return { document: doc }
            const { data: mates, error: matesError } = await supabase.from('s3_documents').select('id')
              .eq('version_group_id', doc.version_group_id).neq('id', doc.id).limit(1)
            if (matesError) throw matesError
            if (!mates?.length) return { document: doc }
            group = randomUUID()
          } else {
            const target = await versionTarget(targetId, { ownerType: doc.owner_type, ownerId: String(doc.owner_id).toLowerCase(), category: doc.doc_category })
            if (Array.isArray(target)) return reply.code(target[0]).send(target[1])
            if (!target.version_group_id && !await mayChangeDoc(target)) return reply.code(403).send({ error: NO_RIGHT })
            group = await ensureVersionGroup(target)
            if (Array.isArray(group)) return reply.code(group[0]).send(group[1])
            if (group === doc.version_group_id) return { document: doc }
          }
          const { data: saved, error: updateError } = await supabase.from('s3_documents')
            .update({ version_group_id: group }).eq('id', doc.id).select('*')
          if (updateError) {
            if (updateError.code === '42501') return reply.code(403).send({ error: NO_RIGHT })
            throw updateError
          }
          if (!saved?.length) return reply.code(404).send({ error: 'Файл не найден' })
          return { document: saved[0] }
        }

        // Файл заявки — в другой раздел «Документов» (перетаскивание в окне заявки). Вошедшему категорию файла напрямую менять
        // не даёт триггер s3_documents_user_guard, поэтому своя база — операцией от имени вошедшего со служебной отметкой. Право —
        // mayChangeDoc; на заявку ДП/ДС его ещё раз проверяет триггер s3_documents_doc_check_guard (auth.uid() — вошедший), он же
        // пишет её историю. Историю заявки на ДС пишет страница, как и прочие её события.
        case 'move': {
          if (apiKey) return reply.code(400).send({ error: `Unknown action: ${body.action}` })
          const id = String(body.document_id || '').toLowerCase()
          if (!UUID_RE.test(id)) return reply.code(400).send({ error: 'Missing document_id' })
          const category = optional(body.category)
          if (!Object.values(MOVE_PARTS).some((r) => movesTo(r, category))) return reply.code(400).send({ error: 'Invalid category' })
          const doc = await findDocument(id)
          if (!doc) return reply.code(404).send({ error: 'Файл не найден' })
          const rule = Object.hasOwn(MOVE_PARTS, doc.owner_type) ? MOVE_PARTS[doc.owner_type] : null
          if (!rule) return reply.code(400).send({ error: 'Этот файл нельзя перенести' })
          if (!movesTo(rule, category)) return reply.code(400).send({ error: 'Invalid category' })
          // У файла обсуждения своё правило (прикладывает и тот, кто только смотрит) — для переноса нужна правка файлов заявки.
          if (!await mayChangeDoc({ ...doc, doc_category: 'general' })) return reply.code(403).send({ error: NO_RIGHT })
          if (partOfDoc(rule, doc.doc_category) === category) return { document: doc }
          let moved
          try {
            if (db) {
              moved = await db.write(request.auth.who, async (tx) => {
                await tx.mark('internal')
                const r = await tx.query(
                  'update public.s3_documents set doc_category = $1 where id = $2 and owner_type = $3',
                  [category, doc.id, doc.owner_type])
                return r.rowCount
              })
            } else {
              const { data, error } = await supabase.from('s3_documents').update({ doc_category: category }).eq('id', doc.id).select('id')
              if (error) throw error
              moved = data?.length || 0
            }
          } catch (err) {
            if (err?.code === '42501') return reply.code(403).send({ error: NO_RIGHT })
            throw err
          }
          if (!moved) return reply.code(404).send({ error: 'Файл не найден' })
          return { document: await findDocument(doc.id) }
        }

        case 'supply-notes': {
          const id = String(body.document_id || '').toLowerCase()
          if (!UUID_RE.test(id)) return reply.code(400).send({ error: 'Missing document_id' })
          const notes = body.notes == null ? null : String(body.notes)
          if (notes !== null && notes.length > SUPPLY_NOTES_MAX) return reply.code(413).send({ error: 'Слишком много строк документа' })
          const onlyIf = body.only_if === undefined ? undefined : body.only_if === null ? null : String(body.only_if)
          const { data: doc, error } = await supabase
            .from('s3_documents')
            .select('id, owner_type, owner_id, doc_category, s3_key')
            .eq('id', id)
            .maybeSingle()
          if (error) throw error
          if (!doc) return reply.code(404).send({ error: 'Файл не найден' })
          // Только файл расценки снабжения тендера, в каталоге своего тендера, тендер виден, есть право правки расценки.
          if (doc.owner_type !== 'tender' || doc.doc_category !== SUPPLY_DOC || !keyInOwnerFolder(doc)) {
            return reply.code(403).send({ error: 'Это не документ поставщика расценки снабжения' })
          }
          if (await ownerTable(doc.owner_type, doc.owner_id) !== 'tenders') return reply.code(404).send({ error: 'Тендер не найден' })
          if (!await allowed(SUPPLY_NOTES_RULES)) return reply.code(403).send({ error: NO_RIGHT })
          // Права и видимость проверены под токеном пользователя выше. Своя база — одной служебной правкой с условием
          // параметром (строки счёта бывают в сотни КБ — в адрес запроса к PostgREST условие не помещается).
          if (db) {
            const changed = await db.write(null, async (tx) => {
              await tx.mark('internal')
              const r = await tx.query(
                `update public.s3_documents set notes = $1 where id = $2 and ($3::boolean is false or notes is not distinct from $4)`,
                [notes, doc.id, onlyIf !== undefined, onlyIf ?? null])
              return r.rowCount
            })
            return { ok: true, changed }
          }
          let q = supabase.from('s3_documents').update({ notes }).eq('id', doc.id)
          if (onlyIf === null) q = q.is('notes', null)
          else if (onlyIf !== undefined) q = q.eq('notes', onlyIf)
          const { data: saved, error: updateError } = await q.select('id')
          if (updateError) {
            if (updateError.code === '42501') return reply.code(403).send({ error: NO_RIGHT })
            throw updateError
          }
          return { ok: true, changed: saved?.length || 0 }
        }

        default:
          return reply.code(400).send({ error: `Unknown action: ${body.action}` })
      }
    } catch (e) {
      if (e instanceof RightsUnavailable) {
        return reply.code(503).send({ error: 'Проверка прав недоступна: нет функции osp_can (миграция Р2a)', code: 'OSP_RIGHTS_UNAVAILABLE' })
      }
      request.log.error({ msg: e?.message }, 's3-presign')
      // Текст исключения (адрес хранилища, ошибка базы) клиенту не уходит — только в журнал службы.
      return reply.code(500).send({ error: 'Не удалось выполнить действие с файлом — повторите позже' })
    }
  }

  app.route({ method: 'POST', url: '/api/fn/s3-presign', config: {
    // Вошедший, одобренный и не заблокированный: сотрудник или подрядчик. Что именно ему можно с
    // конкретным файлом (чужой договор, право раздела) — ниже, по данным записи.
    access: access.user({
      require: 'approved',
      deny: 'Forbidden',
      rate: { limiter: 'presignRate', deny: 'Слишком много запросов к файлам — подождите минуту' },
    }),
    body: PRESIGN_BODY,
  }, handler: presign })

  // ── Служебные ключи: «Тендеры», «Заявки на ДС» (src/lib/serviceApi.js) ────────────────────────────────
  const { check: keyCheck, done: keyDone } = createKeyRoutes(app, { serviceApi, ready: gatewayOn })

  for (const profile of SERVICE_PROFILES) {
    app.route({ method: 'GET', url: profile.meUrl, exposeHeadRoute: false, config: {
      access: access.apiKey({ reason: profile.meReason, check: keyCheck(profile, 'me') }),
    }, onResponse: keyDone, handler: async (request, reply) => {
      const { key } = request.serviceCall
      reply.header('cache-control', 'no-store')
      return {
        key: { name: key.name || '', prefix: key.prefix || null, expiresOn: key.expiresOn || null },
        sections: profile.sections,
        data: '/api/db/<таблица> и /api/db/rpc/<функция> — язык запросов PostgREST, заголовок X-API-Key',
        files: profile.filesUrl,
      }
    } })

    app.route({ method: 'POST', url: profile.filesUrl, config: {
      access: access.apiKey({ reason: profile.filesReason, check: keyCheck(profile, 'files') }),
      body: SERVICE_FILES_BODY,
    }, onResponse: keyDone, handler: async (request, reply) => {
      const key = request.serviceCall.key
      request.serviceCall.resource = `files:${String(request.body?.action || '').slice(0, 20)}`
      // Служебный клиент: у ключа нет учётки, правила базы по строкам не действуют — границу держат проверки обработчика.
      request.auth = {
        supabase: getServiceClient(),
        user: { id: null, email: '' },
        roleRow: { role: profile.role, counterparty_id: null, is_approved: true, is_blocked: false, full_name: profile.actor(key) },
        apiKey: key,
        apiProfile: profile,
      }
      return presign(request, reply)
    } })
  }

  // Клиентский ключ «Заявки на ДС: только создание»: из действий с файлами — только upload и confirm к заявке этого же ключа.
  registerDcRequestsCreateFiles(app, { keyCheck, keyDone, presign, getServiceClient, origins: dcRequestsCreate })
}

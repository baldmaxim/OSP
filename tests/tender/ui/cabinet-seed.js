// Данные стенда кабинета подрядчика (cabinet.html) и подделки функций базы миграции 20261102: тендеры кабинета,
// заявка, запись цен и анкеты, сводка администратора, решение инженера. Файл ВОР собирается здесь же (xlsx) и
// лежит в «хранилище» стенда (window.__fakeFiles) — кабинет скачивает и разбирает его как настоящий.
//   ?page=cabinet (по умолчанию) — кабинет подрядчика «ООО Альфа» в каркасе с боковой панелью (cabinet-main.jsx; ?route=/contractor?tab=company —
//   прямая ссылка на раздел; «Выйти» считается в window.__loggedOut; &orgName=… — своё название организации в боковой панели); ?page=admin — реестр расценок, вкладка
//   КП → «Актуальные тендеры» (&employee=1 — сотрудник с правом «Реестр расценок», не администратор); ?selfReg=1 — подрядчик, зарегистрировавшийся на сайте (позиции с сервера, файлов нет);
//   ?preview=1 — администратор смотрит кабинет от имени подрядчика: функции кабинета ему отказывают, данные — из таблиц;
//   &accounts=1 — у «ООО Альфа» две учётки (user_roles): заведённая отделом (acc-alpha-dept, первая) и с регистрации на сайте (acc-alpha-site);
//   &account=<user_id> — просмотр от имени этой учётки (RoleContext.previewAccountId); без него — по организации, как раньше (первая учётка);
//   Завершённые тендеры (волна 18.12.2026, решение В6): № 704 — «Подведение итогов» (итог — «Итоги подводятся»; &done704=win|second|closed —
//   после итогов: статус «Завершен» и итог), № 640 — победил (часть работ — монолитные), № 641 — второе место (победитель дешевле на 7 %),
//   № 642 — отказались от участия («Тендер завершён»), № 643 — «Перезапуск», № 646 — заявка отклонена; № 644 «Приостановка тендера» и № 645
//   «Подготовка ВОР» — не показываются; № 647 — завершённый тендер на материалы (только в таблицах, для просмотра): в «Завершённые» не попадает; &resultFn=none — функции bid_tender_result в базе нет (прежняя база).
//   &previewPositions=1 — миграция 20270304: bid_positions отдаёт разбор службы и ему (без проверки организации), без параметра — отказ 42501;
//   ?legacyItems=1 — у тендера № 905 есть смета во вкладке «ВОР» (прежний путь: шаблон и загрузка КП).
//   ?soonDays=N — срок приёма № 857 — через N дней от сегодняшнего (по часам браузера), № 905 — через N + 5: «осталось N дн.» в реестре.
//   ?noTenders=1 — функция кабинета отдаёт пустой список (идущих тендеров нет): реестр показывает шапку, чип почты и сообщение.
//   Реестр (волна 18.12.2026): у тендера № 905 длинные адрес и описание работ — адрес второй строкой в узком столбце, описание
//   до трёх строк с «Показать полностью»; у остальных описание короткое, у № 911 адреса нет.
//   ?bidFiles=1 — миграция 20270113 применена: свой ВОР с расценками рядом с каждой ведомостью (расценка на сайте скрыта); у тендера
//   № 857 две ведомости (корпуса), в базе лежит и файл чужой организации — кабинет его не показывает. Маршрут /api/fn/bid-file
//   (и /api/admin/bid-file) подделан здесь: ключ — в каталоге организации, файл — в «хранилище» стенда. Без параметра таблицы файлов
//   нет (PGRST205) — кабинет показывает прежнюю расценку на сайте.
//   ?vorVersions=1 — миграция 20270114: у тендера № 857 есть прежняя версия «ВОР паркинга» (снабжение отметило её заменённой), к ней у
//   «ООО Альфа» лежит своя расценка; bid_vor_superseded отдаёт пару «прежняя → новая». Без параметра функции нет — все файлы.
//   ?formLinks=1 — миграция 20270115: поля анкеты о компании (название и НДС — из карточки, «Наличие СРО» — ответ на компанию),
//   таблица bid_company_answers и bid_company_save. Без параметра колонок и таблицы нет — анкета как раньше.
//   ?supply=none|requested|granted|denied — миграция 20270301: разрешение «ООО Альфа» взять цены снабжения тендера № 857 (none — таблица
//   есть, строки нет), bid_supply_request / bid_supply_prices / bid_supply_take как в базе (цена снабжения бетона — 7 500, у работ цен нет).
//   Без параметра таблицы нет (PGRST205) — блока цен снабжения нет. Просьба о разрешении в продукте скрыта (supplyRequestUi.js),
//   &supplyRequest=1 — видна. Миграция 20270302: у бетона есть счёт снабжения («Счёт ПСК № 072813.pdf»,
//   файл supply_doc тендера) — bid_supply_docs отдаёт его, только пока цена бетона взята у снабжения и не изменена; маршрут
//   /api/fn/bid-supply-doc подделан здесь же (подрядчику — ссылка, с view — ссылка «показать» и inline; просмотру от имени подрядчика —
//   403, как служба); &supplyTaken=1 — цена бетона уже взята у снабжения. Миграция 20270305: в просмотре bid_supply_docs отдаёт счета
//   всех открытых позиций (взятое в черновике страница отбирает сама).
//   ?historyFn=0 — функции bid_rate_history нет (база раньше 20270302): прошлые цены — постраничным чтением своих цен, как раньше.
//   ?vorChanges=1 — миграция 20270301: bid_vor_changes — у «ВОР паркинга» прежняя версия «ВОР паркинга (было)»: бетон был 100 м3, армирования
//   не было, «Демонтаж опалубки» убран; ?heldVor=1 — ещё и «ВОР паркинга изм.1» — новая версия, отдел не подтвердил (в расценку не входит).
//   Подтверждение КП (миграция 20270413) — применено, если нет ?kp=none (без него функций нет: прежнее поведение кабинета).
//   Отметки — window.__fakeKp; запись цены или ответа снимает отметку, как триггеры базы. ?kpDone=1 — КП № 857 уже подтверждено
//   (&kpSkipped=1 — при подтверждении не вошла ведомость «ВОР кровли»;
//   у всех позиций № 857 цены по 1000, с &unpriced=1 — без цен).
//   Подтверждение приходит как из приложения: файлы ВОР (p_docs, p_priced, p_skipped) и отпечатки ключей (p_hashes).
//   ?cardFail=1 — карточка компании (contractor_org_card) не читается (=denied — отказ в доступе к функции, =missing — функции нет); настоящая
//   функция — window.__cardRpc (вернуть её — «связь восстановилась»). ?answersFail=1 — не читаются ответы о компании (bid_company_answers); убрать
//   window.__fakeErrors.bid_company_answers — читаются снова.
//   ?companyStale=1 (с &formLinks=1) — анкета № 857 заполнена по карточке, а в «Моей компании» остались свои ответы на поля карточки;
//   «Ссылка на сайт» (в карточке её нет) в анкету тендера ещё не записана.
//   ?formDone=1 — анкета № 857 уже заполнена; ?vor2=missing|empty — вторая ведомость № 857, которая не скачивается или без позиций.
//   Раздел «Договоры» (бета): договоры, ПСДЦ и их файлы — cabinet-contracts-seed.js (там же window.__contractsExtra). Просмотр от
//   имени учётки с регистрации (&account=acc-alpha-site) несёт признак previewSelfRegistered, как окно «Права доступа»;
//   &oldPreview=1 — просмотр, начатый до раздела: признака в нём нет. &employee=1 на странице кабинета — сотрудник вне просмотра.
import * as XLSX from 'xlsx'
import { seedContracts } from './cabinet-contracts-seed.js'
import { readBidFileBytes, bidItemKey, bidUnitKey } from '../../../src/utils/bidVor'
import { packConditions } from '../../../src/utils/bidNotes'
import { kpHashes } from '../../../src/utils/bidKpReady'

const params = new URLSearchParams(window.location.search)
const PAGE = params.get('page') || 'cabinet'
const SELF_REGISTERED = params.get('selfReg') === '1'
const PREVIEW = params.get('preview') === '1'
const EMPLOYEE = params.get('employee') === '1'
const PREVIEW_POSITIONS = PREVIEW && params.get('previewPositions') === '1'
const BID_FILES = params.get('bidFiles') === '1'
const VOR_VERSIONS = params.get('vorVersions') === '1'
const FORM_LINKS = params.get('formLinks') === '1'
const SUPPLY = params.get('supply')
const VOR_CHANGES = params.get('vorChanges') === '1'
const HELD_VOR = params.get('heldVor') === '1'
const NO_TENDERS = params.get('noTenders') === '1'
const ACCOUNTS = params.get('accounts') === '1'
const DONE_704 = params.get('done704')
const RESULT_FN_MISSING = params.get('resultFn') === 'none'
const SOON_DAYS = params.get('soonDays')
const CP = { id: 'cp-alpha', name: params.get('orgName') || 'ООО Альфа', ...(SELF_REGISTERED ? { selfRegistered: true } : {}) }

window.__fakeRole = PAGE === 'admin' && EMPLOYEE
  ? {
      role: 'engineer', isAdmin: false, isSuperAdmin: false, isEmployee: true, isContractor: false, isLoggedIn: true,
      canEdit: () => false, canView: (section) => section === 'rates_registry', user: { id: 'engineer-1' }, scopedObjectIds: [],
      userProfile: { full_name: 'Инженеров' },
    }
  : PAGE === 'admin'
  ? {
      role: 'admin', isAdmin: true, isSuperAdmin: false, isEmployee: true, isContractor: false, isLoggedIn: true,
      canEdit: () => true, canView: () => true, user: { id: 'admin-1' }, scopedObjectIds: [], userProfile: { full_name: 'Админов' },
    }
  : EMPLOYEE
  ? {
      role: 'engineer', isAdmin: false, isSuperAdmin: false, isEmployee: true, isContractor: false, isLoggedIn: true,
      canEdit: () => false, canView: () => false, user: { id: 'engineer-1' }, scopedObjectIds: [], userProfile: { full_name: 'Инженеров' },
    }
  : {
      role: 'contractor', isAdmin: false, isSuperAdmin: false, isEmployee: false, isContractor: true, isLoggedIn: true,
      canEdit: () => false, canView: () => false, user: { id: 'contractor-1' }, scopedObjectIds: [],
      userProfile: { full_name: 'Альфин А. А.' }, contractorInfo: CP, logout: async () => { window.__loggedOut = (window.__loggedOut || 0) + 1 }, previewActive: PREVIEW,
      previewAccountId: PREVIEW ? params.get('account') || null : null,
      previewSelfRegistered: PREVIEW && params.get('account') === 'acc-alpha-site' && params.get('oldPreview') !== '1',
    }

function vorBook() {
  const wb = XLSX.utils.book_new()
  const add = (name, aoa) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name)
  add('Главный лист', [
    ['', 'Особые условия, которые необходимо учесть'],
    ['', 'ГУ в размере 5 % (Пять процентов)'],
    ['', 'Гарантия на материалы/оборудование 60 мес.'],
    [],
    ['Квалификационная и контактная информация (обязательно к заполнению)'],
    [1, 'Наименование контрагента', ''],
  ])
  add('Материалы', [
    ['№ п/п', 'Наименование', 'Ед. изм.', 'Объём', 'Цена за ед. с доставкой и НДС', 'Итого'],
    [1, 'Бетон В25 W8', 'м3', 130.5, '', ''],
    [2, 'Арматура А500С d12', 'т', 3.25, '', ''],
  ])
  add('Работы', [
    ['№ п/п', 'Наименование', 'Ед. изм.', 'Объём', 'Цена за ед. с НДС', 'Итого'],
    [1, 'Устройство монолитной плиты', 'м3', 130.5, '', ''],
    [2, 'Армирование плиты', 'т', 3.25, '', ''],
  ])
  // «Тип», «Примечание» и «Коэф. расхода» — для показа в «КП»; под «ИТОГО» — примечания к ВОР («Особые условия», отдельным блоком).
  add('КП', [
    ['№ п/п', 'КОД', 'Тип', 'Наименование затрат', 'Примечание', 'Ед. изм.', 'Объем по виду работ', 'Общий расход по материалу', 'Коэф. расхода по материалу'],
    ['', '', '', 'Монолитные работы', '', '', '', '', ''],
    ['1', '', '', 'Плита паркинга', '', '', '', '', ''],
    ['1.1', 'Р', 'Основная', 'Устройство монолитной плиты', 'Бетонирование захватками', 'м3', 120.5, '', ''],
    ['', 'мат.', 'Основной', 'Бетон В25 W8', 'Поставка с доставкой\nна объект', 'м3', 120.5, 120.5, 1.02],
    ['1.2', 'Р', '', 'Армирование плиты', '', 'т', 3.25, '', ''],
    ['', 'мат.', '', 'Арматура А500С d12', 'Поставка мерными стержнями с бирками завода\nРазгрузка краном генподрядчика по согласованной заявке\nСкладирование на подкладках под навесом\nРезка и гибка на площадке не допускаются\nОстатки вывозит поставщик после приёмки', 'т', 3.25, 3.25, 1.05],
    ['2', '', '', 'Приямки', '', '', '', '', ''],
    ['2.1', 'Р', '', 'Устройство монолитной плиты', '', 'м3', 10, '', ''],
    ['', 'мат.', '', 'Бетон В25 W8', '', 'м3', 10, 10, ''],
    ['', '', '', 'ИТОГО', '', '', '', '', ''],
    [],
    ['', '', '', '!!!!!! В единичных расценках должно быть учтено:'],
    ['', '', '', '1. Доставка и разгрузка материалов до места работ.'],
    ['', '', '', '2. Вывоз строительного мусора.'],
  ])
  const b64 = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' })
  return `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${b64}`
}

window.__fakeFiles = { 'tenders/t-open/vor.xlsx': vorBook(), 'tenders/t-inv/vor.xlsx': vorBook(), 'tenders/t-open/vor2.xlsx': vorBook(), 'tenders/t-open/vor-new.xlsx': vorBook() }

const db = window.__fakeDb = {
  s3_documents: [
    { id: 'doc-vor', owner_type: 'tender', owner_id: 't-open', doc_category: 'vor_statement', file_name: 'ВОР паркинга.xlsx', s3_key: 'tenders/t-open/vor.xlsx', mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size_bytes: 9000, created_at: '2026-10-20T10:00:00Z' },
    { id: 'doc-inv', owner_type: 'tender', owner_id: 't-inv', doc_category: 'vor_statement', file_name: 'ВОР фасада.xlsx', s3_key: 'tenders/t-inv/vor.xlsx', mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size_bytes: 9000, created_at: '2026-10-20T10:00:00Z' },
  ],
  tender_counterparties: [],
  tender_estimate_items: [],
  tender_counterparty_proposals: [],
  contracts: [],
  contract_counterparties: [],
  tender_bid_requests: [],
  tender_bid_rates: [],
  tender_bid_forms: [],
  bid_form_fields: [
    { id: 'f-name', label: 'Наименование контрагента', hint: null, kind: 'text', options: null, code: null, sort_order: 10, is_active: true, created_at: '2026-10-23T00:00:00Z' },
    { id: 'f-vat', label: 'Ставка НДС', hint: 'выберите из списка', kind: 'select', options: ['22 %', '7 %', '5 %', '0 %'], code: 'vat', sort_order: 20, is_active: true, created_at: '2026-10-23T00:00:00Z' },
    { id: 'f-old', label: 'Скрытое поле', hint: null, kind: 'text', options: null, code: null, sort_order: 30, is_active: false, created_at: '2026-10-23T00:00:00Z' },
  ],
}

if (FORM_LINKS) {
  // Как после 20270115: название и НДС — из карточки, «Наличие СРО» — ответ на компанию, «Посещение объекта» — по тендеру.
  Object.assign(db.bid_form_fields[0], { scope: 'company', source: 'name' })
  Object.assign(db.bid_form_fields[1], { scope: 'company', source: 'vat' })
  db.bid_form_fields[2].scope = 'tender'
  db.bid_form_fields.push(
    { id: 'f-sro', label: 'Наличие СРО', hint: 'да (сумма) / нет', kind: 'text', options: null, code: null, scope: 'company', source: null, sort_order: 40, is_active: true, created_at: '2026-10-23T00:00:00Z' },
    { id: 'f-site', label: 'Ссылка на сайт компании', hint: null, kind: 'text', options: null, code: null, scope: 'company', source: 'website', sort_order: 50, is_active: true, created_at: '2026-10-23T00:00:00Z' },
    { id: 'f-visit', label: 'Информация о посещении объекта', hint: null, kind: 'text', options: null, code: null, scope: 'tender', source: null, sort_order: 60, is_active: true, created_at: '2026-10-23T00:00:00Z' },
  )
  db.bid_company_answers = []
} else {
  window.__fakeErrors = { ...(window.__fakeErrors || {}), bid_company_answers: { code: 'PGRST205', message: "Could not find the table 'public.bid_company_answers' in the schema cache" } }
}

if (BID_FILES) {
  db.s3_documents.push(
    { id: 'doc-vor2', owner_type: 'tender', owner_id: 't-open', doc_category: 'vor_statement', file_name: 'ВОР корпус 2.xlsx', s3_key: 'tenders/t-open/vor2.xlsx', mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size_bytes: 9000, created_at: '2026-10-21T10:00:00Z' },
    { id: 'doc-pack', owner_type: 'tender', owner_id: 't-open', doc_category: 'tender_package', file_name: 'Тендерный пакет.zip', s3_key: 'tenders/t-open/pack.zip', mime_type: 'application/zip', size_bytes: 120000, created_at: '2026-10-20T09:00:00Z' },
    { id: 'doc-rd1', owner_type: 'tender', owner_id: 't-open', doc_category: 'rd', file_name: 'РД КЖ лист 1.pdf', s3_key: 'tenders/t-open/rd1.pdf', mime_type: 'application/pdf', size_bytes: 300000, created_at: '2026-10-20T09:00:00Z' },
    { id: 'doc-rd2', owner_type: 'tender', owner_id: 't-open', doc_category: 'vor', file_name: 'РД КЖ лист 2.pdf', s3_key: 'tenders/t-open/rd2.pdf', mime_type: 'application/pdf', size_bytes: 300000, created_at: '2026-10-20T09:00:00Z' },
  )
  // Файл чужой организации к той же ведомости: правило базы его не отдаёт, кабинет отбирает по своей организации.
  db.tender_bid_files = [{ id: 'bf-foreign', tender_id: 't-open', counterparty_id: 'cp-beta', vor_file_id: 'doc-vor', vor_name: 'ВОР паркинга',
    s3_key: 'bids/t-open/cp-beta/x-beta.xlsx', file_name: 'Бета расценка.xlsx', size_bytes: 5000, uploaded_by_name: 'Бета',
    summary: { v: 1, materials: 777, works: 0, total: 777, items: { material: 2, work: 2 }, priced: { material: 2, work: 0 } },
    created_at: '2026-10-25T10:00:00Z', updated_at: '2026-10-25T10:00:00Z' }]
  // Просмотр от имени подрядчика и сводка администратора: у «ООО Альфа» уже лежит свой ВОР к ведомости паркинга.
  if (PREVIEW || PAGE === 'admin') {
    const key = 'bids/t-open/cp-alpha/0-alpha.xlsx'
    window.__fakeFiles[key] = vorBook()
    db.tender_bid_files.push({ id: 'bf-alpha', tender_id: 't-open', counterparty_id: CP.id, vor_file_id: 'doc-vor', vor_name: 'ВОР паркинга',
      s3_key: key, file_name: 'Альфа — ВОР паркинга.xlsx', size_bytes: 9000, uploaded_by_name: 'Альфин А. А.',
      summary: { v: 1, materials: 1294150, works: 326250, total: 1620400, items: { material: 2, work: 2 }, priced: { material: 2, work: 1 } },
      created_at: '2026-10-26T10:00:00Z', updated_at: '2026-10-26T10:00:00Z' })
  }
} else {
  window.__fakeErrors = { ...(window.__fakeErrors || {}), tender_bid_files: { code: 'PGRST205', message: "Could not find the table 'public.tender_bid_files' in the schema cache" } }
}

// Прежняя версия ведомости паркинга (как тендер № 847: «ЗИЛ лот 33 ВОР ЭН» и «… версия 2»): файл лежит в тендере, снабжение отметило его
// заменённым. У «ООО Альфа» к нему своя расценка — кабинет показывает её у новой версии с просьбой загрузить заново.
if (VOR_VERSIONS) {
  window.__fakeFiles['tenders/t-open/vor-old.xlsx'] = vorBook()
  db.s3_documents.push({ id: 'doc-vor-old', owner_type: 'tender', owner_id: 't-open', doc_category: 'vor_statement', file_name: 'ВОР паркинга старая.xlsx',
    s3_key: 'tenders/t-open/vor-old.xlsx', mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size_bytes: 9000, created_at: '2026-10-10T10:00:00Z' })
  if (BID_FILES) {
    window.__fakeFiles['bids/t-open/cp-alpha/old-alpha.xlsx'] = vorBook()
    db.tender_bid_files.push({ id: 'bf-alpha-old', tender_id: 't-open', counterparty_id: CP.id, vor_file_id: 'doc-vor-old', vor_name: 'ВОР паркинга старая',
      s3_key: 'bids/t-open/cp-alpha/old-alpha.xlsx', file_name: 'Альфа — по старой ведомости.xlsx', size_bytes: 9000, uploaded_by_name: 'Альфин А. А.',
      summary: { v: 1, materials: 1000000, works: 0, total: 1000000, items: { material: 2, work: 2 }, priced: { material: 2, work: 0 } },
      created_at: '2026-10-12T10:00:00Z', updated_at: '2026-10-12T10:00:00Z' })
  }
}

const TENDERS = [
  { id: 't-open', public_tender_number: 857, work_description: 'Бетонные полы паркинга', tender_status: 'Идет тендерная процедура', is_open: true,
    object_name: 'ЖК Primavera к14', object_address: 'Москва', responsible_name: 'Иванов Иван Иванович', responsible_phone: '+7 701 000-00-00',
    tender_start_date: '2026-10-20', tender_end_date: '2026-11-30', start_date: null, end_date: null, tender_package_link: 'https://disk.example.ru/pack' },
  { id: 't-mine', public_tender_number: 704, work_description: 'Слаботочные системы', tender_status: 'Подведение итогов', is_open: false,
    object_name: 'ЖК Примавера', object_address: 'Москва', responsible_name: 'Петров П. П.', responsible_phone: null,
    tender_start_date: null, tender_end_date: '2026-10-01', start_date: null, end_date: null, tender_package_link: null, invite: 'proposal_provided' },
  { id: 't-inv', public_tender_number: 905, tender_status: 'Идет тендерная процедура', is_open: true,
    work_description: 'Фасадные работы: монтаж навесной вентилируемой фасадной системы по корпусам 1–3, утепление минеральной ватой в два слоя, '
      + 'устройство подсистемы из оцинкованной стали, облицовка керамогранитом и фиброцементными панелями, монтаж откосов, отливов и '
      + 'примыканий к кровле, сдача скрытых работ по актам, исполнительная документация и гарантийное обслуживание фасада.',
    object_name: 'ЖК Примавера', object_address: 'Москва, Большая Дорогомиловская улица, дом 10, корпус 2, строение 5, подъезд 3, этаж 12', responsible_name: 'Петров П. П.', responsible_phone: null,
    tender_start_date: null, tender_end_date: '2026-12-01', start_date: null, end_date: null, tender_package_link: null, invite: 'request_sent' },
  // Организация отказалась: тендер идёт, но кабинет его не показывает.
  { id: 't-decl', public_tender_number: 910, work_description: 'Кровля', tender_status: 'Идет тендерная процедура', is_open: true,
    object_name: 'ЖК Примавера', object_address: 'Москва', responsible_name: 'Петров П. П.', responsible_phone: null,
    tender_start_date: null, tender_end_date: '2026-12-01', start_date: null, end_date: null, tender_package_link: null, invite: 'declined' },
  // Срок прошёл, статус тот же: тендер идёт, это не просрочка.
  { id: 't-late', public_tender_number: 911, work_description: 'Благоустройство', tender_status: 'Идет тендерная процедура', is_open: true,
    object_name: 'ЖК Примавера', object_address: null, responsible_name: 'Сидоров С. С.', responsible_phone: '+7 701 000-00-01',
    tender_start_date: '2020-01-01', tender_end_date: '2020-01-15', start_date: null, end_date: null, tender_package_link: 'https://disk.example.ru/late' },
  // Завершённые (вкладка «Завершённые»): итог каждого — в RESULTS ниже; № 704 (t-mine) — «Подведение итогов», с &done704=… — уже «Завершен».
  { id: 't-fin-win', public_tender_number: 640, work_description: 'Монолит секции 3', tender_status: 'Завершен', is_open: false,
    object_name: 'ЖК Старый квартал', object_address: 'Москва, ул. Старая, 3', responsible_name: 'Петров П. П.', responsible_phone: null,
    tender_start_date: '2026-08-01', tender_end_date: '2026-09-01', start_date: null, end_date: null, tender_package_link: null, invite: 'accepted_for_work' },
  { id: 't-fin-second', public_tender_number: 641, work_description: 'Кровля секции 1', tender_status: 'Завершен', is_open: false,
    object_name: 'ЖК Старый квартал', object_address: 'Москва, ул. Старая, 3', responsible_name: 'Сидоров С. С.', responsible_phone: '+7 701 000-00-01',
    tender_start_date: '2026-08-01', tender_end_date: '2026-09-10', start_date: null, end_date: null, tender_package_link: null, invite: 'proposal_provided' },
  { id: 't-fin-closed', public_tender_number: 642, work_description: 'Инженерные сети', tender_status: 'Завершен', is_open: false,
    object_name: 'ЖК Старый квартал', object_address: null, responsible_name: 'Петров П. П.', responsible_phone: null,
    tender_start_date: '2026-08-01', tender_end_date: '2026-09-15', start_date: null, end_date: null, tender_package_link: null, invite: 'declined' },
  { id: 't-restart', public_tender_number: 643, work_description: 'Фасад секции 2', tender_status: 'Перезапуск', is_open: false,
    object_name: 'ЖК Старый квартал', object_address: null, responsible_name: 'Петров П. П.', responsible_phone: null,
    tender_start_date: '2026-08-01', tender_end_date: '2026-09-20', start_date: null, end_date: null, tender_package_link: null, invite: 'request_sent' },
  // Не показываются подрядчику нигде: «Приостановка тендера» и «Подготовка ВОР» (организация — участник).
  { id: 't-susp', public_tender_number: 644, work_description: 'Приостановлен', tender_status: 'Приостановка тендера', is_open: false,
    object_name: 'ЖК Старый квартал', object_address: null, responsible_name: 'Петров П. П.', responsible_phone: null,
    tender_start_date: null, tender_end_date: '2026-12-20', start_date: null, end_date: null, tender_package_link: null, invite: 'request_sent' },
  { id: 't-prep', public_tender_number: 645, work_description: 'Готовится ВОР', tender_status: 'Подготовка ВОР', is_open: false,
    object_name: 'ЖК Старый квартал', object_address: null, responsible_name: 'Петров П. П.', responsible_phone: null,
    tender_start_date: null, tender_end_date: '2026-12-25', start_date: null, end_date: null, tender_package_link: null, invite: 'request_sent' },
  // Заявка с сайта отклонена: тендер завершён, организация — не участник («Тендер завершён», без итога).
  { id: 't-fin-req', public_tender_number: 646, work_description: 'Отделка мест общего пользования', tender_status: 'Завершен', is_open: false,
    object_name: 'ЖК Старый квартал', object_address: null, responsible_name: 'Сидоров С. С.', responsible_phone: null,
    tender_start_date: '2026-08-01', tender_end_date: '2026-09-25', start_date: null, end_date: null, tender_package_link: null },
]
// После итогов № 704: тот же тендер, статус «Завершен» (итог — по &done704=).
if (DONE_704) TENDERS.find((t) => t.id === 't-mine').tender_status = 'Завершен'
// Итог каждого завершённого тендера, как его вернула бы bid_tender_result организации «ООО Альфа» (обычной учётке); Подведение итогов и
// Перезапуск функция отдаёт сама по статусу.
const RESULTS = {
  't-fin-win': { kind: 'win', cheaper_pct: null, scope_note: 'монолитные работы' },
  't-fin-second': { kind: 'second', cheaper_pct: 7, scope_note: null },
  't-fin-closed': { kind: 'closed', cheaper_pct: null, scope_note: null },
  't-fin-req': { kind: 'closed', cheaper_pct: null, scope_note: null },
  't-mine': DONE_704 === 'win' ? { kind: 'win', cheaper_pct: null, scope_note: null }
    : DONE_704 === 'second' ? { kind: 'second', cheaper_pct: 12, scope_note: null } : { kind: 'closed', cheaper_pct: null, scope_note: null },
}

// Срок приёма «через N дней» — для проверки предупреждения «осталось N дн.» в реестре (локальная дата, как у страницы).
if (SOON_DAYS != null) {
  const isoIn = (add) => {
    const d = new Date()
    d.setDate(d.getDate() + add)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  TENDERS.find((t) => t.id === 't-open').tender_end_date = isoIn(Number(SOON_DAYS))
  TENDERS.find((t) => t.id === 't-inv').tender_end_date = isoIn(Number(SOON_DAYS) + 5)
}

// Те же сведения таблицами: их читает просмотр от имени подрядчика (встраивания стенд не разбирает — поля уже в строке).
db.tenders = [
  ...TENDERS.map((t) => ({
    id: t.id, public_tender_number: t.public_tender_number, work_description: t.work_description, status: t.tender_status, tender_type: 'main',
    deleted_at: null, tender_start_date: t.tender_start_date, tender_end_date: t.tender_end_date, start_date: t.start_date, end_date: t.end_date,
    tender_package_link: t.tender_package_link, custom_object_name: null,
    objects: { name: t.object_name, address: t.object_address, status: 'main_construction' },
    responsible: { full_name: t.responsible_name, phone: t.responsible_phone },
  })),
  // «Прочее»: тендер без объекта — кабинет его не показывает, как bid_tender_open.
  { id: 't-other', public_tender_number: 950, work_description: 'Прочее', status: 'Идет тендерная процедура', tender_type: 'main', deleted_at: null, objects: null, responsible: null },
  // Удалённый и тендер на материалы — тоже нет.
  { id: 't-gone', public_tender_number: 951, work_description: 'Удалённый', status: 'Идет тендерная процедура', tender_type: 'main', deleted_at: '2026-10-01T00:00:00Z', objects: { name: 'ЖК', address: null, status: 'main_construction' }, responsible: null },
  { id: 't-mat', public_tender_number: 952, work_description: 'На материалы', status: 'Идет тендерная процедура', tender_type: 'materials', deleted_at: null, objects: { name: 'ЖК', address: null, status: 'main_construction' }, responsible: null },
]
// Файлы завершённого тендера № 641 (в «Тендерном пакете»; чтение — по правилу s3_documents для участника).
window.__fakeFiles['tenders/t-fin-second/vor.xlsx'] = vorBook()
db.s3_documents.push(
  { id: 'doc-fin-vor', owner_type: 'tender', owner_id: 't-fin-second', doc_category: 'vor_statement', file_name: 'ВОР кровли.xlsx', s3_key: 'tenders/t-fin-second/vor.xlsx',
    mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size_bytes: 9000, created_at: '2026-08-02T10:00:00Z' },
  { id: 'doc-fin-pack', owner_type: 'tender', owner_id: 't-fin-second', doc_category: 'tender_package', file_name: 'Условия тендера.pdf', s3_key: 'tenders/t-fin-second/conditions.pdf',
    mime_type: 'application/pdf', size_bytes: 120000, created_at: '2026-08-02T09:00:00Z' },
)
db.tender_bid_requests.push({ id: 'req-fin', tender_id: 't-fin-req', counterparty_id: CP.id, status: 'rejected', requested_at: '2026-08-05T10:00:00Z' })
// Учётки организации (&accounts=1): их читает просмотр от имени подрядчика; у каждой — user_id (идентификатор для bid_tender_result).
db.user_roles = ACCOUNTS ? [
  { id: 'ur-alpha-1', user_id: 'acc-alpha-dept', counterparty_id: CP.id, role: 'contractor', is_approved: true, is_blocked: false, full_name: 'Альфин А. А.',
    work_phone: '+79161234567', email: 'alfin@alpha.ru', self_registered: false, created_at: '2026-01-10T00:00:00Z' },
  { id: 'ur-alpha-2', user_id: 'acc-alpha-site', counterparty_id: CP.id, role: 'contractor', is_approved: true, is_blocked: false, full_name: 'Сайтова С. С.',
    work_phone: '+79160000000', email: 'site@alpha.ru', self_registered: true, created_at: '2026-02-10T00:00:00Z' },
] : []
db.tender_counterparties = TENDERS.filter((t) => t.invite).map((t) => ({ id: `tc-${t.id}`, tender_id: t.id, counterparty_id: CP.id, status: t.invite }))
  .concat({ id: 'tc-foreign', tender_id: 't-open', counterparty_id: 'cp-beta', status: 'proposal_provided' })
// Тендер на материалы, где организация участник, завершён (№ 647): таблицами (просмотр) он читается, но в «Завершённые» не попадает — только
// основные тендеры. В bid_contractor_tenders стенда (у подрядчика) его нет: тип оттуда не приходит, это отдельная доработка функции.
db.tenders.push({ id: 't-fin-mat', public_tender_number: 647, work_description: 'Материалы для секции 3', status: 'Завершен', tender_type: 'materials', deleted_at: null,
  tender_start_date: '2026-08-01', tender_end_date: '2026-09-05', start_date: null, end_date: null, tender_package_link: null, custom_object_name: null,
  objects: { name: 'ЖК Старый квартал', address: null, status: 'main_construction' }, responsible: null })
db.tender_counterparties.push({ id: 'tc-fin-mat', tender_id: 't-fin-mat', counterparty_id: CP.id, status: 'proposal_provided' })
db.counterparties = [{ id: CP.id, name: CP.name, inn: '7707083893', kpp: '770701001', legal_address: 'Москва, ул. Строителей, 1', actual_address: null,
  website: null, work_type: 'Монолитные работы', status: 'active', notes: 'служебное примечание', counterparty_number: 1234, vat_rate: 22, vat_exempt: false }]
const CONTACT_PERSONS = [
  { id: 'cc-1', counterparty_id: CP.id, full_name: 'Директоров Д. Д.', position: 'Директор', phone: '+7 916 000-00-10', email: 'dir@alpha.ru', created_at: '2026-01-01T00:00:00Z' },
  { id: 'cc-2', counterparty_id: CP.id, full_name: 'Сметчикова С. С.', position: null, phone: null, email: 'smeta@alpha.ru', created_at: '2026-01-02T00:00:00Z' },
]
db.counterparty_contacts = CONTACT_PERSONS
if (params.get('legacyItems') === '1') {
  db.tender_estimate_items = [
    { id: 'ei-1', tender_id: 't-inv', row_number: 1, cost_name: 'Монтаж фасада', unit: 'м2', work_volume: 100, is_section: false, estimate_name: 'Основная смета' },
    { id: 'ei-2', tender_id: 't-inv', row_number: 2, cost_name: 'Утепление', unit: 'м2', work_volume: 100, is_section: false, estimate_name: 'Основная смета' },
  ]
}

const keyOf = (r) => `${r.kind}|${r.item_key}|${r.unit_key || ''}`
const ok = (data) => ({ data, error: null })

window.__bidCalls = []
window.__fakeRpc = {
  // Как функция базы: позиции — только при доступе к тендеру; файл, который служба ещё не разобрала, — pending.
  bid_positions: ({ p_tender }) => {
    window.__bidCalls.push({ fn: 'bid_positions', p_tender })
    // Администратор (просмотр «как подрядчик»): база раньше 20270304 отказывает, с ней — ведомости тендера без проверки организации.
    if (PREVIEW && !PREVIEW_POSITIONS) return { data: null, error: { code: '42501', message: 'Позиции ВОР — только для подрядчика' } }
    const t = TENDERS.find((x) => x.id === p_tender)
    const access = t?.invite ? 'invited' : db.tender_bid_requests.find((r) => r.tender_id === p_tender)?.status
    if (!access && !PREVIEW) return { data: null, error: { code: '42501', message: 'Сначала подайте заявку на участие в этом тендере' } }
    if (p_tender === 't-inv') return ok([{ file_id: 'doc-wait', title: 'ВОР фасада', status: 'pending', error: null, positions: [], structure: [], conditions: [] }])
    if (p_tender !== 't-open') return ok([])
    const bytes = Uint8Array.from(atob(window.__fakeFiles['tenders/t-open/vor.xlsx'].split(',')[1]), (c) => c.charCodeAt(0))
    const parsed = readBidFileBytes(bytes)
    return ok([{ file_id: 'doc-vor', title: 'ВОР паркинга', status: 'ok', error: null,
      positions: [...parsed.materials, ...parsed.works], structure: parsed.structure, conditions: packConditions(parsed.conditions, parsed.notes) }])
  },
  contractor_org_card: () => ok([{ name: 'ООО Альфа', inn: '7707083893', kpp: '770701001', legal_address: 'Москва, ул. Строителей, 1', actual_address: null,
    website: null, work_type: 'Монолитные работы', contact_name: 'Альфин А. А.', contact_phone: '+79161234567', contact_email: 'alfin@alpha.ru',
    counterparty_number: 1234, vat_rate: 22, vat_exempt: false, contacts: CONTACT_PERSONS.map(({ id, full_name, position, phone, email }) => ({ id, full_name, position, phone, email })) }]),
  contractor_contracts: () => ok([{
    id: 'c-1', display_id: 15, contract_number: 'ДП-15', contract_date: '2026-09-01', work_name: 'Монолит паркинга',
    status: 'signed', contract_amount: 1000000, currency: 'RUB', object_name: 'ЖК Primavera к14',
  }]),
  contractor_set_participation: ({ p_tender, p_status }) => {
    window.__bidCalls.push({ fn: 'contractor_set_participation', p_tender, p_status })
    TENDERS.find((t) => t.id === p_tender).invite = p_status
    return ok(null)
  },
  // Как функция базы: учётке с регистрации — только идущие тендеры.
  bid_contractor_tenders: () => ok(TENDERS.filter((t) => !NO_TENDERS && (!SELF_REGISTERED || t.is_open)).map((t) => {
    const req = db.tender_bid_requests.find((r) => r.tender_id === t.id && r.counterparty_id === CP.id)
    const rates = db.tender_bid_rates.filter((r) => r.tender_id === t.id && r.price != null)
    return {
      ...t, invite_status: t.invite || null, request_status: req?.status || null,
      access: t.invite ? 'invited' : (req?.status || null),
      priced_count: rates.length, priced_total: rates.reduce((s, r) => s + Number(r.total || 0), 0), priced_at: null,
    }
  })),
  bid_request: ({ p_tender }) => {
    window.__bidCalls.push({ fn: 'bid_request', p_tender })
    if (!db.tender_bid_requests.some((r) => r.tender_id === p_tender)) {
      db.tender_bid_requests.push({ id: `req-${p_tender}`, tender_id: p_tender, counterparty_id: CP.id, status: 'pending', requested_at: new Date().toISOString() })
    }
    return ok('pending')
  },
  bid_rates_save: ({ p_tender, p_rows }) => {
    window.__bidCalls.push({ fn: 'bid_rates_save', p_tender, rows: p_rows })
    for (const r of p_rows) {
      const row = { tender_id: p_tender, counterparty_id: CP.id, kind: r.kind, item_key: r.key, unit_key: r.unit_key || '' }
      const i = db.tender_bid_rates.findIndex((x) => x.tender_id === p_tender && keyOf(x) === keyOf(row))
      if (r.price == null && !r.note) { if (i >= 0) db.tender_bid_rates.splice(i, 1); continue }
      const full = {
        ...row, id: i >= 0 ? db.tender_bid_rates[i].id : crypto.randomUUID(), name: r.name, unit: r.unit, volume: r.volume, price: r.price,
        total: r.price == null ? null : Math.round(r.price * (r.volume || 0) * 100) / 100, note: r.note, source: r.source, updated_at: new Date().toISOString(),
      }
      if (i >= 0) db.tender_bid_rates[i] = full; else db.tender_bid_rates.push(full)
    }
    return ok(p_rows.length)
  },
  bid_form_save: ({ p_tender, p_answers }) => {
    window.__bidCalls.push({ fn: 'bid_form_save', p_tender, answers: p_answers })
    let form = db.tender_bid_forms.find((f) => f.tender_id === p_tender)
    if (!form) { form = { id: crypto.randomUUID(), tender_id: p_tender, counterparty_id: CP.id, answers: {} }; db.tender_bid_forms.push(form) }
    for (const [k, v] of Object.entries(p_answers)) {
      const f = db.bid_form_fields.find((x) => x.id === k)
      if (!f) continue
      if (!String(v).trim()) delete form.answers[k]
      else form.answers[k] = { label: f.label, value: String(v).trim() }
    }
    form.updated_at = new Date().toISOString()
    return ok(form.answers)
  },
  bid_admin_overview: () => ok([
    { tender_id: 't-open', public_tender_number: 857, work_description: 'Бетонные полы паркинга', tender_status: 'Идет тендерная процедура', is_open: true,
      object_name: 'ЖК Primavera к14', tender_end_date: '2026-11-30', counterparty_id: CP.id, counterparty_name: CP.name, counterparty_inn: '7700000001',
      invite_status: null, request_id: 'req-t-open', request_status: 'pending', requested_at: '2026-10-23T08:00:00Z',
      materials_priced: 1, works_priced: 1, materials_total: 1017900, works_total: 326250, total: 1344150, notes_count: 0, form_answers: 1,
      vat: '22 %', updated_at: '2026-10-23T09:00:00Z' },
    // Завершённый тендер — его цены уже в реестре КП, во вкладке актуальных не показывается.
    { tender_id: 't-done', public_tender_number: 600, work_description: 'Кровля', tender_status: 'Завершен', is_open: false,
      object_name: 'ЖК Старый', tender_end_date: '2026-09-01', counterparty_id: 'cp-beta', counterparty_name: 'ООО Бета (завершён)', counterparty_inn: null,
      invite_status: 'proposal_provided', request_id: null, request_status: null, requested_at: null,
      materials_priced: 3, works_priced: 0, materials_total: 1000, works_total: 0, total: 1000, notes_count: 0, form_answers: 0,
      vat: null, updated_at: '2026-09-01T09:00:00Z' },
  ]),
}

// Как bid_tender_result (20270404): итог завершённого тендера организации — одна строка { kind, cheaper_pct, scope_note } или пусто.
// Подрядчику — организация из сессии, p_account обязан быть пуст (иначе 42501); администратору (просмотр «как подрядчик») — только с p_account:
// организация и признак «с регистрации» берутся у этой учётки (одобренной и не заблокированной); учётке с регистрации — пусто.
// «Подведение итогов» и «Перезапуск» функция отдаёт сама по статусу, «Завершен» — итог из RESULTS. &resultFn=none — функции в базе нет.
const refusedResult = (text) => ({ data: null, error: { code: '42501', message: text } })
window.__fakeRpc.bid_tender_result = ({ p_tender, p_account = null }) => {
  window.__bidCalls.push({ fn: 'bid_tender_result', p_tender, p_account: p_account ?? null })
  if (RESULT_FN_MISSING) return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.bid_tender_result(p_account, p_tender) in the schema cache' } }
  let selfReg = SELF_REGISTERED
  if (PREVIEW) {
    if (!p_account) return refusedResult('Итог тендера — только для подрядчика')
    const account = db.user_roles.find((r) => r.user_id === p_account && r.is_approved === true && r.is_blocked === false)
    if (!account || account.counterparty_id !== CP.id) return ok([])
    selfReg = account.self_registered === true
  } else if (p_account) {
    return refusedResult('Итог тендера от имени учётки — только для администратора')
  }
  if (selfReg) return ok([])
  const t = TENDERS.find((x) => x.id === p_tender)
  if (!t || !['Подведение итогов', 'Перезапуск', 'Завершен'].includes(t.tender_status)) return ok([])
  if (!t.invite && !db.tender_bid_requests.some((r) => r.tender_id === p_tender && r.counterparty_id === CP.id)) return ok([])
  if (t.tender_status === 'Подведение итогов') return ok([{ kind: 'summing', cheaper_pct: null, scope_note: null }])
  if (t.tender_status === 'Перезапуск') return ok([{ kind: 'restart', cheaper_pct: null, scope_note: null }])
  return ok([RESULTS[p_tender] || { kind: 'closed', cheaper_pct: null, scope_note: null }])
}

// Как bid_rate_history (20270302): последняя своя цена по каждой присланной позиции в других тендерах, без цен снабжения.
if (params.get('historyFn') === '0') {
  window.__fakeRpc.bid_rate_history = () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.bid_rate_history in the schema cache' } })
} else {
  window.__fakeRpc.bid_rate_history = ({ p_tender, p_keys }) => {
    window.__bidCalls.push({ fn: 'bid_rate_history', p_tender, keys: p_keys.length })
    const want = new Set(p_keys)
    const best = new Map()
    for (const r of db.tender_bid_rates) {
      if (r.tender_id === p_tender || r.counterparty_id !== CP.id || r.price == null || r.source === 'supply' || !want.has(keyOf(r))) continue
      const cur = best.get(keyOf(r))
      if (!cur || r.updated_at > cur.updated_at) best.set(keyOf(r), r)
    }
    return ok([...best.values()].map((r) => ({ kind: r.kind, item_key: r.item_key, unit_key: r.unit_key, price: r.price, tender_id: r.tender_id, updated_at: r.updated_at })))
  }
}

// Как bid_vor_superseded (20270114): прежние версии ведомостей тендера и файл, который их заменил.
if (VOR_VERSIONS) {
  window.__fakeRpc.bid_vor_superseded = ({ p_tender }) => {
    window.__bidCalls.push({ fn: 'bid_vor_superseded', p_tender })
    return ok(p_tender === 't-open' ? [{ file_id: 'doc-vor-old', current_file_id: 'doc-vor' }] : [])
  }
}
// Как bid_company_save (20270115): ответы о компании и они же — в анкетах идущих тендеров, где организация может менять анкету.
if (FORM_LINKS) {
  window.__fakeRpc.bid_company_save = ({ p_answers }) => {
    window.__bidCalls.push({ fn: 'bid_company_save', answers: p_answers })
    let row = db.bid_company_answers.find((r) => r.counterparty_id === CP.id)
    if (!row) { row = { counterparty_id: CP.id, answers: {} }; db.bid_company_answers.push(row) }
    const set = {}
    const del = []
    for (const [k, v] of Object.entries(p_answers)) {
      const f = db.bid_form_fields.find((x) => x.id === k && (x.scope === 'company' || x.source))
      if (!f) continue
      if (!String(v).trim()) { delete row.answers[k]; del.push(k) } else { row.answers[k] = { label: f.label, value: String(v).trim() }; set[k] = row.answers[k] }
    }
    row.updated_at = new Date().toISOString()
    const canEdit = (tenderId) => {
      const t = TENDERS.find((x) => x.id === tenderId)
      const access = t?.invite && t.invite !== 'declined' ? 'invited' : db.tender_bid_requests.find((r) => r.tender_id === tenderId)?.status
      return !!t?.is_open && ['invited', 'pending', 'accepted'].includes(access)
    }
    for (const form of db.tender_bid_forms.filter((x) => x.counterparty_id === CP.id && canEdit(x.tender_id))) {
      for (const k of del) delete form.answers[k]
      Object.assign(form.answers, set)
    }
    window.__fakeTouch?.('bid_company_answers')
    return ok(row.answers)
  }
}

// Просмотр от имени подрядчика: запросы идут под администратором, у него нет организации — функции кабинета отказывают, как в базе.
if (PREVIEW) {
  const refused = (text) => () => ({ data: null, error: { code: '42501', message: text } })
  const record = (fn, text) => (args) => { window.__bidCalls.push({ fn, ...args }); return refused(text)() }
  Object.assign(window.__fakeRpc, {
    bid_contractor_tenders: refused('Список тендеров кабинета — только для подрядчика'),
    contractor_org_card: () => ok([]),
    bid_request: record('bid_request', 'Заявку подаёт подрядчик'),
    bid_rates_save: record('bid_rates_save', 'Цены вводит подрядчик'),
    bid_form_save: record('bid_form_save', 'Анкету заполняет подрядчик'),
    bid_company_save: record('bid_company_save', 'Сведения о компании заполняет подрядчик'),
    contractor_set_participation: record('contractor_set_participation', 'Отметку участия ставит подрядчик'),
  })
  // Администратору правило показывает цены и анкеты всех организаций тендера: чужая цена не должна попасть в просмотр.
  const concrete = readBidFileBytes(Uint8Array.from(atob(window.__fakeFiles['tenders/t-open/vor.xlsx'].split(',')[1]), (c) => c.charCodeAt(0))).materials[0]
  db.tender_bid_rates.push({ id: 'r-foreign', tender_id: 't-open', counterparty_id: 'cp-beta', kind: 'material', item_key: concrete.itemKey, unit_key: concrete.unitKey,
    name: concrete.name, unit: concrete.unit, volume: concrete.volume, price: 999, total: 130000, note: null, source: 'manual', updated_at: '2026-10-23T09:00:00Z' })
  db.tender_bid_forms.push({ id: 'form-foreign', tender_id: 't-open', counterparty_id: 'cp-beta', answers: { 'f-vat': { label: 'Ставка НДС', value: '22 %' } }, updated_at: '2026-10-23T09:00:00Z' })
}

if (PAGE === 'admin') {
  db.tender_bid_rates.push(
    { id: 'r1', tender_id: 't-open', counterparty_id: CP.id, kind: 'material', item_key: 'x', unit_key: 'м3', name: 'Бетон В25 W8', unit: 'м3', volume: 130.5, price: 7800, total: 1017900, note: null, source: 'import', updated_at: '2026-10-23T09:00:00Z',
      tenders: { public_tender_number: 857, work_description: 'Бетонные полы паркинга', status: 'Идет тендерная процедура' }, counterparties: { name: CP.name } },
    { id: 'r2', tender_id: 't-open', counterparty_id: CP.id, kind: 'work', item_key: 'y', unit_key: 'м3', name: 'Устройство монолитной плиты', unit: 'м3', volume: 130.5, price: 2500, total: 326250, note: 'с опалубкой', source: 'manual', updated_at: '2026-10-23T09:00:00Z',
      tenders: { public_tender_number: 857, work_description: 'Бетонные полы паркинга', status: 'Идет тендерная процедура' }, counterparties: { name: CP.name } },
  )
  db.tender_bid_forms.push({ id: 'form-1', tender_id: 't-open', counterparty_id: CP.id, answers: { 'f-name': { label: 'Наименование контрагента', value: 'ООО Альфа' } } })
}

// ── Маршрут своего ВОР с расценками (/api/fn/bid-file, /api/admin/bid-file) — как служба с функциями базы bid_file_* ──────────
if (BID_FILES) {
  const realFetch = window.fetch.bind(window)
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const FAKE_S3 = 'https://fake-s3.invalid/'
  const accessOf = (tenderId) => {
    const t = TENDERS.find((x) => x.id === tenderId)
    if (!t?.is_open) return null
    return t.invite && t.invite !== 'declined' ? 'invited' : db.tender_bid_requests.find((r) => r.tender_id === tenderId)?.status || null
  }
  window.__bidFileCalls = []
  window.fetch = async (url, init = {}) => {
    const href = String(url?.url || url)
    const admin = href.endsWith('/api/admin/bid-file')
    if (!href.endsWith('/api/fn/bid-file') && !admin) return realFetch(url, init)
    const body = JSON.parse(init.body || '{}')
    window.__bidFileCalls.push({ admin, ...body })
    await new Promise((r) => setTimeout(r, 80))
    const action = admin ? 'download' : body.action
    if (PREVIEW && !admin) return json(403, { error: 'Файл с расценкой — только для подрядчика' })
    if (action === 'download') {
      const row = db.tender_bid_files.find((f) => f.id === body.file_id && (admin || f.counterparty_id === CP.id))
      if (!row) return json(404, { error: 'Файл не найден' })
      return json(200, { presigned_url: FAKE_S3 + row.s3_key, expires_in: 3600, file_name: row.file_name })
    }
    if (action === 'delete') {
      const i = db.tender_bid_files.findIndex((f) => f.id === body.file_id && f.counterparty_id === CP.id)
      if (i < 0) return json(200, { ok: true, already: true })
      const [row] = db.tender_bid_files.splice(i, 1)
      delete window.__fakeFiles[row.s3_key]
      window.__fakeTouch?.('tender_bid_files')
      return json(200, { ok: true })
    }
    const access = accessOf(body.tender_id)
    if (!access || access === 'rejected') return json(403, { error: 'Приём предложений по этому тендеру закрыт или заявка не подана' })
    const vorDoc = db.s3_documents.find((d) => d.id === body.vor_file_id && d.owner_id === body.tender_id && /\.xlsx?$/i.test(d.file_name))
    if (!vorDoc) return json(404, { error: 'Такой ведомости в тендере нет' })
    if (VOR_VERSIONS && body.vor_file_id === 'doc-vor-old') {
      return json(404, { error: 'Отдел заменил эту ведомость новой версией — обновите страницу и загрузите расценку к новой' })
    }
    const key = `bids/${body.tender_id}/${CP.id}/${body.operation_id}-${body.file_name}`
    if (action === 'upload') return json(200, { presigned_url: FAKE_S3 + key, expires_in: 900 })
    if (!window.__fakeFiles[key]) return json(409, { error: 'Файла ещё нет в хранилище — загрузка не завершилась', code: 'OSP_NOT_UPLOADED' })
    const now = new Date().toISOString()
    const vorName = vorDoc.file_name.replace(/\.(xlsx|xlsm|xls)$/i, '')
    const i = db.tender_bid_files.findIndex((f) => f.tender_id === body.tender_id && f.counterparty_id === CP.id && f.vor_file_id === body.vor_file_id)
    const row = { id: i >= 0 ? db.tender_bid_files[i].id : crypto.randomUUID(), tender_id: body.tender_id, counterparty_id: CP.id, vor_file_id: body.vor_file_id,
      vor_name: vorName, s3_key: key, file_name: body.file_name, size_bytes: body.size_bytes, summary: body.summary || {},
      uploaded_by_name: 'Альфин А. А.', created_at: i >= 0 ? db.tender_bid_files[i].created_at : now, updated_at: now }
    if (i >= 0) { delete window.__fakeFiles[db.tender_bid_files[i].s3_key]; db.tender_bid_files[i] = row } else db.tender_bid_files.push(row)
    window.__fakeTouch?.('tender_bid_files')
    return json(200, { ok: true, vor_name: vorName })
  }
}

// ── Миграция 20270301: цены снабжения с разрешения отдела, что изменилось в ВОР ─────────────────────────────────────────────
const parsedVor = () => readBidFileBytes(Uint8Array.from(atob(window.__fakeFiles['tenders/t-open/vor.xlsx'].split(',')[1]), (c) => c.charCodeAt(0)))
// Подтверждённое КП — с ценой у каждой позиции расценки (&unpriced=1 — отметка есть, а цен нет: позиций без цены прибавилось).
if (params.get('kpDone') === '1' && PAGE !== 'admin' && params.get('unpriced') !== '1') {
  const vor = parsedVor()
  for (const [kind, list] of [['material', vor.materials], ['work', vor.works]]) {
    for (const [i, p] of list.entries()) {
      db.tender_bid_rates.push({ id: `r-kp-${kind}-${i}`, tender_id: 't-open', counterparty_id: CP.id, kind, item_key: p.itemKey, unit_key: p.unitKey,
        name: p.name, unit: p.unit, volume: p.volume, price: 1000, total: 1000 * p.volume, note: null, source: 'manual', updated_at: '2026-10-28T12:30:00Z' })
    }
  }
}
if (SUPPLY) {
  db.tender_bid_supply_access = SUPPLY === 'none' ? [] : [{ tender_id: 't-open', counterparty_id: CP.id, status: SUPPLY,
    requested_at: '2026-11-20T09:00:00Z', decided_at: SUPPLY === 'requested' ? null : '2026-11-21T09:00:00Z' }]
  const concrete = parsedVor().materials.find((p) => /Бетон/.test(p.name))
  const SUPPLY_PRICES = [{ item_key: concrete.itemKey, unit_key: concrete.unitKey, price: 7500 }]
  const granted = () => db.tender_bid_supply_access.some((a) => a.tender_id === 't-open' && a.counterparty_id === CP.id && a.status === 'granted')
  // Счёт снабжения бетона (20270302): файл supply_doc тендера; подрядчику — только к цене, взятой у снабжения и не изменённой.
  const INVOICE = { id: 'doc-supply-inv', owner_type: 'tender', owner_id: 't-open', doc_category: 'supply_doc', file_name: 'Счёт ПСК № 072813.pdf',
    s3_key: 'tenders/t-open/supply/schet-072813.pdf', mime_type: 'application/pdf', size_bytes: 1200, created_at: '2026-11-18T09:00:00Z' }
  db.s3_documents.push(INVOICE)
  window.__fakeFiles[INVOICE.s3_key] = `data:application/pdf;base64,${btoa('%PDF-1.4 invoice 072813')}`
  const takenDocs = () => (granted() ? SUPPLY_PRICES.filter((sp) => db.tender_bid_rates.some((r) => r.tender_id === 't-open' && r.counterparty_id === CP.id
    && r.kind === 'material' && r.item_key === sp.item_key && r.unit_key === sp.unit_key && r.source === 'supply' && r.price === sp.price))
    .map((sp) => ({ item_key: sp.item_key, unit_key: sp.unit_key, document_id: INVOICE.id, file_name: INVOICE.file_name, uploaded_at: INVOICE.created_at })) : [])
  // ?supplyTaken=1 — цена бетона уже взята у снабжения (просмотр от имени подрядчика видит счёт сразу).
  if (params.get('supplyTaken') === '1') {
    db.tender_bid_rates.push({ id: 'r-supply', tender_id: 't-open', counterparty_id: CP.id, kind: 'material', item_key: concrete.itemKey, unit_key: concrete.unitKey,
      name: concrete.name, unit: concrete.unit, volume: concrete.volume, price: 7500, total: Math.round(7500 * concrete.volume * 100) / 100, note: null,
      source: 'supply', updated_at: '2026-11-22T10:00:00Z' })
  }
  window.__supplyDocCalls = []
  {
    const prevFetch = window.fetch.bind(window)
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    window.fetch = async (url, init = {}) => {
      const href = String(url?.url || url)
      if (!href.endsWith('/api/fn/bid-supply-doc')) return prevFetch(url, init)
      const body = JSON.parse(init.body || '{}')
      window.__supplyDocCalls.push(body)
      await new Promise((r) => setTimeout(r, 80))
      if (PREVIEW) return json(403, { error: 'Счёт снабжения — только для подрядчика' })
      const doc = body.tender_id === 't-open' && takenDocs().find((d) => d.document_id === body.document_id)
      if (!doc) return json(404, { error: 'Счёт недоступен: отдел не разрешил цены снабжения, приём закрыт или цена позиции уже не снабжения' })
      // view (окно просмотра, PDF): ссылка «показать» — data: из хранилища стенда (подмена fetch не ловит переход рамки окна) и inline.
      if (body.view === true) return json(200, { presigned_url: window.__fakeFiles[INVOICE.s3_key], expires_in: 300, file_name: INVOICE.file_name, inline: true })
      return json(200, { presigned_url: `https://fake-s3.invalid/${INVOICE.s3_key}`, expires_in: 300, file_name: INVOICE.file_name })
    }
  }
  Object.assign(window.__fakeRpc, {
    bid_supply_request: ({ p_tender }) => {
      window.__bidCalls.push({ fn: 'bid_supply_request', p_tender })
      const row = db.tender_bid_supply_access.find((a) => a.tender_id === p_tender && a.counterparty_id === CP.id)
      if (row) Object.assign(row, { status: 'requested', requested_at: new Date().toISOString() })
      else db.tender_bid_supply_access.push({ tender_id: p_tender, counterparty_id: CP.id, status: 'requested', requested_at: new Date().toISOString(), decided_at: null })
      return ok('requested')
    },
    bid_supply_prices: ({ p_tender }) => {
      window.__bidCalls.push({ fn: 'bid_supply_prices', p_tender })
      return ok(p_tender === 't-open' && granted() ? SUPPLY_PRICES : [])
    },
    bid_supply_docs: ({ p_tender, p_counterparty }) => {
      window.__bidCalls.push({ fn: 'bid_supply_docs', p_tender, p_counterparty })
      if (p_tender !== 't-open') return ok([])
      // Администратору в просмотре (20270305) — счета всех открытых позиций: «взять» там — черновик страницы, не база.
      if (PREVIEW && p_counterparty) {
        return ok(granted() ? SUPPLY_PRICES.map((sp) => ({ item_key: sp.item_key, unit_key: sp.unit_key, document_id: INVOICE.id,
          file_name: INVOICE.file_name, uploaded_at: INVOICE.created_at })) : [])
      }
      return ok(takenDocs())
    },
    bid_supply_take: ({ p_tender, p_rows, p_replace }) => {
      window.__bidCalls.push({ fn: 'bid_supply_take', p_tender, rows: p_rows, replace: p_replace })
      if (!granted()) return { data: null, error: { code: '42501', message: 'Отдел не разрешил брать цены снабжения в этом тендере' } }
      let n = 0
      for (const r of p_rows) {
        const sp = SUPPLY_PRICES.find((x) => x.item_key === r.key && x.unit_key === r.unit_key)
        if (!sp) continue
        const i = db.tender_bid_rates.findIndex((x) => x.tender_id === p_tender && x.kind === 'material' && x.item_key === r.key && x.unit_key === r.unit_key)
        if (i >= 0 && db.tender_bid_rates[i].price != null && db.tender_bid_rates[i].source !== 'supply' && !p_replace) continue
        const row = { id: i >= 0 ? db.tender_bid_rates[i].id : crypto.randomUUID(), tender_id: p_tender, counterparty_id: CP.id, kind: 'material',
          item_key: r.key, unit_key: r.unit_key, name: r.name, unit: r.unit, volume: r.volume, price: sp.price,
          total: Math.round(sp.price * (r.volume || 0) * 100) / 100, note: i >= 0 ? db.tender_bid_rates[i].note : null, source: 'supply', updated_at: new Date().toISOString() }
        if (i >= 0) db.tender_bid_rates[i] = row; else db.tender_bid_rates.push(row)
        n += 1
      }
      return ok(n)
    },
  })
} else {
  window.__fakeErrors = { ...(window.__fakeErrors || {}), tender_bid_supply_access: { code: 'PGRST205', message: "Could not find the table 'public.tender_bid_supply_access' in the schema cache" } }
}

if (VOR_CHANGES) {
  const cur = parsedVor()
  const slim = (p) => ({ kind: p.kind, key: p.key, itemKey: p.itemKey, unitKey: p.unitKey, name: p.name, unit: p.unit, volume: p.volume })
  const prior = [
    ...cur.materials.map((p) => (/Бетон/.test(p.name) ? { ...slim(p), volume: 100 } : slim(p))),
    ...cur.works.filter((p) => !/Армирование/.test(p.name)).map(slim),
    { kind: 'work', key: 'work|демонтаж опалубки|м2', itemKey: 'демонтаж опалубки', unitKey: 'м2', name: 'Демонтаж опалубки', unit: 'м2', volume: 50 },
  ]
  // Своя цена позиции, которой в новой версии нет (переименовали): кабинет предлагает перенести её на похожую.
  db.tender_bid_rates.push({ id: 'r-orphan', tender_id: 't-open', counterparty_id: CP.id, kind: 'work', item_key: bidItemKey('Армирование плиты перекрытия'),
    unit_key: bidUnitKey('т'), name: 'Армирование плиты перекрытия', unit: 'т', volume: 3.25, price: 15000, total: 48750, note: null, source: 'manual',
    updated_at: '2026-10-25T10:00:00Z' })
  if (HELD_VOR) {
    db.s3_documents.push({ id: 'doc-vor-new', owner_type: 'tender', owner_id: 't-open', doc_category: 'vor_statement', file_name: 'ВОР паркинга изм.1.xlsx',
      s3_key: 'tenders/t-open/vor-new.xlsx', mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size_bytes: 9000, created_at: '2026-11-22T10:00:00Z' })
  }
  window.__fakeRpc.bid_vor_changes = ({ p_tender }) => {
    window.__bidCalls.push({ fn: 'bid_vor_changes', p_tender })
    if (p_tender !== 't-open') return ok([])
    const rows = [{ file_id: 'doc-vor', created_at: '2026-10-20T10:00:00Z', tracked: true, separate: false, valuable: true,
      prior_id: 'doc-vor-was', prior_title: 'ВОР паркинга (было)', prior_at: '2026-10-01T10:00:00Z', positions: prior }]
    if (HELD_VOR) rows.push({ file_id: 'doc-vor-new', created_at: '2026-11-22T10:00:00Z', tracked: true, separate: false, valuable: false, prior_id: null, prior_title: null, prior_at: null, positions: null })
    return ok(rows)
  }
}

// ── Анкета заранее и ведомость с отказом ────────────────────────────────────────────────────────────
if (params.get('formDone') === '1') {
  const values = FORM_LINKS
    ? { 'f-name': 'ООО Альфа', 'f-vat': '22 %', 'f-sro': 'да', 'f-site': 'alpha.ru', 'f-visit': 'были' }
    : { 'f-name': 'ООО Альфа', 'f-vat': '22 %' }
  db.tender_bid_forms.push({ id: 'form-done', tender_id: 't-open', counterparty_id: CP.id, updated_at: '2026-10-27T10:00:00Z',
    answers: Object.fromEntries(Object.entries(values).map(([id, value]) => [id, { label: db.bid_form_fields.find((f) => f.id === id).label, value }])) })
  if (FORM_LINKS) db.bid_company_answers.push({ counterparty_id: CP.id, answers: { 'f-sro': { label: 'Наличие СРО', value: 'да' }, 'f-site': { label: 'Ссылка на сайт компании', value: 'alpha.ru' } } })
}
// Ответы на поля карточки в «Моей компании» дали, пока отдел её не заполнил; потом карточка взяла своё («ООО Альфа», «22 %»).
if (params.get('companyStale') === '1') {
  const rows = (values) => Object.fromEntries(Object.entries(values).map(([id, value]) => [id, { label: db.bid_form_fields.find((f) => f.id === id).label, value }]))
  db.tender_bid_forms.push({ id: 'form-stale', tender_id: 't-open', counterparty_id: CP.id, updated_at: '2026-10-27T10:00:00Z',
    answers: rows({ 'f-name': 'ООО Альфа', 'f-vat': '22 %', 'f-sro': 'да', 'f-visit': 'были' }) })
  db.bid_company_answers.push({ counterparty_id: CP.id, answers: rows({ 'f-name': 'Альфа из анкеты', 'f-vat': '7 %', 'f-sro': 'да, 500 000 ₽', 'f-site': 'alpha.ru' }) })
}
const VOR2 = params.get('vor2')
if (VOR2) {
  const key = `tenders/t-open/vor2-${VOR2}.xlsx`
  if (VOR2 === 'empty') {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['', 'Пояснительная записка']]), 'Главный лист')
    window.__fakeFiles[key] = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${XLSX.write(wb, { type: 'base64', bookType: 'xlsx' })}`
  }
  db.s3_documents.push({ id: 'doc-vor-bad', owner_type: 'tender', owner_id: 't-open', doc_category: 'vor_statement', file_name: 'ВОР кровли.xlsx',
    s3_key: key, mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size_bytes: 8000, created_at: '2026-10-22T10:00:00Z' })
}

const CARD_ERRORS = {
  1: { code: 'XX000', message: 'Сбой чтения карточки' },
  denied: { code: '42501', message: 'permission denied for function contractor_org_card' },
  missing: { code: 'PGRST202', message: 'Could not find the function public.contractor_org_card in the schema cache' },
}
const cardError = CARD_ERRORS[params.get('cardFail')]
if (cardError) {
  window.__cardRpc = window.__fakeRpc.contractor_org_card
  window.__fakeRpc.contractor_org_card = () => ({ data: null, error: cardError })
}
if (params.get('answersFail') === '1') {
  window.__fakeErrors = { ...(window.__fakeErrors || {}), bid_company_answers: { code: 'XX000', message: 'Сбой чтения ответов о компании' } }
}

// ── Миграция 20270413: подтверждение КП ─────────────────────────────────────────────────────────────
window.__fakeKp = {} // tender_id → { confirmed_at, items, reset_at } организации «ООО Альфа»
if (params.get('kpDone') === '1') window.__fakeKp['t-open'] = { confirmed_at: '2026-10-28T12:40:00Z', items: 4, reset_at: null }
if (params.get('kpSkipped') === '1' && window.__fakeKp['t-open']) window.__fakeKp['t-open'].skipped = ['ВОР кровли']
if (params.get('kp') === 'none') {
  for (const fn of ['bid_kp_state', 'bid_kp_confirm', 'bid_admin_kp_confirmations']) {
    window.__fakeRpc[fn] = () => ({ data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn} in the schema cache` } })
  }
} else {
  const stateRow = (s) => ({ stale_vor: false, stale_form: false, skipped: [], ...s })
  // Триггеры базы: изменилась цена, примечание или ответ анкеты — отметка снята.
  const reset = (tenderId) => {
    const s = window.__fakeKp[tenderId]
    if (s && !s.reset_at) s.reset_at = new Date().toISOString()
  }
  const snapshot = () => {
    const out = new Map()
    const add = (id, part) => out.set(id, [...(out.get(id) || []), part])
    for (const r of db.tender_bid_rates) if (r.counterparty_id === CP.id) add(r.tender_id, JSON.stringify([keyOf(r), r.price, r.note || null]))
    for (const f of db.tender_bid_forms) {
      if (f.counterparty_id === CP.id) for (const [k, v] of Object.entries(f.answers)) add(f.tender_id, JSON.stringify([k, v.value]))
    }
    return new Map([...out].map(([id, parts]) => [id, parts.sort().join()]))
  }
  for (const fn of ['bid_rates_save', 'bid_supply_take', 'bid_form_save', 'bid_company_save']) {
    const real = window.__fakeRpc[fn]
    if (!real) continue
    window.__fakeRpc[fn] = (args) => {
      const before = snapshot()
      const res = real(args)
      const after = snapshot()
      for (const id of new Set([...before.keys(), ...after.keys()])) if (before.get(id) !== after.get(id)) reset(id)
      return res
    }
  }
  const refuse = (message, code = '22023') => ({ data: null, error: { code, message } })
  Object.assign(window.__fakeRpc, {
    bid_kp_state: ({ p_tender, p_counterparty }) => {
      window.__bidCalls.push({ fn: 'bid_kp_state', p_tender, p_counterparty: p_counterparty ?? null })
      if (PREVIEW && !p_counterparty) return ok([])
      const s = window.__fakeKp[p_tender]
      return ok(s ? [stateRow(s)] : [])
    },
    bid_kp_confirm: async ({ p_tender, p_docs, p_priced, p_skipped, p_hashes }) => {
      window.__bidCalls.push({ fn: 'bid_kp_confirm', p_tender, p_docs, p_priced, p_skipped, p_hashes })
      if (PREVIEW) return refuse('КП подтверждает подрядчик', '42501')
      const answers = db.tender_bid_forms.find((f) => f.tender_id === p_tender && f.counterparty_id === CP.id)?.answers || {}
      const blank = db.bid_form_fields.filter((f) => f.is_active && (!answers[f.id]?.value || (f.kind === 'select' && !f.options.includes(answers[f.id].value))))
      if (blank.length) return refuse(`Анкета: не заполнено ${blank.length} полей`)
      const priced = new Set(db.tender_bid_rates.filter((r) => r.tender_id === p_tender && r.counterparty_id === CP.id && r.price != null).map(keyOf))
      const pricedHashes = new Set(await kpHashes([...priced]))
      const unpriced = p_hashes.filter((h) => !pricedHashes.has(h)).length
      if (unpriced) return refuse(`Без цены ${unpriced} поз.`)
      const skipped = db.s3_documents.filter((d) => p_skipped.includes(d.id)).map((d) => d.file_name.replace(/\.(xlsx|xlsm|xls)$/i, ''))
      window.__fakeKp[p_tender] = { confirmed_at: new Date().toISOString(), items: p_hashes.length, reset_at: null, skipped }
      return ok([stateRow(window.__fakeKp[p_tender])])
    },
    bid_admin_kp_confirmations: () => ok(Object.entries(window.__fakeKp)
      .map(([tender_id, s]) => ({ tender_id, counterparty_id: CP.id, ...stateRow(s) }))),
  })
}

// ── Раздел «Договоры» ───────────────────────────────────────────────────────────────────────────────
seedContracts(db)

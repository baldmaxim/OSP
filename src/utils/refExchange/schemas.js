// Обмен справочников (вкладка «Обмен справочников» в «Администрировании»): описание четырёх справочников — столбцы книги,
// соответствие столбцам базы, обязательность, форматы, перечни значений, вымышленные примеры. Один источник для шаблона,
// листа «Правила», подсказки в окне и промта для GPT (tests/admin/ref-exchange-prompt.test.mjs сверяет совпадение).
// План — .local/ref-exchange-plan-2026-12-09.md (разделы 3 и 6); столбцы базы и форма p_rows — контракт этапов 1 и 2.
// Модуль чистый: ни запросов, ни React, ни данных портала — примеры вымышлены.
import { CP_INACTIVE_LABEL } from '../counterpartyStatus.js'
import { groupInt, ruDay } from './normalize.js'

export const REF_KINDS = ['kp_rates', 'supply_rates', 'counterparties', 'objects']
// Больше строк в книге не принимаем (решение владельца 2026-12-09; подтверждается замером на копии базы, этап 1).
export const REF_ROWS_MAX = 25000
export const CODE_HEADER = 'Код записи'
export const RULES_SHEET = 'Правила'
// Строка цены КП, у которой документ — файл, загруженный в портал: выгрузка пишет это вместо ссылки.
export const FILE_MARK = '(файл в портале)'
// Служебные столбцы отчёта проверки: книгу-отчёт после исправления можно загрузить снова, их загрузка пропускает.
export const REPORT_HEADERS = { status: 'Статус проверки', reason: 'Причина' }
// Источник цены СУ-10, если ячейка пуста (как у прежней загрузки вкладки СУ-10 — utils/supplyRegistryImport).
export const DEFAULT_SUPPLY_SOURCE = 'СУ-10'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const HEX32_RE = /^[0-9a-f]{32}$/

const CODE_HINT = 'Пусто — новая запись. У существующей записи — код из выгрузки, не меняйте его.'
const CODE_GPT = 'Всегда оставляй пустым: загружаются только новые записи.'

// Типы столбцов: code, text, longtext (переносы строк сохраняются), enum, number, date, url (адрес http/https), inn, kpp,
// innHelper (ИНН подрядчика для поиска — не пишется), ref (ссылка на запись портала по тексту), list (виды работ через
// запятую), vat (ставка НДС), doc (ссылка на документ КП или отметка о файле).
// Поля: key (ключ в разобранной строке), header (заголовок в книге), aliases (допустимые прежние написания), type,
// required, db (столбец или столбцы базы, которые пишет этот столбец книги; нет — не пишется), max/min*, scale, gt/gte/lt/lte,
// values (перечень: подпись → значение базы), noFuture (дата не позже завтрашнего дня по Москве — как у сервера), minDay (дата не раньше), emptyKeeps + defaultValue (пустая ячейка у
// новой записи — значение по умолчанию, у существующей — не менять), ref (вид ссылки), allowText (ссылку можно оставить
// текстом — только СУ-10), hint (что писать).
const KP_COLUMNS = [
  { key: 'code', header: CODE_HEADER, type: 'code', db: null, codeKind: 'uuid', hint: CODE_HINT, gpt: CODE_GPT },
  {
    key: 'item_type', header: 'Вид', type: 'enum', required: true, db: 'item_type',
    values: [{ label: 'Материал', value: 'material' }, { label: 'Работа', value: 'work' }],
    hint: 'Что оценено: материал или работа.',
  },
  { key: 'item_name', header: 'Наименование', type: 'text', required: true, db: 'item_name', max: 1000, hint: 'Наименование материала или работы, как в документе подрядчика.' },
  { key: 'unit', header: 'Ед. изм.', type: 'text', db: 'unit', max: 50, hint: 'Единица измерения: м, шт, м2, т…' },
  {
    key: 'price', header: 'Цена за ед. с НДС, ₽', aliases: ['Цена', 'Цена, ₽', 'Цена за ед.'], type: 'number', required: true, db: 'price',
    scale: 2, gt: 0, lt: 1e12, hint: 'Цена за единицу с НДС, в рублях.',
  },
  {
    key: 'counterparty', header: 'Подрядчик', type: 'ref', ref: 'counterparty', required: true, db: 'counterparty_id',
    hint: 'Подрядчик. Портал ищет его по ИНН, затем по названию; не нашёл — вы выберете подрядчика при загрузке.',
    gpt: 'Полное название подрядчика (организации) из документа.',
  },
  { key: 'counterparty_inn', header: 'ИНН подрядчика', type: 'innHelper', db: null, hint: 'ИНН подрядчика (10 или 12 цифр): помогает найти подрядчика, сам не записывается.' },
  { key: 'object', header: 'Объект', type: 'ref', ref: 'object', db: 'object_id', hint: 'Объект: название, как в портале (портал сопоставит по словам и числам). Пусто — без объекта.', gpt: 'Объект (стройка), к которому относится цена, как назван в документе. Нет в документе — пусто.' },
  { key: 'tender', header: 'Тендер', type: 'ref', ref: 'tender', db: 'tender_id', hint: 'Тендер: «№ 1157» (номер в портале) или описание работ. Пусто — без тендера.', gpt: 'Номер тендера («№ 1157») или описание работ, как в документе. Нет в документе — пусто.' },
  { key: 'rate_date', header: 'Дата расценки', type: 'date', required: true, noFuture: true, db: 'rate_date', hint: 'День, на который действует цена.' },
  {
    key: 'doc', header: 'Ссылка на документ', type: 'doc', db: ['doc_url', 's3_document_id'],
    hint: `Документ, откуда взята цена: https://… или сетевой путь \\\\сервер\\папка\\файл. Отметку «${FILE_MARK}» у строки с загруженным файлом оставьте как есть; новая ссылка у такой строки заменит файл (файл останется в хранилище, но от строки откроется). Пустая ячейка у строки с файлом файл не снимает.`,
    gpt: 'Ссылка на документ, откуда взята цена: https://… или сетевой путь \\\\сервер\\папка\\файл. Нет — пусто.',
  },
  { key: 'note', header: 'Примечание', type: 'longtext', db: 'note', max: 2000, hint: 'Любое пояснение к цене.' },
]

const SUPPLY_COLUMNS = [
  { key: 'code', header: CODE_HEADER, type: 'code', db: null, codeKind: 'hex32', hint: CODE_HINT, gpt: CODE_GPT },
  {
    key: 'source_name', header: 'Источник', type: 'text', db: 'source_name', max: 200, emptyKeeps: true, defaultValue: DEFAULT_SUPPLY_SOURCE,
    hint: `Откуда цена: СУ-10, сайт поставщика и т. п. Пусто у новой записи — «${DEFAULT_SUPPLY_SOURCE}»; у существующей — не менять.`,
    gpt: 'Откуда взята цена (поставщик, сайт). Нет — пусто.',
  },
  {
    key: 'object', header: 'Объект', type: 'ref', ref: 'object', allowText: true, max: 255, db: ['object_id', 'object_label'],
    hint: 'Объект: название, как в портале (портал сопоставит по словам и числам) или как в документе. Пусто — без объекта.',
    gpt: 'Объект (стройка), как назван в документе. Нет в документе — пусто.',
  },
  { key: 'item_name', header: 'Наименование', type: 'text', required: true, db: 'item_name', max: 1000, hint: 'Наименование материала, как в счёте поставщика.' },
  { key: 'unit', header: 'Ед. изм.', type: 'text', db: 'unit', max: 50, hint: 'Единица измерения: м, шт, м2, т…' },
  {
    key: 'price', header: 'Цена, ₽', aliases: ['Цена', 'Цена за ед. с НДС, ₽'], type: 'number', required: true, db: 'price',
    scale: 2, gt: 0, lt: 1e12, hint: 'Цена за единицу с НДС, в рублях.',
  },
  {
    key: 'tender', header: 'Тендер', type: 'ref', ref: 'tender', allowText: true, max: 1000, db: ['tender_id', 'tender_label'],
    hint: 'Тендер: «№ 1157» (номер в портале) или описание работ. Пусто — без тендера.',
    gpt: 'Номер тендера («№ 1157») или описание работ, как в документе. Нет в документе — пусто.',
  },
  { key: 'rate_date', header: 'Дата расценки', type: 'date', required: true, noFuture: true, minDay: '2000-01-01', db: 'rate_date', hint: 'День, на который действует цена.' },
  { key: 'contractor_label', header: 'Подрядчик по папке', type: 'text', db: 'contractor_label', max: 500, hint: 'Подрядчик или поставщик, как назван в папке счетов.' },
  { key: 'doc_number', header: '№ документа', aliases: ['№ документа из имени файла'], type: 'text', db: 'doc_number', max: 200, hint: 'Номер счёта или документа.' },
  { key: 'order_number', header: '№ заявки / заказа', type: 'text', db: 'order_number', max: 200, hint: 'Номер заявки или заказа.' },
  { key: 'source_file', header: 'Файл-источник', type: 'text', db: 'source_file', max: 2000, hint: 'Путь или имя файла счёта.' },
  { key: 'invoice_url', header: 'Ссылка на счёт', type: 'url', db: 'invoice_url', max: 2000, hint: 'Адрес счёта: https://…' },
]

const CP_STATUS_VALUES = [
  // «Малые суммы» убраны 10.12.2026 (миграция 20270318 перевела их в «Действующий»): старые книги читаются как «Действующий».
  { label: 'Действующий', value: 'active', aliases: ['Активный', 'Малые суммы', 'limited'] },
  { label: CP_INACTIVE_LABEL, value: 'inactive', aliases: ['Неактивный', 'Неактивен'] },
  { label: 'Чёрный список', value: 'blacklist', aliases: ['Черный список'] },
]

const CP_COLUMNS = [
  { key: 'code', header: CODE_HEADER, type: 'code', db: null, codeKind: 'uuid', hint: CODE_HINT, gpt: CODE_GPT },
  { key: 'name', header: 'Наименование', aliases: ['Наименование организации'], type: 'text', required: true, db: 'name', max: 1000, hint: 'Название организации, как в ЕГРЮЛ: ООО «Ромашка».' },
  { key: 'inn', header: 'ИНН', type: 'inn', db: 'inn', digits: [10, 12], hint: 'ИНН: 10 цифр у организации, 12 у предпринимателя. Лучше задать ячейке текстовый формат: Excel отбрасывает ведущий ноль.', gpt: 'ИНН: 10 цифр у организации, 12 у предпринимателя; записывай текстом, чтобы не потерять ведущий ноль. Нет в документе — пусто.' },
  { key: 'kpp', header: 'КПП', type: 'kpp', db: 'kpp', digits: [9], hint: 'КПП: 9 цифр. Лучше задать ячейке текстовый формат: Excel отбрасывает ведущий ноль.', gpt: 'КПП: 9 цифр; записывай текстом, чтобы не потерять ведущий ноль. Нет в документе — пусто.' },
  { key: 'legal_address', header: 'Юридический адрес', type: 'text', db: 'legal_address', max: 2000, hint: 'Адрес из ЕГРЮЛ.' },
  { key: 'actual_address', header: 'Фактический адрес', type: 'text', db: 'actual_address', max: 2000, hint: 'Адрес, по которому организация работает.' },
  { key: 'website', header: 'Сайт', aliases: ['Ссылка на сайт'], type: 'text', db: 'website', max: 1000, hint: 'Адрес сайта: https://…' },
  { key: 'department', header: 'Категория работ', type: 'text', db: 'department', max: 1000, hint: 'Свободный текст: Основное строительство, Гарантийный отдел.' },
  {
    key: 'work_type', header: 'Виды работ', aliases: ['Вид работ'], type: 'list', ref: 'workType', db: 'work_type', max: 2000,
    hint: 'Названия видов работ через запятую. Каждый вид должен быть в справочнике видов работ портала; нет такого — вы выберете вид при загрузке.',
    gpt: 'Виды работ организации через запятую, как названы в документах. Нет — пусто.',
  },
  {
    key: 'status', header: 'Статус', type: 'enum', db: 'status', values: CP_STATUS_VALUES, emptyKeeps: true, defaultValue: 'active',
    hint: 'Пусто у новой записи — «Действующий»; у существующей — не менять. «Чёрный список» блокирует вход подрядчика (и его дублей с тем же ИНН) в портал; снятие статуса и отмена загрузки блокировку не снимают.',
    gpt: 'Заполняй, только если статус прямо назван в документах; иначе оставь пустым.',
  },
  { key: 'vat', header: 'Ставка НДС', type: 'vat', db: ['vat_rate', 'vat_exempt'], hint: 'Ставка в процентах (22, 7, 5, 0) или «Без НДС». Пусто — не указана.' },
  { key: 'notes', header: 'Примечание', type: 'longtext', db: 'notes', max: 10000, hint: 'Любое пояснение. Контактные лица (ФИО, телефоны) в обмен не входят.' },
]

const OBJECT_STATUS_VALUES = [
  { label: 'Основное строительство', value: 'main_construction' },
  { label: 'Гарантийное обслуживание', value: 'warranty_service' },
]

const OBJECT_COLUMNS = [
  { key: 'code', header: CODE_HEADER, type: 'code', db: null, codeKind: 'uuid', hint: CODE_HINT, gpt: CODE_GPT },
  { key: 'name', header: 'Название', type: 'text', required: true, db: 'name', max: 255, hint: 'Название объекта: ЖК «Образец».' },
  { key: 'address', header: 'Адрес', type: 'text', required: true, db: 'address', max: 2000, hint: 'Адрес объекта.' },
  {
    key: 'status', header: 'Статус', type: 'enum', db: 'status', values: OBJECT_STATUS_VALUES, emptyKeeps: true, defaultValue: 'main_construction',
    hint: 'Пусто у новой записи — «Основное строительство»; у существующей — не менять. Смена статуса переписывает отдел у всех тендеров объекта; отмена загрузки статус вернёт, а отделы — нет.',
    gpt: 'Заполняй, только если статус прямо назван в документах; иначе оставь пустым.',
  },
  { key: 'description', header: 'Описание', type: 'longtext', db: 'description', max: 10000, hint: 'Краткое описание объекта.' },
  { key: 'developer', header: 'Застройщик', type: 'text', db: 'developer', max: 255, hint: 'Застройщик.' },
  { key: 'design', header: 'Проектирование', type: 'text', db: 'design', max: 255, hint: 'Проектная организация.' },
  { key: 'planned_start_date', header: 'Начало работ (план)', type: 'date', db: 'planned_start_date', hint: 'Плановая дата начала работ.' },
  { key: 'planned_end_date', header: 'Окончание работ (план)', type: 'date', db: 'planned_end_date', hint: 'Плановая дата окончания работ.' },
  { key: 'budget', header: 'Бюджет, ₽', type: 'number', db: 'budget', scale: 2, gte: 0, lt: 1e13, hint: 'Бюджет в рублях.' },
  { key: 'total_area', header: 'Общая площадь', type: 'number', db: 'total_area', scale: 2, gte: 0, lt: 1e10, hint: 'Общая площадь в квадратных метрах.' },
  { key: 'email', header: 'Email объекта', type: 'text', db: 'email', max: 255, hint: 'Электронная почта объекта.' },
  { key: 'map_link', header: 'Ссылка на карту', type: 'url', db: 'map_link', max: 2000, hint: 'Адрес карты: https://…' },
  { key: 'latitude', header: 'Широта', type: 'number', db: 'latitude', scale: 8, gte: -90, lte: 90, hint: 'Широта в градусах: 55.751244.' },
  { key: 'longitude', header: 'Долгота', type: 'number', db: 'longitude', scale: 8, gte: -180, lte: 180, hint: 'Долгота в градусах: 37.618423.' },
]

// Вымышленные примеры строк (ключи — как у столбцов). Реальных организаций, объектов и тендеров здесь нет.
const KP_EXAMPLES = [
  {
    item_type: 'Материал', item_name: 'Труба стальная 57х3,5', unit: 'м', price: 1250.5, counterparty: 'ООО «Образец-Снаб»', counterparty_inn: '1234567890',
    object: 'ЖК Образец', tender: '№ 1234', rate_date: '05.10.2026', doc: 'https://example.com/kp/101', note: 'Цена с доставкой',
  },
  {
    item_type: 'Работа', item_name: 'Монтаж стального трубопровода', unit: 'м', price: 480, counterparty: 'ООО «Образец-Монтаж»', counterparty_inn: '',
    object: '', tender: 'Монтаж трубопроводов корпуса 1', rate_date: '12.10.2026', doc: '\\\\сервер\\кп\\102.pdf', note: '',
  },
]
const SUPPLY_EXAMPLES = [
  {
    source_name: 'СУ-10', object: 'ЖК Образец', item_name: 'Кабель ВВГнг(А)-LS 3х2,5', unit: 'м', price: 95.5, tender: '№ 1234', rate_date: '05.10.2026',
    contractor_label: 'ООО «Образец-Снаб»', doc_number: '101', order_number: 'Заявка 55', source_file: 'счета/101.pdf', invoice_url: 'https://example.com/invoice/101',
  },
  {
    source_name: '', object: '', item_name: 'Труба ПНД 32 мм', unit: 'м', price: 61, tender: '', rate_date: '12.10.2026',
    contractor_label: '', doc_number: '', order_number: '', source_file: '', invoice_url: '',
  },
]
const CP_EXAMPLES = [
  {
    name: 'ООО «Образец-Строй»', inn: '1234567890', kpp: '123456789', legal_address: 'г. Образцово, ул. Примерная, д. 1', actual_address: 'г. Образцово, ул. Примерная, д. 1',
    website: 'https://example.com', department: 'Основное строительство, Гарантийный отдел', work_type: 'Строительно-монтажные работы, Отделочные работы',
    status: 'Действующий', vat: '22 %', notes: 'Пример для шаблона',
  },
  {
    name: 'ИП Образцов Иван Иванович', inn: '123456789012', kpp: '', legal_address: '', actual_address: '', website: '', department: '', work_type: '',
    status: '', vat: 'Без НДС', notes: '',
  },
]
const OBJECT_EXAMPLES = [
  {
    name: 'ЖК Образец', address: 'г. Образцово, ул. Примерная, д. 1', status: 'Основное строительство', description: 'Жилой комплекс, 3 корпуса', developer: 'ООО «Образец-Девелопмент»',
    design: 'ООО «Образец-Проект»', planned_start_date: '01.03.2026', planned_end_date: '31.12.2028', budget: 1500000000, total_area: 54000.5,
    email: 'object@example.com', map_link: 'https://example.com/map/1', latitude: 55.751244, longitude: 37.618423,
  },
  {
    name: 'Корпус Пример-2', address: 'г. Образцово, ул. Примерная, д. 2', status: 'Гарантийное обслуживание', description: '', developer: '', design: '',
    planned_start_date: '', planned_end_date: '', budget: '', total_area: '', email: '', map_link: '', latitude: '', longitude: '',
  },
]

// Отслеживаемые столбцы базы по видам (контракт этапов 1 и 2): values, expect, before/after. dbTypes — тип значения столбца базы:
// text, multiline (переносы строк сохраняются), uuid, day ('ГГГГ-ММ-ДД'), msk-day (день по Москве из метки времени представления),
// bool, n<знаки> (число с данным числом знаков после запятой).
export const REF_SCHEMAS = {
  kp_rates: {
    kind: 'kp_rates',
    title: 'Цены КП подрядчиков',
    sheetName: 'Цены КП подрядчиков',
    fileLabel: 'Цены КП подрядчиков',
    about: 'Цены подрядчиков за единицу материала или работы (реестр расценок → «Расценки от подрядчиков (КП)»: строки, добавленные вручную или из файлов).',
    gptTask: 'Цены подрядчиков за единицу материала или работы: из коммерческих предложений, счетов и писем подрядчиков.',
    table: 'public.kp_manual_rates',
    codeColumn: 'id',
    tracked: ['item_type', 'item_name', 'unit', 'price', 'counterparty_id', 'object_id', 'tender_id', 'rate_date', 'doc_url', 's3_document_id', 'note'],
    dbTypes: {
      item_type: 'text', item_name: 'text', unit: 'text', price: 'n2', counterparty_id: 'uuid', object_id: 'uuid', tender_id: 'uuid', rate_date: 'day',
      doc_url: 'text', s3_document_id: 'uuid', note: 'multiline',
    },
    columns: KP_COLUMNS,
    examples: KP_EXAMPLES,
    extraRules: [
      'Цена — за единицу с НДС.',
      'Одна строка — одна цена одного подрядчика на одну дату.',
      'Похожая строка без кода (тот же подрядчик, наименование, единица, цена и дата) не блокирует загрузку: портал предупредит, а вы решите, добавлять ли её.',
      'Строки, добавленные из файлов КП, в выгрузку попадают тоже; их документ — отметка «(файл в портале)».',
    ],
  },
  supply_rates: {
    kind: 'supply_rates',
    title: 'Цены снабжения СУ-10',
    sheetName: 'Цены снабжения СУ-10',
    fileLabel: 'Цены снабжения СУ-10',
    about: 'Цены, загруженные из счетов поставщиков в реестр «Расценки от снабжения СУ-10».',
    gptTask: 'Цены поставщиков на материалы: из счетов на оплату и коммерческих предложений поставщиков.',
    table: 'osp_private.supply_registry_rates',
    codeColumn: 'reg_id',
    tracked: [
      'source_name', 'item_name', 'unit', 'price', 'object_id', 'object_label', 'tender_id', 'tender_label', 'rate_date',
      'contractor_label', 'doc_number', 'order_number', 'source_file', 'invoice_url',
    ],
    dbTypes: {
      source_name: 'text', item_name: 'text', unit: 'text', price: 'n2', object_id: 'uuid', object_label: 'text', tender_id: 'uuid', tender_label: 'text',
      rate_date: 'msk-day', contractor_label: 'text', doc_number: 'text', order_number: 'text', source_file: 'text', invoice_url: 'text',
    },
    columns: SUPPLY_COLUMNS,
    examples: SUPPLY_EXAMPLES,
    extraRules: [
      'Цена — за единицу с НДС.',
      'Объект и тендер можно оставить текстом, как в документе: при загрузке вы выберете «оставить текстом».',
      'Точный повтор уже имеющейся цены (то же наименование, единица, цена, дата, объект и источник) без кода не добавляется — это не ошибка.',
      'Две строки файла с одинаковым наименованием, единицей, ценой, датой, объектом и источником — ошибка: оставьте одну.',
    ],
  },
  counterparties: {
    kind: 'counterparties',
    title: 'Контрагенты',
    sheetName: 'Контрагенты',
    fileLabel: 'Контрагенты',
    about: 'Карточки контрагентов (подрядчиков): реквизиты, виды работ, статус, ставка НДС. Контактные лица в обмен не входят.',
    gptTask: 'Организации-контрагенты (подрядчики, поставщики): реквизиты, адреса, виды работ, ставка НДС.',
    table: 'public.counterparties',
    codeColumn: 'id',
    tracked: ['name', 'inn', 'kpp', 'legal_address', 'actual_address', 'website', 'department', 'work_type', 'status', 'vat_rate', 'vat_exempt', 'notes'],
    dbTypes: {
      name: 'text', inn: 'text', kpp: 'text', legal_address: 'text', actual_address: 'text', website: 'text', department: 'text', work_type: 'text',
      status: 'text', vat_rate: 'n2', vat_exempt: 'bool', notes: 'multiline',
    },
    columns: CP_COLUMNS,
    examples: CP_EXAMPLES,
    extraRules: [
      'Удалённого контрагента по коду обновить нельзя.',
      'Похожая запись без кода (тот же ИНН, а без ИНН — то же название; в портале или в строке выше этого же файла) не блокирует загрузку: портал предупредит, а вы решите, добавлять ли её.',
      'Изменения записываются в историю карточки контрагента.',
    ],
  },
  objects: {
    kind: 'objects',
    title: 'Объекты',
    sheetName: 'Объекты',
    fileLabel: 'Объекты',
    about: 'Карточки объектов строительства. Вложенные таблицы (документы, гарантия, площади, смета) правятся в карточке объекта; «Шифр договора» в обмен не входит.',
    gptTask: 'Объекты строительства: название, адрес, застройщик, проектировщик, плановые сроки, бюджет, площадь.',
    table: 'public.objects',
    codeColumn: 'id',
    tracked: [
      'name', 'address', 'status', 'description', 'developer', 'design', 'planned_start_date', 'planned_end_date', 'budget', 'total_area',
      'email', 'map_link', 'latitude', 'longitude',
    ],
    dbTypes: {
      name: 'text', address: 'text', status: 'text', description: 'multiline', developer: 'text', design: 'text', planned_start_date: 'day',
      planned_end_date: 'day', budget: 'n2', total_area: 'n2', email: 'text', map_link: 'text', latitude: 'n8', longitude: 'n8',
    },
    columns: OBJECT_COLUMNS,
    examples: OBJECT_EXAMPLES,
    extraRules: [
      'Похожая запись без кода (то же название; в портале или в строке выше этого же файла) не блокирует загрузку: портал предупредит, а вы решите, добавлять ли её.',
      'Плановые даты могут быть из будущего.',
    ],
  },
}

export const isRefKind = (kind) => REF_KINDS.includes(kind)
export function schemaOf(kind) {
  const schema = REF_SCHEMAS[kind]
  if (!schema) throw new Error(`Неизвестный справочник: ${kind}`)
  return schema
}

// Столбцы базы столбца книги — всегда массив.
export const dbColumns = (col) => (col.db == null ? [] : Array.isArray(col.db) ? col.db : [col.db])

// Формат кода записи по виду справочника: uuid или 32 шестнадцатеричных знака (reg_id цен СУ-10).
export function isValidCode(kind, code) {
  const s = String(code ?? '')
  return schemaOf(kind).columns[0].codeKind === 'hex32' ? HEX32_RE.test(s) : UUID_RE.test(s)
}

export const columnByKey = (kind, key) => schemaOf(kind).columns.find((c) => c.key === key)

// ── Тексты правил ─────────────────────────────────────────────────────────────────────────────────────
const plural = (n, one, few, many) => {
  const m = Math.abs(n) % 100
  const d = m % 10
  if (m > 10 && m < 20) return many
  if (d === 1) return one
  if (d >= 2 && d <= 4) return few
  return many
}

// Ограничения столбца словами: длина, знаки после запятой, границы.
export function limitsText(col) {
  const parts = []
  if (col.max && ['text', 'longtext', 'url', 'ref', 'list'].includes(col.type)) parts.push(`не длиннее ${groupInt(col.max)} ${plural(col.max, 'знака', 'знаков', 'знаков')}`)
  if (col.type === 'number') {
    if (col.gt != null) parts.push(`больше ${groupInt(col.gt)}`)
    if (col.gte != null) parts.push(col.gte === 0 ? 'не меньше 0' : `не меньше ${col.gte}`)
    if (col.lt != null) parts.push(`меньше ${groupInt(col.lt)}`)
    if (col.lte != null) parts.push(`не больше ${col.lte}`)
    if (col.scale != null) parts.push(col.scale === 0 ? 'целое' : `не больше ${col.scale} ${plural(col.scale, 'знака', 'знаков', 'знаков')} после запятой`)
  }
  if (col.type === 'date') {
    parts.push('ДД.ММ.ГГГГ (допустимы также число даты Excel и ГГГГ-ММ-ДД)')
    if (col.minDay) parts.push(`не раньше ${ruDay(col.minDay)}`)
    if (col.noFuture) parts.push('не позже завтрашнего дня по Москве')
  }
  if (col.digits) parts.push(col.digits.length === 1 ? `${col.digits[0]} цифр` : `${col.digits.join(' или ')} цифр`)
  return parts.join('; ')
}

// Перечень допустимых значений фиксированного списка («Материал» / «Работа»); у остальных — пусто.
export function allowedValues(col) {
  return col.type === 'enum' ? col.values.map((v) => v.label) : []
}

// Пример значения столбца — из первой строки примеров, где оно есть.
export function exampleOf(kind, col) {
  for (const row of schemaOf(kind).examples) {
    const v = row[col.key]
    if (v !== undefined && v !== '') return v
  }
  return ''
}

export const GENERAL_RULES = [
  'Первая строка книги — заголовки столбцов. Порядок столбцов любой, названия — как в таблице ниже. Лишний столбец — ошибка.',
  'Одна строка — одна запись. Пустые строки пропускаются. Итоговых строк, объединённых ячеек и скрытых столбцов быть не должно.',
  `Столбец «${CODE_HEADER}»: пусто — новая запись; у существующей записи — код из выгрузки (не меняйте). Код, которого нет в портале, — ошибка строки.`,
  'Загрузка только добавляет и обновляет записи, ничего не удаляет. Пустая ячейка у существующей записи очищает значение (кроме столбцов, где сказано «пусто — не менять»); если столбца в файле нет, значение не трогается.',
  'Числа — числом или текстом с запятой и пробелами («18 450,00»). Лишних знаков после запятой быть не должно.',
  'Даты — ДД.ММ.ГГГГ, число даты Excel или ГГГГ-ММ-ДД.',
  'Текст обрезается по краям, повторные пробелы сводятся к одному.',
  `Не больше ${groupInt(REF_ROWS_MAX)} строк в книге.`,
  'Строки-примеры из шаблона удалите: пример загрузить нельзя.',
  'Всё или ничего: пока в файле есть ошибки или несопоставленные значения, запись недоступна.',
]

// Строки таблицы правил: [столбец, обязательный, что писать, допустимые значения, пример].
export const RULES_TABLE_HEADER = ['Столбец', 'Обязательный', 'Что писать', 'Допустимые значения', 'Пример']
export function rulesTableRows(kind) {
  return schemaOf(kind).columns.map((col) => {
    const limits = limitsText(col)
    const allowed = allowedValues(col)
    const example = exampleOf(kind, col)
    return [
      col.header,
      col.required ? 'да' : 'нет',
      limits ? `${col.hint.replace(/\.$/, '')} (${limits}).` : col.hint,
      allowed.join(', '),
      example === '' ? '' : String(example),
    ]
  })
}

// Весь текст правил книги — листом «Правила», подсказкой в окне и в промте (один источник).
export function rulesLines(kind) {
  const schema = schemaOf(kind)
  const lines = [`Справочник «${schema.title}». ${schema.about}`, '', 'Общие правила:']
  GENERAL_RULES.forEach((r, i) => lines.push(`${i + 1}. ${r}`))
  if (schema.extraRules.length) {
    lines.push('', 'Для этого справочника:')
    schema.extraRules.forEach((r) => lines.push(`• ${r}`))
  }
  lines.push('', 'Столбцы (в таком порядке в шаблоне):')
  rulesTableRows(kind).forEach((row, i) => {
    const [header, required, what, allowed, example] = row
    let line = `${i + 1}. ${header}${required === 'да' ? ' (обязательный)' : ''} — ${what}`
    if (allowed) line += ` Допустимые значения: ${allowed}.`
    if (example) line += ` Пример: ${example}.`
    lines.push(line)
  })
  return lines
}
export const rulesText = (kind) => rulesLines(kind).join('\n')

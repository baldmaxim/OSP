// Вкладка «ГПР»: разбор отказов базы и признак «таблиц нет». Модуль без доступа к серверу (проверяется tests/tender/gpr.test.mjs под node);
// запросы — services/gpr.js, который переэкспортирует отсюда нужное.

// Таблиц или функций ещё нет (прежний портал, база раньше миграции) или шлюз их не знает. Только эти признаки: PGRST205 (нет таблицы),
// 42P01 (нет отношения), PGRST202 (нет функции) и их тексты. «column … does not exist» (42703) и «operator does not exist» (42883) —
// это ошибки запроса, а не прежний портал: подсказка «ГПР ведётся на tender.su10.ru» на них была бы ложной.
export const isMissingTable = (error) => ['PGRST205', '42P01', 'PGRST202'].includes(error?.code)
  || /could not find the (table|function)|relation .* does not exist/i.test(String(error?.message || ''))
export const isMissingColumn = (error) => ['42703', 'PGRST204'].includes(error?.code) || /column .* does not exist/i.test(String(error?.message || ''))

export const GPR_MISSING_TEXT = 'ГПР ведётся на tender.su10.ru'

// ———— Ошибки функций ————
// Функции отвечают отказом с кодом GP403 / GP404 / GP409 / GP422: машинный ключ — в message, текст для человека — в details (DETAIL),
// подробность — в hint (таблица ключей — в шапке миграции). Здесь они переводятся в понятный русский текст.

const KEY_TEXT = {
  forbidden: 'Нет доступа к графику ДГП этого объекта',
  contracts_forbidden: 'Нет права «Договоры»: выбрать договор из реестра нельзя',
  admin_only: 'Удалить график с несколькими редакциями или договорами подряда может только администратор',
  not_found: 'Не найдено или вне вашего охвата объектов',
  stale_revision: 'График изменён другим сотрудником — обновите вкладку',
  stale_export: 'Выгрузка устарела: в графике есть изменения после неё. Выгрузите график заново',
  stages_changed: 'Этапы изменены, проверьте сопоставление заново',
  basis_required: 'Нужно основание ДС: дополнительное соглашение к ДГП',
  stale_contract: 'Договор изменён другим сотрудником — обновите вкладку',
  contract_taken: 'Этот договор уже есть в графике объекта',
  no_graph: 'График ДГП не добавлен',
  invalid: 'Неверные данные',
  foreign_id: 'Документ, файл или договор не относится к этому объекту',
  basis_not_ds: 'Основанием может быть только дополнительное соглашение или приложение к нему',
  basis_incomplete: 'У дополнительного соглашения не указаны номер и дата',
  contract_not_dp: 'Выбрать можно только договор подряда',
  contract_deleted: 'Договор удалён из реестра',
}

// Подробности (hint) ключей с короткими метками. У invalid подробность чаще уже читается («rows_count (нужно от 1 до 5000 строк)»):
// из таких остаётся то, что в скобках; прочие — по таблице.
const HINT_TEXT = {
  forbidden: { blocked: 'учётная запись заблокирована', objects_edit: 'нужна правка раздела «Объекты»', objects_view: 'нужен просмотр раздела «Объекты»', no_session: 'войдите заново' },
  not_found: { graph: 'график ДГП не найден', gpr_contract: 'договор в графике не найден', object: 'объект не найден или вне охвата' },
  foreign_id: {
    basis_document: 'документ-основание', basis_file: 'файл-основание', contract: 'договор', sheet_file: 'файл листа',
    source_document: 'документ-источник листов', stage: 'этап', target_revision: 'редакция',
  },
  basis_not_ds: { basis_document: null },
  basis_incomplete: { basis_document: null },
  invalid: {
    parent_cycle: 'у строк есть цикл родителей', parent_unknown: 'у строки родитель не из файла', map_duplicate: 'строка сопоставлена дважды',
    map_value: 'неверное сопоставление строк', sort_no_duplicate: 'порядок строк повторяется', source_id_duplicate: 'идентификатор строки повторяется',
    sheets_page_duplicate: 'страница листа повторяется', changes_duplicate: 'строка указана в изменениях дважды', stages_id_duplicate: 'этап указан дважды',
    'stages_seen.changed_at': 'неверное время изменения этапов', 'stages_seen.count': 'неверное число этапов',
  },
}

function hintText(key, hint) {
  if (!hint) return ''
  const table = HINT_TEXT[key]
  if (table && hint in table) return table[hint] || ''
  if (key === 'invalid') {
    const paren = /\(([^)]+)\)/.exec(hint)
    const head = hint.split(/[\s(]/)[0]
    if (table?.[head]) return table[head]
    if (paren) return /^\w+:\d+$/.test(head) ? `строка ${head.split(':')[1]}: ${paren[1]}` : paren[1]
    return hint
  }
  return ''
}

// { key, code, hint, text } по ошибке db.rpc / db.from (PostgREST: code, message, details, hint).
export function gprErrorInfo(error) {
  // Уже разобранная ошибка (GprError из функций записи): ключ, код и подробность сохранены, текст — готовый.
  if (error?.name === 'GprError') return { key: error.key, code: error.code, hint: error.hint, text: error.message }
  const code = String(error?.code || '')
  const message = String(error?.message || '').trim()
  const hint = error?.hint ? String(error.hint) : ''
  if (isMissingTable(error)) return { key: 'missing', code, hint, text: GPR_MISSING_TEXT }
  if (/^GP\d{3}$/.test(code)) {
    const base = KEY_TEXT[message]
    if (!base) return { key: message || null, code, hint, text: String(error?.details || message || 'Не удалось выполнить действие') }
    const extra = hintText(message, hint)
    if (message === 'foreign_id' && extra) return { key: message, code, hint, text: `${extra[0].toUpperCase()}${extra.slice(1)} не относится к этому объекту` }
    return { key: message, code, hint, text: extra ? `${base}: ${extra}` : base }
  }
  return { key: null, code, hint, text: message || 'Не удалось выполнить действие' }
}
export const gprErrorText = (error) => gprErrorInfo(error).text

export class GprError extends Error {
  constructor(error, status = null) {
    const info = gprErrorInfo(error)
    super(info.text)
    this.name = 'GprError'
    this.key = info.key
    this.code = info.code
    this.hint = info.hint
    this.status = status ?? error?.status ?? null
    this.cause = error
  }
}
export const gprError = (error, status = null) => (error instanceof GprError ? error : new GprError(error, status))

// Определённый отказ базы: функция ответила своим кодом (GP403 / GP404 / GP409 / GP422) или шлюз — ответом 4xx. Запись не состоялась.
// Обрыв сети, ответ 5xx и тайм-аут шлюза — результат неизвестен: транзакция могла завершиться.
export const isDefiniteRefusal = (error) => /^GP\d{3}$/.test(String(error?.code || '')) || (Number(error?.status) >= 400 && Number(error?.status) < 500)

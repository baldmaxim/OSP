// КОПИЯ src/utils/contractNumbering.js — не править здесь: правка в оригинале, затем node scripts/sync-osp-api-shared.mjs
// Нумерация договоров по объектам (решение пользователя 10.11.2026, файл «Нумерация_договоров_по_объектам.xlsx»):
//   КОД ОБЪЕКТА-МЕТКА-ГГ-НОМЕР, например АЛИЯ-ДП-26-001 — код объекта, метка вида договора, год регистрации, порядковый номер.
//   • Вид договора (contracts.contract_kind, миграция 20270431, решения владельца 29–30.12.2026): подряд — ДП, реализация — ДР,
//     аренда — ДА, услуги — ДУ. Вид есть только у договора: у ДС его нет; пустой — «не указан».
//   • Счётчик — на объект, вид и год, общий для всех подрядчиков: новый договор получает следующий номер, в том числе повторный
//     договор с тем же подрядчиком. В новом году — снова с 001.
//   • Номер присваивает база при сохранении (миграция 20270431): в форме нового договора и договорам из заявок на заключение и
//     проверку. Форма показывает следующий номер заранее; свой вписывает только администратор.
//   • Импорт из Excel — исключение: номера из файла.
//   • Счётчик только растёт — номер удалённого договора снова не выдаётся (таблица contract_number_counters).
//   • Полный номер, в том числе не по схеме, не повторяется: fullNumberKey ниже, в базе — contract_number_full_key.
//   • ДС нумеруются внутри договора — генератор их не касается.
//
// Ключи (codeKey, numberKey) совпадают с функциями базы contract_code_key / contract_number_key (миграция 20270110) —
// сторожит tests/tender/contract-numbering-db.test.mjs: заглавные буквы, латиница-двойник = кириллица (С и C, А и A…),
// ведущие нули номера не важны (АЛИЯ-ДП-26-1 = АЛИЯ-ДП-26-001). Меняете правило — меняйте обе стороны новой миграцией.

export const CONTRACT_KINDS = [
  { value: 'podryad', label: 'Подряд', mark: 'ДП' },
  { value: 'sale', label: 'Реализация', mark: 'ДР' },
  { value: 'lease', label: 'Аренда', mark: 'ДА' },
  { value: 'service', label: 'Услуги', mark: 'ДУ' },
]
// Вид нового договора; его счётчик и ключ номера — прежние, без метки вида.
export const DEFAULT_KIND = 'podryad'
const KIND_BY_VALUE = new Map(CONTRACT_KINDS.map((k) => [k.value, k]))
const KIND_BY_MARK = new Map(CONTRACT_KINDS.map((k) => [k.mark, k.value]))
export const kindLabel = (kind) => KIND_BY_VALUE.get(kind)?.label || ''
export const kindMark = (kind) => KIND_BY_VALUE.get(kind)?.mark || ''
export const CODE_MAX_LENGTH = 20
export const SEQ_DIGITS = 3

// Пробелы по краям — те же, что снимает база (btrim с пробелом, табуляцией, переводами строк и неразрывным пробелом).
const EDGE_SPACES = /^[ \t\r\n\u00a0]+|[ \t\r\n\u00a0]+$/g
// Допустимые знаки: цифры, латиница, кириллица, точка и дефис (СОБ6.1, ЗИЛ18-19-27, ДОМ56Рен).
const ALLOWED = /^[0-9A-Za-zА-Яа-яЁё.-]+$/
// Код после приведения: с буквы или цифры, ими же заканчивается.
const CODE_SHAPE = /^[0-9A-ZА-ЯЁ](?:[0-9A-ZА-ЯЁ.-]*[0-9A-ZА-ЯЁ])?$/
const NUMBER_SHAPE = /^([0-9A-ZА-ЯЁ.-]+)-(ДП|ДР|ДА|ДУ)-([0-9]{2})-([0-9]{1,6})$/
// Латинские буквы, неотличимые на глаз от кириллических: в ключе — кириллица.
const LOOKALIKE = { A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', K: 'К', M: 'М', O: 'О', P: 'Р', T: 'Т', X: 'Х', Y: 'У' }

const trimEdges = (value) => String(value ?? '').replace(EDGE_SPACES, '')

// Строка в заглавных, двойники — кириллицей; null, если в ней есть недопустимые знаки.
function normalize(value) {
  const s = trimEdges(value)
  if (!s || !ALLOWED.test(s)) return null
  return s.toUpperCase().replace(/[ABCEHKMOPTXY]/g, (ch) => LOOKALIKE[ch])
}

// Код объекта, как его хранит база: края без пробелов, пустой — null.
export function cleanCode(code) {
  const s = trimEdges(code)
  return s || null
}

// Ключ кода для сравнения и счётчика (= contract_code_key в базе); null — код недопустим.
export function codeKey(code) {
  const k = normalize(code)
  return k && k.length <= CODE_MAX_LENGTH && CODE_SHAPE.test(k) ? k : null
}

// Почему код не годится; null — годится (пустой код тоже годится: «кода нет»).
export function codeProblem(code) {
  const s = cleanCode(code)
  if (!s) return null
  if (s.length > CODE_MAX_LENGTH) return `Код длиннее ${CODE_MAX_LENGTH} знаков`
  if (!ALLOWED.test(s)) return 'Только буквы, цифры, точка и дефис — без пробелов'
  if (!codeKey(s)) return 'Код начинается и заканчивается буквой или цифрой'
  return null
}

// Разбор номера по схеме любого вида: { codeKey, kind, year, seq } или null — номер не по схеме (старый вид, ДС, «№ 5» и т. п.).
export function parseSchemeNumber(number) {
  const n = normalize(number)
  const m = n && NUMBER_SHAPE.exec(n)
  if (!m) return null
  const key = codeKey(m[1])
  const seq = Number(m[4])
  if (!key || seq < 1) return null
  return { codeKey: key, kind: KIND_BY_MARK.get(m[2]), year: 2000 + Number(m[3]), seq }
}

// Номер подряда (КОД-ДП-ГГ-NNN): { codeKey, year, seq } или null. Им пользуются сверка с Signal и уникальный индекс базы.
export function parseContractNumber(number) {
  const p = parseSchemeNumber(number)
  return p?.kind === DEFAULT_KIND ? { codeKey: p.codeKey, year: p.year, seq: p.seq } : null
}

// Ключ номера подряда (= contract_number_key в базе): «КОД|ГГГГ|N»; по нему база не даёт двум договорам один номер.
export function numberKey(number) {
  const p = parseContractNumber(number)
  return p ? `${p.codeKey}|${p.year}|${p.seq}` : null
}

// Ключ счётчика: у подряда — ключ кода, у остальных видов — «КОД/ДР», «КОД/ДА», «КОД/ДУ» («/» в кодах объектов запрещён).
export function counterKey(key, kind = DEFAULT_KIND) {
  if (!key || !kindMark(kind)) return null
  return kind === DEFAULT_KIND ? key : `${key}/${kindMark(kind)}`
}

// Ключ номера по схеме любого вида — «СЧЁТЧИК|ГГГГ|N»; у подряда совпадает с numberKey.
function schemeKey(number) {
  const p = parseSchemeNumber(number)
  return p ? `${counterKey(p.codeKey, p.kind)}|${p.year}|${p.seq}` : null
}

const HARD_SPACES = /[\u00a0\u2007\u202f]/g
const INVISIBLE = /\u200b|\u200c|\u200d|\u2060|\ufeff/g
// «б/н», «без номера», они же с «от <дата>»; «б/н-1» — номер.
const NO_NUMBER = /^(?:Б[./\\-]?Н\.?|БЕЗНОМЕРА)(?:ОТ[0-9]{1,4}(?:[./-][0-9]{1,2}[./-][0-9]{1,4}|[А-Я]+[0-9]{4})(?:Г\.?|ГОДА)?)?$/
// Что не важно в номере: пробелы, «№», кавычки.
const NOISE = /[\s№"«»']+/g
// Подъём счётчика номером, вписанным не по очереди, — не дальше чем на столько (contract_number_counter_raise в базе).
const COUNTER_STEP = 100

// Ключ полного номера (= contract_number_full_key в базе): по нему номера сравниваются на повтор. Без пробелов, «№», кавычек и
// регистра, латиница-двойник = кириллица; номер по схеме — «КОД|ГГГГ|N», как у numberKey (ДР, ДА, ДУ — «КОД/ДР|ГГГГ|N»).
// При разборе по схеме «Ё» в коде объекта остаётся «Ё» (как в ключе кода), в прочих номерах «Ё» = «Е»; «|» в номере не по схеме
// заменяется — он не должен выглядеть служебным ключом.
// null — номера нет: пусто, «б/н», «без номера» (и «… от <дата>»), прочерк. Совпадение с базой сторожит
// tests/tender/contract-number-auto-db.test.mjs.
export function fullNumberKey(number) {
  const bare = String(number ?? '').replace(HARD_SPACES, ' ').replace(INVISIBLE, '').replace(NOISE, '')
  const key = bare.toUpperCase().replace(/Ё/g, 'Е').replace(/[ABCEHKMOPTXY]/g, (ch) => LOOKALIKE[ch])
  if (!/[0-9A-ZА-Я]/.test(key) || NO_NUMBER.test(key)) return null
  return schemeKey(number) ?? schemeKey(bare) ?? key.replace(/\|/g, '¦')
}

export function formatContractNumber(code, year, seq, kind = DEFAULT_KIND) {
  const c = cleanCode(code)
  const mark = kindMark(kind)
  if (!c || !mark || !Number.isInteger(year) || !Number.isInteger(seq) || seq < 1) return null
  return `${c}-${mark}-${String(year % 100).padStart(2, '0')}-${String(seq).padStart(SEQ_DIGITS, '0')}`
}

// Год регистрации — по Москве (договор, заведённый 31 декабря в 23:30 по Москве, — ещё этого года).
export function moscowYear(date = new Date()) {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Moscow', year: 'numeric' }).format(date))
}

// Последний выданный номер по счётчику; counters — строки contract_number_counters { code_key, year, last_number }.
export function lastIssued(counters, key, year) {
  if (!key) return 0
  const row = (counters || []).find((c) => c.code_key === key && Number(c.year) === year)
  return row ? Number(row.last_number) || 0 : 0
}

// Следующий номер объекта по виду договора: { number, code, seq, year, last } или null — у объекта нет кода (или он
// недопустим) либо вид не указан.
export function nextContractNumber(object, counters, year = moscowYear(), kind = DEFAULT_KIND) {
  const code = cleanCode(object?.contract_code)
  const key = counterKey(codeKey(code), kind)
  if (!key) return null
  const last = lastIssued(counters, key, year)
  return { number: formatContractNumber(code, year, last + 1, kind), code, seq: last + 1, year, last }
}

// Номер, введённый вручную, перед записью: что в нём не так по схеме (для одного окна подтверждения).
// Номер не по схеме — свой номер человека, вопросов нет. ownNumber — номер, который у договора уже был (правка):
// его не переспрашиваем. kind не передан — видов в базе нет, по схеме только номера подряда; пустой — вид не указан.
export function manualNumberWarnings({ number, object, counters, ownNumber = null, kind }) {
  const kinds = kind !== undefined
  const parse = (value) => (kinds || parseContractNumber(value) ? parseSchemeNumber(value) : null)
  const p = parse(number)
  if (!p) return []
  const own = ownNumber == null ? null : parse(ownNumber)
  if (own && own.codeKey === p.codeKey && own.kind === p.kind && own.year === p.year && own.seq === p.seq) return []
  const warnings = []
  const objectKey = codeKey(object?.contract_code)
  if (objectKey && objectKey !== p.codeKey) {
    warnings.push(`код в номере не совпадает с кодом объекта «${object.name}» — ${cleanCode(object.contract_code)}`)
  }
  if (kind && p.kind !== kind) {
    warnings.push(`вид в номере (${kindMark(p.kind)} — ${kindLabel(p.kind).toLowerCase()}) не совпадает с видом договора — ${kindLabel(kind).toLowerCase()}`)
  }
  const last = lastIssued(counters, counterKey(p.codeKey, p.kind), p.year)
  const pad = (n) => String(n).padStart(SEQ_DIGITS, '0')
  if (p.seq > last + COUNTER_STEP) {
    warnings.push(`номер идёт далеко вперёд: следующий по счётчику — ${pad(last + 1)}. Счётчик ${p.year} года не сдвинется, `
      + `а номер ${pad(p.seq)} при выдаче будет пропущен — проверьте, нет ли опечатки`)
  } else if (p.seq > last + 1) {
    const skipped = p.seq - last - 1
    warnings.push(`номер идёт не по порядку: следующий по счётчику — ${pad(last + 1)}; `
      + `${skipped === 1 ? `номер ${pad(last + 1)} останется невыданным` : `номера ${pad(last + 1)}–${pad(p.seq - 1)} останутся невыданными`}, `
      + `а счётчик ${p.year} года продолжится с ${pad(p.seq + 1)}`)
  } else if (p.seq <= last) {
    warnings.push(`номер ${pad(p.seq)} уже выдавался: по счётчику ${p.year} года выдано ${pad(1)}–${pad(last)}. `
      + 'Номера не выдаются повторно — проверьте, что это не номер удалённого договора')
  }
  return warnings
}

// Номер присваивает база (миграция 20270431): колонка number_source есть, если её вернула выборка select('*') хотя бы у одного
// документа (как contractDivisionEnabled). Нет — форма и импорт работают, как до миграции.
export const numberAutoEnabled = (docs) => (docs || []).some((d) => d && 'number_source' in d)

// Вид договора есть в базе (миграция 20270431) — тем же способом: колонка contract_kind в выборке.
export const contractKindEnabled = (docs) => (docs || []).some((d) => d && 'contract_kind' in d)

// Номер, присвоенный базой, вписанный администратором или пришедший из заявки, меняет только администратор (проверяет база);
// у договоров, внесённых раньше, и импортированных — все, кто правит реестр.
export const isNumberLocked = (doc) => ['scheme', 'manual', 'request'].includes(doc?.number_source)

// Отказ базы «полный номер уже есть у другого договора» (contracts_number_assign): в тексте — ID этого договора.
export const isNumberRepeat = (err) => err?.code === '23505' && /уже есть у договора ID/.test(String(err?.message || ''))

// Отказ базы «номер по схеме уже занят» (уникальный индекс contracts_scheme_number_uniq).
export function isSchemeNumberTaken(err) {
  if (err?.code !== '23505') return false
  const msg = String(err?.message || '') + String(err?.details || '')
  // Шлюз может отдать сообщение без имени индекса; другая уникальность у договоров — id, display_id и номер ДС внутри
  // договора (uq_contracts_amendment_number), их не путаем.
  return /contracts_scheme_number_uniq/.test(msg) || !/display_id|_pkey|amendment_number/.test(msg)
}

// Код объекта уже занят другим объектом (уникальный индекс objects_contract_code_uniq).
export function isCodeTaken(err) {
  return err?.code === '23505' && /objects_contract_code_uniq|contract_code/.test(String(err?.message || '') + String(err?.details || ''))
}

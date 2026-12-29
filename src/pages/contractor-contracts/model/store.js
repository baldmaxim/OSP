// Акты КС и заявки на материалы просмотра кабинета: живут в черновике просмотра (services/cabinetPreview.js), на сервер не
// пишутся. Формы — §4 и §5а плана. Денег хранилище не считает: снимок строк приходит в presentAct и sendRequest.
// Нет черновика просмотра — действие ничего не делает; предъявленный акт и отправленная заявка не меняются.
//
// Файлы акта и заявки — AttachedFile { id, name, size, file: File }; одинаковые имена получают «(2)», «(3)»… У файла акта, после
// приложения которого изменили объёмы или период, стоят volumesChanged и periodChanged: текст отметки — signedChange.
// addActFiles и addRequestFiles → имена не принятых файлов (больше MAX_FILE_MB); остальные приложены. Отказ показывает экран.
// Время: savedAt, presentedAt, sentAt — местное «ГГГГ-ММ-ДДTЧЧ:ММ» (дата — ruDate(x), время — x.slice(11)).
import { cabinetSandbox } from '../../../services/cabinetPreview.js'
import { periodsFor } from './contracts.js'
import { clock, pad, parseQty, todayIso } from './format.js'

export const MAX_FILE_MB = 50
// Ключ списка договоров в памяти просмотра (contractsData): его пишет data.js, а здесь по нему берётся договор нового акта.
export const CONTRACTS_KEY = 'contracts'

// ── Подписка ────────────────────────────────────────────────────────────────
const listeners = new Set()
export const subscribe = (listener) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const emit = () => listeners.forEach((listener) => listener())

// ── Документы договора ──────────────────────────────────────────────────────
const now = () => {
  const date = new Date()
  return `${todayIso(date)}T${clock(date)}`
}
const NONE = { acts: [], requests: [] }
const draftsOf = (box, contractId) => box.contracts[contractId] || NONE
const nextNumber = (list) => Math.max(0, ...list.map((doc) => doc.number)) + 1

function write(box, contractId, kind, list) {
  box.contracts = { ...box.contracts, [contractId]: { ...draftsOf(box, contractId), [kind]: list } }
  emit()
}

// Правка черновика документа; change → изменяемые поля.
function patch(contractId, kind, number, change) {
  const box = cabinetSandbox()
  if (!box) return
  const list = draftsOf(box, contractId)[kind]
  if (!list.some((doc) => doc.number === number && doc.state === 'draft')) return
  write(box, contractId, kind, list.map((doc) => (doc.number === number ? { ...doc, savedAt: now(), ...change(doc) } : doc)))
}

// Удаляется только черновик.
function remove(contractId, kind, number) {
  const box = cabinetSandbox()
  if (!box) return
  const list = draftsOf(box, contractId)[kind]
  const next = list.filter((doc) => doc.number !== number || doc.state !== 'draft')
  if (next.length !== list.length) write(box, contractId, kind, next)
}

// ── Файлы ───────────────────────────────────────────────────────────────────
function freeName(name, taken) {
  const dot = name.lastIndexOf('.')
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
  let next = name
  for (let n = 2; taken.has(next); n += 1) next = `${stem} (${n})${ext}`
  return next
}

function addFiles(contractId, kind, number, files) {
  if (!cabinetSandbox()) return []
  const list = [...files]
  const fit = list.filter((file) => file.size <= MAX_FILE_MB * 1024 * 1024)
  if (fit.length) {
    patch(contractId, kind, number, (doc) => {
      const taken = new Set(doc.files.map((item) => item.name))
      const added = fit.map((file) => {
        const name = freeName(file.name, taken)
        taken.add(name)
        return { id: crypto.randomUUID(), name, size: file.size, file }
      })
      return { files: [...doc.files, ...added] }
    })
  }
  return list.filter((file) => !fit.includes(file)).map((file) => file.name)
}

const removeFile = (contractId, kind, number, fileId) => patch(contractId, kind, number,
  (doc) => ({ files: doc.files.filter((item) => item.id !== fileId) }))

// ── Акты КС ─────────────────────────────────────────────────────────────────

// «ГГГГ-ММ» → первый и последний день месяца.
function monthBounds(period) {
  const [year, month] = period.split('-').map(Number)
  return { periodFrom: `${period}-01`, periodTo: `${period}-${pad(new Date(year, month, 0).getDate())}` }
}

// → номер черновика акта (он на договоре один: есть — возвращается он), null — нет просмотра или договора.
export function createAct(contractId) {
  const box = cabinetSandbox()
  const contract = box?.contractsData.get(CONTRACTS_KEY)?.value?.find((item) => item.id === contractId)
  if (!contract) return null
  const { acts } = draftsOf(box, contractId)
  const draft = acts.find((act) => act.state === 'draft')
  if (draft) return draft.number
  const number = nextNumber(acts)
  const last = acts.filter((act) => act.state === 'presented').sort((a, b) => a.number - b.number).at(-1)
  const [period] = periodsFor(contract, { lastPeriod: last?.periodFrom.slice(0, 7) || null }, null)
  write(box, contractId, 'acts', [...acts, {
    number, state: 'draft', ...monthBounds(period), input: {}, sources: {}, formed: false, files: [], savedAt: now(),
  }])
  return number
}

// Подписанный скан после правки остаётся при акте и предъявить не мешает, но получает отметку (решение 29.12). Отметку снимает
// только удаление файла; приложенный позже её не имеет.
const restated = (files, changed, mark) => (changed ? files.map((item) => ({ ...item, [mark]: true })) : files)
// Тот же объём, записанный иначе («5» и «5,0», пусто и «0»), — не изменение.
const sameQty = (a, b) => Object.is(parseQty(a), parseQty(b))

// Новые объёмы или период — прежние КС-2 и КС-3 больше не подходят (formed: false).
export const setActPeriod = (contractId, number, period) => patch(contractId, 'acts', number, (act) => {
  const bounds = monthBounds(period)
  return { ...bounds, formed: false, files: restated(act.files, bounds.periodFrom !== act.periodFrom, 'periodChanged') }
})

// Объём, введённый руками: отметка «из файла» с этой строки снимается.
export const setActQty = (contractId, number, rowId, text) => patch(contractId, 'acts', number, (act) => {
  const sources = { ...act.sources }
  delete sources[rowId]
  const files = restated(act.files, !sameQty(act.input[rowId], text), 'volumesChanged')
  return { input: { ...act.input, [rowId]: text }, sources, formed: false, files }
})

// Объёмы целиком из загруженной КС-2.
export const setActInput = (contractId, number, input) => patch(contractId, 'acts', number, (act) => {
  const changed = Object.keys({ ...act.input, ...input }).some((rowId) => !sameQty(act.input[rowId], input[rowId]))
  return {
    input: { ...input }, sources: Object.fromEntries(Object.keys(input).map((rowId) => [rowId, 'xlsx'])), formed: false,
    files: restated(act.files, changed, 'volumesChanged'),
  }
})

export const formAct = (contractId, number) => patch(contractId, 'acts', number, () => ({ formed: true }))
export const addActFiles = (contractId, number, files) => addFiles(contractId, 'acts', number, files)
export const removeActFile = (contractId, number, fileId) => removeFile(contractId, 'acts', number, fileId)

// lines — derived.actLines(act): дальше акт читается только из этого снимка.
export const presentAct = (contractId, number, lines) => patch(contractId, 'acts', number, () => ({
  state: 'presented', lines: lines.map((line) => ({ ...line })), input: undefined, sources: undefined, presentedAt: now(),
}))

export const deleteAct = (contractId, number) => remove(contractId, 'acts', number)

// ── Заявки на материалы ─────────────────────────────────────────────────────

// → номер новой заявки, null — нет просмотра.
export function createRequest(contractId) {
  const box = cabinetSandbox()
  if (!box) return null
  const { requests } = draftsOf(box, contractId)
  const number = nextNumber(requests)
  write(box, contractId, 'requests', [...requests, { number, state: 'draft', way: null, fields: {}, input: {}, files: [], savedAt: now() }])
  return number
}

export const setRequestWay = (contractId, number, way) => patch(contractId, 'requests', number, () => ({ way }))
export const setRequestField = (contractId, number, key, value) => patch(contractId, 'requests', number,
  (request) => ({ fields: { ...request.fields, [key]: value } }))
export const setRequestQty = (contractId, number, rowId, text) => patch(contractId, 'requests', number,
  (request) => ({ input: { ...request.input, [rowId]: text } }))
export const addRequestFiles = (contractId, number, files) => addFiles(contractId, 'requests', number, files)
export const removeRequestFile = (contractId, number, fileId) => removeFile(contractId, 'requests', number, fileId)

// lines — derived.requestLines(request).
export const sendRequest = (contractId, number, lines) => patch(contractId, 'requests', number, () => ({
  state: 'sent', lines: lines.map((line) => ({ ...line })), input: undefined, sentAt: now(),
}))

export const deleteRequest = (contractId, number) => remove(contractId, 'requests', number)

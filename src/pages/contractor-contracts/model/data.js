// Договоры, ПДЦ и списки файлов раздела с памятью на время просмотра (§3.2, §5а). Запросы — services/contractorContracts.js,
// память — черновик просмотра: его объект берётся в начале чтения, ответ пишется только в него, а экран узнаёт об ответе, только
// если это всё ещё текущий черновик. Ошибка не запоминается: «Повторить» и новое открытие экрана читают заново.
// Все результаты стабильны: тот же объект, пока ничего не изменилось.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { cabinetSandbox } from '../../../services/cabinetPreview.js'
import { loadContractFiles, loadContracts, loadPdc } from '../../../services/contractorContracts.js'
import { buildContracts } from './contracts.js'
import { buildPart } from './pdc.js'
import { CONTRACTS_KEY, emit, subscribe } from './store.js'

const entryOf = (box, key) => box?.contractsData.get(key) || null

// Читает ключ, если его ещё не читали или прошлое чтение не удалось: двое спросивших получают одно чтение.
function read(box, key, load) {
  if (!box) return
  const known = entryOf(box, key)
  if (known && known.status !== 'error') return
  const put = (status, value = null, error = null) => {
    box.contractsData.set(key, { status, value, error })
    if (cabinetSandbox() === box) emit()
  }
  put('loading')
  load().then((value) => put('ready', value), (error) => {
    console.warn('Договоры: чтение не удалось', key, error)
    put('error', null, error)
  })
}

// ПДЦ читаются не больше чем по три сразу — на всех, кто спрашивает.
const PDC_AT_ONCE = 3
const waiting = []
let reading = 0
function takeTurn() {
  while (reading < PDC_AT_ONCE && waiting.length) {
    reading += 1
    waiting.shift()().finally(() => {
      reading -= 1
      takeTurn()
    })
  }
}
const inTurn = (task) => new Promise((resolve, reject) => {
  waiting.push(() => task().then(resolve, reject))
  takeTurn()
})

const readContracts = (box) => read(box, CONTRACTS_KEY, async () => buildContracts(await loadContracts(box.cp)))
// Черновик сменили, пока ПСДЦ ждала очереди, — читать её уже некому.
const readPdc = (box, psdcId, compare) => read(box, `pdc:${psdcId}`,
  () => inTurn(async () => (cabinetSandbox() === box ? loadPdc(psdcId, compare) : null)))
const readFiles = (box, contractId, docIds) => read(box, `files:${contractId}`, () => loadContractFiles(docIds.split(',')))

const NO_CONTRACTS = []
const NO_FILES = []
const NO_DRAFTS = {}

// → { status: 'loading' | 'error' | 'ready', contracts, error, retry }
export function useContracts(cpId) {
  const current = cabinetSandbox()
  const box = current?.cp === cpId ? current : null
  const entry = useSyncExternalStore(subscribe, () => entryOf(box, CONTRACTS_KEY))
  useEffect(() => { readContracts(box) }, [box])
  return useMemo(() => ({
    status: entry?.status || 'loading',
    contracts: entry?.value || NO_CONTRACTS,
    error: entry?.error || null,
    retry: () => readContracts(box),
  }), [entry, box])
}

const pdcRefs = (contract) => contract.refs.filter((ref) => ref.psdcId)

const built = new WeakMap() // ref → { pdc, part }
function partOf(ref, pdc) {
  let known = built.get(ref)
  if (known?.pdc !== pdc) built.set(ref, known = { pdc, part: buildPart(ref, pdc) })
  return known.part
}

const views = new WeakMap() // contract → { box, entries, view }
function viewOf(box, contract) {
  const refs = pdcRefs(contract)
  const entries = refs.map((ref) => entryOf(box, `pdc:${ref.psdcId}`))
  const known = views.get(contract)
  if (known && known.box === box && entries.every((entry, i) => entry === known.entries[i])) return known.view
  const failed = entries.find((entry) => entry?.status === 'error')
  const status = entries.some((entry) => !entry || entry.status === 'loading') ? 'loading' : failed ? 'error' : 'ready'
  const view = {
    status,
    parts: status === 'ready' ? refs.map((ref, i) => partOf(ref, entries[i].value)) : null,
    error: status === 'error' ? failed.error : null,
    retry: () => refs.forEach((ref) => readPdc(box, ref.psdcId, !!ref.changeNumber)),
  }
  views.set(contract, { box, entries, view })
  return view
}

const maps = new WeakMap() // массив договоров → Map
function partsMap(box, contracts) {
  const current = contracts.map((contract) => viewOf(box, contract))
  let map = maps.get(contracts)
  if (!map || !contracts.every((contract, i) => map.get(contract.id) === current[i])) {
    maps.set(contracts, map = new Map(contracts.map((contract, i) => [contract.id, current[i]])))
  }
  return map
}

// ПДЦ договоров → Map(contract.id → { status, parts, error, retry }); parts — части refs с psdcId по порядку (их нет — []),
// пока не прочитаны все — null.
export function useParts(contracts) {
  const box = cabinetSandbox()
  // Зависимость — что читать, а не массив: новый массив с теми же договорами не повторяет по кругу неудавшееся чтение.
  const wanted = contracts.flatMap(pdcRefs).map((ref) => `${ref.psdcId}:${ref.changeNumber ? 1 : 0}`).join(',')
  useEffect(() => {
    for (const item of wanted ? wanted.split(',') : []) {
      const [psdcId, compare] = item.split(':')
      readPdc(box, psdcId, compare === '1')
    }
  }, [box, wanted])
  return useSyncExternalStore(subscribe, () => partsMap(box, contracts))
}

// Файлы договора и его видимых ДС → { status, files, error, retry }
export function useFiles(contract) {
  const box = cabinetSandbox()
  const { id } = contract
  const docIds = contract.docs.map((doc) => doc.id).join(',')
  const entry = useSyncExternalStore(subscribe, () => entryOf(box, `files:${id}`))
  useEffect(() => { readFiles(box, id, docIds) }, [box, id, docIds])
  return useMemo(() => ({
    status: entry?.status || 'loading',
    files: entry?.value || NO_FILES,
    error: entry?.error || null,
    retry: () => readFiles(box, id, docIds),
  }), [entry, box, id, docIds])
}

// → { [contractId]: { acts, requests } }
export const useDrafts = () => useSyncExternalStore(subscribe, () => cabinetSandbox()?.contracts || NO_DRAFTS)

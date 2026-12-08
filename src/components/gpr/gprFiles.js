// Вкладка «ГПР»: поиск повторов выбранного файла (service gprEdit.js читает кандидатов, gprEditModel.js сверяет и описывает).
import { createCardDocument, fileDigest, loadCardDocuments, loadFileUseLookups, loadSameSizeFiles } from '../../services/gprEdit'
import { describeFileUse, newDocPlan, sameFileRows } from './gprEditModel'

// Повторы файла среди файлов объекта и (если переданы id договоров — при праве «Договоры») файлов его договоров.
// → { sha, items: [{ kind: 'doc'|'other', where, file, doc? }] }: doc — подписанный файл документа карточки (копию не создаём: предлагается выбрать
// этот документ); other — «Такой файл уже есть в …», копию загрузить можно.
export async function findDuplicates({ objectId, file, docs, contractIds = [], contractLabels = new Map() }) {
  const sha = await fileDigest(file)
  const owners = [{ type: 'object', ids: [objectId] }]
  if (contractIds.length) owners.push({ type: 'contract', ids: contractIds })
  const found = sameFileRows(await loadSameSizeFiles(owners, file.size), { sha, name: file.name, size: file.size })
  if (!found.length) return { sha, items: [] }
  const lookups = await loadFileUseLookups(objectId, found.map((m) => m.file.id))
  return { sha, items: found.map((m) => describeFileUse(m, { docs, contractLabels, ...lookups })) }
}

// Повторы среди файлов одного договора (основание договора подряда).
export async function findContractDuplicates({ contractId, file }) {
  const sha = await fileDigest(file)
  const found = sameFileRows(await loadSameSizeFiles([{ type: 'contract', ids: [contractId] }], file.size), { sha, name: file.name, size: file.size })
  return { sha, items: found.map((m) => ({ kind: 'other', where: 'файлах этого договора', file: m.file })) }
}

// Документ карточки по выбору окна. Выбран существующий — его id. Новый — создаётся один раз (created[slot] запоминает id: повтор после
// отказа функции графика берёт тот же документ, а не создаёт второй). kind: 'sheets' | 'basis'; choice — состояние GprDocPicker.
export async function ensureDocument({ objectId, kind, choice, created, slot, onProgress = null }) {
  if ((kind === 'basis' ? choice.mode === 'existing' : choice.mode === 'doc')) return choice.docId
  if (created[slot]) return created[slot]
  const documents = await loadCardDocuments(objectId)
  const plan = newDocPlan(kind, documents, choice)
  if (plan.error) throw new Error(plan.error)
  onProgress?.(kind === 'basis' ? 'Добавляем ДС в «Документы»…' : 'Добавляем документ в «Документы»…')
  const made = await createCardDocument({ objectId, documents, plan, file: choice.file })
  created[slot] = made.id
  return made.id
}

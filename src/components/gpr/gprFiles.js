// Вкладка «ГПР»: поиск повторов выбранного файла (service gprEdit.js читает кандидатов, gprEditModel.js сверяет и описывает).
import { gprErrorText } from '../../services/gpr'
import { createCardDocument, fileDigest, loadCardDocuments, loadFileUseLookups, loadSameSizeFiles, removeFiles } from '../../services/gprEdit'
import { basisDocChoices, describeFileUse, docLabel, newDocPlan, sameFileRows } from './gprEditModel'

// Повторы файла среди файлов объекта и (если переданы id договоров — при праве «Договоры») файлов его договоров.
// → { sha, items: [{ kind: 'doc'|'other', where, file, doc? }] }: doc — подписанный файл документа карточки (копию не создаём: предлагается выбрать
// этот документ); other — «Такой файл уже есть в …», копию загрузить можно.
// kind — для чего файл: 'basis' (ДС): подписанный файл документа, который не ДС и не приложение к ДС, выбрать нельзя — это «Такой файл уже есть в «…» (это не ДС)», копия разрешена.
export async function findDuplicates({ objectId, file, docs, kind = 'sheets', contractIds = [], contractLabels = new Map() }) {
  const sha = await fileDigest(file)
  const owners = [{ type: 'object', ids: [objectId] }]
  if (contractIds.length) owners.push({ type: 'contract', ids: contractIds })
  const found = sameFileRows(await loadSameSizeFiles(owners, file.size), { sha, name: file.name, size: file.size })
  if (!found.length) return { sha, items: [] }
  const lookups = await loadFileUseLookups(objectId, found.map((m) => m.file.id))
  const usable = new Set(basisDocChoices(docs).map((c) => c.doc.id))
  const items = found.map((m) => {
    const item = describeFileUse(m, { docs, contractLabels, ...lookups })
    return kind === 'basis' && item.kind === 'doc' && !usable.has(item.doc.id) ? { kind: 'other', where: `«${docLabel(item.doc)}» (это не ДС)`, file: item.file } : item
  })
  return { sha, items }
}

// Повторы среди файлов одного договора (основание договора подряда).
export async function findContractDuplicates({ contractId, file }) {
  const sha = await fileDigest(file)
  const found = sameFileRows(await loadSameSizeFiles([{ type: 'contract', ids: [contractId] }], file.size), { sha, name: file.name, size: file.size })
  return { sha, items: found.map((m) => ({ kind: 'other', where: 'файлах этого договора', file: m.file })) }
}

// Документ карточки по выбору окна. Выбран существующий — его id. Новый — создаётся; created[slot] = { id, file, name, number, date } запоминает созданное:
// повторная отправка с тем же файлом и теми же реквизитами берёт этот документ, а другой файл или другой номер создаёт новый документ (молча взять прежний нельзя).
// kind: 'sheets' | 'basis'; choice — состояние GprDocPicker; onCreated — документ появился в карточке (вкладка «Документы» перечитывается).
export async function ensureDocument({ objectId, kind, choice, created, slot, onProgress = null, onCreated = null }) {
  if ((kind === 'basis' ? choice.mode === 'existing' : choice.mode === 'doc')) return choice.docId
  const prev = created[slot]
  if (prev && prev.file === choice.file && prev.name === choice.name && prev.number === choice.number && prev.date === choice.date) return prev.id
  const documents = await loadCardDocuments(objectId)
  const plan = newDocPlan(kind, documents, choice)
  if (plan.error) throw new Error(plan.error)
  onProgress?.(kind === 'basis' ? 'Добавляем ДС в «Документы»…' : 'Добавляем документ в «Документы»…')
  const made = await createCardDocument({ objectId, documents, plan, file: choice.file })
  created[slot] = { id: made.id, file: choice.file, name: choice.name, number: choice.number, date: choice.date }
  onCreated?.()
  return made.id
}

// Загруженные в окне файлы (листы, файл-основание договора) после сбоя вызова записи. Определённый отказ базы (код GP… или ответ 4xx) — записи нет, файлы убираем.
// Результат неизвестен (обрыв сети, 5xx, тайм-аут шлюза: транзакция могла завершиться, и ссылки на файлы вот-вот появятся) — файлы НЕ удаляем вовсе, даже если
// на них пока нет ссылок: потеря данных хуже лишнего файла. unsure — результат неизвестен.
export async function discardUploads(rows, { unsure }) {
  if (unsure || !rows?.length) return
  await removeFiles(rows)
}

// Текст при неизвестном результате записи; files — в окне уже загружены файлы (они сохранены).
export const unsureMessage = (error, { files = false } = {}) => `${gprErrorText(error)}. Ответ сервера не получен: запись могла пройти. Обновите вкладку и проверьте${files ? '; загруженные файлы сохранены' : ''}.`

// Хеш корпуса документов заявки ДП/ДС (corpusHash) для журнала обработки ИИ (docs/DOC_REVIEW_API.md, разд. 7).
//
//   corpusHash = SHA-256(UTF-8(JCS({ "schema": 1, "files": [ … ] }))), 64 знака в нижнем регистре (stateHash из docReviewHash.js).
//
// Корпус — файлы, которые программа на ПК раскладывает в папку заявки: файлы пакета заявки (разделы 1–3: черновики обсуждения в пакет
// не входят) и файлы записей реестра раздела 5 — запись заявки (request.contractId) и цепочка parentId до основного договора. Это та же
// цепочка, что строит программа 1.0.0 без настройки registry.allDs (clients/doc-sync/lib/registry.js, chain): записи семьи вне цепочки
// корпус не меняют. Цепочка обрывается на записи, которой нет в охвате выгрузки (нет её пакета), на повторе (петля) и на 64-й записи.
//
// Элемент files: { section, recordId, id, name, size, sha256 }:
//   section  — concept | uploads | chat (файл заявки по категории, как sectionOf программы на ПК, clients/doc-sync/lib/layout.js)
//              или registry (файл записи реестра);
//   recordId — UUID записи реестра у registry, иначе null;
//   id, name, size, sha256 — как у файла в пакете (files[]); size и sha256 бывают null, и null входит в хеш (решение Р8 от 22.12.2026:
//              появление sha256 после пересчёта — новая версия корпуса).
// Порядок — section, recordId (null — пустая строка), id; сравнение по кодовым единицам, не по локали.
//
// Хеш не зависит от карточки заявки, сообщений без вложений, истории, описаний файлов, реквизитов записей реестра и от журнала обработки:
// журнал хранится отдельно и ни в corpusHash, ни в hash пакетов не входит. Поле schema — версия этого правила, а не пакета: правило
// меняется только с новой версией.
//
// Единственное место правила: индекс и пакет заявки (docReviewData.js) считают corpusHash здесь, поэтому они совпадают по построению;
// corpusFromPackages повторяет расчёт «как на ПК» — из пакета заявки и пакетов записей реестра.
import { stateHash } from './docReviewHash.js'

export const CORPUS_SCHEMA = 1
// Предел длины цепочки — как MAX_CHAIN программы на ПК (clients/doc-sync/lib/registry.js).
export const MAX_CHAIN = 64
export const CATEGORY_CONCEPT = 'doc_check_concept_agreement'
export const CATEGORY_CHAT = 'doc_check_chat'
export const CORPUS_HASH_RE = /^[0-9a-f]{64}$/

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

// Раздел папки заявки по категории файла.
export const sectionOf = (file) => (file?.category === CATEGORY_CONCEPT ? 'concept' : file?.category === CATEGORY_CHAT ? 'chat' : 'uploads')

// Цепочка записей реестра от startId вверх по parentId: [запись, родитель, …, основной договор]. byId — Map id → { parentId } записей охвата;
// запись вне охвата (нет в byId), повтор и предел MAX_CHAIN обрывают цепочку.
export function registryChain(startId, byId) {
  const out = []
  const seen = new Set()
  for (let cur = startId ?? null; cur && byId.has(cur) && !seen.has(cur) && out.length < MAX_CHAIN; cur = byId.get(cur)?.parentId ?? null) {
    seen.add(cur)
    out.push(cur)
  }
  return out
}

const entry = (section, recordId, file) => ({
  section,
  recordId,
  id: file.id,
  name: file.name,
  size: file.size ?? null,
  sha256: file.sha256 ?? null,
})

// Корпус: requestFiles — files[] пакета заявки; records — записи цепочки [{ id, files }] (files — как files[] пакета записи).
export function corpusOf({ requestFiles = [], records = [] } = {}) {
  const files = []
  for (const file of requestFiles) files.push(entry(sectionOf(file), null, file))
  for (const record of records) for (const file of record.files || []) files.push(entry('registry', record.id, file))
  files.sort((a, b) => cmp(a.section, b.section) || cmp(a.recordId ?? '', b.recordId ?? '') || cmp(a.id, b.id))
  return { schema: CORPUS_SCHEMA, files }
}

export const corpusHashOf = (corpus) => stateHash(corpus)

// Отпечаток состава документов для пометки «Документы изменились после анализа» (docs/DOC_CHECK_AI.md, разд. 1): тройки (раздел, ID
// записи реестра, ID файла) без раздела обсуждения. Имена, размеры и sha256 не входят: досчитанный sha256 и вложения обсуждения
// пометку не дают. Порядок — тот же, что у корпуса.
export const docsHashOf = (corpus) => stateHash({ schema: CORPUS_SCHEMA,
  files: corpus.files.filter((f) => f.section !== 'chat').map((f) => [f.section, f.recordId, f.id]) })

// Расчёт «как на ПК»: пакет заявки и пакеты записей реестра (contractPackageOf(id) → пакет или null/undefined, как GET /contracts/{id}).
// Цепочка — по contract.parentId принятых пакетов, от request.contractId.
export function corpusFromPackages(requestPackage, contractPackageOf) {
  const byId = new Map()
  const packages = new Map()
  for (let cur = requestPackage?.request?.contractId ?? null, steps = 0; cur && !packages.has(cur) && steps < MAX_CHAIN; steps += 1) {
    const pkg = contractPackageOf(cur)
    if (!pkg) break
    packages.set(cur, pkg)
    byId.set(cur, { parentId: pkg.contract?.parentId ?? null })
    cur = pkg.contract?.parentId ?? null
  }
  const chain = registryChain(requestPackage?.request?.contractId ?? null, byId)
  return corpusOf({ requestFiles: requestPackage?.files || [], records: chain.map((id) => ({ id, files: packages.get(id).files })) })
}

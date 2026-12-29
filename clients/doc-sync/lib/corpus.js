// Отпечаток версии документов заявки (corpusHash), посчитанный на ПК из принятых пакетов. Правило задано сервером
// (server/osp-api/src/lib/docReviewCorpus.js, corpusFromPackages); своя копия нужна потому, что программа не может грузить
// модули сервера. Расхождение копий ловит тест tests/doc-sync/corpus.test.mjs.
//
// Корпус — файлы пакета заявки (разделы 1–3) и файлы записей реестра по цепочке от request.contractId вверх по parentId.
// Цепочка обрывается на записи без пакета, на повторе и на 64-й записи. Элемент: { section, recordId, id, name, size, sha256 },
// порядок — section, recordId, id по кодовым единицам.
import { stateHash } from './hash.js'
import { sectionOf } from './layout.js'
import { MAX_CHAIN } from './registry.js'

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const entry = (section, recordId, file) => ({ section, recordId, id: file.id, name: file.name, size: file.size ?? null, sha256: file.sha256 ?? null })

// contractPackageOf(id) -> Promise<пакет записи реестра или null>: null — записи нет в выгрузке.
export async function corpusFromPackages(requestPackage, contractPackageOf) {
  const records = []
  const seen = new Set()
  for (let cur = requestPackage?.request?.contractId ?? null; cur && !seen.has(cur) && records.length < MAX_CHAIN;) {
    const pkg = await contractPackageOf(cur)
    if (!pkg) break
    seen.add(cur)
    records.push({ id: cur, files: pkg.files ?? [] })
    cur = pkg.contract?.parentId ?? null
  }
  const files = (requestPackage?.files ?? []).map((file) => entry(sectionOf(file), null, file))
  for (const record of records) for (const file of record.files) files.push(entry('registry', record.id, file))
  files.sort((a, b) => cmp(a.section, b.section) || cmp(a.recordId ?? '', b.recordId ?? '') || cmp(a.id, b.id))
  return { schema: 1, files }
}

export const corpusHashOf = (corpus) => stateHash(corpus)

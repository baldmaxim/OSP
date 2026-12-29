// Раздел «5. Основания и согласования» — зеркало записей реестра договоров (ТЗ, п. 5.5, 5.6).
//
// Для заявки с `contractId` показывается её собственная запись и цепочка `parentId` до основного договора; при настройке
// `registry.allDs` — ещё и все записи с тем же основным договором (`rootId`). Папка записи —
// `<ДП | ДС> № <номер> от <ДД.ММ.ГГГГ> (ID <displayId>)` (layout.js: registryRecordFolderName). Внутри — файлы записи (все
// категории; скачиваются один раз по SHA-256 и копируются в каждую папку заявки, где запись показана: общий механизм повторного
// использования apply.js) и «0. Запись реестра.md» (реквизиты, ссылка на реестр, приложения по порядку, перечень файлов).
//
// Записи реестра цикл обрабатывает раньше заявок (cycle.js), поэтому раздел заявки строится из уже принятых пакетов; изменение
// пакета записи обновляет раздел во ВСЕХ заявках, где она показана, в том же цикле (apply.js, applyContract). Папки записей,
// которые больше не связаны с заявкой, переносятся по файлам в «9. Редакции\Прежние связи с реестром\»; ничего не удаляется.
//
// Здесь — граф записей в памяти (кто чей родитель, в каких заявках показана запись) и разметка «0. Запись реестра.md».
// Путь к диску и скачивание — в apply.js.
import { contractKindLabel, contractLabel } from './layout.js'
import { formatCalendarDate, formatDate, formatDateTime } from './util.js'
import { bytes, cell, contractLink, oneLine, quote, requestLink, stateText, value } from './render.js'

export const MAX_CHAIN = 64

export function createRegistryIndex() {
  const contracts = new Map() // id -> { id, displayId, parentId, rootId }
  const children = new Map() // parentId -> Set(id)
  const byRoot = new Map() // rootId (или сама запись, если она основной договор) -> Set(id) всех записей семьи
  const requestsByContract = new Map() // contractId -> Set(requestId): заявка ссылается на запись (request.contractId)
  const contractOfRequest = new Map() // requestId -> contractId
  const shownIn = new Map() // contractId -> Set(requestId): запись показана в разделе 5 заявки

  const forget = (id) => {
    const old = contracts.get(id)
    if (!old) return
    children.get(old.parentId)?.delete(id)
    byRoot.get(old.rootId ?? id)?.delete(id)
  }
  const add = (map, key, value) => {
    if (!map.has(key)) map.set(key, new Set())
    map.get(key).add(value)
  }

  const rootOf = (id) => {
    const c = contracts.get(id)
    return c ? (c.rootId ?? id) : id
  }

  // Цепочка от записи вверх до основного договора: [запись, родитель, …, основной договор]. Неизвестный родитель и петля обрывают её.
  function chain(id) {
    const out = []
    const seen = new Set()
    for (let cur = id; cur && !seen.has(cur) && out.length < MAX_CHAIN; cur = contracts.get(cur)?.parentId ?? null) {
      seen.add(cur)
      out.push(cur)
    }
    return out
  }

  const family = (rootId) => [...(byRoot.get(rootId) ?? [])]

  return {
    contracts,
    // Пакет записи реестра принят (или перечитан): граф обновляется.
    setContract(pkg) {
      const c = pkg?.contract
      if (!c?.id) return
      forget(c.id)
      contracts.set(c.id, { id: c.id, displayId: c.displayId, parentId: c.parentId ?? null, rootId: c.rootId ?? null })
      if (c.parentId) add(children, c.parentId, c.id)
      add(byRoot, c.rootId ?? c.id, c.id)
      // Основной договор входит в свою семью, даже если у него нет потомков.
      if (c.rootId) add(byRoot, c.rootId, c.rootId)
    },
    setRequestContract(requestId, contractId) {
      const old = contractOfRequest.get(requestId)
      if (old === (contractId ?? null)) return
      if (old) requestsByContract.get(old)?.delete(requestId)
      if (contractId) {
        add(requestsByContract, contractId, requestId)
        contractOfRequest.set(requestId, contractId)
      } else contractOfRequest.delete(requestId)
    },
    setShown(requestId, ids) {
      const next = new Set(ids)
      for (const [cid, set] of shownIn) if (!next.has(cid)) set.delete(requestId)
      for (const cid of next) add(shownIn, cid, requestId)
    },
    chain,
    rootOf,
    family,
    // Записи, которые показываются в разделе 5 заявки с этой записью реестра: собственная, цепочка до основного договора
    // и (allDs) все записи семьи — в порядке показа.
    shownFor(contractId, allDs) {
      const out = [...chain(contractId)]
      if (allDs) {
        const rest = family(rootOf(contractId)).filter((id) => !out.includes(id))
        rest.sort((a, b) => (contracts.get(a)?.displayId ?? 0) - (contracts.get(b)?.displayId ?? 0) || (a < b ? -1 : 1))
        out.push(...rest)
      }
      return out
    },
    // Заявки, раздел 5 которых зависит от записи: у кого она в цепочке или (allDs) в семье, и те, где она показана сейчас.
    affectedRequests(contractId, allDs) {
      const out = new Set(shownIn.get(contractId) ?? [])
      const ids = new Set()
      if (allDs) for (const id of family(rootOf(contractId))) ids.add(id)
      else {
        const stack = [contractId]
        while (stack.length) {
          const id = stack.pop()
          if (ids.has(id)) continue
          ids.add(id)
          for (const child of children.get(id) ?? []) stack.push(child)
        }
      }
      ids.add(contractId)
      for (const id of ids) for (const requestId of requestsByContract.get(id) ?? []) out.add(requestId)
      return out
    },
  }
}

// Строки перечня файлов записи: файлы пакета записи по порядку, затем исчезнувшие с портала.
function fileRowsOf(pkg, layout, contractId) {
  const recs = layout?.files ?? {}
  const inPackage = new Set()
  const rows = []
  for (const f of pkg.files ?? []) {
    inPackage.add(f.id)
    rows.push({ id: f.id, name: f.name, size: f.size, declared: f.sha256 ?? null, rec: recs[f.id] ?? null, gone: null })
  }
  const gone = Object.entries(recs).filter(([id, rec]) => rec.reg === contractId && !inPackage.has(id) && rec.goneAt && !rec.unlinked)
    .sort(([ai, a], [bi, b]) => (a.goneAt < b.goneAt ? -1 : a.goneAt > b.goneAt ? 1 : ai < bi ? -1 : 1))
  for (const [id, rec] of gone) rows.push({ id, name: rec.name, size: rec.size ?? null, declared: rec.declared ?? null, rec, gone: rec.goneAt })
  return rows
}

// «0. Запись реестра.md»: реквизиты (без сумм), ссылка на реестр, приложения по порядку, файлы с состояниями. Чистая функция:
// тот же вход — тот же результат (без времени формирования). displayIdOf — подпись связанной записи по ID (или null).
export function renderRegistryRecord({ pkg, layout, folder = '', requestFolder = '', requestId = null, displayIdOf = () => null }) {
  const c = pkg.contract
  const lines = [`# Запись реестра: ${contractLabel(c)}`, '']
  lines.push('*Файл формирует программа выгрузки и перезаписывает при изменении записи. Свои заметки держите в файлах с другими именами.*', '')
  if (c.deletedAt) lines.push(`- **Запись удалена на портале ${formatDate(c.deletedAt)}**`, '')
  const related = (id) => (id ? `ID ${displayIdOf(id) ?? id}` : null)
  lines.push('## Реквизиты', '', '| Поле | Значение |', '|---|---|')
  const rows = [
    ['ID записи', c.displayId],
    ['Ссылка на реестр', contractLink(c.displayId)],
    ['Вид записи', `${contractKindLabel(c.type)} (${c.type})`],
    ['Статус', c.status],
    ['Номер', c.number],
    ['Дата', c.date ? formatCalendarDate(c.date) : null],
    ['Предмет', c.subject],
    ['Контрагенты', (c.counterparties ?? []).map((x) => `${x.name}${x.inn ? `, ИНН ${x.inn}` : ''}`).join('; ')],
    ['Основной договор', related(c.rootId)],
    ['Родитель', related(c.parentId)],
    ['Заявка', requestId ? requestLink(requestId) : (c.requestId ? requestLink(c.requestId) : null)],
    ['Тендер', c.tenderId],
    ['Принята', c.acceptedDate ? formatCalendarDate(c.acceptedDate) : null],
    ['Подписана', c.signedDate ? formatCalendarDate(c.signedDate) : null],
    ['Создана', c.createdAt ? formatDateTime(c.createdAt) : null],
    ['Удалена', c.deletedAt ? formatDateTime(c.deletedAt) : null],
  ]
  for (const [name, v] of rows) lines.push(`| ${name} | ${cell(value(v))} |`)
  lines.push('')

  lines.push('## Приложения', '')
  const appendices = pkg.appendices ?? []
  if (!appendices.length) lines.push('Приложений нет.', '')
  else {
    appendices.forEach((a, index) => {
      const marks = [a.number ? `№ ${a.number}` : null, a.approvedObject ? 'согласовано объектом' : null, a.approvedCounterparty ? 'согласовано контрагентом' : null].filter(Boolean)
      lines.push(`${index + 1}. ${oneLine(a.name) || '—'}${marks.length ? ` (${marks.join('; ')})` : ''}`)
      if (a.notes) lines.push(quote(a.notes).replace(/^/gm, '   '))
    })
    lines.push('')
  }

  lines.push('## Файлы', '')
  const fileList = fileRowsOf(pkg, layout, c.id)
  if (!fileList.length) lines.push('Файлов нет.', '')
  else {
    lines.push('| ID | Файл | Размер | SHA-256 | Состояние |', '|---|---|---|---|---|')
    for (const row of fileList) {
      const rec = row.rec
      // Путь показывается от папки записи, а если файл лежит вне её (ушёл в «9. Редакции») — от папки заявки.
      const inside = (base) => rec?.path && base && rec.path.startsWith(`${base}/`) ? rec.path.slice(base.length + 1) : null
      const where = inside(folder) ?? inside(requestFolder) ?? rec?.path ?? null
      lines.push(`| ${row.id} | ${cell(where ?? row.name)} | ${cell(bytes(rec?.size ?? row.size))} | ${cell(rec?.sha256 ?? row.declared ?? 'не посчитан')} | ${cell(stateText(row))} |`)
    }
    lines.push('')
  }
  return `${lines.join('\n').replace(/\n+$/, '')}\n`
}

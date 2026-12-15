// Команда `doc-sync objects`: объекты из буфера — ID, наименование и папка, в которую программа кладёт заявки этого
// объекта сейчас (ТЗ, п. 5.1; план, п. 6.3, шаг 6). Названия папок («1. Кинг») задаёт владелец в `objectFolders` настроек:
// в портале порядкового номера и короткого имени объекта нет. Объект без записи в таблице получает папку по
// наименованию из API — такой строке в выводе подписано «по наименованию».
import { sanitizeName } from './layout.js'

// Объекты принятых заявок: [{ id, name, requests, folder, source }], по наименованию, затем по ID.
// source: 'настройки' — имя папки взято из objectFolders; 'по наименованию' — записи в таблице нет.
export async function listObjects({ config, buffer }) {
  const found = new Map()
  for (const entity of buffer.listEntities('request')) {
    const object = (await buffer.readEntity('request', entity.id))?.package?.request?.object
    if (!object?.id) continue
    const known = found.get(object.id) ?? { id: object.id, name: object.name ?? '', requests: 0 }
    known.requests += 1
    if (object.name) known.name = object.name
    found.set(object.id, known)
  }
  const configured = config.objectFolders ?? {}
  return [...found.values()]
    .map((o) => {
      const own = configured[String(o.id).toLowerCase()]
      return { ...o, folder: own ?? sanitizeName(o.name || o.id, { file: false }), source: own ? 'настройки' : 'по наименованию' }
    })
    .sort((a, b) => (a.name === b.name ? (a.id < b.id ? -1 : 1) : a.name < b.name ? -1 : 1))
}

export function formatObjects(objects) {
  if (!objects.length) return 'В буфере нет заявок с объектами. Выполните once или дождитесь первого цикла run.\n'
  const lines = ['ID\tНаименование\tПапка\tИсточник папки\tЗаявок']
  for (const o of objects) lines.push(`${o.id}\t${o.name}\t${o.folder}\t${o.source}\t${o.requests}`)
  const missing = objects.filter((o) => o.source !== 'настройки').length
  if (missing) lines.push('', `Для ${missing} объект(ов) папка не задана: впишите ID и имя папки в objectFolders настроек, и следующий цикл перенесёт содержимое по файлам.`)
  return `${lines.join('\n')}\n`
}

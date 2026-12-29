// Чтение и запись zip-архивов без внешних утилит и библиотек (только zlib). Нужны сборке (build.js): достать node.exe из
// официального архива Node.js и собрать архив программы. Поддержано то, что нужно этим двум задачам: способы сжатия
// «без сжатия» и deflate, имена в UTF-8 (флаг 0x800), CRC-32. Не поддержаны: ZIP64, шифрование, многотомные архивы
// (ошибка с понятным текстом, а не молчаливый брак). Пути внутри архива — с «/».
// Чтение — в lib/unzip.js (оно нужно и самой программе, а build/ в архив не входит); здесь — запись.
import zlib from 'node:zlib'
import { FLAG_UTF8, MAX_32, SIG_CENTRAL, SIG_END, SIG_LOCAL, ZipError, crc32, listZip, readEntry } from '../lib/unzip.js'

export { ZipError, crc32, listZip, readEntry }

const deflateRaw = (data) => new Promise((resolve, reject) => zlib.deflateRaw(data, { level: 9 }, (err, out) => (err ? reject(err) : resolve(out))))

// Дата и время в формате MS-DOS (по UTC, чтобы архив не зависел от часового пояса сборщика).
export function dosDateTime(date) {
  const d = date instanceof Date ? date : new Date(date)
  const year = Math.min(2107, Math.max(1980, d.getUTCFullYear()))
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  }
}

// entries: [{ name, data: Buffer }]; date — момент для всех записей. Возвращает Buffer архива.
export async function writeZip(entries, { date = new Date() } = {}) {
  if (entries.length > 0xfffe) throw new ZipError('В архиве слишком много файлов (ZIP64 не поддержан)')
  const stamp = dosDateTime(date)
  const locals = []
  const centrals = []
  let offset = 0
  const seen = new Set()
  for (const entry of entries) {
    const name = String(entry.name)
    if (!name || name.startsWith('/') || name.split('/').includes('..') || name.includes('\\')) throw new ZipError(`Недопустимое имя в архиве: ${name}`)
    if (seen.has(name)) throw new ZipError(`Имя повторяется в архиве: ${name}`)
    seen.add(name)
    const nameBytes = Buffer.from(name, 'utf8')
    const data = Buffer.from(entry.data)
    const packed = await deflateRaw(data)
    const stored = packed.length >= data.length
    const body = stored ? data : packed
    const method = stored ? 0 : 8
    if (data.length >= MAX_32 || offset >= MAX_32) throw new ZipError('Файл или архив больше 4 ГБ (ZIP64 не поддержан)')
    const crc = crc32(data)

    const local = Buffer.alloc(30 + nameBytes.length)
    local.writeUInt32LE(SIG_LOCAL, 0)
    local.writeUInt16LE(20, 4) // версия для распаковки
    local.writeUInt16LE(FLAG_UTF8, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(stamp.time, 10)
    local.writeUInt16LE(stamp.date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28)
    nameBytes.copy(local, 30)

    const central = Buffer.alloc(46 + nameBytes.length)
    central.writeUInt32LE(SIG_CENTRAL, 0)
    // «Создано в Unix», версия 2.0: так пишут Info-ZIP и Python, а Info-ZIP unzip читает имена UTF-8 по флагу 0x800 только у
    // записей не из MS-DOS (для хоста FAT он переводит байты имени как OEM-кодировку и показывает кракозябры).
    central.writeUInt16LE((3 << 8) | 20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(FLAG_UTF8, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(stamp.time, 12)
    central.writeUInt16LE(stamp.date, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38) // обычный файл, права 644
    central.writeUInt32LE(offset, 42)
    nameBytes.copy(central, 46)

    locals.push(local, body)
    centrals.push(central)
    offset += local.length + body.length
  }
  const centralSize = centrals.reduce((sum, b) => sum + b.length, 0)
  if (offset + centralSize >= MAX_32) throw new ZipError('Архив больше 4 ГБ (ZIP64 не поддержан)')
  const end = Buffer.alloc(22)
  end.writeUInt32LE(SIG_END, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...centrals, end])
}

// Удобный разбор целиком: Map «имя → Buffer». Для больших архивов (Node.js) лучше listZip и readEntry нужной записи.
export async function readZip(buffer) {
  const out = new Map()
  for (const entry of listZip(buffer)) {
    if (entry.name.endsWith('/')) continue
    out.set(entry.name, await readEntry(buffer, entry))
  }
  return out
}

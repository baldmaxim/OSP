// Чтение и запись zip-архивов без внешних утилит и библиотек (только zlib). Нужны сборке (build.js): достать node.exe из
// официального архива Node.js и собрать архив программы. Поддержано то, что нужно этим двум задачам: способы сжатия
// «без сжатия» и deflate, имена в UTF-8 (флаг 0x800), CRC-32. Не поддержаны: ZIP64, шифрование, многотомные архивы
// (ошибка с понятным текстом, а не молчаливый брак). Пути внутри архива — с «/».
import zlib from 'node:zlib'

const SIG_LOCAL = 0x04034b50
const SIG_CENTRAL = 0x02014b50
const SIG_END = 0x06054b50
const FLAG_ENCRYPTED = 0x0001
const FLAG_UTF8 = 0x0800
const MAX_32 = 0xffffffff

export class ZipError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ZipError'
  }
}

export const crc32 = (data) => zlib.crc32(data)

const inflateRaw = (data) => new Promise((resolve, reject) => zlib.inflateRaw(data, (err, out) => (err ? reject(err) : resolve(out))))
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

// Разбирает оглавление архива. Возвращает [{ name, method, crc, compressedSize, size, offset, flags }].
export function listZip(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  let end = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === SIG_END) { end = i; break }
  }
  if (end < 0) throw new ZipError('Это не zip-архив: нет оглавления')
  const total = buf.readUInt16LE(end + 10)
  const centralSize = buf.readUInt32LE(end + 12)
  const centralOffset = buf.readUInt32LE(end + 16)
  if (total === 0xffff || centralOffset === MAX_32 || centralSize === MAX_32) throw new ZipError('ZIP64 не поддержан')
  if (buf.readUInt16LE(end + 4) !== 0 || buf.readUInt16LE(end + 6) !== 0) throw new ZipError('Многотомные архивы не поддержаны')
  const entries = []
  let at = centralOffset
  for (let n = 0; n < total; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== SIG_CENTRAL) throw new ZipError('Повреждено оглавление архива')
    const flags = buf.readUInt16LE(at + 8)
    const nameLen = buf.readUInt16LE(at + 28)
    const extraLen = buf.readUInt16LE(at + 30)
    const commentLen = buf.readUInt16LE(at + 32)
    const rawName = buf.subarray(at + 46, at + 46 + nameLen)
    entries.push({
      name: (flags & FLAG_UTF8) ? rawName.toString('utf8') : rawName.toString('latin1'),
      flags,
      method: buf.readUInt16LE(at + 10),
      crc: buf.readUInt32LE(at + 16),
      compressedSize: buf.readUInt32LE(at + 20),
      size: buf.readUInt32LE(at + 24),
      offset: buf.readUInt32LE(at + 42),
    })
    at += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

// Содержимое одной записи с проверкой размера и CRC-32.
export async function readEntry(buffer, entry) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  if (entry.flags & FLAG_ENCRYPTED) throw new ZipError(`Запись «${entry.name}» зашифрована`)
  if (entry.compressedSize === MAX_32 || entry.size === MAX_32 || entry.offset === MAX_32) throw new ZipError('ZIP64 не поддержан')
  const at = entry.offset
  if (at + 30 > buf.length || buf.readUInt32LE(at) !== SIG_LOCAL) throw new ZipError(`Повреждён заголовок записи «${entry.name}»`)
  const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28)
  const packed = buf.subarray(start, start + entry.compressedSize)
  if (packed.length !== entry.compressedSize) throw new ZipError(`Запись «${entry.name}» обрезана`)
  let data
  if (entry.method === 0) data = Buffer.from(packed)
  else if (entry.method === 8) data = await inflateRaw(packed)
  else throw new ZipError(`Способ сжатия ${entry.method} в записи «${entry.name}» не поддержан`)
  if (data.length !== entry.size) throw new ZipError(`Размер записи «${entry.name}» не совпал с оглавлением`)
  if (crc32(data) !== entry.crc) throw new ZipError(`Контрольная сумма записи «${entry.name}» не совпала (CRC-32)`)
  return data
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

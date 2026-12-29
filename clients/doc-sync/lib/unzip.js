// Чтение zip-архивов без внешних библиотек (только zlib): проверка файлов ответа ИИ (docx и xlsx — это zip) и сборка
// архива программы (build/zip.js). Способы «без сжатия» и deflate, имена в UTF-8 (флаг 0x800), CRC-32. ZIP64, шифрование и
// многотомные архивы не поддержаны — ошибка с понятным текстом. Распаковка не выходит за размер из оглавления.
import zlib from 'node:zlib'

export const SIG_LOCAL = 0x04034b50
export const SIG_CENTRAL = 0x02014b50
export const SIG_END = 0x06054b50
const FLAG_ENCRYPTED = 0x0001
export const FLAG_UTF8 = 0x0800
export const MAX_32 = 0xffffffff

export class ZipError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ZipError'
  }
}

export const crc32 = (data) => zlib.crc32(data)

const inflateRaw = (data, size) => new Promise((resolve, reject) => zlib.inflateRaw(data, { maxOutputLength: Math.max(1, size) }, (err, out) => (err ? reject(err) : resolve(out))))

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
  else if (entry.method === 8) {
    try {
      data = await inflateRaw(packed, entry.size)
    } catch (err) {
      throw new ZipError(`Запись «${entry.name}» не распаковывается: ${err.code ?? err.message}`)
    }
  }
  else throw new ZipError(`Способ сжатия ${entry.method} в записи «${entry.name}» не поддержан`)
  if (data.length !== entry.size) throw new ZipError(`Размер записи «${entry.name}» не совпал с оглавлением`)
  if (crc32(data) !== entry.crc) throw new ZipError(`Контрольная сумма записи «${entry.name}» не совпала (CRC-32)`)
  return data
}

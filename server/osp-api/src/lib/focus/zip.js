// Узкий читатель ZIP для книг Excel: только центральный каталог и нужные части, методы 0 (store) и 8 (deflate).
//
// Что отклоняется: шифрование, zip64, многотомные архивы, другие методы сжатия, повторяющиеся имена, части с
// перекрывающимися данными, расхождение локального заголовка с центральным. Распаковка идёт потоком (zlib.inflateRaw)
// маленькими порциями входа и останавливается, как только вывод превысил объявленный размер или предел: «ZIP-бомба»
// с заниженным объявленным размером не успевает занять память. CRC32 проверяется по всему выводу части.
import zlib from 'node:zlib'
import { FocusParseError } from './errors.js'

const SIG_ZIP64_LOCATOR = 0x07064b50
const SIG_CENTRAL = 0x02014b50
const SIG_LOCAL = 0x04034b50
const EOCD_MIN = 22
const MAX_COMMENT = 0xffff
const CENTRAL_FIXED = 46
const LOCAL_FIXED = 30
const FLAG_ENCRYPTED = 0x1
const FLAG_DATA_DESCRIPTOR = 0x8
const FLAG_STRONG_ENCRYPTION = 0x40
const FLAG_MASKED_HEADERS = 0x2000
// Вход в распаковщик — маленькими порциями: поток zlib не останавливает вывод одной порции, значит, перерасход ограничен
// сжатием порции (до ~1000:1), а не размером всего входа.
const INFLATE_IN_SLICE = 4096
const INFLATE_OUT_CHUNK = 64 * 1024
const STORE_CHUNK = 64 * 1024

let crcTable = null
function crc32Table(buf, seed = 0) {
  if (!crcTable) {
    crcTable = new Int32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c
    }
  }
  let c = ~seed
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return ~c >>> 0
}
// В Node 22.2+/20.15+ — встроенная; запасная — для более старых сборок.
const crc32 = typeof zlib.crc32 === 'function' ? zlib.crc32 : crc32Table

const bad = (detail) => new FocusParseError('not_zip', detail)
const unsupported = (detail) => new FocusParseError('zip_unsupported', detail)
const limit = (detail) => new FocusParseError('zip_limit', detail)

function findEocd(buf) {
  const needle = Buffer.from([0x50, 0x4b, 0x05, 0x06])
  const lowest = Math.max(0, buf.length - EOCD_MIN - MAX_COMMENT)
  let from = buf.length - EOCD_MIN
  while (from >= lowest) {
    const pos = buf.lastIndexOf(needle, from)
    if (pos < lowest) return -1
    // Подпись внутри комментария не считается: длина комментария должна доходить ровно до конца файла.
    if (pos + EOCD_MIN + buf.readUInt16LE(pos + 20) === buf.length) return pos
    from = pos - 1
  }
  return -1
}

function checkExtra(buf, start, length) {
  let p = start
  const end = start + length
  while (p < end) {
    if (p + 4 > end) throw bad('повреждено дополнительное поле записи')
    const tag = buf.readUInt16LE(p)
    const size = buf.readUInt16LE(p + 2)
    if (p + 4 + size > end) throw bad('повреждено дополнительное поле записи')
    if (tag === 0x0001) throw unsupported('zip64 не поддерживается')
    p += 4 + size
  }
}

export function openZip(buffer, limits) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError('Ожидается Buffer')
  if (buffer.length > limits.fileBytes) throw limit('размер файла больше предела')
  if (buffer.length < EOCD_MIN) throw bad('файл не является архивом ZIP')
  const eocd = findEocd(buffer)
  if (eocd < 0) throw bad('файл не является архивом ZIP')

  const disk = buffer.readUInt16LE(eocd + 4)
  const cdDisk = buffer.readUInt16LE(eocd + 6)
  const onDisk = buffer.readUInt16LE(eocd + 8)
  const total = buffer.readUInt16LE(eocd + 10)
  const cdSize = buffer.readUInt32LE(eocd + 12)
  const cdOffset = buffer.readUInt32LE(eocd + 16)
  if (disk !== 0 || cdDisk !== 0 || onDisk !== total) throw unsupported('многотомные архивы не поддерживаются')
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw unsupported('zip64 не поддерживается')
  if (eocd >= 20 && buffer.readUInt32LE(eocd - 20) === SIG_ZIP64_LOCATOR) throw unsupported('zip64 не поддерживается')
  if (total > limits.zipEntries) throw limit('в архиве больше записей, чем допускает предел')
  const cdEnd = cdOffset + cdSize
  if (cdEnd > eocd) throw bad('повреждён центральный каталог архива')

  const entries = []
  const byName = new Map()
  let pos = cdOffset
  for (let i = 0; i < total; i++) {
    if (pos + CENTRAL_FIXED > cdEnd || buffer.readUInt32LE(pos) !== SIG_CENTRAL) throw bad('повреждён центральный каталог архива')
    const flags = buffer.readUInt16LE(pos + 8)
    const method = buffer.readUInt16LE(pos + 10)
    const crc = buffer.readUInt32LE(pos + 16)
    const compressedSize = buffer.readUInt32LE(pos + 20)
    const size = buffer.readUInt32LE(pos + 24)
    const nameLen = buffer.readUInt16LE(pos + 28)
    const extraLen = buffer.readUInt16LE(pos + 30)
    const commentLen = buffer.readUInt16LE(pos + 32)
    const diskStart = buffer.readUInt16LE(pos + 34)
    const localOffset = buffer.readUInt32LE(pos + 42)
    const next = pos + CENTRAL_FIXED + nameLen + extraLen + commentLen
    if (next > cdEnd) throw bad('повреждён центральный каталог архива')
    if (flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION | FLAG_MASKED_HEADERS)) throw unsupported('зашифрованные архивы не поддерживаются')
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) throw unsupported('zip64 не поддерживается')
    checkExtra(buffer, pos + CENTRAL_FIXED + nameLen, extraLen)
    if (diskStart !== 0) throw unsupported('многотомные архивы не поддерживаются')
    if (method !== 0 && method !== 8) throw unsupported(`метод сжатия ${method} не поддерживается`)
    if (method === 0 && compressedSize !== size) throw bad('размеры части без сжатия не совпадают')
    const nameBytes = buffer.subarray(pos + CENTRAL_FIXED, pos + CENTRAL_FIXED + nameLen)
    if (nameBytes.includes(0)) throw bad('недопустимое имя части')
    const name = nameBytes.toString('utf8')
    const key = name.toLowerCase()
    if (byName.has(key)) throw bad('в архиве повторяется имя части')
    const entry = { name, nameBytes, flags, method, crc, compressedSize, size, localOffset, dataStart: 0, isDir: name.endsWith('/') }
    entries.push(entry)
    byName.set(key, entry)
    pos = next
  }

  // Локальные заголовки: имя и метод те же, что в каталоге, данные лежат до каталога и не перекрывают друг друга.
  const byOffset = [...entries].sort((a, b) => a.localOffset - b.localOffset)
  for (let i = 0; i < byOffset.length; i++) {
    const e = byOffset[i]
    if (e.localOffset + LOCAL_FIXED > cdOffset || buffer.readUInt32LE(e.localOffset) !== SIG_LOCAL) throw bad('повреждён локальный заголовок части')
    const lFlags = buffer.readUInt16LE(e.localOffset + 6)
    const lMethod = buffer.readUInt16LE(e.localOffset + 8)
    const nameLen = buffer.readUInt16LE(e.localOffset + 26)
    const extraLen = buffer.readUInt16LE(e.localOffset + 28)
    e.dataStart = e.localOffset + LOCAL_FIXED + nameLen + extraLen
    const dataEnd = e.dataStart + e.compressedSize
    const upper = i + 1 < byOffset.length ? byOffset[i + 1].localOffset : cdOffset
    if (dataEnd > upper) throw bad('данные частей архива перекрываются или выходят за каталог')
    if (lFlags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION)) throw bad('локальный заголовок расходится с каталогом')
    if (lMethod !== e.method) throw bad('локальный заголовок расходится с каталогом')
    if (!buffer.subarray(e.localOffset + LOCAL_FIXED, e.localOffset + LOCAL_FIXED + nameLen).equals(e.nameBytes)) {
      throw bad('локальный заголовок расходится с каталогом')
    }
    if (!(e.flags & FLAG_DATA_DESCRIPTOR) && !(lFlags & FLAG_DATA_DESCRIPTOR)) {
      if (buffer.readUInt32LE(e.localOffset + 14) !== e.crc
        || buffer.readUInt32LE(e.localOffset + 18) !== e.compressedSize
        || buffer.readUInt32LE(e.localOffset + 22) !== e.size) throw bad('локальный заголовок расходится с каталогом')
    }
  }

  // Учёт распаковки по всем частям, открытым через этот читатель.
  let unpackedTotal = 0

  async function* inflateStream(compressed) {
    const inflate = zlib.createInflateRaw({ chunkSize: INFLATE_OUT_CHUNK })
    const out = []
    inflate.on('data', (chunk) => out.push(chunk))
    // Ошибка потока приходит событием, а обратный вызов записи после неё может не прийти вовсе: ждём то и другое.
    let fail
    const failed = new Promise((_, reject) => { fail = reject })
    failed.catch(() => {})
    inflate.on('error', fail)
    try {
      for (let off = 0; off < compressed.length; off += INFLATE_IN_SLICE) {
        await Promise.race([failed, new Promise((resolve, reject) => {
          inflate.write(compressed.subarray(off, off + INFLATE_IN_SLICE), (err) => (err ? reject(err) : resolve()))
        })])
        while (out.length) yield out.shift()
      }
      await Promise.race([failed, new Promise((resolve) => {
        inflate.once('end', resolve)
        inflate.end()
      })])
      while (out.length) yield out.shift()
    } catch (err) {
      if (err instanceof FocusParseError) throw err
      throw bad('повреждены сжатые данные части архива')
    } finally {
      inflate.destroy()
    }
  }

  return {
    entries: entries.map((e) => e.name),
    has: (name) => byName.has(String(name).toLowerCase()),
    sizeOf: (name) => byName.get(String(name).toLowerCase())?.size ?? null,
    // Содержимое части кусками. Пределы проверяются до распаковки (по объявленному размеру) и во время неё (по факту).
    async* readPart(name) {
      const e = byName.get(String(name).toLowerCase())
      if (!e || e.isDir) throw new FocusParseError('not_xlsx', 'в архиве нет нужной части книги')
      if (e.size > limits.partBytes) throw limit('распакованная часть больше предела')
      if (unpackedTotal + e.size > limits.totalBytes) throw limit('распакованные части вместе больше предела')
      const raw = buffer.subarray(e.dataStart, e.dataStart + e.compressedSize)
      const source = e.method === 0
        ? (function* store() { for (let o = 0; o < raw.length; o += STORE_CHUNK) yield raw.subarray(o, o + STORE_CHUNK) })()
        : inflateStream(raw)
      let produced = 0
      let crc = 0
      for await (const chunk of source) {
        produced += chunk.length
        // Объявленный размер — потолок: распаковка больше него — признак ZIP-бомбы или повреждения.
        if (produced > e.size) throw limit('часть распаковывается больше объявленного размера')
        // Вторая линия обороны: при честном учёте выше (объявленный размер уже сверен с пределами до распаковки, а вывод не
        // больше объявленного) эти две проверки недостижимы; оставлены на случай изменения порядка проверок.
        if (produced > limits.partBytes) throw limit('распакованная часть больше предела')
        unpackedTotal += chunk.length
        if (unpackedTotal > limits.totalBytes) throw limit('распакованные части вместе больше предела')
        crc = crc32(chunk, crc)
        yield chunk
      }
      if (produced !== e.size) throw bad('размер распакованной части не совпадает с объявленным')
      if (crc >>> 0 !== e.crc) throw bad('контрольная сумма части не совпадает')
    },
  }
}

// Образцы книг ВОР EstiMat (getVorBook) для тестов: integration/osp-tender/book-samples/.
// Набор — три файла одного снимка: <имя>.xlsx (тело 200 GET /vors/{id}/book), <имя>.headers.json и <имя>.content.json (тело
// GET /vors/{id}/content того же снимка). Отказы — refusal-<код>.headers.json и refusal-<код>.body.json. Описание и происхождение —
// в README каталога. Помощник читает файлы как есть, ничего не нормализует; проверка SHA256SUMS — отдельной функцией.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import * as XLSX from 'xlsx'

export const BOOK_SAMPLES_DIR = fileURLToPath(new URL('../../../integration/osp-tender/book-samples/', import.meta.url))
export const MANIFEST_NAME = 'SHA256SUMS'
export const README_NAME = 'README.md'

// Наборы «книга + /content». large (6000 работ × 4 материала, ≈21 МБ) в git не кладётся — см. README каталога.
export const BOOK_SAMPLE_NAMES = ['empty-names', 'names', 'no-materials', 'no-revision', 'regular', 'small-1', 'small-2']
export const BOOK_REFUSAL_NAMES = [
  'refusal-400-validation_failed', 'refusal-404-not_found', 'refusal-409-content_changed',
  'refusal-409-vor_selection_unknown', 'refusal-429-rate_limited', 'refusal-503-database_busy',
]
export const BOOK_XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(BOOK_SAMPLES_DIR, file), 'utf8'))

// Все файлы каталога, кроме манифеста, по имени.
export function bookSampleFiles() {
  return fs.readdirSync(BOOK_SAMPLES_DIR).filter((f) => f !== MANIFEST_NAME).sort()
}

// Файлы набора по именам: [<имя>.xlsx, <имя>.headers.json, <имя>.content.json].
export const bookSampleFileNames = (name) => [`${name}.xlsx`, `${name}.headers.json`, `${name}.content.json`]
export const bookRefusalFileNames = (name) => [`${name}.headers.json`, `${name}.body.json`]

// Манифест: [[sha256, имя], …] в порядке файла.
export function bookSampleManifest() {
  return fs.readFileSync(path.join(BOOK_SAMPLES_DIR, MANIFEST_NAME), 'utf8').trim().split('\n').map((line) => {
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line)
    if (!m) throw new Error(`строка манифеста не в формате sha256sum: ${line}`)
    return [m[1], m[2]]
  })
}

// Сверка каталога с манифестом: { ok, missing, extra, mismatched }.
export function checkBookSamples() {
  const manifest = bookSampleManifest()
  const listed = new Set(manifest.map(([, name]) => name))
  const files = new Set(bookSampleFiles())
  const missing = [...listed].filter((n) => !files.has(n))
  const extra = [...files].filter((n) => !listed.has(n))
  const mismatched = manifest
    .filter(([hash, name]) => files.has(name) && sha256(fs.readFileSync(path.join(BOOK_SAMPLES_DIR, name))) !== hash)
    .map(([, name]) => name)
  return { ok: !missing.length && !extra.length && !mismatched.length, missing, extra, mismatched }
}

// Набор: { name, bytes (Buffer xlsx), headers (JSON заголовков ответа), content (тело /content целиком — { data }) }.
export function bookSample(name) {
  if (!BOOK_SAMPLE_NAMES.includes(name)) throw new Error(`нет набора книги EstiMat «${name}»`)
  return {
    name,
    bytes: fs.readFileSync(path.join(BOOK_SAMPLES_DIR, `${name}.xlsx`)),
    headers: readJson(`${name}.headers.json`),
    content: readJson(`${name}.content.json`),
  }
}

export const bookSamples = () => BOOK_SAMPLE_NAMES.map(bookSample)

// Отказ /book: { name, status, headers, body }.
export function bookRefusal(name) {
  if (!BOOK_REFUSAL_NAMES.includes(name)) throw new Error(`нет образца отказа «${name}»`)
  const headers = readJson(`${name}.headers.json`)
  return { name, status: headers.status, headers, body: readJson(`${name}.body.json`) }
}

export const bookRefusals = () => BOOK_REFUSAL_NAMES.map(bookRefusal)

// Якорь `_ESTIMAT` книги EstiMat: A1 ESTIMAT_VOR, B1 версия якоря, C1 generatorVersion; A2 vorId, B2 id текущей версии ВОР
// (пусто — нет), C2 поколение генератора; строка 3 — шапка; с 4-й — номер строки «КП», вид (work | material), itemId,
// materialId. materialId якоря — id строки материала в /content (rows[].materials[].id), а не каталожный materialId.
// Читается без разбора прочих листов (sheets: ['_ESTIMAT']); лист veryHidden, на ссылку в книге это не влияет.
export function readBookAnchor(bytes) {
  const wb = XLSX.read(bytes, { type: 'buffer', sheets: ['_ESTIMAT'] })
  const ws = wb.Sheets._ESTIMAT
  if (!ws) return null
  const at = (ref) => ws[ref]?.v ?? ''
  const rows = []
  for (let r = 4; ws[`A${r}`] || ws[`B${r}`]; r++) {
    rows.push({ row: Number(at(`A${r}`)), kind: String(at(`B${r}`)), itemId: String(at(`C${r}`)), materialId: String(at(`D${r}`)) })
  }
  return {
    marker: String(at('A1')), version: at('B1'), generatorVersion: String(at('C1')),
    vorId: String(at('A2')), revisionId: String(at('B2')), generation: at('C2'),
    header: [at('A3'), at('B3'), at('C3'), at('D3')].map(String), rows,
  }
}

// Строки снимка /content, как их ждёт якорь: [{ id, name, unit, quantity, materials: [{ id, name, unit, quantity, qtyRatio }] }].
export function contentRows(content) {
  return (content.data.rows || []).map((row) => ({
    id: row.id, name: row.description, unit: row.unit, quantity: row.quantity,
    materials: (row.materials || []).map((m) => ({ id: m.id, name: m.description, unit: m.unit, quantity: m.quantity, qtyRatio: m.qtyRatio })),
  }))
}

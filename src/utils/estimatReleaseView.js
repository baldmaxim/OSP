// Прежние выпуски живого ВОР (generatorVersion 'estimat-vor-1') хранятся среди файлов ВОР тендера машинной книгой
// (estimatVorBook.js): её читают разбор позиций кабинета подрядчика и снабжения, поэтому сохранённый файл не меняется. Людям — при
// скачивании, в архивах, просмотре и «ВОР с ценами» — она отдаётся в оформлении книги ВОР EstiMat (liveVorXlsx.js) под понятным
// именем «ВОР <название> — EstiMat №N.xlsx» (решения владельца 2026-12-21). Новые выпуски ('estimat-book-1') — книга EstiMat как есть
// (getVorBook): по именам листов она не узнаётся как машинная и отдаётся без изменений. Любой другой файл — как есть.
// Модуль лёгкий: библиотека Excel грузится, только когда байты похожи на xlsx (zip) из списка ВОР.
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const VOR_DOC_CATEGORIES = new Set(['vor_statement', 'vor'])
const OTHER_EXT = /\.(?!xlsx$)[a-z0-9]{2,5}$/i

const isZip = bytes => bytes?.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b
const load = () => import('./liveVorXlsx.js')

// Файл ВОР тендера, который может оказаться выпуском (строка s3_documents).
export const isVorWorkbookDoc = doc => !!doc && VOR_DOC_CATEGORIES.has(doc.doc_category) && !OTHER_EXT.test(String(doc.file_name || ''))

// Байты → { bytes, name, prices, content } оформленной книги или null. opts — см. formatReleaseBook (prices — цены подрядчика).
export async function releaseView(bytes, opts = {}) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  if (!isZip(data)) return null
  try {
    return await (await load()).formatReleaseBook(data, opts)
  } catch (err) {
    console.error('Оформление выпуска ВОР EstiMat:', err)
    return null
  }
}

// transform для downloadS3File / downloadSignedFile (FileDownload.jsx).
export async function releaseDownloadTransform(blob, name) {
  if (OTHER_EXT.test(String(name || ''))) return { blob, name }
  const view = await releaseView(new Uint8Array(await blob.arrayBuffer()))
  return view ? { blob: new Blob([view.bytes], { type: XLSX_MIME }), name: view.name } : { blob, name }
}
export const releaseTransformFor = doc => (isVorWorkbookDoc(doc) ? releaseDownloadTransform : null)

// transform для buildTenderArchive (tenderFilesArchive.js): тот же файл в той же папке архива под понятным именем.
export async function releaseArchiveTransform(entry, bytes) {
  if (OTHER_EXT.test(String(entry?.path || ''))) return null
  const view = await releaseView(bytes)
  if (!view) return null
  const dir = String(entry.path).includes('/') ? String(entry.path).replace(/[^/]*$/, '') : ''
  return { bytes: new Uint8Array(view.bytes), path: dir + view.name }
}

// «Скачать все документы» «Тендерного пакета» подрядчика (24.12.2026): план архива — без React и без сервера
// (tests/tender/package-archive.test.mjs). Внутри — папки блоков пакета («ВОР», «Рабочая документация», «Документы»), шаблон договора —
// в «Документах». Сборка ZIP — общая (buildTenderArchive, utils/tenderFilesArchive.js).
import { safeFileName } from '../../../utils/fileNames.js'
import { ENTRY_PATH_MAX, archiveBaseName, uniqueName } from '../../../utils/tenderFilesArchive.js'
import { PACKAGE_BLOCK_TITLES } from './contractorTenderModel.js'

// Кнопка подгружает этот модуль по нажатию (с ним — pizzip), поэтому сборка — отсюда же.
export { buildTenderArchive, FAILED_LIST_NAME } from '../../../utils/tenderFilesArchive.js'

export const PACKAGE_FAILED_HINT = 'В архив не попали файлы — скачайте их по одному в «Тендерном пакете»:'

// Имя — из данных экрана: таблица tenders подрядчику может быть закрыта (учётка с регистрации), номер и работы у экрана уже есть.
export const packageArchiveName = (tender) => archiveBaseName(tender, 'Тендер', { suffix: ' — тендерный пакет' })

// groups — { vor, rd, docs } экрана (useTenderFiles). У файла учётки с регистрации (viaServer) и у общего шаблона (contractTemplate) ключа
// нет: файл приходит своим способом — fetchVor(id) и fetchTemplate() → { bytes, name } (name — настоящее имя: у ведомости учётки с
// регистрации в списке расширение угадано), права те же, что у скачивания одного файла. Шаблон с ключом (просмотр администратором) идёт по
// ключу; непрочитанный (unavailable) — в «Не скачано.txt», чтобы архив не выглядел полным.
// totalBytes — сумма известных размеров (у файлов учётки с регистрации размера нет).
export function planPackageArchive(groups, { fetchVor, fetchTemplate } = {}) {
  const entries = []
  let totalBytes = 0
  for (const [key, title] of Object.entries(PACKAGE_BLOCK_TITLES)) {
    const used = new Set()
    const prefix = `${title}/`
    for (const file of groups?.[key] || []) {
      // Одинаковые имена (два шаблона договора) разводятся «(2)» — ни один не затирается.
      const name = uniqueName(safeFileName(file.file_name, ENTRY_PATH_MAX - prefix.length), used, { isFile: true })
      const size = Number(file.size_bytes) || 0
      totalBytes += size
      const fetch = file.unavailable ? () => Promise.reject(new Error(file.unavailable))
        : file.contractTemplate && !file.s3_key ? () => fetchTemplate()
          : file.viaServer ? () => fetchVor(file.id) : null
      entries.push({
        path: prefix + name,
        s3Key: file.s3_key || null,
        ...(fetch && { fetch }),
        size,
        createdAt: file.created_at || null,
        section: title,
        fileName: file.file_name || name,
      })
    }
  }
  return { entries, totalBytes }
}

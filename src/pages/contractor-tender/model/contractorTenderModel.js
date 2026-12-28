// Модель экрана тендера подрядчика (кабинет): чистые функции без React, сервера и CSS — их проверяет `node --test`
// (tests/tender/contractor-tender-model.test.mjs). Вид экрана и вкладки — src/utils/tenderScreenModel.js (аудитория «contractor»);
// здесь — правила «кто что видит»: доступ организации к вкладке «Отправка КП», плашка участия или итога в шапке, сводки вкладок,
// разбор файлов тендера на ВОР / РД / документы.
//
// Доступ организации (access из функции кабинета bid_contractor_tenders): invited | accepted — участник; pending — заявка на
// рассмотрении; rejected — заявка отклонена; пусто — заявки нет. Подрядчику pending показывается как «Участник» (решение владельца
// 24.12.2026 № 2: меньше статусов), rejected — «Отклонена».
import { isWorkbookFileName } from '../../../utils/vorFiles.js'

export const TENDER_OPEN_STATUS = 'Идет тендерная процедура'
// Кто может расценивать: участник и подавший заявку (отклонённая — нет).
export const CAN_PRICE = new Set(['invited', 'pending', 'accepted'])
export const OFFER_TAB = 'offer'
export const PACKAGE_TAB = 'package'

// Идёт ли приём КП: признак функции кабинета (is_open); без него (прежняя база) — по статусу тендера.
export function isTenderOpen(tender) {
  return tender?.isOpen ?? tender?.status === TENDER_OPEN_STATUS
}

export const hasAccess = (access) => !!access && access !== 'rejected'
export const canOpenOffer = (access) => CAN_PRICE.has(access)
// Расценивать можно, пока идёт приём, организация в игре и не отказалась от участия (отказ — participationStatus 'declined').
export function canEditOffer(tender) {
  return isTenderOpen(tender) && CAN_PRICE.has(tender?.access) && tender?.participationStatus !== 'declined'
}
export const isDeclined = (tender) => tender?.participationStatus === 'declined'
// «Участвовать и расценить» — пока идёт приём и заявки нет.
export const canJoin = (tender) => isTenderOpen(tender) && !tender?.access && !isDeclined(tender)
// «Отказаться от участия» — участнику (приглашённому отделом), не учётке с регистрации; пока идёт приём.
export function canDecline(tender, { selfRegistered = false } = {}) {
  return !selfRegistered && isTenderOpen(tender) && tender?.access === 'invited' && !!tender?.participationStatus && !isDeclined(tender)
}

// Почему «Отправка КП» недоступна (подсказка вкладки); у доступной — ''.
export function offerDisabledReason(tender) {
  if (canOpenOffer(tender?.access)) return ''
  return tender?.access === 'rejected' ? 'Заявка отклонена — отправка КП недоступна' : 'Доступно после заявки на участие'
}

// ── Плашка в шапке ────────────────────────────────────────────────────────────────────────────────────

const ACCESS_CHIP = {
  invited: { label: 'Участник', tone: 'done' },
  accepted: { label: 'Участник', tone: 'done' },
  pending: { label: 'Участник', tone: 'done' },
  rejected: { label: 'Отклонена', tone: 'off' },
}

// Итог завершённого тендера (fetchTenderResult: { kind, cheaperPct, scopeNote } | null) → плашка. null — итога нет (старая база без
// функции, нет права на итог): «Тендер завершён». Разница — целый процент, число и знак процента неразрывно.
export function resultChip(result) {
  switch (result?.kind) {
    case 'win':
      return { label: 'Вы победили', tone: 'win', note: result.scopeNote ? `часть работ: ${result.scopeNote}` : '' }
    case 'second':
      return {
        label: 'Вы на 2-м месте',
        tone: 'place',
        note: result.cheaperPct != null ? `победитель дешевле на ${result.cheaperPct}\u00A0%` : '',
      }
    case 'summing':
      return { label: 'Итоги подводятся', tone: 'wait', note: '' }
    case 'restart':
      return { label: 'Тендер перезапущен', tone: 'off', note: '' }
    default:
      return { label: 'Тендер завершён', tone: 'off', note: '' }
  }
}

// Плашка шапки: у идущего тендера — участие организации, у завершённого — итог. resultState: undefined — итог ещё читается (плашки нет),
// null — итога нет, иначе результат. Без заявки у идущего тендера — приглушённое «Не участвуете» (tone 'none').
export function headChip(tender, resultState) {
  if (!isTenderOpen(tender)) return resultState === undefined ? null : resultChip(resultState)
  if (isDeclined(tender)) return { label: 'Отказались', tone: 'off', note: '' }
  const chip = ACCESS_CHIP[tender?.access]
  return chip ? { ...chip, note: '' } : { label: 'Не участвуете', tone: 'none', note: '' }
}

// ── Сводки вкладок ────────────────────────────────────────────────────────────────────────────────────

const summary = (text) => ({ text, parts: [{ text }] })

// «Тендерный пакет»: с файлами — «ВОР 2 · РД 4 · документов 2»; у учётки с регистрации — «ВОР N», а с шаблоном договора —
// «ВОР N · документов 1»; без доступа файлов нет.
export function packageSummary(tender, { counts = null, selfRegistered = false, failed = false } = {}) {
  if (!hasAccess(tender?.access)) return summary(tender?.access === 'rejected' ? 'сведения о тендере' : 'файлы — после заявки')
  // Список не прочитан — нули в сводке читались бы как «файлов нет».
  if (failed) return summary('файлы не загрузились')
  if (!counts) return summary('загрузка…')
  if (selfRegistered) return summary(counts.docs ? `ВОР ${counts.vor} · документов ${counts.docs}` : `ВОР ${counts.vor}`)
  return summary(`ВОР ${counts.vor} · РД ${counts.rd} · документов ${counts.docs}`)
}

// «Отправка КП»: расценено N из M (рабочее место открывалось), «расценено N» (по списку кабинета), «только чтение» у завершённого.
export function offerSummary(tender, { bid = null } = {}) {
  if (!canOpenOffer(tender?.access)) return summary(tender?.access === 'rejected' ? 'заявка отклонена' : 'после заявки')
  if (!isTenderOpen(tender) || isDeclined(tender)) return summary('только чтение')
  // Ведомости ещё читаются — рабочее место сообщает «0 из 0»: это не итог, остаётся счёт по списку кабинета.
  if (bid && bid.items > 0) return summary(`расценено ${bid.priced} из ${bid.items}`)
  const priced = bid && bid.priced > 0 ? bid.priced : tender?.pricedCount
  return summary(priced > 0 ? `расценено ${priced}` : 'цены и анкета')
}

// ── Файлы тендера ─────────────────────────────────────────────────────────────────────────────────────

// Строки s3_documents тендера (категории tender_package, vor, vor_statement, rd) → ВОР (книги Excel категорий ВОР), документы
// пакета (tender_package) и РД (всё остальное: «Рабочая документация», в том числе PDF из «ВОРов и РД»). Как «Документы тендера»
// прежнего кабинета; vorCategories передаёт вызывающий (services/contractorBids.js: VOR_CATEGORIES).
export function groupTenderFiles(docs, vorCategories) {
  const groups = { vor: [], rd: [], docs: [] }
  for (const d of docs || []) {
    if (vorCategories.includes(d.doc_category) && isWorkbookFileName(d.file_name)) groups.vor.push(d)
    else if ((d.doc_category || 'tender_package') === 'tender_package') groups.docs.push(d)
    else groups.rd.push(d)
  }
  return groups
}

export const fileCounts = (groups) => ({ vor: groups.vor.length, rd: groups.rd.length, docs: groups.docs.length })

// ── Блоки пакета ──────────────────────────────────────────────────────────────────────────────────────

export const PACKAGE_BLOCK_TITLES = { vor: 'ВОР', rd: 'Рабочая документация', docs: 'Документы' }
// Строка общего «Шаблона договора подряда» среди документов пакета: не строка s3_documents, ключа файла у неё нет.
export const CONTRACT_TEMPLATE_ID = 'contract-template'
// info — { file_name, size_bytes } маршрута; extra — ключ файла (просмотр администратором) или причина, почему шаблон не прочитан.
export const contractTemplateRow = (info, extra = null) => ({
  id: CONTRACT_TEMPLATE_ID, file_name: info.file_name, size_bytes: info.size_bytes, contractTemplate: true, ...extra,
})
// Имя записи в «Не скачано.txt», когда настоящее имя файла так и не узнали.
export const CONTRACT_TEMPLATE_FALLBACK_NAME = 'Шаблон договора подряда'
// Просмотр «от имени подрядчика»: кому шаблон отдал бы маршрут (функция bid_contract_template) — участнику или заявке, пока идёт приём;
// учётке с регистрации — только пока идёт приём.
export const previewSeesTemplate = (tender, { selfRegistered = false } = {}) => hasAccess(tender?.access)
  && (isTenderOpen(tender) || (!selfRegistered && tender.access === 'invited'))

// Блоки раскрыты (решение владельца 28.12.2026), свёрнутые запоминаются в браузере по тендеру. Ключ новый: прежний
// (osp:contractor-package-open) хранил раскрытые при свёрнутых по умолчанию — «не раскрывал» в нём не значит «свернул».
export const packageClosedKey = (tenderId) => `osp:contractor-package-closed:${tenderId}`

// Хранилище недоступно или значение чужое — ничего не свёрнуто; storage передаётся вызывающим (в тестах — подделка).
export function readClosedBlocks(storage, tenderId) {
  try {
    const list = JSON.parse(storage.getItem(packageClosedKey(tenderId)) || '[]')
    return Array.isArray(list) ? list.filter((k) => k in PACKAGE_BLOCK_TITLES) : []
  } catch {
    return []
  }
}

export function writeClosedBlocks(storage, tenderId, keys) {
  try {
    storage.setItem(packageClosedKey(tenderId), JSON.stringify(keys))
  } catch {
    // нет места или запрет хранилища — свёрнутое просто не запомнится
  }
}

// Расширение для метки у имени файла: «xlsx», «pdf»; без расширения — пусто.
export function fileExt(name) {
  const m = /\.([a-z0-9]{1,5})$/i.exec(String(name || ''))
  return m ? m[1].toLowerCase() : ''
}

// http(s)-ссылка на тендерный пакет отдела; прочее (путь, текст) по ссылке не открывается.
export function packageLink(tender) {
  const link = String(tender?.tender_package_link || '').trim()
  return /^https?:\/\/\S+$/i.test(link) ? link : ''
}

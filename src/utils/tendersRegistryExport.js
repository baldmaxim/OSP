// Выгрузка реестра тендеров в Excel.
//
// buildTendersRegistryRows — чистая функция: из загруженных тендеров, шифров РД и
// счётчиков строит заголовки и строки таблицы. Её проверяет тест; сама книга
// собирается в buildTendersRegistryWorkbook (xlsx-js-style грузится лениво).

import { departmentConfig } from './tenderDepartments.js'

const PHASE_LABEL = {
  not_started: 'Не начат',
  in_progress: 'В работе',
  awaiting_kp: 'Ожидание КП',
  completed: 'Готово',
  not_required: 'Не требуется',
}

const fmtDate = (value) => {
  if (!value) return ''
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value))
  if (m) return `${m[3]}.${m[2]}.${m[1]}`
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('ru-RU')
}

export const objectNameOf = (t) => t.objects?.name || t.custom_object_name || ''

export function winnersOf(t) {
  const tw = t?.tender_winners || []
  if (tw.length > 0) {
    return tw.map((w) => `${w.counterparties?.name || '—'}${w.scope_note ? ` — ${w.scope_note}` : ''}`)
  }
  return t?.winner?.name ? [t.winner.name] : []
}

// «2024-15-АР — Архитектурные решения» по одному шифру в строке ячейки.
export function rdCodesText(codes = []) {
  return [...codes]
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((c) => (c.title ? `${c.code} — ${c.title}` : c.code))
    .join('\n')
}

// options: { isMaterialsView, withConstructionPhases, withVorPhase, hideNotes, today, withDepartment, rowPhases }
// withVorPhase — только колонки «ВОРы и РД» (совместные тендеры: плана затрат и
// тендера на материалы у них нет).
// withDepartment — столбец «Направление» (в реестре выбрано несколько направлений, 08.12.2026).
// rowPhases(t) → { construction, vor } — какие этапы есть у направления строки: ячейки остальных пустые (у ГО нет ни
// ВОР, ни плана затрат; у совместных — только ВОР). Без него — все этапы у всех строк, как раньше.
// supplyProgress — Map(основной тендер → { positions, priced }): расценка снабжением на сайте (тендеры на материалы).
export function buildTendersRegistryRows(tenders, { rdCodesByTender = new Map(), proposalCounts = {}, docCounts = {}, supplyProgress = new Map(), options = {} } = {}) {
  const { isMaterialsView = false, withConstructionPhases = true, withVorPhase = false, hideNotes = false, today = new Date().toISOString().slice(0, 10) } = options
  const { withDepartment = false, rowPhases = () => ({ construction: true, vor: true }) } = options

  if (isMaterialsView) {
    // № — номер основного тендера (как в интерфейсе); у самой записи на материалы
    // свой номер из общей последовательности, людям он не нужен.
    const headers = ['№ тендера', 'Объект', 'Описание работ', 'Приоритет', 'Шифр РД', 'Статус',
      'Ответственный (снабжение)', 'Ответственный по тендеру', 'Срок проведения тендерных процедур', 'Начало предоставления КП', 'Срок предоставления КП на материалы', 'Срок истёк', 'Ссылка на КП на материалы', 'Позиций для расценки', 'Расценено', 'Путь к папке']
    if (!hideNotes) headers.push('Примечание')
    const rows = tenders.map((t) => {
      const row = [
        t.parent_tender?.public_tender_number ?? t.public_tender_number ?? '',
        objectNameOf(t),
        t.work_description || '',
        ({ low: 'Низкий', medium: 'Средний', high: 'Высокий' })[t.materials_priority] || '',
        // Шифры РД ведутся у основного тендера — тендер на материалы берёт их оттуда.
        rdCodesText(rdCodesByTender.get(t.parent_tender_id) || rdCodesByTender.get(t.id) || []),
        t.status || '',
        t.materials_resp_name || t.responsible_contact?.full_name || '',
        t.parent_tender?.responsible_contact?.full_name || '',
        [fmtDate(t.parent_tender?.tender_start_date), fmtDate(t.parent_tender?.tender_end_date)].filter(Boolean).join(' — '),
        fmtDate(t.materials_proposal_start_date),
        fmtDate(t.materials_proposal_deadline),
        t.materials_proposal_deadline && String(t.materials_proposal_deadline).slice(0, 10) < today
          && !['Завершен', 'Завершён', 'Не требуется'].includes(t.status) ? 'Да' : '',
        t.materials_proposal_link || '',
        supplyProgress.get(t.parent_tender_id || t.id)?.positions ?? '',
        supplyProgress.get(t.parent_tender_id || t.id)?.priced ?? '',
        t.folder_path || '',
      ]
      if (!hideNotes) row.push(t.notes || '')
      return row
    })
    return { headers, rows }
  }

  const headers = ['№ тендера', ...(withDepartment ? ['Направление'] : []), 'Объект', 'Адрес объекта', 'Описание работ', 'Шифр РД', 'Статус',
    'Начало тендерных процедур', 'Окончание тендерных процедур', 'Срок истёк', 'Ответственный по тендеру',
    'Участников', 'КП предоставлено', 'Победитель', 'Тендерный пакет', 'Документов тендерного пакета']
  if (withConstructionPhases) {
    headers.push('Проверка РД', 'ВОР и РД: статус', 'ВОР и РД: ответственный СТО', 'ВОР: ссылка', 'Документов ВОР и РД',
      'План затрат: статус', 'План затрат: ответственный', 'План затрат: ссылка', 'Тендер на материалы')
  } else if (withVorPhase) {
    headers.push('ВОР и РД: статус', 'ВОР и РД: ответственный СТО', 'ВОР: срок', 'ВОР: ссылка', 'Документов ВОР и РД')
  }
  headers.push('Сводная КП', 'Путь к папке', 'Публикация в ТГ', 'Письмо о завершении тендера',
    'Дата начала работ', 'Дата окончания работ')
  if (!hideNotes) headers.push('Примечание')

  const rows = tenders.map((t) => {
    const counts = proposalCounts[t.id] || { total: 0, proposalProvided: 0 }
    const done = t.status === 'Завершен'
    const phases = rowPhases(t)
    // Ячейка этапа, которого у направления строки нет, — пустая.
    const phase = (has, value) => (has ? value : '')
    const row = [
      t.public_tender_number ?? '',
      ...(withDepartment ? [departmentConfig(t.department || 'construction').label] : []),
      objectNameOf(t),
      t.objects?.address || '',
      t.work_description || '',
      rdCodesText(rdCodesByTender.get(t.id) || []),
      t.status || '',
      fmtDate(t.tender_start_date),
      fmtDate(t.tender_end_date),
      t.tender_end_date && String(t.tender_end_date).slice(0, 10) < today && !done ? 'Да' : '',
      t.responsible_contact?.full_name || '',
      counts.total,
      counts.proposalProvided,
      winnersOf(t).join('\n'),
      t.tender_package_link || '',
      docCounts.package?.[t.id] || 0,
    ]
    if (withConstructionPhases) {
      row.push(
        phase(phases.construction, t.rd_checked ? `Да${t.rd_checked_at ? `, ${fmtDate(t.rd_checked_at)}` : ''}${t.rd_checked_by ? `, ${t.rd_checked_by}` : ''}` : ''),
        phase(phases.vor, PHASE_LABEL[t.vor_status || 'not_started'] || t.vor_status),
        phase(phases.vor, t.vor_sto_name || t.vor_responsible?.full_name || ''),
        phase(phases.vor, t.vor_link || ''),
        phase(phases.vor, docCounts.vor?.[t.id] || 0),
        phase(phases.construction, PHASE_LABEL[t.cost_plan_status || 'not_started'] || t.cost_plan_status),
        phase(phases.construction, t.cost_plan_responsible?.full_name || ''),
        phase(phases.construction, t.cost_plan_link || ''),
        phase(phases.construction, t.materials_tender ? (t.materials_tender.status || 'Не начат') : ''),
      )
    } else if (withVorPhase) {
      row.push(
        phase(phases.vor, PHASE_LABEL[t.vor_status || 'not_started'] || t.vor_status),
        phase(phases.vor, t.vor_sto_name || t.vor_responsible?.full_name || ''),
        phase(phases.vor, fmtDate(t.vor_end_date)),
        phase(phases.vor, t.vor_link || ''),
        phase(phases.vor, docCounts.vor?.[t.id] || 0),
      )
    }
    row.push(
      t.summary_proposal_link || '',
      t.folder_path || '',
      t.tg_published ? `Да${t.tg_published_at ? `, ${fmtDate(t.tg_published_at)}` : ''}` : (t.tg_skip ? 'Не публиковать' : ''),
      t.completion_letter_sent ? `Да${t.completion_letter_sent_at ? `, ${fmtDate(t.completion_letter_sent_at)}` : ''}` : '',
      fmtDate(t.start_date),
      fmtDate(t.end_date),
    )
    if (!hideNotes) row.push(t.notes || '')
    return row
  })
  return { headers, rows }
}

const COL_WIDTH = {
  '№ тендера': 10, 'Основной тендер №': 12, 'Объект': 28, 'Адрес объекта': 30, 'Описание работ': 44, 'Шифр РД': 34,
  'Статус': 22, 'Ответственный по тендеру': 26, 'Ответственный': 26, 'Ответственный (снабжение)': 26, 'Победитель': 30, 'Примечание': 40,
  'Путь к папке': 40, 'Направление': 22,
}

export async function buildTendersRegistryWorkbook({ headers, rows, sheetName = 'Реестр тендеров' }) {
  const mod = await import('xlsx-js-style')
  const XLSX = mod.utils ? mod : mod.default
  const border = { style: 'thin', color: { rgb: 'FFD0D5DD' } }
  const borders = { top: border, bottom: border, left: border, right: border }
  const headerStyle = {
    font: { bold: true }, fill: { fgColor: { rgb: 'FFE8ECF2' } }, border: borders,
    alignment: { wrapText: true, vertical: 'center', horizontal: 'center' },
  }
  const cellStyle = { border: borders, alignment: { wrapText: true, vertical: 'top' } }

  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows])
  const range = XLSX.utils.decode_range(ws['!ref'])
  for (let r = range.s.r; r <= range.e.r; r++) {
    for (let c = range.s.c; c <= range.e.c; c++) {
      const ref = XLSX.utils.encode_cell({ r, c })
      if (!ws[ref]) ws[ref] = { t: 's', v: '' }
      ws[ref].s = r === 0 ? headerStyle : cellStyle
    }
  }
  ws['!cols'] = headers.map((h) => ({ wch: COL_WIDTH[h] || Math.max(12, Math.min(28, h.length + 2)) }))
  ws['!rows'] = [{ hpt: 42 }]
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: range.e.r, c: range.e.c } }) }
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31))
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' })
}

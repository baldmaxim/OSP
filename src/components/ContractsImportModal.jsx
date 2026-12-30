import { useEffect, useMemo, useRef, useState } from 'react'
import * as XLSX from 'xlsx'
import XLSXStyle from 'xlsx-js-style'
import PizZip from 'pizzip'
import { db, signal } from '../api'
import { fetchAllRows } from '../utils/fetchAllRows'
import {
  IMPORT_COLUMNS,
  importColumns,
  mapHeaderRow,
  validateRow,
  normInn,
  normMatchName,
  importCreatedEvent,
  contractNumberOwners,
  pairInserted,
} from '../utils/contractsImport'
import { useRole } from '../contexts/RoleContext'
import { DOC_TYPES, buildDocIndex } from '../utils/contractAmendments'
import { LARIX_LINK_FIELD, LARIX_LINK_LABEL } from '../utils/contractLarix'
import { CONTRACT_KINDS, fullNumberKey, isNumberRepeat, isSchemeNumberTaken, parseContractNumber } from '../utils/contractNumbering'
import { summarizeMatch, summaryLine, summaryTitle } from '../utils/signalReview'
import './ContractsImportModal.css'

const CHUNK = 200
const KEY_TO_CANONICAL = Object.fromEntries(IMPORT_COLUMNS.map((c, i) => [c.key, i]))

// Пакетная нарезка массива.
function chunks(arr, size) {
  const out = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

// Значение ячейки для отчёта: даты — в ДД.ММ.ГГГГ, остальное — как есть.
function cellDisplay(v) {
  if (v == null) return ''
  if (v instanceof Date && !isNaN(v.getTime())) {
    const p = (n) => String(n).padStart(2, '0')
    return `${p(v.getDate())}.${p(v.getMonth() + 1)}.${v.getFullYear()}`
  }
  return String(v)
}

// Выпадающий список значений в колонке шаблона.
//
// SheetJS в открытой сборке НЕ умеет записывать data validation (`dataValidation`
// встречается только в парсере XML-формата), поэтому дописываем элемент в готовый
// xlsx: он же обычный zip, а pizzip в проекте уже есть (разбор .docx договоров).
// Порядок элементов внутри <worksheet> задан схемой: dataValidations идут после
// sheetData и перед hyperlinks/pageMargins/ignoredErrors — вставляем перед первым
// из них, иначе Excel сочтёт файл повреждённым.
const DV_ANCHORS = ['<hyperlinks', '<printOptions', '<pageMargins', '<pageSetup', '<ignoredErrors', '</worksheet>']
const xmlAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function addListValidations(buffer, lists) {
  const valid = lists.filter((l) => l.colIndex != null && l.values.length)
  if (!valid.length) return buffer
  try {
    const zip = new PizZip(buffer)
    const path = 'xl/worksheets/sheet1.xml'
    const file = zip.file(path)
    if (!file) return buffer
    const xml = file.asText()
    const at = DV_ANCHORS.map((a) => xml.indexOf(a)).filter((i) => i >= 0).sort((a, b) => a - b)[0]
    if (at == null) return buffer

    const dv =
      `<dataValidations count="${valid.length}">` +
      valid.map(({ colIndex, values, title }) => {
        const col = XLSX.utils.encode_col(colIndex)
        return `<dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1"` +
          ` errorTitle="${xmlAttr(title)}" error="Выберите значение из списка" sqref="${col}2:${col}2000">` +
          `<formula1>"${xmlAttr(values.join(','))}"</formula1>` +
          '</dataValidation>'
      }).join('') +
      '</dataValidations>'
    zip.file(path, xml.slice(0, at) + dv + xml.slice(at))
    return zip.generate({ type: 'arraybuffer', compression: 'DEFLATE' })
  } catch (err) {
    // Список — удобство, а не условие загрузки: шаблон отдаём и без него.
    console.error('Не удалось добавить выпадающий список в шаблон:', err)
    return buffer
  }
}

function downloadBlob(buffer, fileName) {
  const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

// Причины, по которым строка не загрузилась. Показываем их на экране результата:
// в файл ошибок служебные колонки добавлять нельзя — он должен грузиться обратно.
function skipReasons(row) {
  const r = row.result
  if (r.kind === 'error') return [...new Set(r.errors.map((e) => e.message))]
  if (row.saveError) return [`Ошибка сохранения: ${row.saveError}`]
  // невыбранное предупреждение
  return r.warnings.map((w) => {
    if (w.type === 'dup_number') return 'Пропущено пользователем: повторный номер договора'
    if (w.type === 'empty_number') return 'Пропущено пользователем: пустой номер договора'
    if (w.type === 'empty_date') return 'Пропущено пользователем: пустая дата договора'
    return 'Пропущено пользователем'
  })
}

// employees — справочник учёток (Map user_id → сотрудник): «Ответственный юрист» — только действующий юрист ОСП (utils/contractLawyer.js).
// numberAuto — номер договора не повторяется, следит база (миграция 20270431): повтор — ошибка строки, а не предупреждение.
// kinds — в базе есть вид договора (та же миграция): в шаблоне и отчёте — колонка «Вид договора», у договора пишется вид.
// numbersBlock — причина, по которой numberAuto и kinds пока неизвестны: файл не выбирают и шаблон не скачивают; onRetryNumbers —
// проверить ещё раз.
// signalReview — на сервере включена сверка с Signal и у человека есть право её вести (решает страница): после загрузки сервер
// сверяет созданные документы по снимку, итог — строкой в окне результата. Без него импорт как раньше.
function ContractsImportModal({ counterparties = [], objects = [], employees = null, refsReady = true, numberAuto = false, kinds = false, numbersBlock = '', onRetryNumbers = null, signalReview = false, onClose, onImported }) {
  const { userProfile } = useRole()
  const [step, setStep] = useState('select')     // select | preview | result
  const [fileName, setFileName] = useState('')
  const [parseError, setParseError] = useState('')
  const [parsed, setParsed] = useState([])        // [{ excelRow, raw, disp, result }]
  const [checked, setChecked] = useState(() => new Set())
  const [existingNumbers, setExistingNumbers] = useState(null) // Set | null (загружается)
  const [numberOwners, setNumberOwners] = useState(null) // Map: ключ номера → чей он (contractNumberOwners)
  // Дерево уже заведённых документов: { index, amendmentNumbers }.
  const [docs, setDocs] = useState(null)
  const [isProcessing, setIsProcessing] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [resultInfo, setResultInfo] = useState(null) // { created, notLoaded: [...] }
  // Итог сверки с Signal: null — не сверяли, { loading } — идёт, { summary } — готово (summarizeMatch).
  const [signalSum, setSignalSum] = useState(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  // Индексы справочников для сопоставления. Контрагенты из «Удалённых» к
  // договору не привязываются — их держим отдельно, только чтобы объяснить ошибку.
  const ctxRefs = useMemo(() => {
    const cpByInn = new Map()
    const cpByName = new Map()
    const cpDeletedByInn = new Set()
    const cpDeletedByName = new Set()
    const objByName = new Map()
    const pushMap = (m, k, id) => { if (!k) return; const a = m.get(k) || []; if (!a.includes(id)) a.push(id); m.set(k, a) }
    counterparties.forEach((cp) => {
      if (cp.deleted_at) {
        if (normInn(cp.inn)) cpDeletedByInn.add(normInn(cp.inn))
        if (normMatchName(cp.name)) cpDeletedByName.add(normMatchName(cp.name))
        return
      }
      pushMap(cpByInn, normInn(cp.inn), cp.id)
      pushMap(cpByName, normMatchName(cp.name), cp.id)
    })
    objects.forEach((o) => pushMap(objByName, normMatchName(o.name), o.id))
    return { cpByInn, cpByName, cpDeletedByInn, cpDeletedByName, objByName, lawyers: employees }
  }, [counterparties, objects, employees])

  // Существующие документы: нужны и для предупреждения «номер уже существует», и
  // для ДС — найти изменяемый документ по ID, проверить правила ветки и
  // унаследовать условия. Грузим одним запросом, дерево строим в памяти.
  useEffect(() => {
    let cancelled = false
    fetchAllRows((from, to) => db
      .from('contracts')
      .select('id, display_id, record_type, parent_contract_id, root_contract_id, status, deleted_at, contract_number, counterparty_id, object_id, changed_fields, contract_amount, psdc_total, gp_amount, currency, vat_rate, amount_includes_vat, bsm, work_name, work_start_date, work_end_date, warranty_retention_percent, warranty_retention_period, warranty_period')
      // Без однозначного порядка страницы после первой тысячи теряли и повторяли строки.
      .order('id', { ascending: true })
      .range(from, to))
      .then((rows) => {
        if (cancelled) return
        const live = rows.filter((r) => !r.deleted_at)
        const numbers = new Set()
        const amendmentNumbers = new Set()
        live.forEach((r) => {
          const n = String(r.contract_number || '').trim()
          if (!n) return
          if (r.record_type === 'dp') numbers.add(n)
          else amendmentNumbers.add(`${r.root_contract_id || r.id}|${n}`)
        })
        setDocs({ index: buildDocIndex(live), amendmentNumbers })
        setExistingNumbers(numbers)
        setNumberOwners(contractNumberOwners(rows))
      })
      .catch((err) => {
        if (cancelled) return
        console.error('Загрузка документов договоров:', err.message)
        // Без списка существующих документов импорт вслепую опасен: не ловятся
        // дубли номеров, а ДС не находят изменяемый документ. Блокируем.
        const missingColumn = err.code === '42703' || /does not exist/i.test(err.message || '')
        setLoadError(missingColumn
          ? `В базе не применены миграции договоров 20260906_contract_amendments и 20260908_psdc (${err.message}). Импорт недоступен, пока их не применят.`
          : `Не удалось загрузить существующие договоры: ${err.message}`)
      })
    return () => { cancelled = true }
  }, [])

  const stats = useMemo(() => {
    const s = { total: parsed.length, ready: 0, warn: 0, error: 0 }
    parsed.forEach((row) => {
      if (row.result.kind === 'ready') s.ready++
      else if (row.result.kind === 'warn') s.warn++
      else if (row.result.kind === 'error') s.error++
    })
    return s
  }, [parsed])

  const warnRows = useMemo(() => parsed.filter((r) => r.result.kind === 'warn'), [parsed])
  const toCreateCount = stats.ready + warnRows.filter((r) => checked.has(r.excelRow)).length

  async function handleFile(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setParseError('')
    setFileName(file.name)
    if (existingNumbers == null || docs == null || !refsReady) {
      setParseError('Идёт загрузка справочников, повторите через мгновение.')
      e.target.value = ''
      return
    }
    try {
      const buf = await file.arrayBuffer()
      // БЕЗ cellDates: даты-ячейки остаются Excel-серийниками (число в cell.v) и
      // разбираются через XLSX.SSF независимо от часового пояса. cellDates:true
      // создавал Date-объекты, зависящие от TZ, из-за чего даты «съезжали» на день.
      const wb = XLSX.read(buf, { type: 'array' })
      const ws = wb.Sheets[wb.SheetNames[0]]
      if (!ws || !ws['!ref']) { setParseError('Файл пуст или не содержит данных.'); e.target.value = ''; return }
      const range = XLSX.utils.decode_range(ws['!ref'])

      const headerRow = []
      for (let c = range.s.c; c <= range.e.c; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r: range.s.r, c })]
        headerRow.push(cell ? cell.v : '')
      }
      const { colIndexByKey } = mapHeaderRow(headerRow)

      const ctx = {
        ...ctxRefs,
        existingNumbers,
        // Номер договора не повторяется — только когда за этим следит база (миграция 20270431). Копия: номера файла добавляются ниже.
        ...(numberAuto ? { numberOwners: new Map(numberOwners) } : {}),
        kinds,
        docIndex: docs.index,
        // Копия: по мере успешной загрузки строк файла пополняем её, чтобы
        // дубль номера ДС внутри одного файла тоже отлавливался.
        amendmentNumbers: new Set(docs.amendmentNumbers),
      }
      const rows = []
      for (let r = range.s.r + 1; r <= range.e.r; r++) {
        const raw = {}
        const disp = {}
        let nonEmpty = false
        for (const col of IMPORT_COLUMNS) {
          const c = colIndexByKey[col.key]
          // Колонки нет в файле (старый шаблон) — значение пустое.
          const cell = c == null ? null : ws[XLSX.utils.encode_cell({ r, c })]
          let val = cell ? cell.v : ''
          if ((col.key === LARIX_LINK_FIELD || col.key === 'signal_link') && cell && cell.l && cell.l.Target) val = cell.l.Target
          raw[col.key] = val == null ? '' : val
          disp[col.key] = cell ? (cell.w != null ? cell.w : val) : ''
          if (raw[col.key] !== '' && raw[col.key] != null) nonEmpty = true
        }
        if (!nonEmpty) continue
        const result = validateRow(raw, ctx)
        // Номер ДС из принятой строки резервируем сразу: две одинаковые строки в
        // одном файле не должны обе пройти проверку уникальности.
        const p = result.payload
        if (p && p.record_type !== 'dp' && p.contract_number) {
          const parent = ctx.docIndex.byId.get(p.parent_contract_id)
          const rootId = parent?.root_contract_id || parent?.id
          if (rootId) ctx.amendmentNumbers.add(`${rootId}|${String(p.contract_number).trim()}`)
        }
        const numberK = p && p.record_type === 'dp' && ctx.numberOwners ? fullNumberKey(p.contract_number) : null
        if (numberK) ctx.numberOwners.set(numberK, `в строке ${r + 1} этого файла`)
        rows.push({ excelRow: r + 1, raw, disp, result })
      }

      if (rows.length === 0) { setParseError('В файле нет строк с данными (после строки заголовков).'); e.target.value = ''; return }

      setParsed(rows)
      setChecked(new Set())
      setStep('preview')
    } catch (err) {
      console.error('Ошибка чтения Excel:', err)
      setParseError('Не удалось прочитать файл. Убедитесь, что это .xlsx с одним листом.')
    } finally {
      e.target.value = ''
    }
  }

  function toggleCheck(excelRow) {
    setChecked((prev) => { const n = new Set(prev); n.has(excelRow) ? n.delete(excelRow) : n.add(excelRow); return n })
  }
  function checkAllWarns(on) {
    setChecked(on ? new Set(warnRows.map((r) => r.excelRow)) : new Set())
  }

  // Файл выбирают, когда есть всё, по чему он разбирается.
  const waiting = existingNumbers == null || !refsReady || !!numbersBlock

  function downloadTemplate() {
    const headers = importColumns(kinds).map((c) => c.header)
    const ws = XLSX.utils.aoa_to_sheet([headers])
    ws['!cols'] = headers.map((h) => ({ wch: Math.max(14, h.length + 2) }))
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Договоры')
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' })
    downloadBlob(
      addListValidations(buf, [
        { colIndex: KEY_TO_CANONICAL.record_type, values: DOC_TYPES.map((t) => t.label), title: 'Тип документа' },
        { colIndex: KEY_TO_CANONICAL.handled_by_us, values: ['Да', 'Нет'], title: 'Ведёт наш отдел' },
        ...(kinds ? [{ colIndex: KEY_TO_CANONICAL.contract_kind, values: CONTRACT_KINDS.map((k) => k.label), title: 'Вид договора' }] : []),
      ]),
      'Шаблон_импорта_договоров.xlsx',
    )
  }

  // Сверка созданных документов с Signal: порциями по 200, не дольше 5 с на порцию; результат не задерживает окно итога, а сбой
  // или задержка сервера дают «без папки или ожидают» — итог не выдумывается. Считаются уникальные id успешно созданных документов.
  async function runSignalMatch(createdIds) {
    const ids = [...new Set(createdIds)]
    if (!ids.length) return
    setSignalSum({ loading: true })
    const res = await signal.match(ids, { timeoutMs: 5000 })
    if (alive.current) setSignalSum({ summary: summarizeMatch(ids, res.items) })
  }

  async function handleConfirm() {
    setIsProcessing(true)
    try {
      const toCreate = [
        ...parsed.filter((r) => r.result.kind === 'ready'),
        ...warnRows.filter((r) => checked.has(r.excelRow)),
      ]
      let created = 0
      const createdIds = [] // id успешно созданных документов (обе ветви вставки) — для сверки с Signal
      const junction = []
      const failed = []
      // «История» каждого созданного документа: «Создание» с файлом и строкой (как у формы «Добавить»).
      const history = []
      let author = { name: userProfile?.full_name || null, role: null }
      try { author = { ...author, role: localStorage.getItem('userRole') || null } } catch { /* хранилище недоступно */ }
      const createdEvent = (rec, row) => importCreatedEvent({
        contractId: rec.id,
        payload: row ? row.result.payload : rec,
        parentDisplayId: docs?.index?.byId.get((row ? row.result.payload : rec).parent_contract_id)?.display_id ?? null,
        fileName,
        excelRow: row ? row.excelRow : null,
        author,
      })
      const INSERTED = 'id, counterparty_id, record_type, contract_number, object_id, parent_contract_id'

      for (const chunk of chunks(toCreate, CHUNK)) {
        const payloads = chunk.map((x) => x.result.payload)
        const { data, error } = await db.from('contracts').insert(payloads).select(INSERTED)
        if (!error) {
          created += (data || []).length
          ;(data || []).forEach((d) => { if (d?.id) createdIds.push(d.id) })
          ;(data || []).forEach((d) => { if (d.counterparty_id) junction.push({ contract_id: d.id, counterparty_id: d.counterparty_id, sort_order: 0 }) })
          pairInserted(chunk, data).forEach(({ rec, row }) => history.push(createdEvent(rec, row)))
        } else {
          // Изолируем сбойную строку — вставляем по одной, остальные из чанка сохраняются.
          for (const x of chunk) {
            const { data: d, error: e } = await db.from('contracts').insert(x.result.payload).select(INSERTED).single()
            if (e) {
              // Номер по схеме КОД-ДП-ГГ-NNN не повторяется (миграция 20270110) — понятная причина вместо имени индекса.
              // Полный номер не повторяется (20270431) — у какого договора он есть, говорит база.
              x.saveError = isNumberRepeat(e) ? e.message : x.result.payload.record_type === 'dp' && parseContractNumber(x.result.payload.contract_number) && isSchemeNumberTaken(e)
                ? `Номер ${x.result.payload.contract_number} уже есть у другого договора: номера по схеме не повторяются`
                : e.message
              failed.push(x)
            }
            else {
              created++
              if (d?.id) createdIds.push(d.id)
              if (d.counterparty_id) junction.push({ contract_id: d.id, counterparty_id: d.counterparty_id, sort_order: 0 })
              history.push(createdEvent(d, x))
            }
          }
        }
      }

      // Стороны договора (та же логика, что и в ручной форме): одна сторона, sort_order 0.
      for (const jchunk of chunks(junction, CHUNK)) {
        const { error } = await db.from('contract_counterparties').insert(jchunk)
        if (error) console.error('Ошибка записи сторон договора:', error.message)
      }

      // Документы уже созданы; если «История» не записалась — сказать об этом, а не промолчать.
      let historyFailed = 0
      for (const hchunk of chunks(history, CHUNK)) {
        const { error } = await db.from('contract_audit_log').insert(hchunk)
        if (error) {
          historyFailed += hchunk.length
          console.error('Ошибка записи истории договоров:', error.message)
        }
      }

      const notLoaded = [
        ...parsed.filter((r) => r.result.kind === 'error'),
        ...warnRows.filter((r) => !checked.has(r.excelRow)),
        ...failed,
      ].sort((a, b) => a.excelRow - b.excelRow)

      setResultInfo({ created, notLoaded, historyFailed })
      setStep('result')
      if (signalReview) runSignalMatch(createdIds)
    } catch (err) {
      console.error('Ошибка импорта:', err)
      setParseError('Ошибка при сохранении: ' + (err.message || err))
    } finally {
      setIsProcessing(false)
    }
  }

  function downloadReport() {
    const rows = resultInfo?.notLoaded || []
    if (rows.length === 0) return
    // Ровно тот же шаблон: те же колонки, тот же порядок, те же заголовки.
    // Никаких служебных колонок, комментариев и листов — причины ошибок человек
    // читает на странице, а файл должен открываться и грузиться обратно как есть.
    const columns = importColumns(kinds)
    const header = columns.map((c) => c.header)
    const aoa = [header]
    rows.forEach((row) => {
      aoa.push(columns.map((c) => cellDisplay(row.disp[c.key])))
    })
    const ws = XLSXStyle.utils.aoa_to_sheet(aoa)
    ws['!cols'] = header.map((h) => ({ wch: Math.max(14, h.length + 2) }))

    const RED = { fill: { patternType: 'solid', fgColor: { rgb: 'FFF4CCCC' } } }
    rows.forEach((row, i) => {
      if (row.result.kind !== 'error') return // пропуски пользователя и ДС не красим
      const errKeys = new Set(row.result.errors.map((e) => e.key))
      errKeys.forEach((key) => {
        const c = KEY_TO_CANONICAL[key]
        if (c == null) return
        const ref = XLSXStyle.utils.encode_cell({ r: i + 1, c })
        if (!ws[ref]) ws[ref] = { t: 's', v: '' }
        ws[ref].s = RED
      })
    })
    const wb = XLSXStyle.utils.book_new()
    XLSXStyle.utils.book_append_sheet(wb, ws, 'Отчёт')
    XLSXStyle.writeFile(wb, 'Отчёт_импорта_договоров.xlsx')
  }

  function finish() {
    if (onImported) onImported(resultInfo?.created || 0)
    onClose()
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal cim-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Импорт договоров из Excel</h3>
          <button className="modal-close" onClick={onClose}>×</button>
        </div>

        <div className="cim-body">
          {/* Шаг 1 — выбор файла */}
          {step === 'select' && (
            <div className="cim-select">
              <p className="cim-hint">
                Загрузите файл <strong>.xlsx</strong> (один лист, первая строка — заголовки).
                Импорт только создаёт новые документы и никогда не изменяет существующие.
                Для ДС в колонке «Тип» выберите подвид, а в «ID изменяемого документа» укажите
                ID документа, который это соглашение меняет: у договора — 131, у ДС — 131.1 (ячейка — текстовая).
              </p>
              <p className="cim-hint">
                Контрагент ищется по ИНН (название — только если ИНН пуст); контрагенты из
                «Удалённых» не привязываются. Юрист — по ФИО из сотрудников. «Ведёт наш отдел» —
                «Да» / «Нет». Внесён ли договор в Larix, определяется по колонке «{LARIX_LINK_LABEL}»:
                ссылка указана — внесён.
              </p>
              {kinds && (
                <p className="cim-hint">
                  «Вид договора» — необязательная колонка: «Подряд», «Реализация», «Аренда» или «Услуги»; пусто — вид не указан.
                  У ДС своего вида нет.
                </p>
              )}
              <div className="cim-select-actions">
                <button type="button" className="btn-secondary" onClick={downloadTemplate} disabled={!!numbersBlock}>Скачать шаблон</button>
                <label className={`btn-primary cim-file-label${waiting ? ' is-disabled' : ''}`}>
                  Выбрать файл .xlsx
                  <input type="file" accept=".xlsx" onChange={handleFile} disabled={waiting} hidden />
                </label>
              </div>
              {loadError && <p className="cim-error">{loadError}</p>}
              {onRetryNumbers && (
                <p className="cim-error" role="alert">
                  {numbersBlock}{' '}
                  <button type="button" className="qfilter" onClick={onRetryNumbers}>Повторить</button>
                </p>
              )}
              {waiting && !loadError && !onRetryNumbers && <p className="cim-loading">Загрузка справочников…</p>}
              {parseError && <p className="cim-error">{parseError}</p>}
            </div>
          )}

          {/* Шаг 2 — предпросмотр */}
          {step === 'preview' && (
            <div className="cim-preview">
              <div className="cim-file">Файл: <strong>{fileName}</strong></div>
              <div className="cim-stats">
                <div className="cim-stat"><span className="cim-stat-v">{stats.total}</span><span className="cim-stat-l">Всего строк</span></div>
                <div className="cim-stat is-ready"><span className="cim-stat-v">{stats.ready}</span><span className="cim-stat-l">Готовы</span></div>
                <div className="cim-stat is-warn"><span className="cim-stat-v">{stats.warn}</span><span className="cim-stat-l">Требуют подтверждения</span></div>
                <div className="cim-stat is-error"><span className="cim-stat-v">{stats.error}</span><span className="cim-stat-l">С ошибками</span></div>
              </div>

              {warnRows.length > 0 && (
                <div className="cim-warn-block">
                  <div className="cim-warn-head">
                    <h4>Требуют подтверждения ({warnRows.length})</h4>
                    <div className="cim-warn-bulk">
                      <button type="button" className="qfilter" onClick={() => checkAllWarns(true)}>Отметить все</button>
                      <button type="button" className="qfilter" onClick={() => checkAllWarns(false)}>Снять все</button>
                    </div>
                  </div>
                  <p className="cim-hint">Отметьте строки, которые всё равно нужно создать. {numberAuto
                    ? 'Пустой номер останется пустым — его можно присвоить потом в форме договора, а у завершённого — только после возврата из «Завершено».'
                    : 'Повторный номер создаёт новый самостоятельный договор — существующий не меняется.'}</p>
                  <div className="cim-warn-table-wrap">
                    <table className="cim-warn-table">
                      <thead>
                        <tr>
                          <th className="cim-cb"></th>
                          <th>Строка</th>
                          <th>№ договора</th>
                          <th>Контрагент</th>
                          <th>Объект</th>
                          <th>Причина</th>
                        </tr>
                      </thead>
                      <tbody>
                        {warnRows.map((row) => (
                          <tr key={row.excelRow} className={checked.has(row.excelRow) ? 'is-checked' : ''}>
                            <td className="cim-cb">
                              <input type="checkbox" checked={checked.has(row.excelRow)} onChange={() => toggleCheck(row.excelRow)} />
                            </td>
                            <td>{row.excelRow}</td>
                            <td>{cellDisplay(row.disp.contract_number) || '—'}</td>
                            <td>{cellDisplay(row.disp.counterparty_name) || '—'}</td>
                            <td>{cellDisplay(row.disp.object_name) || '—'}</td>
                            <td>{row.result.warnings.map((w) => w.label).join('; ')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {stats.error > 0 && (
                <>
                  <p className="cim-note cim-note-error">{stats.error} строк(и) с ошибками данных не будут загружены:</p>
                  <div className="cim-warn-table-wrap">
                    <table className="cim-warn-table">
                      <thead>
                        <tr>
                          <th>Строка</th>
                          <th>№ документа</th>
                          <th>Причина</th>
                        </tr>
                      </thead>
                      <tbody>
                        {parsed.filter((r) => r.result.kind === 'error').map((row) => (
                          <tr key={row.excelRow}>
                            <td>{row.excelRow}</td>
                            <td>{cellDisplay(row.disp.contract_number) || '—'}</td>
                            <td>{skipReasons(row).join('; ')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Шаг 3 — итог */}
          {step === 'result' && resultInfo && (
            <div className="cim-result">
              <div className="cim-result-big">Создано договоров: <strong>{resultInfo.created}</strong></div>
              {signalSum && (
                <p className="cim-note cim-signal" role="status" title={signalSum.summary ? summaryTitle(signalSum.summary) : undefined}>
                  {signalSum.summary ? summaryLine(signalSum.summary) : 'Signal: сверяем созданные документы…'}
                </p>
              )}
              {resultInfo.historyFailed > 0 && (
                <p className="cim-note">Документы созданы, но у {resultInfo.historyFailed} из них в «Историю» не записалось событие создания — сообщите администратору.</p>
              )}
              {resultInfo.notLoaded.length > 0 ? (
                <>
                  {/* Причины показываем здесь: в файле ошибок их быть не должно —
                      он повторяет шаблон и должен грузиться обратно как есть. */}
                  <p className="cim-note">Не загружено строк: <strong>{resultInfo.notLoaded.length}</strong>. Исправьте их в отчёте (ошибочные ячейки подсвечены) и загрузите файл повторно.</p>
                  <div className="cim-warn-table-wrap">
                    <table className="cim-warn-table">
                      <thead>
                        <tr>
                          <th>Строка</th>
                          <th>№ документа</th>
                          <th>Причина</th>
                        </tr>
                      </thead>
                      <tbody>
                        {resultInfo.notLoaded.map((row) => (
                          <tr key={row.excelRow}>
                            <td>{row.excelRow}</td>
                            <td>{cellDisplay(row.disp.contract_number) || '—'}</td>
                            <td>{skipReasons(row).join('; ')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <p className="cim-note">Все подходящие строки успешно загружены.</p>
              )}
            </div>
          )}
        </div>

        <div className="cim-footer">
          {step === 'preview' && (
            <>
              <button type="button" className="btn-secondary" onClick={() => setStep('select')} disabled={isProcessing}>Назад</button>
              <button type="button" className="btn-primary" onClick={handleConfirm} disabled={isProcessing || toCreateCount === 0}>
                {isProcessing ? 'Создание…' : `Завершить импорт (${toCreateCount})`}
              </button>
            </>
          )}
          {step === 'result' && (
            <>
              {resultInfo?.notLoaded.length > 0 && (
                <button type="button" className="btn-secondary" onClick={downloadReport}>Скачать отчёт</button>
              )}
              <button type="button" className="btn-primary" onClick={finish}>Готово</button>
            </>
          )}
          {step === 'select' && (
            <button type="button" className="btn-secondary" onClick={onClose}>Отмена</button>
          )}
        </div>
      </div>
    </div>
  )
}

export default ContractsImportModal

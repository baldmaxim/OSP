import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { db } from '../api'
import { useRole } from '../contexts/RoleContext'
import FilterDropdown from '../components/FilterDropdown'
import KpRateDocCell from '../components/rates/KpRateDocCell'
import SupplyInvoiceCell from '../components/rates/SupplyInvoiceCell'
import LarixRegistrySection from './LarixRegistrySection'
import {
  fmtMoney, fmtCount, fmtDate, fmtRefreshed, describeRegistryError, PAGE_SIZES, useDebounced,
  applyInFilter, fetchAllRows, downloadXlsx, todayStamp, moscowDayStart, moscowDayEnd, fmtMoscowDate,
} from '../utils/ratesRegistry'
import { SOURCE_FILTER_OPTIONS, SOURCE_KINDS, kpEstimateVersionLabel } from '../utils/kpRegistrySources'
import { deleteManualRate, loadDocument } from '../services/kpManualRates'
import { importAvailable } from '../services/supplyRegistryImport'
import { forgetSupplyCheckIndex } from '../services/supplyRegistryCheck'
import { forgetRegistryPrices } from '../services/supplyPriceSources'
import { isSupplyDocRow, loadDocLineStatus } from '../services/supplyRegistryDocs'
import './RatesRegistryPage.css'

// Цены подрядчиков из кабинета по идущим тендерам (миграция 20261102) — только администратору.
const ContractorBidsSection = lazy(() => import('../components/contractor/ContractorBidsSection'))
// Реестр КП (миграция 20261122): расценка, добавленная вручную, проверка расценок по файлу, просмотр файла-источника.
const KpManualRateDialog = lazy(() => import('../components/rates/KpManualRateDialog'))
const KpRateCheckDialog = lazy(() => import('../components/rates/KpRateCheckDialog'))
const S3DocumentPreview = lazy(() => import('../components/S3DocumentPreview'))
// Реестр СУ-10 (миграция 20270224): загрузка расценок из Excel; (20270227) окно «Расценка» по нажатию на строку.
const SupplyRegistryImportDialog = lazy(() => import('../components/rates/SupplyRegistryImportDialog'))
const SupplyRateDetailsDialog = lazy(() => import('../components/rates/SupplyRateDetailsDialog'))
// Реестр СУ-10: проверка цен файла по реестру — позиции ищутся, как в тендерах на материалы (миграции нет).
const SupplyRateCheckDialog = lazy(() => import('../components/rates/SupplyRateCheckDialog'))

// task 356/354/411: «Реестр расценок» — общий список расценок из разных источников.
//   1) От подрядчиков (КП) — представление kp_rates_registry (дедуп на стороне БД).
//   2) Снабжение СУ-10 — supply_rates_registry (вкладка «ДП и ДС» — заглушка — убрана 10.11.2026).
//   3) Договорные расценки (Larix) — представление larix_rates_registry, загрузка из Larix.CPM раз в день
//      (server/osp-api/src/lib/larixSync.js), вкладка — LarixRegistrySection.
//   4) Цены подрядчиков по тендерам, которые ещё идут (tender_bid_rates), — переключатель «Актуальные тендеры» во вкладке
//      «От подрядчиков (КП)» (10.12.2026: прежняя отдельная вкладка администратора объединена с КП, видят все с правом
//      «Реестр расценок», миграция 20270320) — ContractorBidsSection. После завершения тендера цены попадают в «Завершённые
//      тендеры» (миграция 20261103). Ссылка — /rates-registry?tab=bids (откроет «Актуальные тендеры»).
//
// task 411: всё серверное — пагинация (.range + count), фильтры (.eq/.gte/.lte),
// поиск (.ilike по триграммному индексу), сортировка (.order). В браузер грузится
// только текущая страница, а не весь реестр.

// Сопоставление UI-сортировки → колонке представления.
const SORT_COLUMN = {
  name: 'item_name',
  price: 'price',
  date: 'proposal_date',
  tender: 'tender_desc',
  counterparty: 'counterparty_name',
}

const SELECT_COLS =
  'id,item_type,item_name,unit,price,tender_id,counterparty_id,object_id,tender_desc,object_name,counterparty_name,proposal_date'
// Откуда строка (миграция 20261122): КП из файла (ВОР и файл КП), кабинет подрядчика или добавлена вручную. Колонок ещё
// нет (база раньше миграции) — 42703: страница работает как раньше, без колонки «Документ (ВОР)» и без кнопок
// «Проверить по файлу» / «Добавить расценку». Признак — на модуль: повторный заход не спрашивает базу снова.
const SOURCE_COLS = ',source_kind,estimate_name,source_doc_id,source_doc_name,source_url,manual_id,note'
let sourcesKnown = null
// Э2 добавляет версию только к КП из файла. Если база старше Э2 — остаются
// прежняя колонка источника и ручные расценки (не откатываем весь набор полей).
const KP_VERSION_COLS = ',estimate_version_id,estimate_version_seq,estimate_version_created_at,estimate_version_superseded_at'
let kpVersionsKnown = null
const isMissingColumn = (err) => ['42703', 'PGRST204'].includes(err?.code) || /column .* does not exist/i.test(String(err?.message || ''))

// task 412: вкладка «Расценки от снабжения СУ-10» — серверная пагинация/поиск/сортировка
// над представлением supply_rates_registry (источник tender_vor_supply_rates).
// СУ-10 — источник (source_name), не подрядчик; price — единичная цена материала.
// Миграция 20270224: ещё и расценки, загруженные из Excel («Загрузить из Excel», право правки реестра) — у них свой
// источник из файла, а тендер и объект могут быть текстом из файла (без ссылки и без id).
const SUPPLY_SELECT_COLS =
  'id,source_type,source_name,item_name,unit,price,tender_id,object_id,tender_desc,object_name,rate_date'
// Миграция 20270227: подробности загруженной расценки (окно «Расценка» по нажатию на строку) и ссылка на счёт (колонка
// «Документ»). Читаются той же выборкой страницы — нажатие на строку не ждёт сервера. Колонок нет (база раньше миграции,
// 42703) — без колонки «Документ», окно — с тем, что есть. Признак — на модуль: повторный заход базу не спрашивает.
const SUPPLY_DETAIL_COLS =
  ',import_id,contractor_label,doc_number,order_number,source_file,invoice_url,object_label,tender_label,row_no'
let supplyDetailsKnown = null
// Миграция 20270306: строки счетов и КП, загруженных в тендер (source_type 'supply_doc'), — файл строки и «файл удалён из
// тендера». Колонок нет (база раньше миграции, 42703) — строк счетов в реестре и так нет: без этих колонок, подробности
// 20270227 остаются. Признак — на модуль.
const SUPPLY_DOC_COLS = ',doc_id,doc_deleted_at'
let supplyDocsKnown = null
const SUPPLY_SORT_COLUMN = {
  name: 'item_name', price: 'price', date: 'rate_date', tender: 'tender_desc',
}
// Есть ли в базе загрузка из Excel (миграция 20270224) — один раз на модуль: null — не проверяли.
let supplyImportKnown = null

function SupplyRegistrySection({ canEdit = false }) {
  const [search, setSearch] = useState('')
  const debouncedSearch = useDebounced(search, 400)
  // Объект/Тендер — множественный выбор (пустой массив = фильтр не применён).
  const [objectIds, setObjectIds] = useState([])
  const [tenderIds, setTenderIds] = useState([])
  const [priceMin, setPriceMin] = useState('')
  const [priceMax, setPriceMax] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [sortBy, setSortBy] = useState('name')
  const [sortDir, setSortDir] = useState('asc')
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState(100)

  const [rows, setRows] = useState([])
  const [totalCount, setTotalCount] = useState(0)
  // Точный подсчёт по вью мог упереться в statement_timeout — тогда оцениваем.
  const [countFailed, setCountFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [exporting, setExporting] = useState(false)
  // Загрузка из Excel: кнопка — праву правки и только если миграция применена; после загрузки — перечитать страницу.
  const [importReady, setImportReady] = useState(supplyImportKnown === true)
  const [importOpen, setImportOpen] = useState(false)
  const [notice, setNotice] = useState(null)
  const [reloadToken, setReloadToken] = useState(0)
  // Окно «Расценка» (строка страницы) и есть ли в базе подробности строки (миграция 20270227).
  const [detailsRow, setDetailsRow] = useState(null)
  const [detailsEnabled, setDetailsEnabled] = useState(supplyDetailsKnown !== false)
  // Строки счетов тендеров (миграция 20270306): применена ли строка в тендере — Map id → да/нет для показанных строк (null —
  // статус не прочитан или функции нет); открытый файл строки.
  const [docStatus, setDocStatus] = useState(null)
  const [docPreview, setDocPreview] = useState(null)
  // Окно «Проверить по файлу» — всем, кто видит вкладку: только чтение реестра.
  const [checkOpen, setCheckOpen] = useState(false)

  // Только объекты/тендеры, по которым есть расценки снабжения (distinct из реестра).
  const [objects, setObjects] = useState([])
  const [tenders, setTenders] = useState([])

  useEffect(() => {
    if (!canEdit || supplyImportKnown !== null) return
    let cancelled = false
    importAvailable()
      .then((ok) => { supplyImportKnown = ok; if (!cancelled) setImportReady(ok) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [canEdit])

  const afterImportChange = (text) => {
    forgetSupplyCheckIndex()
    forgetRegistryPrices()
    setReloadToken((t) => t + 1)
    if (text) {
      setNotice(text)
      setTimeout(() => setNotice((n) => (n === text ? null : n)), 10000)
    }
  }

  // См. комментарий в KP-секции: длины справочников держим в ref, иначе их
  // асинхронная загрузка перезапускает эффекты и данные грузятся дважды.
  const optionCounts = useRef({ objects: 0, tenders: 0 })
  useEffect(() => { optionCounts.current.objects = objects.length }, [objects.length])
  useEffect(() => { optionCounts.current.tenders = tenders.length }, [tenders.length])

  const applyFilters = useCallback((q) => {
    const s = debouncedSearch.trim()
    if (s) q = q.ilike('item_name', `%${s}%`)
    q = applyInFilter(q, 'object_id', objectIds, optionCounts.current.objects)
    q = applyInFilter(q, 'tender_id', tenderIds, optionCounts.current.tenders)
    if (priceMin !== '' && !isNaN(Number(priceMin))) q = q.gte('price', Number(priceMin))
    if (priceMax !== '' && !isNaN(Number(priceMax))) q = q.lte('price', Number(priceMax))
    // День расценки — по Москве (см. moscowDayStart).
    if (dateFrom) q = q.gte('rate_date', moscowDayStart(dateFrom))
    if (dateTo) q = q.lte('rate_date', moscowDayEnd(dateTo))
    return q
  }, [debouncedSearch, objectIds, tenderIds, priceMin, priceMax, dateFrom, dateTo])

  // Общее число строк считаем отдельным эффектом и только при смене фильтров:
  // от номера страницы count не зависит, а по вью он дорогой — раньше полный
  // пересчёт уходил на каждое нажатие «Вперёд».
  useEffect(() => {
    let cancelled = false
    const run = async () => {
      try {
        let cq = db.from('supply_rates_registry').select('id', { count: 'exact', head: true })
        cq = applyFilters(cq)
        const { count, error } = await cq
        if (error) throw error
        if (cancelled) return
        setTotalCount(count || 0)
        setCountFailed(false)
      } catch {
        // Таймаут подсчёта не должен ронять уже показанные строки.
        if (!cancelled) setCountFailed(true)
      }
    }
    run()
    return () => { cancelled = true }
  }, [applyFilters, reloadToken])

  useEffect(() => {
    let cancelled = false
    const loadRefs = async () => {
      try {
        // Постранично: шлюз отдаёт не больше 1000 строк, а тендеров с ценами снабжения становится всё больше.
        const [objRows, tRows] = await Promise.all([
          fetchAllRows((from, to) => db.from('supply_rates_registry_filter_objects').select('object_id, object_name')
            .order('object_id').order('object_name').range(from, to)),
          fetchAllRows((from, to) => db.from('supply_rates_registry_filter_tenders').select('tender_id, tender_desc')
            .order('tender_id').order('tender_desc').order('object_id').range(from, to)),
        ])
        if (cancelled) return
        setObjects(objRows
          .filter(o => o.object_id && o.object_name)
          .sort((a, b) => a.object_name.localeCompare(b.object_name, 'ru')))
        setTenders(tRows
          .filter(t => t.tender_id && t.tender_desc)
          .sort((a, b) => a.tender_desc.localeCompare(b.tender_desc, 'ru')))
      } catch (err) {
        console.error('Ошибка загрузки справочников снабжения:', err.message)
      }
    }
    loadRefs()
    return () => { cancelled = true }
  }, [reloadToken])

  useEffect(() => {
    setPage(0)
  }, [debouncedSearch, objectIds, tenderIds, priceMin, priceMax, dateFrom, dateTo, sortBy, sortDir, pageSize])

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      setLoading(true)
      setError(null)
      try {
        const from = page * pageSize
        const to = from + pageSize - 1
        const query = (cols) => applyFilters(db.from('supply_rates_registry').select(cols))
          .order(SUPPLY_SORT_COLUMN[sortBy] || 'item_name', { ascending: sortDir === 'asc', nullsFirst: false })
          .order('id', { ascending: true })
          .range(from, to)
        let withDetails = supplyDetailsKnown !== false
        let withDocs = withDetails && supplyDocsKnown !== false
        const cols = () => SUPPLY_SELECT_COLS + (withDetails ? SUPPLY_DETAIL_COLS : '') + (withDocs ? SUPPLY_DOC_COLS : '')
        let { data, error: qErr } = await query(cols())
        // Сначала без колонок строк счетов (база раньше 20270306), потом и без подробностей (раньше 20270227).
        if (qErr && withDocs && isMissingColumn(qErr)) {
          withDocs = false
          ;({ data, error: qErr } = await query(cols()))
        }
        if (qErr && withDetails && isMissingColumn(qErr)) {
          withDetails = false
          ;({ data, error: qErr } = await query(cols()))
        }
        if (qErr) throw qErr
        supplyDetailsKnown = withDetails
        if (withDetails) supplyDocsKnown = withDocs
        if (cancelled) return
        setDetailsEnabled(withDetails)
        setRows(data || [])
        // Статус строк счетов — отдельным запросом после показа страницы: таблица не ждёт.
        if ((data || []).some(isSupplyDocRow)) {
          loadDocLineStatus(data).then((m) => { if (!cancelled) setDocStatus(m) })
        }
        // Если точный подсчёт не прошёл — оцениваем так, чтобы «Вперёд»
        // продолжало работать до реального конца данных.
        if (countFailed) {
          const n = data?.length || 0
          setTotalCount(from + n + (n === pageSize ? pageSize : 0))
        }
      } catch (err) {
        if (cancelled) return
        console.error('Ошибка загрузки расценок снабжения:', err.message)
        setError(describeRegistryError(err))
        setRows([])
        setTotalCount(0)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    run()
    return () => { cancelled = true }
  }, [page, pageSize, sortBy, sortDir, applyFilters, countFailed, reloadToken])

  const resetFilters = () => {
    setSearch(''); setObjectIds([]); setTenderIds([])
    setPriceMin(''); setPriceMax(''); setDateFrom(''); setDateTo('')
    setSortBy('name'); setSortDir('asc')
  }
  const hasActiveFilters = Boolean(
    search || objectIds.length || tenderIds.length || priceMin || priceMax || dateFrom || dateTo
  )

  // Экспорт СУ-10 в Excel: все строки под текущие фильтры (без фильтров — весь реестр).
  const handleExport = async () => {
    setExporting(true)
    try {
      const withDetails = supplyDetailsKnown === true
      const rowsAll = await fetchAllRows((from, to) => {
        let q = db.from('supply_rates_registry').select(SUPPLY_SELECT_COLS + (withDetails ? SUPPLY_DETAIL_COLS : ''))
        q = applyFilters(q)
        return q
          .order(SUPPLY_SORT_COLUMN[sortBy] || 'item_name', { ascending: sortDir === 'asc', nullsFirst: false })
          .order('id', { ascending: true })
          .range(from, to)
      })
      if (rowsAll.length === 0) { alert('Нет строк для выгрузки под текущие фильтры.'); return }
      // Подробности — теми же заголовками, что в файле загрузки: выгрузку можно загрузить обратно (такие же расценки
      // пропустятся, utils/supplyRegistryImport). «Поставщик» — до 10.12.2026 «Источник» (загрузка принимает обе шапки).
      const headers = ['№ п/п', 'Поставщик', 'Объект', 'Наименование', 'Ед. изм.', 'Цена, ₽', 'Тендер', 'Дата расценки',
        ...(withDetails ? ['Подрядчик по папке', '№ документа из имени файла', '№ заявки / заказа', 'Файл-источник', 'Ссылка на счёт'] : [])]
      const dataRows = rowsAll.map((r, i) => [
        i + 1,
        r.source_name || 'СУ-10',
        r.object_name || '',
        r.item_name || '',
        r.unit || '',
        r.price != null ? Number(r.price) : '',
        r.tender_desc || '',
        r.rate_date ? fmtMoscowDate(r.rate_date) : '',
        ...(withDetails ? [r.contractor_label || '', r.doc_number || '', r.order_number || '', r.source_file || '', r.invoice_url || ''] : []),
      ])
      downloadXlsx(headers, dataRows, 'Расценки СУ-10', `Реестр расценок (СУ-10) ${todayStamp()}.xlsx`,
        [6, 10, 24, 46, 10, 14, 40, 14, ...(withDetails ? [24, 16, 16, 40, 30] : [])])
    } catch (err) {
      alert('Ошибка выгрузки: ' + (err.message || err))
    } finally {
      setExporting(false)
    }
  }

  const toggleSort = (col) => {
    if (sortBy === col) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'))
    else { setSortBy(col); setSortDir('asc') }
  }
  const sortIndicator = (col) => (sortBy === col ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '')
  const closeDetails = useCallback(() => setDetailsRow(null), [])
  const closeCheck = useCallback(() => setCheckOpen(false), [])
  // Файл строки счёта — просмотр файла портала (как документ строки КП). Файла нет или нет доступа к документам тендера — сообщение.
  const openDocFile = useCallback(async (row) => {
    try {
      const doc = await loadDocument(row.doc_id)
      if (doc) setDocPreview(doc)
      else alert('Файл недоступен: его удалили из тендера или нет доступа к документам тендера.')
    } catch (err) {
      alert('Не удалось открыть файл: ' + (err.message || err))
    }
  }, [])
  const docFileOf = (r) => (isSupplyDocRow(r) && r.doc_id ? { name: r.source_file, deletedAt: r.doc_deleted_at } : null)

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize))
  const fromRow = totalCount === 0 ? 0 : page * pageSize + 1
  const toRow = Math.min(totalCount, (page + 1) * pageSize)

  return (
    <>
      <div className="kpr-subbar">
        <div className="rr-supply-counter-note">
          Найдено: <strong>{totalCount}</strong> расценок СУ-10
        </div>
        {!error && (
          <div className="kpr-actions">
            <button type="button" className="kpr-btn" onClick={() => setCheckOpen(true)}
              title="Загрузить счёт, КП или ВОР и сравнить цены с реестром СУ-10">
              Проверить по файлу
            </button>
          </div>
        )}
      </div>
      <div className="rr-filters">
        <div className={`rr-filter-group rr-filter-group-search ${search ? 'is-active' : ''}`}>
          <label className="rr-filter-label">Поиск по наименованию материала</label>
          <input type="search" className={`rr-filter-search ${search ? 'is-active' : ''}`}
            placeholder="Например: труба медная" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className={`rr-filter-group ${tenderIds.length ? 'is-active' : ''}`}>
          <label className="rr-filter-label">Тендер</label>
          <FilterDropdown
            label=""
            multiple
            searchable
            searchPlaceholder="Например: ОЗДС"
            allLabel={`Все тендеры (${tenders.length})`}
            value={tenderIds}
            onChange={setTenderIds}
            options={tenders.map(t => ({ value: t.tender_id, label: t.tender_desc }))}
          />
        </div>
        <div className={`rr-filter-group ${objectIds.length ? 'is-active' : ''}`}>
          <label className="rr-filter-label">Объект</label>
          <FilterDropdown
            label=""
            multiple
            searchable
            searchPlaceholder="Поиск объекта…"
            allLabel={`Все объекты (${objects.length})`}
            value={objectIds}
            onChange={setObjectIds}
            options={objects.map(o => ({ value: o.object_id, label: o.object_name }))}
          />
        </div>
        <div className={`rr-filter-group ${priceMin || priceMax ? 'is-active' : ''}`}>
          <label className="rr-filter-label">Цена, ₽</label>
          <div className="rr-filter-range">
            <input type="number" className="rr-filter-num" placeholder="от" min="0"
              value={priceMin} onChange={(e) => setPriceMin(e.target.value)} />
            <span className="rr-filter-range-dash">—</span>
            <input type="number" className="rr-filter-num" placeholder="до" min="0"
              value={priceMax} onChange={(e) => setPriceMax(e.target.value)} />
          </div>
        </div>
        <div className={`rr-filter-group ${dateFrom || dateTo ? 'is-active' : ''}`}>
          <label className="rr-filter-label">Дата расценки</label>
          <div className="rr-filter-range">
            <input type="date" className="rr-filter-date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
            <span className="rr-filter-range-dash">—</span>
            <input type="date" className="rr-filter-date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
          </div>
        </div>
        {hasActiveFilters && (
          <button type="button" className="rr-filter-reset" onClick={resetFilters} title="Сбросить все фильтры">✕ Сбросить</button>
        )}
        <button
          type="button"
          className="rr-filter-export"
          onClick={handleExport}
          disabled={exporting || totalCount === 0}
          title="Выгрузить в Excel (учитывает текущие фильтры; без фильтров — весь реестр)"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          {exporting ? 'Выгрузка…' : 'Excel'}
        </button>
        {canEdit && importReady && (
          <button
            type="button"
            className="rr-filter-export"
            onClick={() => setImportOpen(true)}
            title="Загрузить расценки из Excel — в том же виде, что выгрузка кнопкой «Excel»"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
            Загрузить из Excel
          </button>
        )}
      </div>
      {notice && <div className="kpr-notice" role="status">{notice}</div>}

      {error ? (
        <div className="rr-empty rr-error">
          Ошибка загрузки: {error}
          {error.includes('не настроен') && (
            <div className="rr-error-hint">
              Если вкладка ещё не оптимизирована — примените миграцию
              <code> 20260611_add_supply_rates_registry.sql</code> (создаёт представление supply_rates_registry).
            </div>
          )}
        </div>
      ) : loading && rows.length === 0 ? (
        <div className="rr-empty">Загрузка…</div>
      ) : rows.length === 0 ? (
        <div className="rr-empty">
          {hasActiveFilters
            ? 'По заданным фильтрам ничего не найдено.'
            : `Расценок от снабжения ещё нет. Загрузите их в карточке тендера: «Анализ расценок и ПЗ» → «Материалы» — данные подтянутся сюда автоматически${canEdit && importReady ? ', — или загрузите файл кнопкой «Загрузить из Excel»' : ''}.`}
        </div>
      ) : (
        <>
          <div className={`rr-table-wrap${loading ? ' is-loading' : ''}`}>
            <table className="rr-table">
              <thead>
                <tr>
                  <th className="rr-th-num">№ п/п</th>
                  <th className="rr-th-source">Поставщик</th>
                  <th className="rr-th-object">Объект</th>
                  <th className="rr-th-name rr-th-sortable" onClick={() => toggleSort('name')}>
                    Наименование материала{sortIndicator('name')}
                  </th>
                  <th className="rr-th-tender rr-th-sortable" onClick={() => toggleSort('tender')}>
                    Описание работ (тендер){sortIndicator('tender')}
                  </th>
                  <th className="rr-th-unit">Ед. изм.</th>
                  <th className="rr-th-price rr-th-sortable" onClick={() => toggleSort('price')}>
                    Цена за материал, ₽{sortIndicator('price')}
                  </th>
                  <th className="rr-th-date rr-th-sortable" onClick={() => toggleSort('date')}>
                    Дата расценки{sortIndicator('date')}
                  </th>
                  {detailsEnabled && (
                    <th className="rr-th-invoice" title="Ссылка на счёт: зелёный — есть, красный — нет">Документ</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, idx) => (
                  // Нажатие на строку — окно «Расценка»; ссылки и кнопки в строке работают сами, выделенный текст — не нажатие.
                  // С клавиатуры — кнопка-наименование.
                  <tr key={r.id} className="rr-row-open" onClick={(e) => {
                    if (e.target.closest('a, button') || window.getSelection()?.toString()) return
                    setDetailsRow(r)
                  }}>
                    <td className="rr-td-num">{page * pageSize + idx + 1}</td>
                    <td className="rr-td-source">
                      {isSupplyDocRow(r) && r.doc_deleted_at ? (
                        // Файл строки удалён из тендера — источник красным (и словами — в подсказке).
                        <span className="rr-chip rr-chip-supply is-deleted" aria-label={`${r.source_name}: файл удалён из тендера`}
                          title={`Файл удалён из тендера ${fmtMoscowDate(r.doc_deleted_at)}: «${r.source_file || 'без имени'}»`}>
                          {r.source_name}
                        </span>
                      ) : (
                        <span className="rr-chip rr-chip-supply"
                          title={isSupplyDocRow(r) ? `Файл тендера: «${r.source_file || 'без имени'}»` : (r.source_name || 'СУ-10')}>
                          {r.source_name || 'СУ-10'}
                        </span>
                      )}
                    </td>
                    <td className="rr-td-object">
                      <span className="rr-chip rr-chip-object" title={r.object_name || '—'}>{r.object_name || '—'}</span>
                    </td>
                    <td className="rr-td-name">
                      <button type="button" className="rr-name-btn" title="Подробнее о расценке" onClick={() => setDetailsRow(r)}>
                        {r.item_name}
                      </button>
                      {isSupplyDocRow(r) && docStatus?.get(r.id) === false && (
                        <span className="rr-status-badge" title="Цена этой строки не стоит ни у одной позиции тендера">Не применена в тендере</span>
                      )}
                    </td>
                    <td className="rr-td-tender" title={r.tender_desc}>
                      {r.tender_id && r.tender_desc
                        ? (
                          <Link to={`/tenders/${r.tender_id}`} className="rr-tender-link">
                            <span className="rr-tender-icon" aria-hidden>🔗</span>
                            <span className="rr-tender-text">{r.tender_desc}</span>
                          </Link>
                        )
                        : r.tender_desc
                          ? <span className="rr-tender-text">{r.tender_desc}</span>
                          : <span className="rr-tender-empty">—</span>}
                    </td>
                    <td className="rr-td-unit">{r.unit || '—'}</td>
                    <td className="rr-td-price">{fmtMoney(r.price)}</td>
                    <td className="rr-td-date">{fmtMoscowDate(r.rate_date)}</td>
                    {detailsEnabled && (
                      <td className="rr-td-invoice">
                        <SupplyInvoiceCell url={r.invoice_url} docFile={docFileOf(r)} onOpenFile={() => openDocFile(r)} />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="rr-pagination">
            <div className="rr-pagination-info">{fmtCount(fromRow)}–{fmtCount(toRow)} из {fmtCount(totalCount)}</div>
            <div className="rr-pagination-controls">
              <label className="rr-page-size">
                На странице:
                <select value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>
                  {PAGE_SIZES.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
              <button className="rr-page-btn" disabled={page <= 0 || loading} onClick={() => setPage(0)} title="Первая">«</button>
              <button className="rr-page-btn" disabled={page <= 0 || loading} onClick={() => setPage(p => Math.max(0, p - 1))} title="Назад">‹</button>
              <span className="rr-page-cur">Стр. {page + 1} из {totalPages}</span>
              <button className="rr-page-btn" disabled={page >= totalPages - 1 || loading} onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))} title="Вперёд">›</button>
              <button className="rr-page-btn" disabled={page >= totalPages - 1 || loading} onClick={() => setPage(totalPages - 1)} title="Последняя">»</button>
            </div>
          </div>
        </>
      )}

      {detailsRow && (
        <Suspense fallback={null}>
          <SupplyRateDetailsDialog row={detailsRow} hasDetails={detailsEnabled} onClose={closeDetails}
            applied={isSupplyDocRow(detailsRow) ? docStatus?.get(detailsRow.id) : undefined}
            onOpenFile={isSupplyDocRow(detailsRow) && detailsRow.doc_id && !detailsRow.doc_deleted_at
              // Просмотр файла — поверх страницы, окно «Расценка» закрывается (оно выше просмотра по слоям).
              ? () => { const r = detailsRow; setDetailsRow(null); openDocFile(r) }
              : null} />
        </Suspense>
      )}
      {docPreview && (
        <Suspense fallback={null}>
          <S3DocumentPreview doc={docPreview} onClose={() => setDocPreview(null)} />
        </Suspense>
      )}
      {checkOpen && (
        <Suspense fallback={null}>
          <SupplyRateCheckDialog hasDetails={detailsEnabled} onClose={closeCheck} />
        </Suspense>
      )}
      {importOpen && (
        <Suspense fallback={null}>
          <SupplyRegistryImportDialog
            onClose={() => setImportOpen(false)}
            onChanged={() => afterImportChange('Загрузка удалена из реестра')}
            onImported={({ added, skipped, fileName }) => {
              setImportOpen(false)
              afterImportChange(`«${fileName}»: в реестр добавлено ${fmtCount(added)}${skipped ? `, пропущено ${fmtCount(skipped)} (такие уже были)` : ''}`)
            }} />
        </Suspense>
      )}
    </>
  )
}

const TOP_TABS = ['kp', 'supply', 'larix']

function RatesRegistryPage() {
  const { canEdit } = useRole()
  const canEditRegistry = canEdit('rates_registry')
  const [searchParams] = useSearchParams()
  const [topTab, setTopTab] = useState(() => {
    const t = searchParams.get('tab')
    return TOP_TABS.includes(t) ? t : 'kp'
  })                                                   // 'kp' | 'supply' | 'larix'
  // Во вкладке КП: завершённые тендеры (реестр КП) или те, что ещё идут (цены из кабинета подрядчика). ?tab=bids — прежняя
  // ссылка на отдельную вкладку — открывает «Актуальные тендеры».
  const [kpScope, setKpScope] = useState(() => (searchParams.get('tab') === 'bids' ? 'current' : 'done'))
  const view = topTab === 'kp' && kpScope === 'current' ? 'bids' : topTab // 'kp' | 'bids' | 'supply' | 'larix'
  const [kindTab, setKindTab] = useState('materials') // 'materials' | 'works'

  // Фильтры. Объект/Подрядчик/Тендер — множественный выбор (пустой массив = не применён).
  const [search, setSearch] = useState('')
  const debouncedSearch = useDebounced(search, 400)
  const [objectIds, setObjectIds] = useState([])
  const [counterpartyIds, setCounterpartyIds] = useState([])
  const [tenderIds, setTenderIds] = useState([])
  const [priceMin, setPriceMin] = useState('')
  const [priceMax, setPriceMax] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  // Источник строки (миграция 20261122): '' — все.
  const [sourceKind, setSourceKind] = useState('')
  const [sourcesEnabled, setSourcesEnabled] = useState(sourcesKnown !== false)
  // Окна: расценка вручную ({ manualId, defaults }), проверка по файлу, просмотр файла-источника; сообщение над таблицей.
  const [manualDialog, setManualDialog] = useState(null)
  const [checkOpen, setCheckOpen] = useState(false)
  const [preview, setPreview] = useState(null)
  const [notice, setNotice] = useState(null)

  // Сортировка + страница
  const [sortBy, setSortBy] = useState('name')
  const [sortDir, setSortDir] = useState('asc')
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState(100)

  // Данные текущей страницы
  const [rows, setRows] = useState([])
  const [totalCount, setTotalCount] = useState(0)
  const [counts, setCounts] = useState({ materials: 0, works: 0 })
  // Подсчёт по дедуп-вью может упереться в statement_timeout: тогда переходим на
  // оценку общего числа по длине последней полученной страницы.
  const [countsFailed, setCountsFailed] = useState(false)
  const [lastPageSize, setLastPageSize] = useState(0)
  // Свежесть реестра: он материализован и обновляется по расписанию/кнопке.
  const [refreshedAt, setRefreshedAt] = useState(null)
  const [refreshing, setRefreshing] = useState(false)
  // Инкремент заставляет эффект страницы перечитать данные после обновления.
  const [reloadToken, setReloadToken] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [exporting, setExporting] = useState(false)

  // Справочники для фильтров — только сущности, реально имеющие КП-расценки в реестре
  // (distinct из kp_rates_registry на стороне БД, не весь справочник; task 413).
  const [objects, setObjects] = useState([])
  const [counterparties, setCounterparties] = useState([])
  const [tenders, setTenders] = useState([])

  // Размеры справочников нужны applyFilters только чтобы не слать .in() со всеми
  // id разом. Держим их в ref, а не в зависимостях: справочники приезжают позже
  // данных, и от их появления applyFilters пересоздавался — эффекты страницы и
  // счётчиков перезапускались, и всё грузилось ВТОРОЙ раз при каждом открытии.
  const optionCounts = useRef({ objects: 0, counterparties: 0, tenders: 0 })
  useEffect(() => { optionCounts.current.objects = objects.length }, [objects.length])
  useEffect(() => { optionCounts.current.counterparties = counterparties.length }, [counterparties.length])
  useEffect(() => { optionCounts.current.tenders = tenders.length }, [tenders.length])

  // Применяет фильтры к произвольному query-builder (для страницы и для счётчиков).
  const applyFilters = useCallback((q) => {
    const s = debouncedSearch.trim()
    if (s) q = q.ilike('item_name', `%${s}%`)
    q = applyInFilter(q, 'object_id', objectIds, optionCounts.current.objects)
    q = applyInFilter(q, 'counterparty_id', counterpartyIds, optionCounts.current.counterparties)
    q = applyInFilter(q, 'tender_id', tenderIds, optionCounts.current.tenders)
    if (priceMin !== '' && !isNaN(Number(priceMin))) q = q.gte('price', Number(priceMin))
    if (priceMax !== '' && !isNaN(Number(priceMax))) q = q.lte('price', Number(priceMax))
    if (dateFrom) q = q.gte('proposal_date', dateFrom)
    if (dateTo) q = q.lte('proposal_date', dateTo)
    // Фильтр источника виден только с колонками 20261122 — без них sourceKind всегда пуст.
    if (sourceKind) q = q.eq('source_kind', sourceKind)
    return q
  }, [debouncedSearch, objectIds, counterpartyIds, tenderIds, priceMin, priceMax, dateFrom, dateTo, sourceKind])

  // Когда реестр пересчитывался в последний раз (отметку пишет
  // refresh_rates_registry в app_settings). Запрос лёгкий и не мешает данным.
  useEffect(() => {
    let cancelled = false
    db
      .from('app_settings')
      .select('value')
      .eq('key', 'rates_registry_refreshed_at')
      .maybeSingle()
      .then(({ data }) => { if (!cancelled && data?.value) setRefreshedAt(data.value) })
      .catch(() => { /* отметки может не быть до применения миграции */ })
    return () => { cancelled = true }
  }, [])

  // Справочники фильтров — один раз и только на вкладке КП: на других вкладках они не
  // нужны, а запросы уходили всё равно.
  useEffect(() => {
    if (view !== 'kp') return
    let cancelled = false
    const loadRefs = async () => {
      try {
        // Постранично: шлюз отдаёт не больше 1000 строк, а контрагентов и тендеров с КП — уже около тысячи;
        // без порядка и страниц в фильтр попадала случайная тысяча.
        const [objRows, cpRows, tRows] = await Promise.all([
          fetchAllRows((from, to) => db.from('kp_rates_registry_filter_objects').select('object_id, object_name')
            .order('object_id').order('object_name').range(from, to)),
          fetchAllRows((from, to) => db.from('kp_rates_registry_filter_counterparties').select('counterparty_id, counterparty_name')
            .order('counterparty_id').order('counterparty_name').range(from, to)),
          fetchAllRows((from, to) => db.from('kp_rates_registry_filter_tenders').select('tender_id, tender_desc')
            .order('tender_id').order('tender_desc').order('object_id').range(from, to)),
        ])
        if (cancelled) return
        setObjects(objRows
          .filter(o => o.object_id && o.object_name)
          .sort((a, b) => a.object_name.localeCompare(b.object_name, 'ru')))
        setCounterparties(cpRows
          .filter(c => c.counterparty_id && c.counterparty_name)
          .sort((a, b) => a.counterparty_name.localeCompare(b.counterparty_name, 'ru')))
        setTenders(tRows
          .filter(t => t.tender_id && t.tender_desc)
          .sort((a, b) => a.tender_desc.localeCompare(b.tender_desc, 'ru')))
      } catch (err) {
        console.error('Ошибка загрузки справочников реестра:', err.message)
      }
    }
    loadRefs()
    return () => { cancelled = true }
  }, [view])

  // Любое изменение фильтров/сортировки/вкладки/размера страницы → на первую страницу.
  useEffect(() => {
    setPage(0)
  }, [debouncedSearch, objectIds, counterpartyIds, tenderIds, priceMin, priceMax, dateFrom, dateTo, sourceKind, sortBy, sortDir, kindTab, pageSize])

  // Загрузка текущей страницы (серверная пагинация + фильтры + сортировка).
  useEffect(() => {
    if (view !== 'kp') return
    let cancelled = false
    const run = async () => {
      setLoading(true)
      setError(null)
      try {
        const from = page * pageSize
        const to = from + pageSize - 1
        const itemType = kindTab === 'materials' ? 'material' : 'work'
        // Данные — без count: точный подсчёт по дедуп-вью иногда упирается в
        // statement_timeout и раньше ронял всю выборку. Теперь считаем отдельно
        // и best-effort — таймаут count не мешает показать строки.
        const build = (cols) => applyFilters(db
          .from('kp_rates_registry')
          .select(cols)
          .eq('item_type', itemType))
          .order(SORT_COLUMN[sortBy] || 'item_name', { ascending: sortDir === 'asc', nullsFirst: false })
          .order('id', { ascending: true })
          .range(from, to)
        const withVersions = sourcesKnown !== false && kpVersionsKnown !== false
        let { data, error: qErr } = await build(sourcesKnown === false ? SELECT_COLS
          : SELECT_COLS + SOURCE_COLS + (withVersions ? KP_VERSION_COLS : ''))
        if (qErr && withVersions && isMissingColumn(qErr) && /estimate_version_/i.test(qErr.message || '')) {
          kpVersionsKnown = false
          ;({ data, error: qErr } = await build(SELECT_COLS + SOURCE_COLS))
        } else if (!qErr && withVersions) {
          kpVersionsKnown = true
        }
        if (qErr && sourcesKnown !== false && isMissingColumn(qErr)) {
          sourcesKnown = false
          ;({ data, error: qErr } = await build(SELECT_COLS))
        } else if (!qErr) {
          sourcesKnown = sourcesKnown ?? true
        }
        if (qErr) throw qErr
        if (cancelled) return
        setSourcesEnabled(sourcesKnown !== false)
        setRows(data || [])
        // Общее число НЕ считаем здесь: count по дедуп-вью — самый дорогой запрос
        // страницы, а от номера страницы он не зависит. Его берём из счётчиков
        // подвкладок ниже, и пересчитываются они только при смене фильтров.
        setLastPageSize(data?.length || 0)
      } catch (err) {
        if (cancelled) return
        console.error('Ошибка загрузки реестра:', err.message)
        setError(describeRegistryError(err))
        setRows([])
        setTotalCount(0)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    run()
    return () => { cancelled = true }
  }, [view, kindTab, page, pageSize, sortBy, sortDir, applyFilters, reloadToken])

  // Счётчики обеих подвкладок с учётом фильтров. Раньше на каждую загрузку
  // страницы приходилось ТРИ полных подсчёта по дедуп-вью (материалы, работы и
  // отдельный count для пагинации) — на большой базе это и давало минуту.
  // Теперь два, и только при смене фильтров, а не при листании.
  useEffect(() => {
    if (view !== 'kp') return
    let cancelled = false
    const run = async () => {
      try {
        const mk = (type) => applyFilters(
          db.from('kp_rates_registry').select('id', { count: 'exact', head: true }).eq('item_type', type)
        )
        const [m, w] = await Promise.all([mk('material'), mk('work')])
        if (cancelled) return
        if (m.error || w.error) throw (m.error || w.error)
        setCounts({ materials: m.count || 0, works: w.count || 0 })
        setCountsFailed(false)
      } catch {
        // Подсчёт мог упереться в statement_timeout — строки при этом уже
        // показаны, поэтому просто переходим на оценку по длине страницы.
        if (!cancelled) setCountsFailed(true)
      }
    }
    run()
    return () => { cancelled = true }
  }, [view, applyFilters, reloadToken])

  // Итог для пагинации: точный счётчик активной подвкладки, а если подсчёт не
  // прошёл — оценка, при которой «Вперёд» работает до реального конца данных.
  useEffect(() => {
    if (view !== 'kp') return
    if (countsFailed) {
      setTotalCount(page * pageSize + lastPageSize + (lastPageSize === pageSize ? pageSize : 0))
      return
    }
    setTotalCount(kindTab === 'materials' ? counts.materials : counts.works)
  }, [view, kindTab, counts, countsFailed, page, pageSize, lastPageSize])

  const resetFilters = () => {
    setSearch('')
    setObjectIds([])
    setCounterpartyIds([])
    setTenderIds([])
    setPriceMin('')
    setPriceMax('')
    setDateFrom('')
    setDateTo('')
    setSourceKind('')
    setSortBy('name')
    setSortDir('asc')
  }
  const hasActiveFilters = Boolean(
    search || objectIds.length || counterpartyIds.length || tenderIds.length ||
    priceMin || priceMax || dateFrom || dateTo || sourceKind
  )

  // Экспорт КП в Excel: весь реестр под текущие фильтры. Материалы и работы выгружаются
  // вместе (колонка «Тип») — подвкладка Материалы/Работы на выгрузку не влияет, чтобы
  // «без фильтров» означало «вся база». applyFilters не содержит item_type.
  const handleExport = async () => {
    setExporting(true)
    try {
      const withSources = sourcesEnabled
      const rowsAll = await fetchAllRows((from, to) => {
        let q = db.from('kp_rates_registry').select(withSources ? SELECT_COLS + SOURCE_COLS + (kpVersionsKnown !== false ? KP_VERSION_COLS : '') : SELECT_COLS)
        q = applyFilters(q)
        return q
          .order(SORT_COLUMN[sortBy] || 'item_name', { ascending: sortDir === 'asc', nullsFirst: false })
          .order('id', { ascending: true })
          .range(from, to)
      })
      if (rowsAll.length === 0) { alert('Нет строк для выгрузки под текущие фильтры.'); return }
      const headers = ['№ п/п', 'Объект', 'Подрядчик', 'Тип', 'Наименование', 'Ед. изм.', 'Цена, ₽', 'Описание работ (тендер)',
        ...(withSources ? ['Источник', 'ВОР', 'Документ'] : []), 'Дата расценки']
      const dataRows = rowsAll.map((r, i) => [
        i + 1,
        r.object_name || '',
        r.counterparty_name || '',
        r.item_type === 'work' ? 'Работа' : 'Материал',
        r.item_name || '',
        r.unit || '',
        r.price != null ? Number(r.price) : '',
        r.tender_desc || '',
        ...(withSources ? [SOURCE_KINDS[r.source_kind] || '', [r.estimate_name, kpEstimateVersionLabel(r)].filter(Boolean).join(' — '), r.source_doc_name || r.source_url || ''] : []),
        r.proposal_date ? fmtDate(r.proposal_date) : '',
      ])
      downloadXlsx(headers, dataRows, 'Расценки КП', `Реестр расценок (КП) ${todayStamp()}.xlsx`,
        [6, 22, 24, 10, 46, 10, 14, 40, ...(withSources ? [18, 24, 36] : []), 14])
    } catch (err) {
      alert('Ошибка выгрузки: ' + (err.message || err))
    } finally {
      setExporting(false)
    }
  }

  const toggleSort = (col) => {
    if (sortBy === col) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'))
    else { setSortBy(col); setSortDir('asc') }
  }
  const sortIndicator = (col) => (sortBy === col ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '')

  // Пересчёт реестра по требованию. Функция в БД делает REFRESH CONCURRENTLY,
  // поэтому страница у остальных пользователей в это время продолжает работать.
  const handleRefreshRegistry = async () => {
    setRefreshing(true)
    try {
      const { data, error } = await db.rpc('refresh_rates_registry')
      if (error) throw error
      setRefreshedAt(data || new Date().toISOString())
      forgetSupplyCheckIndex()
      forgetRegistryPrices()
      // Перечитываем текущую страницу: заставляем эффект отработать заново.
      setReloadToken(t => t + 1)
    } catch (err) {
      console.error('Ошибка обновления реестра:', err.message)
      alert(String(err.message || '').includes('does not exist')
        ? 'Обновление недоступно: не применена миграция 20260902 (материализация реестра).'
        : 'Не удалось обновить реестр: ' + err.message)
    } finally {
      setRefreshing(false)
    }
  }

  // ── Документ строки и расценки, добавленные вручную (миграция 20261122) ────────────────────────────
  const showNotice = (text, kind = 'ok') => {
    setNotice({ text, kind })
    setTimeout(() => setNotice((n) => (n?.text === text ? null : n)), 8000)
  }
  // Ручные строки реестр показывает сразу (они не в материализованном представлении) — перечитать страницу и счётчики.
  const afterManualChange = (text, fileError) => {
    setReloadToken(t => t + 1)
    showNotice(fileError ? `${text}. Файл документа не прикрепился: ${fileError}` : text, fileError ? 'warn' : 'ok')
  }
  const openSourceFile = async (row) => {
    try {
      const doc = await loadDocument(row.source_doc_id)
      if (doc) setPreview(doc)
      else alert('Файл не найден — возможно, его удалили. Реестр обновится при следующем пересчёте.')
    } catch (err) {
      alert('Не удалось открыть файл: ' + (err.message || err))
    }
  }
  const deleteManual = async (row) => {
    if (!window.confirm(`Удалить расценку «${row.item_name}» (${row.counterparty_name || 'подрядчик не указан'}) из реестра?`)) return
    try {
      await deleteManualRate(row)
      afterManualChange('Расценка удалена')
    } catch (err) {
      alert(err.message || String(err))
    }
  }

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize))
  const fromRow = totalCount === 0 ? 0 : page * pageSize + 1
  const toRow = Math.min(totalCount, (page + 1) * pageSize)

  return (
    <div className="rates-registry">
      <div className="rr-header">
        <h2 className="rr-title">Реестр расценок</h2>
        {/* Реестр считается заранее (материализованные представления, миграция
            20260902) и обновляется по расписанию. Кнопка — чтобы не ждать
            расписания после загрузки новых КП. У вкладки Larix свои данные и своя
            отметка свежести (загрузка раз в день) — там этот блок не показываем. */}
        {view !== 'larix' && view !== 'bids' && (
          <>
            <div className="rr-refresh">
              <span className="rr-refresh-stamp">
                {refreshedAt ? `Данные на ${fmtRefreshed(refreshedAt)}` : 'Обновляется по расписанию'}
              </span>
              <button
                type="button"
                className="rr-refresh-btn"
                onClick={handleRefreshRegistry}
                disabled={refreshing}
                title="Пересчитать реестр по текущим данным тендеров"
              >{refreshing ? 'Обновление…' : '↻ Обновить'}</button>
            </div>
            <div className="rr-counter" title="Найдено строк в выбранной вкладке (с учётом фильтров)">
              {totalCount}
            </div>
          </>
        )}
      </div>

      {/* Верхние табы — источники расценок */}
      <div className="rr-top-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={topTab === 'kp'}
          className={`rr-top-tab ${topTab === 'kp' ? 'active' : ''}`}
          onClick={() => setTopTab('kp')}>
          Расценки от подрядчиков (КП)
        </button>
        <button type="button" role="tab" aria-selected={topTab === 'supply'}
          className={`rr-top-tab ${topTab === 'supply' ? 'active' : ''}`}
          onClick={() => setTopTab('supply')}>
          Расценки от снабжения СУ-10
        </button>
        <button type="button" role="tab" aria-selected={topTab === 'larix'}
          className={`rr-top-tab ${topTab === 'larix' ? 'active' : ''}`}
          onClick={() => setTopTab('larix')}>
          Договорные расценки (Larix)
        </button>
      </div>

      {topTab === 'kp' && (
        <div className="rr-scope" role="tablist" aria-label="Какие тендеры">
          <button type="button" role="tab" aria-selected={kpScope === 'done'}
            className={`rr-scope-btn ${kpScope === 'done' ? 'active' : ''}`}
            onClick={() => setKpScope('done')}>
            Завершённые тендеры
          </button>
          <button type="button" role="tab" aria-selected={kpScope === 'current'}
            className={`rr-scope-btn ${kpScope === 'current' ? 'active' : ''}`}
            onClick={() => setKpScope('current')}>
            Актуальные тендеры
          </button>
        </div>
      )}

      {topTab === 'supply' ? (
        <SupplyRegistrySection canEdit={canEditRegistry} />
      ) : topTab === 'larix' ? (
        <LarixRegistrySection />
      ) : view === 'bids' ? (
        <Suspense fallback={<div className="rr-stub-hint">Загрузка…</div>}>
          <ContractorBidsSection />
        </Suspense>
      ) : (
        <>
          {/* Фильтры — все применяются на стороне БД */}
          <div className="rr-filters">
            <div className={`rr-filter-group rr-filter-group-search ${search ? 'is-active' : ''}`}>
              <label className="rr-filter-label">Поиск по наименованию</label>
              <input
                type="search"
                className={`rr-filter-search ${search ? 'is-active' : ''}`}
                placeholder="Например: грунтовка"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className={`rr-filter-group ${tenderIds.length ? 'is-active' : ''}`}>
              <label className="rr-filter-label">Тендер</label>
              <FilterDropdown
                label=""
                multiple
                searchable
                searchPlaceholder="Например: ОЗДС"
                allLabel={`Все тендеры (${tenders.length})`}
                value={tenderIds}
                onChange={setTenderIds}
                options={tenders.map(t => ({ value: t.tender_id, label: t.tender_desc }))}
              />
            </div>
            <div className={`rr-filter-group ${objectIds.length ? 'is-active' : ''}`}>
              <label className="rr-filter-label">Объект</label>
              <FilterDropdown
                label=""
                multiple
                searchable
                searchPlaceholder="Поиск объекта…"
                allLabel={`Все объекты (${objects.length})`}
                value={objectIds}
                onChange={setObjectIds}
                options={objects.map(o => ({ value: o.object_id, label: o.object_name }))}
              />
            </div>
            <div className={`rr-filter-group ${counterpartyIds.length ? 'is-active' : ''}`}>
              <label className="rr-filter-label">Подрядчик</label>
              <FilterDropdown
                label=""
                multiple
                searchable
                searchPlaceholder="Поиск подрядчика…"
                allLabel={`Все подрядчики (${counterparties.length})`}
                value={counterpartyIds}
                onChange={setCounterpartyIds}
                options={counterparties.map(c => ({ value: c.counterparty_id, label: c.counterparty_name }))}
              />
            </div>
            <div className={`rr-filter-group ${priceMin || priceMax ? 'is-active' : ''}`}>
              <label className="rr-filter-label">Цена, ₽</label>
              <div className="rr-filter-range">
                <input type="number" className="rr-filter-num" placeholder="от" min="0"
                  value={priceMin} onChange={(e) => setPriceMin(e.target.value)} />
                <span className="rr-filter-range-dash">—</span>
                <input type="number" className="rr-filter-num" placeholder="до" min="0"
                  value={priceMax} onChange={(e) => setPriceMax(e.target.value)} />
              </div>
            </div>
            <div className={`rr-filter-group ${dateFrom || dateTo ? 'is-active' : ''}`}>
              <label className="rr-filter-label">Дата расценки</label>
              <div className="rr-filter-range">
                <input type="date" className="rr-filter-date"
                  value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
                <span className="rr-filter-range-dash">—</span>
                <input type="date" className="rr-filter-date"
                  value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
              </div>
            </div>
            {sourcesEnabled && (
              <div className={`rr-filter-group ${sourceKind ? 'is-active' : ''}`}>
                <label className="rr-filter-label">Источник</label>
                <FilterDropdown
                  label=""
                  allLabel="Все источники"
                  value={sourceKind}
                  onChange={setSourceKind}
                  options={SOURCE_FILTER_OPTIONS}
                />
              </div>
            )}
            {hasActiveFilters && (
              <button type="button" className="rr-filter-reset" onClick={resetFilters}
                title="Сбросить все фильтры">✕ Сбросить</button>
            )}
            <button
              type="button"
              className="rr-filter-export"
              onClick={handleExport}
              disabled={exporting || (counts.materials + counts.works) === 0}
              title="Выгрузить в Excel (материалы + работы, учитывает фильтры; без фильтров — весь реестр)"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              {exporting ? 'Выгрузка…' : 'Excel'}
            </button>
          </div>

          {/* Sub-tabs — материалы / работы (грузится только активная); справа — проверка файла и ручная расценка */}
          <div className="kpr-subbar">
            <div className="rr-sub-tabs" role="tablist">
              <button type="button" role="tab" aria-selected={kindTab === 'materials'}
                className={`rr-sub-tab ${kindTab === 'materials' ? 'active' : ''}`}
                onClick={() => setKindTab('materials')}>
                Материалы<span className="rr-sub-count">{countsFailed ? '—' : fmtCount(counts.materials)}</span>
              </button>
              <button type="button" role="tab" aria-selected={kindTab === 'works'}
                className={`rr-sub-tab ${kindTab === 'works' ? 'active' : ''}`}
                onClick={() => setKindTab('works')}>
                Работы<span className="rr-sub-count">{countsFailed ? '—' : fmtCount(counts.works)}</span>
              </button>
            </div>
            {sourcesEnabled && (
              <div className="kpr-actions">
                <button type="button" className="kpr-btn" onClick={() => setCheckOpen(true)}
                  title="Загрузить КП, счёт или ВОР подрядчика и сравнить его цены с реестром">
                  Проверить по файлу
                </button>
                {canEditRegistry && (
                  <button type="button" className="kpr-btn kpr-btn-primary"
                    onClick={() => setManualDialog({ manualId: null, defaults: { item_type: kindTab === 'works' ? 'work' : 'material' } })}>
                    + Добавить расценку
                  </button>
                )}
              </div>
            )}
          </div>
          {notice && <div className={`kpr-notice is-${notice.kind}`} role="status">{notice.text}</div>}

          {error ? (
            <div className="rr-empty rr-error">
              Ошибка загрузки: {error}
              {error.includes('не настроен') && (
                <div className="rr-error-hint">
                  Если реестр ещё не оптимизирован — примените миграцию
                  <code> 20260610_optimize_rates_registry.sql</code> (создаёт представление kp_rates_registry).
                </div>
              )}
            </div>
          ) : loading && rows.length === 0 ? (
            <div className="rr-empty">Загрузка…</div>
          ) : rows.length === 0 ? (
            /* Судим по самим строкам, а не по счётчику: он может не успеть
               посчитаться или оказаться приблизительным. */
            <div className="rr-empty">
              {hasActiveFilters
                ? 'По заданным фильтрам ничего не найдено.'
                : `Расценок ещё нет. Загрузите КП в тендерах — данные подтянутся сюда автоматически${sourcesEnabled && canEditRegistry ? ', — или добавьте расценку вручную' : ''}.`}
            </div>
          ) : (
            <>
              <div className={`rr-table-wrap${loading ? ' is-loading' : ''}`}>
                <table className="rr-table">
                  <thead>
                    <tr>
                      <th className="rr-th-num">№ п/п</th>
                      <th className="rr-th-object">Объект</th>
                      <th className="rr-th-counterparty rr-th-sortable" onClick={() => toggleSort('counterparty')}>
                        Контрагент{sortIndicator('counterparty')}
                      </th>
                      <th className="rr-th-name rr-th-sortable" onClick={() => toggleSort('name')}>
                        {kindTab === 'materials' ? 'Наименование материалов' : 'Наименование работ'}{sortIndicator('name')}
                      </th>
                      <th className="rr-th-tender rr-th-sortable" onClick={() => toggleSort('tender')}>
                        Описание работ (тендер){sortIndicator('tender')}
                      </th>
                      {sourcesEnabled && (
                        <th className="rr-th-doc" title="Откуда взята расценка: файл КП и ВОР, кабинет подрядчика или документ расценки, добавленной вручную">
                          Документ (ВОР)
                        </th>
                      )}
                      <th className="rr-th-unit">Ед. изм.</th>
                      <th className="rr-th-price rr-th-sortable" onClick={() => toggleSort('price')}>
                        {kindTab === 'materials' ? 'Цена за материал, ₽' : 'Цена за работу, ₽'}{sortIndicator('price')}
                      </th>
                      <th className="rr-th-date rr-th-sortable" onClick={() => toggleSort('date')}>
                        Дата расценки{sortIndicator('date')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, idx) => (
                      <tr key={r.id}>
                        <td className="rr-td-num">{page * pageSize + idx + 1}</td>
                        <td className="rr-td-object">
                          <span className="rr-chip rr-chip-object" title={r.object_name || '—'}>{r.object_name || '—'}</span>
                        </td>
                        <td className="rr-td-counterparty">
                          <span className="rr-chip rr-chip-cp" title={r.counterparty_name || '—'}>{r.counterparty_name || '—'}</span>
                        </td>
                        <td className="rr-td-name" title={r.item_name}>{r.item_name}</td>
                        <td className="rr-td-tender" title={r.tender_desc}>
                          {r.tender_id && r.tender_desc
                            ? (
                              <Link to={`/tenders/${r.tender_id}`} className="rr-tender-link">
                                <span className="rr-tender-icon" aria-hidden>🔗</span>
                                <span className="rr-tender-text">{r.tender_desc}</span>
                              </Link>
                            )
                            : <span className="rr-tender-empty">—</span>}
                        </td>
                        {sourcesEnabled && (
                          <td className="rr-td-doc">
                            <KpRateDocCell row={r} canEdit={canEditRegistry} onOpenFile={openSourceFile}
                              onEdit={(row) => setManualDialog({ manualId: row.manual_id })} onDelete={deleteManual} />
                          </td>
                        )}
                        <td className="rr-td-unit">{r.unit || '—'}</td>
                        <td className="rr-td-price">{fmtMoney(r.price)}</td>
                        <td className="rr-td-date">{fmtDate(r.proposal_date)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Пагинация */}
              <div className="rr-pagination">
                <div className="rr-pagination-info">
                  {fmtCount(fromRow)}–{fmtCount(toRow)} из {fmtCount(totalCount)}
                </div>
                <div className="rr-pagination-controls">
                  <label className="rr-page-size">
                    На странице:
                    <select value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>
                      {PAGE_SIZES.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </label>
                  <button className="rr-page-btn" disabled={page <= 0 || loading}
                    onClick={() => setPage(0)} title="Первая">«</button>
                  <button className="rr-page-btn" disabled={page <= 0 || loading}
                    onClick={() => setPage(p => Math.max(0, p - 1))} title="Назад">‹</button>
                  <span className="rr-page-cur">Стр. {page + 1} из {totalPages}</span>
                  <button className="rr-page-btn" disabled={page >= totalPages - 1 || loading}
                    onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))} title="Вперёд">›</button>
                  <button className="rr-page-btn" disabled={page >= totalPages - 1 || loading}
                    onClick={() => setPage(totalPages - 1)} title="Последняя">»</button>
                </div>
              </div>
            </>
          )}
        </>
      )}

      {(manualDialog || checkOpen || preview) && (
        <Suspense fallback={null}>
          {manualDialog && (
            <KpManualRateDialog manualId={manualDialog.manualId} defaults={manualDialog.defaults} onClose={() => setManualDialog(null)}
              onSaved={({ fileError }) => {
                const edited = !!manualDialog.manualId
                setManualDialog(null)
                afterManualChange(edited ? 'Расценка сохранена' : 'Расценка добавлена в реестр', fileError)
              }} />
          )}
          {checkOpen && (
            <KpRateCheckDialog canAdd={canEditRegistry} onClose={() => setCheckOpen(false)}
              onAdded={({ count, fileError }) => {
                setCheckOpen(false)
                afterManualChange(`Добавлено в реестр расценок: ${count}`, fileError)
              }} />
          )}
          {/* Имя в строках КП приходит из материализованного представления: на экране — сразу, в базе — при пересчёте. */}
          {preview && <S3DocumentPreview doc={preview} onClose={() => setPreview(null)} onRenamed={canEditRegistry
            ? (doc) => setRows(prev => prev.map(r => (r.source_doc_id === doc.id ? { ...r, source_doc_name: doc.file_name } : r)))
            : undefined} />}
        </Suspense>
      )}
    </div>
  )
}

export default RatesRegistryPage

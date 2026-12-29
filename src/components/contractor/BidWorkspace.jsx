import { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react'
import { createPortal } from 'react-dom'
import { useSearchParams } from 'react-router-dom'
import {
  loadTenderFiles, downloadFileBytes, loadServerPositions, loadMyRates, loadRateHistory, saveRates, loadFormFields, loadMyForm, loadBidFiles,
  loadVorSuperseded, saveForm, VOR_CATEGORIES, loadVorChanges, loadSupplyAccess, loadSupplyPrices, requestSupplyPrices, takeSupplyPrices,
  loadSupplyDocs, supplyDocUrl, supplyDocKey, supplyDocView, supplyDocBytes, bidFileUrl, bidFileUrlAdmin, loadKpState, confirmKp,
  trackWrite,
} from '../../services/contractorBids'
import { vatFromAnswers, vatIncluded, vatLabel, vatSuffix } from '../../utils/bidForm'
import { currentVorFiles } from '../../utils/bidFiles'
import { mergeConditions } from '../../utils/bidNotes'
import { cardValue, effectiveAnswers, isCompanyField, sourceOf } from '../../utils/bidFormLinks'
import { kpGaps, kpKeys, kpSkippedText, kpStaleNotes, kpView } from '../../utils/bidKpReady'
import { CONTRACTOR_TABS, CONTRACTOR_TAB_PARAM, parseTabParam } from '../../utils/tenderScreenModel'
import { ownDbEnabled } from '../../api/db'
import { rateKey, BID_KIND_LABEL, bidPositions, sameBidPositions } from '../../utils/bidPrice'
import { buildBidView, heldBackFiles, vorChanges, vorTotals, supplyByPosition, carryTargets } from '../../utils/bidSitePricing'
import { isWorkbookFileName } from '../../utils/vorFiles'
import { formatAmount } from '../../utils/money'
import { downloadS3File, downloadVorFile, downloadSignedFile } from '../FileDownload'
import { releaseDownloadTransform } from '../../utils/estimatReleaseView'
import { fetchVorFileBytes } from '../../services/s3'
import { kpMailHref } from '../../utils/bidMail'
import { saveAs } from 'file-saver'
import BidPositionsTable, { changesOf } from './BidPositionsTable'
import BidConditions from './BidConditions'
import BidStructureView from './BidStructureView'
import useBidStructure from './useBidStructure'
import BidVorSummary, { confirmedAtText } from './BidVorSummary'
import { KpPhoneBar, KpStepsLine, kpStepList } from './KpSteps'
import TenderSubTabs from '../tender-screen/TenderSubTabs'
import VorSearch from '../vor-table/VorSearch'
import { IconAction } from '../../shared/ui/icon-action'
import { IconCheck, IconHistory, IconInfo, IconUpload } from '../icons/ActionIcons'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import KpSendDialog from './KpSendDialog'
import BidSupplyBar from './BidSupplyBar'
import BidImportLog from './BidImportLog'
import './BidWorkspace.css'

const BidImportDialog = lazy(() => import('./BidImportDialog'))
const BidSupplyDocViewer = lazy(() => import('./BidSupplyDocViewer'))

// Расценка ВОР подрядчиком в кабинете (миграции 20261102, 20270301). Решение пользователя 24.11.2026: расценка на сайте — основной
// путь; как только у организации есть доступ к тендеру (участник или заявка), сразу видны ведомости ВОР и их позиции с ценами.
// Файл — дополнительно: «Загрузить файл с ценами» расценивает всё разом. Скачать (просьба пользователя 25.11.2026): у ведомости — файл
// отдела и он же с вашими ценами, в строке ИТОГО — все ВОР одним ZIP, каждый своим файлом, тоже с ценами (bidVorArchive.js): цены и
// анкета вписываются в исходную книгу отдела, оформление как на сайте (bidVorFill.js). Прежняя выгрузка «всё одной книгой» убрана.
// КП подрядчик подтверждает на сайте (миграция 20270413, решения владельца 24.12.2026) и фиксирует письмом на почту отдела:
// «Подтвердить» в строке «Объединённый ВОР» доступна, когда всё расценено и анкета заполнена; тогда же сам открывается KpSendDialog.
// Анкета — в «Моей компании» (вкладки «Анкета» здесь нет): пустые поля — ссылкой туда в шаге «Заполнить анкету».
//
// Позиции — разбор ВОР службой osp-api (bid_positions, без скачивания и разбора книги в браузере); файл, который служба ещё не
// разобрала (или не смогла), подрядчик от администратора разбирает в браузере (у него есть доступ к файлу), учётка с регистрации ждёт
// службу (serverOnly). Просмотр от имени подрядчика (previewCounterpartyId) — тоже разбор службы (миграция 20270304: bid_positions
// отдаёт его администратору); база раньше неё отказывает — разбор в браузере. В браузере файлы качаются по нескольку сразу, разбираются
// по одному (readInBrowser; просьба пользователя 25.11.2026 ускорить кабинет). Править в просмотре можно всё, как подрядчику (решение
// пользователя 25.11.2026): записи сервис кладёт в черновик просмотра на странице, а не в базу (setCabinetPreview в services/contractorBids.js).
//
// Цена — одна на позицию тендера (вид + наименование + ед. изм.), пишется сама (через SAVE_DELAY_MS после ввода, порцией);
// отдел видит цены сразу. Суммы — по каждой ведомости (объём позиции в ней) и итог.
//
// Что изменилось в ВОР — по прежней версии ведомости (bid_vor_changes): подрядчик изменения не принимает — их подтверждает отдел;
// новая версия, которую отдел ещё не подтвердил, в расценку не входит (heldBackFiles). Цены снабжения — с разрешения отдела
// (BidSupplyBar): цену берёт база (bid_supply_take). Нет функций (база раньше 20270301) — без этих блоков, расценка как была.
// У взятой цены снабжения — счёт снабжения этой позиции (решение пользователя 25.11.2026, миграция 20270302, bid_supply_docs): подрядчик
// скачивает его маршрутом службы, сотрудник в просмотре — обычным путём файлов. Счёт — своей колонкой «Счёт» и окном просмотра
// (BidSupplyDocViewer; просьба пользователя 25.11.2026 «не вижу столбец со счётом и возможностью его посмотреть»).
//
// canEdit — тендер открыт и у организации есть доступ (участник или заявка не отклонена): иначе только просмотр.
//
// Ввод не теряется: цены пишет очередь рабочего места, которая живёт, пока живёт само оно, — экран держит его смонтированным при
// смене вкладки «Тендерный пакет» / «Отправка КП».
//
// Порядок страницы (27.11.2026, просьба пользователя «слишком много информации — сделать такой же простой вид, как в „Сравнении КП“»):
// сводка ВОР одной таблицей (строка на ведомость, ИТОГО и ставка НДС внизу, колонка «КП» справа, блок про письмо под таблицей),
// затем одна строка — вкладки капсулами, как «Исходный КП / Материалы / Работы» в «Сравнении КП», справа сохранение, «Загрузить файл
// с ценами» и «Мои прошлые цены»; цены снабжения — только на вкладке «Материалы» (они только о материалах); что сделала загрузка цен из
// файла (BidImportLog: вернуть прежние / заменить); таблица позиций.
// С 25.12.2026 (решения владельца по макету) — чтобы таблица цен была видна сразу: шаги отправки КП одной строкой (KpStepsLine, на
// телефоне — панель снизу KpPhoneBar), сводка — общим деревом документов (ведомость выбирают в нём), «Особые условия» — сворачиваемой
// строкой, вкладки, поиск, фильтры, сохранение и действия — одной строкой (.bid-tools); таблица получает фильтры свойством.

const SAVE_DELAY_MS = 600
const SEARCH_LABEL = { kp: 'Найти в КП…', material: 'Найти материал…', work: 'Найти работу…' }
const NO_FILTERS = { query: '', onlyEmpty: false, onlyChanged: false }

// Разобранные в браузере файлы — на время открытой страницы: переключение между тендерами не скачивает их заново.
const parsedCache = new Map()
const parsedKey = (f) => `${ownDbEnabled() ? 'legacy' : 'verified'}|${f.s3_key}|${f.size_bytes || ''}`
// Файлы для разбора в браузере качаются по нескольку сразу: почти всё время уходит на ожидание ссылки и хранилища, а не на работу
// страницы (по одному 21 файл тендера № 704 читался несколько секунд). Больше 4 не нужно: ссылки на файлы выдаёт /api/ с пределом
// запросов в секунду на адрес, а весь офис выходит с одного. Разбор — по одному: он нагружает страницу.
const DOWNLOADS_AT_ONCE = 4

// Скачать и разобрать файлы todo: onResult(файл, { status, result? , error?, message? }) — по мере готовности. → отмена.
function readInBrowser(todo, onResult) {
  let cancelled = false
  const queue = todo.filter((f) => {
    const hit = parsedCache.get(parsedKey(f))
    if (hit) onResult(f, { status: 'ok', result: hit })
    return !hit
  })
  if (!queue.length) return () => { cancelled = true }
  // Библиотека Excel — только здесь (с позициями от службы кабинет её не загружает); грузится вместе с первыми файлами.
  const parser = import('../../utils/bidVor')
  let parsing = Promise.resolve()
  const parse = (f, bytes) => {
    parsing = parsing.then(async () => {
      if (cancelled) return
      try {
        const { readBidFileBytes } = await parser
        // Разбор большой книги занимает время — даём странице отрисоваться перед ним.
        await new Promise((resolve) => setTimeout(resolve, 0))
        if (cancelled) return
        const result = readBidFileBytes(bytes, { legacy: ownDbEnabled() })
        if (!result.error) parsedCache.set(parsedKey(f), result)
        if (!cancelled) onResult(f, result.error ? { status: 'error', error: result.error } : { status: 'ok', result })
      } catch (e) {
        if (!cancelled) onResult(f, { status: 'error', error: 'parser', message: e.message })
      }
    })
  }
  let next = 0
  const download = async () => {
    while (!cancelled && next < queue.length) {
      const f = queue[next++]
      try {
        const bytes = await downloadFileBytes(f.s3_key)
        if (!cancelled) parse(f, bytes)
      } catch (e) {
        if (!cancelled) onResult(f, { status: 'error', error: 'download', message: e.message })
      }
    }
  }
  for (let i = 0; i < Math.min(DOWNLOADS_AT_ONCE, queue.length); i++) download()
  return () => { cancelled = true }
}

const fileTitle = (name) => String(name || '').replace(/\.(xlsx|xlsm|xls)$/i, '')
// Ошибки, после которых ведомость может загрузиться при следующем открытии страницы.
const TEMPORARY_ERRORS = new Set(['download', 'parser'])
const byTitle = (a, b) => fileTitle(a.file_name).localeCompare(fileTitle(b.file_name), 'ru', { numeric: true })

const PARSE_ERROR = {
  broken: 'файл не открылся',
  no_positions: 'не нашли листы «Материалы» / «Работы» или таблицу ВОР с колонкой «КОД»',
  too_large: 'файл слишком большой',
  too_many: 'слишком много позиций',
  timeout: 'разбор занял слишком много времени',
  memory: 'разбор занял слишком много времени',
  parser: 'файл не открылся',
  missing: 'файла нет в хранилище',
}

// Позиции нет в ВОР (отдел заменил ведомость, пока страница была открыта): база отказывает всей порции. Такие строки отсеиваются
// делением порции пополам — остальные цены записываются, устаревшие из очереди уходят (иначе одна строка держала бы все и
// повторялась бы бесконечно).
const isStalePosition = (e) => String(e?.code || '') === '22023' && /Позиции нет в ВОР/.test(String(e?.message || ''))
// Ошибки, которые повтором не лечатся (приём закрыт, нет доступа, неверные данные): ждём человека, а не повторяем каждые 600 мс.
const PERMANENT_SAVE = new Set(['42501', '22023', 'P0001', 'P0002'])
async function saveIsolating(tenderId, rows, stale) {
  try {
    await saveRates(tenderId, rows)
  } catch (e) {
    if (!isStalePosition(e)) throw e
    if (rows.length === 1) { stale.push(rows[0]); return }
    const mid = rows.length >> 1
    await saveIsolating(tenderId, rows.slice(0, mid), stale)
    await saveIsolating(tenderId, rows.slice(mid), stale)
  }
}

// Что сделала загрузка «Цен из файла» — в браузере (в базе истории цен нет), по тендеру и организации.
const IMPORT_LOG_PREFIX = 'osp.bidImportLog:'
const SOURCES_FROM_PAGE = new Set(['manual', 'import', 'history'])
function readImportLog(key) {
  if (!key) return null
  try {
    const v = JSON.parse(window.localStorage.getItem(key) || 'null')
    return v && Array.isArray(v.items) ? v : null
  } catch {
    return null
  }
}

const rateEntry = (r) => ({
  price: r.price == null ? null : Number(r.price), note: r.note || '', source: r.source, updated_at: r.updated_at,
  kind: r.kind, item_key: r.item_key, unit_key: r.unit_key || '', name: r.name, unit: r.unit, volume: r.volume == null ? null : Number(r.volume),
})

export default function BidWorkspace({
  tender, canEdit, counterpartyName, counterpartyId = null, tenderNumbers, onSummary, serverOnly = false, previewCounterpartyId = null,
  companyCard, companyAnswers, headSlot = null, onReady, priceView = false, onPriceView,
}) {
  const tenderId = tender.id
  const preview = !!previewCounterpartyId
  const ownCp = previewCounterpartyId || counterpartyId
  // Ведомости: files — актуальные (без заменённых новой версией); server — разбор службы по id; meta — bid_vor_changes по id
  // (null — функции нет).
  const [vorRevision, setVorRevision] = useState(0)
  const [vor, setVor] = useState({ files: null, server: new Map(), meta: null, error: '' })
  const [browser, setBrowser] = useState({}) // id → { status, result?, error? } — разбор в браузере
  const [vorError, setVorError] = useState('')
  const [rates, setRates] = useState(() => new Map())
  const [ratesState, setRatesState] = useState('loading') // loading | ok | error
  const [history, setHistory] = useState(null)
  const [tab, setTab] = useState('material')
  // Отбор строк: на другом виде («Материалы» / «Работы») — заново.
  const [filters, setFilters] = useState(NO_FILTERS)
  const rootRef = useRef(null)
  const pickTab = (key) => { setTab(key); setFilters(NO_FILTERS) }
  const tableRef = useRef(null)
  const phone = useMediaQuery('(max-width: 768px)')
  const [vorId, setVorId] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  // Загрузка цен из файла: { at, files, items: [{ key, name, unit, old: { price, source } | null, file }] } — для «вернуть прежние».
  // В просмотре от имени подрядчика (и без известной организации — чтобы на общем компьютере не смешать чужие) — только на странице.
  const importLogKey = preview || !ownCp ? null : `${IMPORT_LOG_PREFIX}${tenderId}:${ownCp}`
  const [importLog, setImportLog] = useState(() => readImportLog(importLogKey))
  const [viewDoc, setViewDoc] = useState(null) // счёт снабжения в окне просмотра: { doc, view, load, download }
  const closeViewDoc = useCallback(() => setViewDoc(null), [])
  const [save, setSave] = useState({ busy: false, failed: 0, error: '', stale: false, savedAt: null })
  // Скачивание ВОР: null | { kind: 'all' | 'priced', done, total } (архив) | { kind: 'one', id } (один ВОР с ценами).
  const [dl, setDl] = useState(null)
  // Анкета: поля администратора и ответы организации (ставка НДС нужна итогам, заполненность — подтверждению). Заполняется в «Моей
  // компании».
  const [formFields, setFormFields] = useState(null)
  const [answers, setAnswers] = useState({})
  const [formLoadError, setFormLoadError] = useState('')
  const [formSyncError, setFormSyncError] = useState('')
  // Подтверждение КП: null — ещё читается; { supported: false } — прежний портал.
  const [kpState, setKpState] = useState(null)
  const [kpError, setKpError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  // Письмо написано (щелчок по адресу или «Написать»): отметка последнего шага.
  const [mailed, setMailed] = useState(false)
  // Свои файлы с расценками, загруженные прежним способом (20270113): только список для скачивания.
  const [myFiles, setMyFiles] = useState(null)
  // Цены снабжения: access — undefined (нет таблицы) | null (не просили) | строка; prices — Map ключ → цена (только с разрешением);
  // docs — Map ключ → [счета] у взятых цен (null — функции нет).
  const [supply, setSupply] = useState({ access: undefined, prices: null, docs: null, busy: false, message: '', error: '' })

  // ── Ведомости ВОР ──────────────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false
    setVor({ files: null, server: new Map(), meta: null, error: '' })
    setBrowser({})
    setVorId('')
    // Заменённые ведомости — вместе со списком: прежняя версия не должна мелькнуть, пока читается отметка.
    const superseded = loadVorSuperseded(tenderId)
    const changes = loadVorChanges(tenderId).catch((e) => { console.error('Изменения ВОР:', e); return null })
    // Просмотр от имени подрядчика — тоже разбор службы (миграция 20270304). База раньше неё отказывает администратору (42501) — тогда
    // файлы разбираются в браузере, как раньше.
    const server = loadServerPositions(tenderId).catch((e) => {
      if (serverOnly) throw e
      if (!(preview && String(e?.code || '') === '42501')) console.error('Позиции ВОР с сервера:', e)
      return null
    })
    // Список файлов — общий со страницей (тот же запрос, один ответ: loadTenderFiles с организацией).
    const tenderFiles = serverOnly ? Promise.resolve(null)
      : loadTenderFiles(tenderId, ownCp).catch((e) => { if (preview) throw e; console.error('Файлы ВОР:', e); return null })
    Promise.all([server, tenderFiles, superseded, changes])
      .then(([list, all, sup, ch]) => {
        if (cancelled) return
        let files
        if (all) files = all.filter((f) => VOR_CATEGORIES.includes(f.doc_category) && isWorkbookFileName(f.file_name))
        else if (list) files = list.map(({ id, file_name: fileName }) => ({ id, file_name: fileName }))
        else throw new Error('нет ответа сервера')
        const { current } = currentVorFiles(files, sup)
        setVor({
          files: [...current].sort(byTitle),
          server: new Map((list || []).map((f) => [f.id, f.parsed])),
          meta: ch ? new Map(ch.map((r) => [r.file_id, r])) : null,
          error: '',
        })
      })
      .catch((e) => { if (!cancelled) setVor({ files: [], server: new Map(), meta: null, error: e.message || String(e) }) })
    return () => { cancelled = true }
  }, [tenderId, preview, serverOnly, ownCp, vorRevision])

  // Файлы, которые служба ещё не разобрала (или все — просмотр до миграции 20270304), — в браузере: скачивание по нескольку сразу,
  // разбор по одному (readInBrowser).
  useEffect(() => {
    const todo = (vor.files || []).filter((f) => f.s3_key && vor.server.get(f.id)?.status !== 'ok' && vor.server.get(f.id)?.error !== 'preparing')
    if (!todo.length) return undefined
    return readInBrowser(todo, (f, state) => setBrowser((p) => ({ ...p, [f.id]: state })))
  }, [vor])

  const parsedOf = useCallback((f) => {
    const s = vor.server.get(f.id)
    if (s?.status === 'ok') return s
    if (s?.error === 'preparing') return { status: 'pending' }
    if (f.s3_key) return browser[f.id] || { status: 'loading' }
    return s || { status: 'pending' }
  }, [vor.server, browser])

  const files = useMemo(() => vor.files || [], [vor.files])
  const okFiles = useMemo(() => files
    .filter((f) => parsedOf(f).status === 'ok')
    .map((f) => ({ id: f.id, title: fileTitle(f.file_name), name: fileTitle(f.file_name), parsed: parsedOf(f).result })), [files, parsedOf])
  const blockedKeys = useMemo(() => new Set(okFiles.flatMap((f) => ownDbEnabled() && f.parsed.collision
    ? bidPositions(f.parsed).map((p) => p.key) : [])), [okFiles])
  const parsing = files.some((f) => parsedOf(f).status === 'loading')
  const preparing = files.some((f) => parsedOf(f).status === 'pending')
  const fileProblems = files.filter((f) => parsedOf(f).status === 'error')

  // Новая версия, которую отдел не подтвердил, — не расценивается и в итог не входит.
  const held = useMemo(() => {
    if (!vor.meta) return new Map()
    return heldBackFiles(files.map((f) => ({ id: f.id, title: fileTitle(f.file_name), created_at: vor.meta.get(f.id)?.created_at })), vor.meta)
  }, [files, vor.meta])
  const view = useMemo(() => buildBidView(
    okFiles.map((f) => ({ id: f.id, title: f.title, positions: bidPositions(f.parsed), structure: f.parsed.structure })),
    new Set(held.keys())), [okFiles, held])
  const titleOf = useMemo(() => new Map(okFiles.map((f) => [f.id, f.title])), [okFiles])
  const changes = useMemo(() => {
    const m = new Map()
    if (!vor.meta) return m
    for (const f of okFiles) {
      const meta = vor.meta.get(f.id)
      if (held.has(f.id) || !meta?.prior_id || !Array.isArray(meta.positions)) continue
      m.set(f.id, { ...vorChanges([...(f.parsed.materials || []), ...(f.parsed.works || [])], meta.positions), priorTitle: meta.prior_title, at: meta.created_at })
    }
    return m
  }, [okFiles, vor.meta, held])
  // Выбранная ведомость пропала (новая версия, другой тендер) — снова все.
  useEffect(() => { if (vorId && !view.vors.some((v) => v.id === vorId && !v.held)) setVorId('') }, [vorId, view.vors])

  // ── Свои файлы прежнего способа ────────────────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false
    setMyFiles(null)
    if (!ownCp) return undefined
    loadBidFiles(tenderId, ownCp).then((list) => { if (!cancelled) setMyFiles(list) }).catch(() => {})
    return () => { cancelled = true }
  }, [tenderId, ownCp])

  // ── Анкета ─────────────────────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false
    setFormFields(null)
    setFormLoadError('')
    setFormSyncError('')
    Promise.all([loadFormFields(), loadMyForm(tenderId, previewCounterpartyId)])
      .then(([list, { form }]) => {
        if (cancelled) return
        setFormFields(list || [])
        setAnswers(Object.fromEntries(Object.entries(form?.answers || {}).map(([k, v]) => [k, v?.value ?? ''])))
      })
      .catch((e) => { if (!cancelled) { setFormFields([]); setFormLoadError(e.message || String(e)) } })
    return () => { cancelled = true }
  }, [tenderId, previewCounterpartyId])
  // Что видит подрядчик в анкете: ответы тендера, а у полей о компании — «Моя компания». companyCard / companyAnswers === undefined — ещё
  // читаются: до тех пор ничего не поправляем. { loadFailed: true, retry } вместо любого из них — не прочиталось, и это не «пусто»: при
  // непрочитанной карточке поля, связанные с ней, остаются как записаны в анкете тендера — ответы «Моей компании» их не переписывают.
  const cardFailed = !!companyCard?.loadFailed
  const answersFailed = !!companyAnswers?.loadFailed
  const card = cardFailed ? null : companyCard
  const orgAnswers = answersFailed ? null : companyAnswers
  const companyReady = companyCard !== undefined && companyAnswers !== undefined
  const effective = useMemo(
    () => effectiveAnswers(cardFailed ? formFields?.filter((f) => !sourceOf(f)) : formFields, answers,
      companyReady ? card : null, companyReady ? orgAnswers : null),
    [formFields, answers, card, cardFailed, orgAnswers, companyReady])
  // Подтверждать КП по непрочитанным сведениям нельзя. Нет в анкете полей карточки — сбой карточки расценке не помеха; сбой ответов —
  // тоже, если все поля о компании берут значение из карточки.
  const companyUnknown = canEdit
    && !!((cardFailed && formFields?.some(sourceOf))
      || (answersFailed && formFields?.some((f) => isCompanyField(f) && !cardValue(f, card))))
  const failedRead = cardFailed ? companyCard : companyAnswers
  const retryCompany = failedRead?.retry
  const retryingCompany = !!failedRead?.retrying
  const shownAnswers = effective.answers
  const vat = useMemo(() => vatFromAnswers(formFields, shownAnswers), [formFields, shownAnswers])
  // Подписи цен: ставка из анкеты; пока анкета не загружена — без приставки; не указана — ссылка в «Мою компанию».
  const vatText = vat ? vatSuffix(vat) : ''
  const vatMissing = formFields != null && !vat
  const [searchParams, setSearchParams] = useSearchParams()
  const pickVat = useCallback(() => setSearchParams({ tab: 'company', from: tenderId }), [setSearchParams, tenderId])

  // ── Подтверждение КП ───────────────────────────────────────────────────────────────────────────────
  // Состояние считает база (bid_kp_state): перечитываем после каждой записи цен и анкеты — тогда же снимается отметка.
  const kpSeq = useRef(0)
  const reloadKp = useCallback(async () => {
    const seq = ++kpSeq.current
    try {
      const next = await loadKpState(tenderId, previewCounterpartyId)
      if (seq === kpSeq.current) setKpState(next)
    } catch (e) {
      console.error('Подтверждение КП:', e)
      if (seq === kpSeq.current) setKpState((prev) => prev || { supported: true, state: null, failed: true })
    }
  }, [tenderId, previewCounterpartyId])
  useEffect(() => { setKpState(null); setKpError(''); reloadKp() }, [reloadKp])
  const retryKp = () => { setKpState(null); reloadKp() }
  const reloadKpRef = useRef(reloadKp)
  reloadKpRef.current = reloadKp
  // Правка цены снимает отметку сразу, не дожидаясь записи (база сделает то же триггером).
  const dropKp = useCallback(() => setKpState((s) => (s?.state && !s.state.reset_at
    ? { ...s, state: { ...s.state, reset_at: new Date().toISOString() } } : s)), [])
  useEffect(() => { setMailed(false) }, [kpState?.state?.confirmed_at])

  // Анкета тендера расходится с «Моей компанией» — поправить её сразу: отдел видит анкету тендера. Один раз на набор правок; без права
  // правки (просмотр от имени подрядчика, приём закрыт) — только показ.
  const syncedRef = useRef('')
  useEffect(() => {
    if (!canEdit || !companyReady || formFields === null) return
    const keys = Object.keys(effective.patch)
    if (!keys.length) return
    const sig = `${tenderId}|${JSON.stringify(effective.patch)}`
    if (syncedRef.current === sig) return
    syncedRef.current = sig
    saveForm(tenderId, effective.patch)
      .then(() => { setFormSyncError(''); setAnswers((a) => ({ ...a, ...effective.patch })); reloadKpRef.current() })
      .catch((e) => setFormSyncError(`Сведения из «Моей компании» не записались в анкету тендера: ${e.message || e}`))
  }, [canEdit, companyReady, formFields, effective.patch, tenderId])

  // ── Цены ───────────────────────────────────────────────────────────────────────────────────────────
  const pending = useRef(new Map())
  const timer = useRef(null)
  const inFlight = useRef(false)
  const settleRef = useRef(null)
  // Последняя запись не прошла или часть позиций отброшена: подтверждать КП по такой расценке нельзя.
  const saveFailed = useRef(false)
  // Сколько раз цена позиции уже уходила на запись: Esc по этому счётчику знает, видела ли база новую цену.
  const sent = useRef(new Map()) // ключ → цены, уходившие на запись, по порядку — для Esc

  const loadRates = useCallback(async () => {
    setRatesState('loading')
    try {
      const rows = await loadMyRates(tenderId, previewCounterpartyId)
      setRates(new Map(rows.map((r) => [rateKey(r), rateEntry(r)])))
      setRatesState('ok')
    } catch (e) {
      console.error('Цены подрядчика:', e)
      setRatesState('error')
    }
  }, [tenderId, previewCounterpartyId])
  useEffect(() => { loadRates() }, [loadRates])

  // Другой тендер — свой список загрузки цен из файла.
  const logLoadedFor = useRef(`${tenderId}|${importLogKey}`)
  useEffect(() => {
    const id = `${tenderId}|${importLogKey}`
    if (logLoadedFor.current === id) return
    logLoadedFor.current = id
    setImportLog(readImportLog(importLogKey))
  }, [importLogKey, tenderId])
  const saveImportLog = useCallback((log) => {
    setImportLog(log)
    if (!importLogKey) return
    try {
      if (log) window.localStorage.setItem(importLogKey, JSON.stringify(log))
      else window.localStorage.removeItem(importLogKey)
    } catch {
      // Хранилище браузера переполнено или закрыто — список остаётся на открытой странице.
    }
  }, [importLogKey])

  // Перечитать цены после записи базой (цены снабжения): набранное и ещё не записанное не теряется.
  const refreshRates = useCallback(async () => {
    const rows = await loadMyRates(tenderId, previewCounterpartyId)
    setRates((prev) => {
      const next = new Map(rows.map((r) => [rateKey(r), rateEntry(r)]))
      for (const k of pending.current.keys()) {
        if (prev.has(k)) next.set(k, prev.get(k))
        else next.delete(k)
      }
      return next
    })
  }, [tenderId, previewCounterpartyId])

  // Свои цены из других тендеров — только тому, кто может ставить цены. Запрос — по ключам позиций тендера, когда ведомости прочитаны
  // (один раз на набор позиций): база отдаёт последнюю цену по каждой, а не все свои цены постранично. Ведомость, которую служба ещё
  // готовит (pending), не ждём: на открытой странице она сама не появится — подсказки по остальным нужны сразу.
  const positionKeys = useMemo(() => (parsing ? null : view.positions.map((p) => p.key)), [parsing, view.positions])
  useEffect(() => {
    if (!canEdit || !positionKeys) return undefined
    if (!positionKeys.length) { setHistory(new Map()); return undefined }
    let cancelled = false
    loadRateHistory(tenderId, positionKeys)
      .then((rows) => {
        if (cancelled) return
        const map = new Map()
        for (const r of rows) {
          const k = rateKey(r)
          if (!map.has(k)) map.set(k, { price: Number(r.price), tender_id: r.tender_id, updated_at: r.updated_at })
        }
        setHistory(map)
      })
      .catch(() => { if (!cancelled) setHistory(new Map()) })
    return () => { cancelled = true }
  }, [tenderId, canEdit, positionKeys])

  // ── Запись: очередь позиций, порция раз в SAVE_DELAY_MS ────────────────────────────────────────────
  const writeBatch = useCallback(async () => {
    inFlight.current = true
    const batch = [...pending.current.values()]
    for (const [key, row] of pending.current) sent.current.set(key, [...(sent.current.get(key) || []), row.price])
    pending.current.clear()
    setSave((s) => ({ ...s, busy: true }))
    let rearm = true
    try {
      const stale = []
      await saveIsolating(tenderId, batch, stale)
      if (stale.length) saveFailed.current = true
      reloadKpRef.current()
      setSave({
        busy: false, failed: pending.current.size, savedAt: new Date(), stale: stale.length > 0,
        error: stale.length
          ? `не записано ${stale.length} поз. (${stale.slice(0, 3).map((r) => `«${r.name}»`).join(', ')}${stale.length > 3 ? ' …' : ''}): их нет в актуальной ВОР — отдел обновил ведомость`
          : '',
      })
    } catch (e) {
      // Не записанное возвращается в очередь, если его не перебили новым вводом; повтор сам — только при сбое связи.
      for (const row of batch) {
        const k = `${row.kind}|${row.key}|${row.unit_key}`
        if (!pending.current.has(k)) pending.current.set(k, row)
        // Отказ или обрыв связи: считаем, что цена до базы не дошла.
        sent.current.set(k, (sent.current.get(k) || []).slice(0, -1))
      }
      rearm = !PERMANENT_SAVE.has(String(e?.code || ''))
      saveFailed.current = true
      if (!rearm) reloadKpRef.current()
      setSave({ busy: false, failed: pending.current.size, error: e.message || String(e), stale: false, savedAt: null })
    } finally {
      inFlight.current = false
      if (rearm && pending.current.size && !timer.current) timer.current = setTimeout(() => flushRef.current(), SAVE_DELAY_MS)
    }
  }, [tenderId])
  // Порция уходит по одной: пока она идёт, вызывающий получает её же — дождаться записи, сколько бы она ни шла.
  const flight = useRef(null)
  const flush = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = null
    if (inFlight.current) return flight.current
    if (pending.current.size === 0) return Promise.resolve()
    flight.current = writeBatch()
    return flight.current
  }, [writeBatch])
  const flushRef = useRef(flush)
  flushRef.current = flush

  // Уход с экрана: очередь дописывается. Если запись уже идёт, остаток уйдёт следом — его дождётся и тот, кто откроет расценку
  // снова (trackWrite): иначе на экране были бы цены без последней правки.
  useEffect(() => () => {
    clearTimeout(timer.current)
    if (pending.current.size || inFlight.current) trackWrite(tenderId, settleRef.current())
  }, [tenderId])
  useEffect(() => {
    const warn = (e) => {
      if (pending.current.size === 0 && !inFlight.current) return
      flushRef.current()
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])

  // Дождаться записи очереди (перед тем, как база сама запишет цены снабжения).
  const settle = useCallback(async () => {
    saveFailed.current = false
    while (pending.current.size || inFlight.current) {
      await flushRef.current()
      if (saveFailed.current) break
    }
  }, [])
  settleRef.current = settle

  // Править можно, только когда свои цены загружены: иначе запись поверх незагруженных затёрла бы их.
  const editable = canEdit && ratesState === 'ok'
  const ratesRef = useRef(rates)
  ratesRef.current = rates

  // Цена и (или) примечание позиции. patch: { price?, note?, source? }. Позиция — из ведомостей или цена без позиции (её убирают).
  const commit = useCallback((position, patch) => {
    if (!editable || blockedKeys.has(position.key)) return
    const was = ratesRef.current.get(position.key)
    const price = patch.price !== undefined ? patch.price : was?.price ?? null
    const note = patch.note !== undefined ? patch.note : was?.note || ''
    if (price !== (was?.price ?? null) || String(note || '').trim() !== String(was?.note || '').trim()) dropKp()
    setRates((prev) => {
      const next = new Map(prev)
      const cur = next.get(position.key) || { price: null, note: '' }
      const merged = { ...cur, ...patch, updated_at: new Date().toISOString() }
      if (merged.price == null && !String(merged.note || '').trim()) next.delete(position.key)
      else next.set(position.key, merged)
      pending.current.set(position.key, {
        kind: position.kind, key: position.itemKey, unit_key: position.unitKey, name: position.name, unit: position.unit,
        volume: position.volume, price: merged.price, note: String(merged.note || '').trim() || null, source: merged.source || 'manual',
      })
      return next
    })
    setSave((s) => ({ ...s, failed: pending.current.size }))
    clearTimeout(timer.current)
    timer.current = setTimeout(() => flushRef.current(), SAVE_DELAY_MS)
  }, [editable, blockedKeys, dropKp])

  // Esc в поле цены: вернуть цену, какой она была до правки. Набранное ещё не уходило — база остаётся с прежней ценой и её
  // источником (в том числе «цена снабжения»). Уже уходило — прежняя сумма записывается обычной правкой; отметку «цена снабжения»
  // ставит только база, поэтому такая цена становится ручной.
  const startPriceEdit = useCallback((position) => {
    const rate = ratesRef.current.get(position.key)
    return { price: rate?.price ?? null, source: rate?.source || 'manual', sent: sent.current.get(position.key)?.length || 0 }
  }, [])
  const revertPrice = useCallback((position, snapshot) => {
    if (!snapshot) return
    // Уходила ли на запись другая цена: запись одного комментария цену не меняет.
    const changed = (sent.current.get(position.key) || []).slice(snapshot.sent).some((price) => price !== snapshot.price)
    const current = ratesRef.current.get(position.key)
    if (!changed && (current?.price ?? null) === snapshot.price && (current?.source || 'manual') === snapshot.source) return
    commit(position, { price: snapshot.price, source: changed && snapshot.source === 'supply' ? 'manual' : snapshot.source })
  }, [commit])

  const commitMany = useCallback((list) => {
    for (const { position, patch } of list) commit(position, patch)
  }, [commit])

  // ── Цены снабжения ─────────────────────────────────────────────────────────────────────────────────
  // Счета к взятым ценам — вместе с ценами (параллельно); не загрузились — цены всё равно видны.
  const readDocs = useCallback(() => loadSupplyDocs(tenderId, previewCounterpartyId)
    .catch((e) => { console.error('Счета снабжения:', e); return null }), [tenderId, previewCounterpartyId])
  const loadSupply = useCallback(async () => {
    setSupply((s) => ({ ...s, busy: true, error: '' }))
    try {
      const access = await loadSupplyAccess(tenderId, ownCp)
      const granted = access?.status === 'granted'
      const [prices, docs] = granted ? await Promise.all([loadSupplyPrices(tenderId, previewCounterpartyId), readDocs()]) : [null, null]
      setSupply((s) => ({ ...s, access, prices, docs, busy: false }))
    } catch (e) {
      console.error('Цены снабжения:', e)
      setSupply((s) => ({ ...s, busy: false, error: `Цены снабжения не загрузились: ${e.message || e}` }))
    }
  }, [tenderId, ownCp, previewCounterpartyId, readDocs])
  useEffect(() => {
    setSupply({ access: undefined, prices: null, docs: null, busy: false, message: '', error: '' })
    loadSupply()
  }, [loadSupply])

  const supplyMap = useMemo(() => supplyByPosition(view.materials, supply.prices), [view.materials, supply.prices])
  const supplyStats = useMemo(() => {
    let missing = 0
    let differ = 0
    for (const [key, price] of supplyMap) {
      const r = rates.get(key)
      if (r?.price == null) missing += 1
      else if (!(r.source === 'supply' && r.price === price)) differ += 1
    }
    // Счета, видные в колонке «Счёт», — тем же отбором, что в таблице (взятая и не изменённая цена): в просмотре база отдаёт счета всех
    // открытых позиций (20270305), а подсказка должна быть как у подрядчика.
    let docs = 0
    if (supplyMap.size && supply.docs?.size) {
      for (const p of view.materials) {
        const r = rates.get(p.key)
        const sp = supplyMap.get(p.key)
        if (r?.price != null && r.source === 'supply' && (sp == null || sp === r.price) && supply.docs.has(`${p.itemKey}|${p.unitKey}`)) docs += 1
      }
    }
    return { withPrice: supplyMap.size, missing, differ, docs }
  }, [supplyMap, rates, supply.docs, view.materials])

  const askSupply = async () => {
    setSupply((s) => ({ ...s, busy: true, error: '', message: '' }))
    try {
      await requestSupplyPrices(tenderId)
      await loadSupply()
      setSupply((s) => ({ ...s, message: 'Просьба отправлена ответственному по тендеру.' }))
    } catch (e) {
      setSupply((s) => ({ ...s, busy: false, error: e.message || String(e) }))
    }
  }

  // Взять цены снабжения: replace — и вместо своих цен. Цену записывает база (браузер её не присылает), затем цены перечитываются.
  const takeSupply = async (positions, replace) => {
    positions = positions.filter((p) => !blockedKeys.has(p.key))
    if (!editable || !positions.length) return
    setSupply((s) => ({ ...s, busy: true, error: '', message: '' }))
    try {
      await settle()
      const n = await takeSupplyPrices(tenderId, positions.map((p) => ({ key: p.itemKey, unit_key: p.unitKey, name: p.name, unit: p.unit, volume: p.volume })), replace)
      const [docs] = await Promise.all([readDocs(), refreshRates(), reloadKp()])
      setSupply((s) => ({ ...s, docs, busy: false, message: n ? `Взято цен снабжения: ${n}.` : 'Цены снабжения не изменились.' }))
    } catch (e) {
      setSupply((s) => ({ ...s, busy: false, error: e.message || String(e) }))
      if (/не разрешил/.test(String(e.message || ''))) loadSupply()
    }
  }
  const takeMissing = () => takeSupply(view.materials.filter((p) => supplyMap.has(p.key) && rates.get(p.key)?.price == null), false)
  const takeAll = () => {
    const list = view.materials.filter((p) => supplyMap.has(p.key) && rates.get(p.key)?.price != null
      && !(rates.get(p.key).source === 'supply' && rates.get(p.key).price === supplyMap.get(p.key)))
    if (!window.confirm(`Заменить ваши цены ценами снабжения у ${list.length} поз. материалов? Ваши прежние цены этих позиций пропадут.`)) return
    takeSupply(list, true)
  }

  // ── Сводка ─────────────────────────────────────────────────────────────────────────────────────────
  const totals = useMemo(() => vorTotals(view, rates), [view, rates])
  useEffect(() => {
    onSummary?.({
      priced: totals.total.material.priced + totals.total.work.priced,
      total: totals.total.total,
      items: totals.total.material.items + totals.total.work.items,
    })
  }, [totals, onSummary])

  // Цены без позиции: позицию убрали или переименовали в новой версии ВОР (и не в ведомости, ждущей подтверждения).
  const heldKeys = useMemo(() => {
    const s = new Set()
    for (const f of okFiles) if (held.has(f.id)) for (const p of [...(f.parsed.materials || []), ...(f.parsed.works || [])]) s.add(p.key)
    return s
  }, [okFiles, held])
  // Пока не все ведомости прочитаны — «без позиции» не показываем: позиция может быть в непрочитанной.
  const allRead = !parsing && !preparing && fileProblems.length === 0 && okFiles.length > 0
  const orphans = useMemo(() => {
    if (!allRead) return []
    return [...rates.entries()].filter(([k, r]) => r.price != null && !view.byKey.has(k) && !heldKeys.has(k))
  }, [rates, view.byKey, heldKeys, allRead])
  const carry = useMemo(() => (editable ? carryTargets(orphans, view.positions.filter((p) => !blockedKeys.has(p.key)), rates) : new Map()),
    [editable, orphans, view.positions, rates, blockedKeys])
  const removedByVor = useMemo(() => [...changes.entries()].filter(([, c]) => c.removed.length), [changes])

  const orphanPosition = (key, r) => ({ key, kind: r.kind || key.split('|')[0], itemKey: r.item_key, unitKey: r.unit_key, name: r.name, unit: r.unit, volume: r.volume })
  const moveOrphan = (key, r, target) => {
    if (blockedKeys.has(target.key)) return // цену не убираем, пока новой позиции её не записать
    commit(target, { price: r.price, source: 'manual', note: r.note || rates.get(target.key)?.note || '' })
    commit(orphanPosition(key, r), { price: null, note: '' })
  }
  const dropOrphan = (key, r) => {
    if (!window.confirm(`Убрать вашу цену «${r.name}» (${formatAmount(r.price)} ₽)? Этой позиции больше нет в ВОР.`)) return
    commit(orphanPosition(key, r), { price: null, note: '' })
  }

  const historyHits = useMemo(() => {
    if (!history?.size || !editable) return []
    return view.positions.filter((p) => rates.get(p.key)?.price == null && history.has(p.key))
  }, [history, view.positions, rates, editable])
  const applyHistory = () => {
    if (!historyHits.length) return
    if (!window.confirm(`Подставить ваши цены из прошлых тендеров в ${historyHits.length} поз. без цены? Их можно будет поправить.`)) return
    commitMany(historyHits.map((p) => ({ position: p, patch: { price: history.get(p.key).price, source: 'history' } })))
  }

  // ── Цены из файла: поставить, запомнить прежние, вернуть ────────────────────────────────────────────
  // apply — цены, которые ставим; kept — расхождения, где подрядчик оставил свою цену (её можно будет заменить потом). Повторная загрузка
  // дополняет список: у позиции остаётся самая первая прежняя цена.
  const applyImport = ({ apply, kept, files: names }) => {
    const items = new Map((importLog?.items || []).map((x) => [x.key, x]))
    const remember = (position, price) => {
      const cur = rates.get(position.key)
      const was = items.get(position.key)
      const old = was ? was.old : cur?.price != null ? { price: cur.price, source: cur.source || 'manual' } : null
      if (!was && old && old.price === price) return
      items.set(position.key, { key: position.key, name: position.name, unit: position.unit || '', old, file: price })
    }
    for (const { position, patch } of apply) remember(position, patch.price)
    for (const { position, price } of kept) remember(position, price)
    commitMany(apply)
    if (items.size) {
      saveImportLog({ at: new Date().toISOString(), files: [...new Set([...(importLog?.files || []), ...names])], items: [...items.values()] })
    }
    setImportOpen(false)
  }
  // to: 'old' — прежняя цена (её не было — цена убирается), 'file' — цена файла. Прежняя цена снабжения возвращается базой (bid_supply_take,
  // как «взять»), если снабжение даёт ту же цену: записью страницы она стала бы своей ценой подрядчика и потеряла бы счёт.
  const restoreImport = (entries, to) => {
    if (!editable) return
    const list = []
    const viaSupply = []
    const gone = []
    for (const x of entries) {
      const position = view.byKey.get(x.key)
      if (!position) { gone.push(x.name); continue }
      if (to === 'file') list.push({ position, patch: { price: x.file, source: 'import' } })
      else if (!x.old) list.push({ position, patch: { price: null, source: 'manual' } })
      else if (x.old.source === 'supply' && supplyMap.get(x.key) === x.old.price) viaSupply.push(position)
      else list.push({ position, patch: { price: x.old.price, source: SOURCES_FROM_PAGE.has(x.old.source) ? x.old.source : 'manual' } })
    }
    commitMany(list)
    if (viaSupply.length) takeSupply(viaSupply, true)
    if (gone.length) {
      setVorError(`Не изменено ${gone.length} поз. (${gone.slice(0, 3).map((n) => `«${n}»`).join(', ')}${gone.length > 3 ? ' …' : ''}): их больше нет в актуальных ВОР.`)
    }
  }

  // Ключ файла есть только у подрядчика от администратора; учётке с регистрации файл отдаёт сервер по id.
  const downloadVor = async (f) => {
    setVorError('')
    try {
      // Выпуск живого ВОР EstiMat — в оформлении EstiMat (estimatReleaseView.js).
      if (f.s3_key) await downloadS3File(f.s3_key, f.file_name, releaseDownloadTransform)
      else await downloadVorFile(f.id, `${f.file_name}.xlsx`, releaseDownloadTransform)
    } catch (e) {
      setVorError(`«${f.file_name}» не скачался: ${e.message || e}`)
    }
  }
  // Счёт снабжения взятой цены — окном просмотра из колонки «Счёт»: подрядчику ссылку выдаёт служба по id (ключа у него нет), сотруднику
  // в просмотре — обычный путь файлов. «Скачать» в окне — тем же путём; ошибки показывает окно.
  const openSupplyDoc = (doc) => setViewDoc({
    doc,
    view: () => supplyDocView(tenderId, doc.id, preview),
    load: () => supplyDocBytes(tenderId, doc.id, preview),
    download: () => (preview
      ? supplyDocKey(doc.id).then((row) => downloadS3File(row.s3_key, row.file_name || doc.file_name))
      : downloadSignedFile(`supplydoc:${doc.id}`, doc.file_name, () => supplyDocUrl(tenderId, doc.id))),
  })
  const downloadMine = (f) => downloadSignedFile(`bidfile:${f.id}`, f.file_name, () => (preview ? bidFileUrlAdmin(f.id) : bidFileUrl(f.id)))
    .catch((e) => setVorError(`«${f.file_name}» не скачался: ${e.message || e}`))

  // ── Скачать ВОР (файлы отдела и они же с ценами) ──────────────────────────────────────────────────────
  // Файл с ценами — исходная книга отдела, в которую вписаны цены (в том числе ещё не записанные — они уже в rates) и анкета, как её видит
  // подрядчик (с «Моей компанией»). Готово, когда загружены свои цены и анкета.
  const pricedReady = ratesState === 'ok' && formFields !== null && companyReady && !parsing
  const pricedHint = ratesState === 'error' ? 'Ваши цены не загрузились — обновите страницу'
    : parsing ? 'Читаем ведомости…' : 'Загружаем ваши цены и анкету…'
  const vorBytes = (f) => (f.s3_key ? downloadFileBytes(f.s3_key) : fetchVorFileBytes(f.id))
  const fillOptions = (unconfirmed) => ({ rates: new Map(rates), fields: formFields || [], answers: { ...shownAnswers },
    expected: new Map(okFiles.filter((f) => !unconfirmed.has(f.id)).map((f) => [f.id, bidPositions(f.parsed)])) })
  // Список ведомостей — заново перед скачиванием: отдел мог заменить ВОР новой версией или добавить новый, пока страница открыта; тогда
  // скачивать прежний набор нельзя. Без организации loadTenderFiles читает список заново, а не из общего ответа страницы.
  // → { changed, unconfirmed }: unconfirmed — ведомости (только для копии с ценами), состав которых на сервере разошёлся с показанным:
  // цены в них не вписываются, остальные скачиваются. Непрочитанная или спорная одна ведомость другие не задерживает.
  const checkVorList = async (priced = false) => {
    const unconfirmed = new Set()
    const changed = { changed: true, unconfirmed }
    try {
      const [list, sup, changes, positions] = await Promise.all([
        serverOnly
          ? loadServerPositions(tenderId).then((rows) => rows.map(({ id, file_name: fileName }) => ({ id, file_name: fileName })))
          : loadTenderFiles(tenderId).then((all) => all.filter((f) => VOR_CATEGORIES.includes(f.doc_category) && isWorkbookFileName(f.file_name))),
        loadVorSuperseded(tenderId, priced),
        priced ? loadVorChanges(tenderId) : null,
        priced && ownDbEnabled() ? loadServerPositions(tenderId) : null,
      ])
      if (priced) {
        if (ownDbEnabled() && (!changes || !sup)) return changed
        const meta = new Map((changes || []).map((r) => [r.file_id, r]))
        const nextHeld = heldBackFiles(files.map((f) => ({ id: f.id, title: fileTitle(f.file_name) })), meta)
        if (files.some((f) => held.has(f.id) !== nextHeld.has(f.id))) return changed
        // Сверяем там, где сервер состав разобрал; где нет — копия всё равно сверяется с байтами файла (bidVorArchive.pricedVor).
        const server = new Map((positions || []).map((r) => [r.id, r.parsed]))
        for (const f of okFiles) {
          const next = server.get(f.id)
          if (next?.status === 'ok' && !sameBidPositions(bidPositions(f.parsed), bidPositions(next.result))) unconfirmed.add(f.id)
        }
      }
      const now = new Set(currentVorFiles(list, sup).current.map((f) => f.id))
      return { changed: now.size !== files.length || files.some((f) => !now.has(f.id)), unconfirmed }
    } catch (e) {
      // Проверка не прошла (связь) — скачиваем то, что на странице: она показывает именно эти ведомости.
      console.error('Проверка списка ВОР перед скачиванием:', e)
      if (priced) throw new Error('Проверка актуальности ВОР не удалась. Повторите скачивание.')
      return { changed: false, unconfirmed }
    }
  }
  // Повторная проверка после сборки: список изменился или разошлась ещё одна из вписанных ведомостей.
  const changedSince = (before, after, ids) => after.changed || ids.some((id) => after.unconfirmed.has(id) && !before.unconfirmed.has(id))
  const LIST_CHANGED = 'Ведомость изменилась или состав ещё не подтверждён. Обновите страницу (F5) и скачайте снова — иначе попадут прежние версии.'

  const downloadAll = async (priced) => {
    if (dl) return
    const kind = priced ? 'priced' : 'all'
    setVorError('')
    setDl({ kind, done: 0, total: 0 })
    try {
      const before = await checkVorList(priced)
      if (before.changed) { setVorError(LIST_CHANGED); return }
      // Новая версия ВОР, которую отдел ещё не подтвердил, не расценивается — в архив с ценами не входит.
      const list = priced ? files.filter((f) => !held.has(f.id)) : files
      const archive = await import('../../utils/bidVorArchive')
      setDl({ kind, done: 0, total: list.length })
      const res = await archive.buildVorArchive(list, vorBytes, {
        fill: priced ? fillOptions(before.unconfirmed) : null, company: counterpartyName, onProgress: (p) => setDl({ kind, ...p }),
      })
      if (!res.bytes) { setVorError(`Ни один ВОР не скачался: ${res.failed[0]?.error || 'нет ответа хранилища'}`); return }
      if (priced && changedSince(before, await checkVorList(true), list.map((f) => f.id))) { setVorError(LIST_CHANGED); return }
      saveAs(new Blob([res.bytes], { type: 'application/zip' }), archive.vorArchiveName(tender, priced))
      const notes = []
      if (res.failed.length) notes.push(`не скачалось ${res.failed.length} из ${list.length} (список — в «${archive.FAILED_LIST_NAME}» в архиве)`)
      if (res.unfilled.length) {
        notes.push(`цены не вписаны в ${res.unfilled.map((u) => `«${fileTitle(u.file.file_name)}» — ${u.text}`).join('; ')}`)
      }
      if (notes.length) setVorError(`Архив скачан, но ${notes.join('; ')}.`)
    } catch (e) {
      setVorError(`Архив ВОР не собрался: ${e.message || e}`)
    } finally {
      setDl(null)
    }
  }

  const downloadPriced = async (f) => {
    if (dl) return
    setVorError('')
    setDl({ kind: 'one', id: f.id })
    try {
      const before = await checkVorList(true)
      if (held.has(f.id) || before.changed) { setVorError(LIST_CHANGED); return }
      const [archive, bytes] = await Promise.all([import('../../utils/bidVorArchive'), vorBytes(f)])
      const res = await archive.pricedVor(f, bytes, fillOptions(before.unconfirmed), counterpartyName)
      if (res.error) { setVorError(`В «${fileTitle(f.file_name)}» цены не вписались: ${res.text}. Скачайте файл отдела значком «Исходный ВОР» (файл со стрелкой) слева в строке.`); return }
      if (changedSince(before, await checkVorList(true), [f.id])) { setVorError(LIST_CHANGED); return }
      saveAs(new Blob([res.bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), res.name)
    } catch (e) {
      setVorError(`«${fileTitle(f.file_name)}» не скачался: ${e.message || e}`)
    } finally {
      setDl(null)
    }
  }

  // Особые условия «Главного листа» и примечания из ВОР всех ведомостей — без повторов.
  const conditions = useMemo(() => mergeConditions(okFiles), [okFiles])

  // ── Готовность КП ──────────────────────────────────────────────────────────────────────────────────
  // Не загрузившаяся ведомость (сеть) — временно: расценка неполна, подтверждать рано. Неразобранная (файл сломан, нет листов)
  // — в КП не входит и подтверждению не мешает. Ведомости, ждущие отдел, в расценку не входят вовсе.
  const failedFiles = fileProblems.filter((f) => !held.has(f.id))
  const notLoaded = failedFiles.filter((f) => TEMPORARY_ERRORS.has(parsedOf(f).error || 'download'))
  const skippedFiles = failedFiles.filter((f) => !notLoaded.includes(f))
  const gaps = useMemo(() => kpGaps({ totals: totals.total, fields: formFields, answers: shownAnswers }), [totals, formFields, shownAnswers])
  const readHint = parsing ? 'Читаем ведомости…'
    : preparing ? 'Готовим позиции ВОР — обновите страницу чуть позже'
      : notLoaded.length ? `Ведомость «${fileTitle(notLoaded[0].file_name)}» не загрузилась — обновите страницу`
        : blockedKeys.size ? 'Для спорных единиц ждём подтверждение состава сервером'
          : ratesState === 'error' ? 'Ваши цены не загрузились — обновите страницу'
            : formLoadError ? 'Анкета не загрузилась — обновите страницу'
              : ratesState !== 'ok' || formFields === null || !companyReady || kpState === null ? 'Загружаем ваши цены и анкету…'
                : !okFiles.length ? 'Нет разобранных ведомостей ВОР' : ''
  const waitHint = readHint || (companyUnknown ? 'Сведения о компании не загрузились' : '')
  const full = !waitHint && gaps.ready
  // Отметка действует, а у позиций нет цены (состав расценки вырос) — тоже «подтвердите снова».
  const incomplete = !readHint && gaps.unpriced > 0
  const kpMode = kpState ? kpView({ state: kpState.state, editable: canEdit, supported: kpState.supported, failed: kpState.failed, incomplete }) : null
  const confirmedText = kpMode === 'confirmed' ? confirmedAtText(kpState.state.confirmed_at) : ''
  // Позиции, цены и состояние КП на экране — страница может решать, открывать ли подсказки.
  const positionsRead = vor.files !== null && !parsing && !preparing && view.positions.length > 0
  const loaded = positionsRead && ratesState === 'ok' && !!kpMode
  useEffect(() => { onReady?.(loaded) }, [loaded, onReady])
  // Подсказки решено открыть (priceView): вид, где есть цены (иначе шага «Цена за единицу» не будет), без отбора и выбранной
  // ведомости. onPriceView — отдельным эффектом, когда этот вид уже на странице: шаги подсказки выбирают по тому, что видно.
  const [viewPrepared, setViewPrepared] = useState(false)
  useEffect(() => {
    if (!priceView) { setViewPrepared(false); return }
    if (viewPrepared || !positionsRead) return
    const count = { material: view.materials.length, work: view.works.length }
    if (!count[tab]) setTab(count.material ? 'material' : 'work')
    setFilters(NO_FILTERS)
    setVorId('')
    setViewPrepared(true)
  }, [priceView, viewPrepared, positionsRead, view, tab])
  useEffect(() => { if (priceView && viewPrepared) onPriceView?.() }, [priceView, viewPrepared, onPriceView])
  const needConfirm = kpMode === 'confirm' || kpMode === 'stale'
  // Ведомости, не вошедшие в КП: до подтверждения — неразобранные на странице, после — записанные при нём.
  const skippedTitles = skippedFiles.map((f) => fileTitle(f.file_name))
  const skippedNotes = kpSkippedText(needConfirm ? skippedTitles
    : kpMode === 'confirmed' || kpMode === 'closed-stale' ? kpState.state.skipped : [])
  // Чего не хватает: пока анкета не заполнена, эта часть подсказки — ссылка в «Мою компанию».
  const kpHint = waitHint || gaps.leftText
  const anketaHint = !waitHint && editable && gaps.anketa
    ? { before: gaps.before, text: gaps.anketa, to: { search: `?tab=company&from=${tenderId}` } } : null

  // Окно открывается само, когда на вкладке «Отправка КП» всё расценено и заполнено, а КП не подтверждено: при достижении 100 %
  // и при входе во вкладку. Закрыли готовое — в этом заходе само не открывается
  // («Инструкции», открытые раньше, не в счёт). Рабочее место остаётся смонтированным и на «Тендерном
  // пакете» (окно — порталом в body), поэтому вкладку читаем из адреса.
  const active = parseTabParam(searchParams, CONTRACTOR_TABS, { param: CONTRACTOR_TAB_PARAM, fallback: 'package' }).tab === 'offer'
  const closedInVisit = useRef(false)
  const wasFull = useRef(false)
  useEffect(() => {
    if (!active) {
      closedInVisit.current = false
      wasFull.current = false
      setDialogOpen(false)
      return
    }
    if (full && !wasFull.current && !closedInVisit.current && needConfirm) setDialogOpen(true)
    wasFull.current = full
  }, [active, full, needConfirm])
  const closeDialog = () => { if (full) closedInVisit.current = true; setDialogOpen(false) }

  // «Подтвердить»: сначала дописать набранное и сведения о компании — база проверяет то, что у неё, а не то, что на экране.
  const confirm = async () => {
    if (confirming) return
    setConfirming(true)
    setKpError('')
    try {
      await settle()
      if (saveFailed.current || pending.current.size || inFlight.current) {
        throw new Error('не все цены записались — проверьте сохранение и подтвердите снова')
      }
      const patch = effective.patch
      if (Object.keys(patch).length) {
        await saveForm(tenderId, patch)
        setFormSyncError('')
        setAnswers((a) => ({ ...a, ...patch }))
      }
      const state = await confirmKp(tenderId, {
        keys: kpKeys(view),
        docs: files.map((f) => f.id),
        priced: okFiles.filter((f) => !held.has(f.id)).map((f) => f.id),
        skipped: skippedFiles.map((f) => f.id),
        skippedTitles,
      })
      kpSeq.current += 1 // чтения, начатые раньше, новую отметку не затрут
      setKpState({ supported: true, state })
      setMailed(false)
    } catch (e) {
      setKpError(`КП не подтверждено: ${e.message || e}`)
      reloadKp()
    } finally {
      setConfirming(false)
    }
  }

  // Вкладка «КП»: ведомости, ждущие отдел, в неё не входят.
  const kpFiles = useMemo(() => okFiles.filter((f) => !held.has(f.id)), [okFiles, held])
  const structure = useBidStructure({ files: kpFiles, vorId, rates, query: filters.query, enabled: tab === 'kp' })

  // ── Отрисовка ──────────────────────────────────────────────────────────────────────────────────────
  if (vor.files === null) return <div className="bid-state">Загрузка ведомостей ВОР…</div>

  // Виды расценки: «с ценой / всего» — по выбранной ведомости.
  const ofKind = (kind) => (kind === 'material' ? view.materials : view.works).filter((p) => !vorId || p.files.includes(vorId))
  const pricedOf = (list) => list.filter((p) => rates.get(p.key)?.price != null).length
  const tabs = [{ key: 'kp', label: 'КП' }, ...['material', 'work'].map((kind) => {
    const list = ofKind(kind)
    return { key: kind, group: 'Необходимо расценить', label: BID_KIND_LABEL[kind], count: `${pricedOf(list)} / ${list.length}` }
  })]
  const shown = tab === 'kp' ? [] : ofKind(tab)
  const missing = shown.length - pricedOf(shown)
  const hasChanges = !!changes?.size && shown.some((p) => changesOf(p, changes, vorId, titleOf).length)
  const setFilter = (patch) => setFilters((f) => ({ ...f, ...patch }))
  // Первая позиция без цены — сначала материалы, потом работы: показать её и поставить курсор в цену.
  const goFirstEmpty = () => {
    const free = (p) => rates.get(p.key)?.price == null && !blockedKeys.has(p.key)
    const kind = view.materials.some(free) ? 'material' : 'work'
    const first = (kind === 'material' ? view.materials : view.works).find(free)
    if (!first) return
    setDialogOpen(false)
    setVorId('')
    pickTab(kind)
    setTimeout(() => tableRef.current?.focusRow(first.key, '.bid-money-input'), 60)
  }
  const showConfirm = () => {
    const button = rootRef.current?.querySelector('[data-kp-confirm]')
    button?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    button?.focus({ preventScroll: true })
  }
  const shownVors = view.vors.filter((v) => !v.held)
  const allTotal = totals.total.total
  // Ставка НДС: сумма — в подсказке итога сводки, ставка — в шаге «Заполнить анкету»; не указана — шаг ведёт в анкету.
  let vatLine = null
  if (formFields) {
    vatLine = !vat ? { missing: true }
      : { label: vatLabel(vat), value: vat.exempt ? '—' : `в т. ч. ${formatAmount(vatIncluded(allTotal, vat))} ₽` }
  }

  const mailHref = kpMailHref(tender, counterpartyName)
  const markMailed = () => setMailed(true)
  const anketaTo = { search: `?tab=company&from=${tenderId}` }
  const all = totals.total.material.items + totals.total.work.items
  const steps = kpStepList({
    mode: kpMode, items: all, priced: all - gaps.unpriced, ready: full,
    blank: formFields && !formFields.length ? false : formFields && companyReady && !formLoadError ? gaps.blank : null,
    vatText: vat ? `НДС: ${vatLabel(vat)}` : '', anketaTo,
    confirmedText: kpState?.state?.confirmed_at ? confirmedAtText(kpState.state.confirmed_at) : '',
    mailed: mailed && (kpMode === 'confirmed' || kpMode === 'legacy'), mailHref, onMail: markMailed,
  })
  const showSteps = view.vors.length > 0 && tender.participationStatus !== 'declined'
  // Панель — только пока есть что делать: приём закрыт — шаги строкой, как на компьютере.
  const phoneBar = phone && showSteps && editable

  return (
    <div className="bid-ws" ref={rootRef}>
      {vor.error && <div className="bid-note is-warn">{serverOnly ? 'Позиции ВОР не загрузились' : 'Ведомости ВОР не загрузились'}: {vor.error}</div>}
      {vorError && <div className="bid-note is-warn" role="alert">{vorError}</div>}
      {formSyncError && <div className="bid-note is-warn" role="alert">{formSyncError}</div>}
      {formLoadError && <div className="bid-note is-warn">Анкета не загрузилась: {formLoadError}</div>}
      {companyUnknown && (
        <div className="bid-note is-warn" role="alert">
          Сведения о компании не загрузились.{' '}
          <button type="button" className="bid-link" onClick={retryCompany} disabled={retryingCompany}>{retryingCompany ? 'Читаем…' : 'Повторить'}</button>
        </div>
      )}
      {kpState?.failed && (
        <div className="bid-note is-warn" role="alert">
          Состояние подтверждения КП не загрузилось. <button type="button" className="bid-link" onClick={retryKp}>Повторить</button>
        </div>
      )}
      {files.length === 0 && !vor.error && (
        <div className="bid-note">ВОР ещё не опубликован — расценка появится, когда отдел загрузит ведомость в Excel.</div>
      )}
      {parsing && <div className="bid-note">Читаем ведомости ВОР…</div>}
      {(preparing || blockedKeys.size > 0) && <div className="bid-note">
        {blockedKeys.size > 0 && 'Для спорных единиц ждём подтверждение состава сервером. '}
        <button type="button" className="bid-link" onClick={() => setVorRevision((n) => n + 1)}>Обновить</button>
      </div>}
      {preparing && <div className="bid-note">Готовим позиции ВОР: обычно это занимает до 10 минут. Обновите страницу чуть позже.</div>}
      {fileProblems.length > 0 && (
        <div className="bid-note is-warn">
          Не удалось разобрать: {fileProblems.map((f) => `«${fileTitle(f.file_name)}» — ${PARSE_ERROR[parsedOf(f).error] || 'файл не скачался'}`).join('; ')}.
          {' '}Ведомость можно скачать и расценить файлом; сообщите ответственному по тендеру.
          {fileProblems.map((f) => (
            <button key={f.id} type="button" className="bid-link bid-note-act" onClick={() => downloadVor(f)}>Скачать «{fileTitle(f.file_name)}»</button>
          ))}
        </div>
      )}

      {showSteps && !phoneBar && <KpStepsLine steps={steps} />}
      {showSteps && !phoneBar && active && headSlot && createPortal(
        <button type="button" className="ctp-how" aria-haspopup="dialog" aria-expanded={dialogOpen}
          title="Как отправить КП: КП фиксируется электронным письмом на почту тендерного отдела" onClick={() => setDialogOpen(true)}>
          <IconInfo size={16} />Инструкции
        </button>, headSlot)}
      {view.vors.length > 0 && (
        <BidVorSummary
          vat={vatLine}
          rows={totals.rows}
          total={totals.total}
          selected={vorId}
          onSelect={setVorId}
          changes={changes}
          held={held}
          files={files}
          onDownload={downloadVor}
          onDownloadPriced={downloadPriced}
          onDownloadAll={() => downloadAll(false)}
          onDownloadAllPriced={() => downloadAll(true)}
          busy={dl}
          pricedReady={pricedReady}
          pricedHint={pricedHint}
          vatText={vatText}
          kp={{
            mode: kpMode, confirmedAt: kpState?.state?.confirmed_at, ready: full, hint: kpHint,
            busy: confirming, onConfirm: confirm, mailHref, onMail: markMailed,
          }}
        >
          {kpMode === 'stale' && kpStaleNotes({ state: kpState.state, incomplete }).map((note) => (
            <div key={note} className="bid-note is-warn kp-stale" role="status">{note}</div>
          ))}
          {skippedNotes.map((note, i) => <div key={i} className="bid-note is-warn kp-stale">{note}</div>)}
          {kpError && !dialogOpen && <div className="bid-note is-warn kp-stale" role="alert">{kpError}</div>}
        </BidVorSummary>
      )}
      {dialogOpen && active && (
        <KpSendDialog
          onClose={closeDialog}
          steps={steps}
          mailHref={mailHref}
          onMail={markMailed}
          confirmedText={confirmedText}
          canConfirm={needConfirm}
          ready={full}
          hint={kpHint}
          anketa={anketaHint}
          skipped={skippedNotes}
          confirming={confirming}
          onConfirm={confirm}
          onDownload={() => downloadAll(true)}
          downloadBusy={dl?.kind === 'priced'}
          downloadDisabled={!!dl || !pricedReady}
          error={kpError}
        />
      )}

      <BidConditions data={conditions} />

      <section className="bid-pricing" aria-label="Расценка позиций">
        <SaveAlert save={save} ratesState={ratesState} onRetry={() => flushRef.current()} onReload={loadRates} />
        <div className="bid-tools">
          <TenderSubTabs tabKey="bid" label="Расценка позиций" subs={tabs} active={tab} onSelect={pickTab} />
          {(tab === 'kp' ? !structure.empty : shown.length > 0) && (
            <VorSearch value={filters.query} onChange={(query) => setFilter({ query })} label={SEARCH_LABEL[tab]} />
          )}
          {tab === 'kp' && structure.foldable && (
            <button type="button" className="cab-btn bid-tool-fold" onClick={structure.toggleAll}>{structure.allFolded ? 'Развернуть всё' : 'Свернуть всё'}</button>
          )}
          {(missing > 0 || filters.onlyEmpty) && shown.length > 0 && (
            <label className={`bid-chip is-missing${filters.onlyEmpty ? ' is-on' : ''}`} title="Показать только позиции без цены">
              <input type="checkbox" checked={filters.onlyEmpty} onChange={(e) => setFilter({ onlyEmpty: e.target.checked })} /> Без цены <b>{missing}</b>
            </label>
          )}
          {(hasChanges || filters.onlyChanged) && shown.length > 0 && (
            <label className={`bid-chip is-changes${filters.onlyChanged ? ' is-on' : ''}`} title="Показать только изменённые отделом позиции">
              <input type="checkbox" checked={filters.onlyChanged} onChange={(e) => setFilter({ onlyChanged: e.target.checked })} /> Изменения ВОР
            </label>
          )}
          <SaveMark save={save} canEdit={canEdit} preview={preview} ratesState={ratesState} />
          {editable && (
            <span className="bid-tools-acts">
              {historyHits.length > 0 && (
                <IconAction className="bid-tool-ic" label={`Мои прошлые цены: ${historyHits.length}`} icon={<IconHistory size={16} />} onClick={applyHistory}
                  title={`Мои прошлые цены: ${historyHits.length}\nТе же позиции, что вы уже расценивали в других тендерах`} />
              )}
              <button type="button" className="cab-btn bid-tool-up" aria-label="Загрузить файл с ценами" onClick={() => setImportOpen(true)} disabled={!view.positions.length}
                title="Загрузить файл с ценами: свои ВОР с ценами, прайс, КП или счёт — можно несколько файлов сразу; цены встанут к похожим позициям, ваши цены без вашего выбора не заменятся">
                <IconUpload size={14} /><span>Загрузить цены</span>
              </button>
            </span>
          )}
        </div>

        {/* Цены снабжения — о материалах; на других вкладках — только итог действия (например, возврат цены снабжения из журнала загрузки). */}
        {(tab === 'material' || supply.error || supply.message) && (
          <BidSupplyBar
            access={supply.access}
            canEdit={editable}
            withPrice={supplyStats.withPrice}
            missing={supplyStats.missing}
            differ={supplyStats.differ}
            withDocs={supplyStats.docs}
            busy={supply.busy}
            message={supply.message}
            error={supply.error}
            onRequest={askSupply}
            onRefresh={loadSupply}
            onTakeMissing={takeMissing}
            onTakeAll={takeAll}
          />
        )}

        {importLog && (
          <BidImportLog log={importLog} rates={rates} canEdit={editable} busy={supply.busy} onRestore={restoreImport} onHide={() => saveImportLog(null)} />
        )}

        <div className="bid-panel" role="tabpanel" id={`tsc-pane-bid-${tab}`} aria-labelledby={`tsc-sub-bid-${tab}`}>
        {(tab === 'material' || tab === 'work') && (
          <BidPositionsTable
            key={tab}
            kind={tab}
            blockedKeys={blockedKeys}
            positions={tab === 'material' ? view.materials : view.works}
            rates={rates}
            history={history}
            tenderNumbers={tenderNumbers}
            canEdit={editable}
            vors={shownVors}
            vorId={vorId}
            filters={filters}
            tableRef={tableRef}
            titleOf={titleOf}
            changes={changes}
            supply={supply.access?.status === 'granted' && supplyMap.size ? supplyMap : null}
            supplyDocs={supply.access?.status === 'granted' ? supply.docs : null}
            onSupplyDoc={openSupplyDoc}
            supplyBusy={supply.busy}
            onTakeSupply={(p) => takeSupply([p], true)}
            vatText={vatText}
            vatMissing={vatMissing}
            onCommit={commit}
            onEditStart={startPriceEdit}
            onRevert={revertPrice}
          />
        )}
        {tab === 'kp' && (
          <BidStructureView data={structure} rates={rates} vat={vat} vatText={vatText} vatMissing={vatMissing} onPickVat={pickVat} />
        )}
        </div>
      </section>

      {(orphans.length > 0 || removedByVor.length > 0) && (
        <details className="bid-removed" open={orphans.length > 0}>
          <summary>
            Убрано из ВОР в новой версии{orphans.length > 0 ? ` · ваших цен без позиции: ${orphans.length} — в итог не входят` : ''}
          </summary>
          {orphans.length > 0 && (
            <ul className="bid-removed-list">
              {orphans.map(([key, r]) => {
                const target = carry.get(key)
                return (
                  <li key={key}>
                    <span className="bid-removed-name">{r.name || 'позиция'}{r.unit ? `, ${r.unit}` : ''} — ваша цена {formatAmount(r.price)} ₽</span>
                    {target && (
                      <button type="button" className="bid-link" onClick={() => moveOrphan(key, r, target)}>
                        перенести на «{target.name}{target.unit ? `, ${target.unit}` : ''}»
                      </button>
                    )}
                    {editable && <button type="button" className="bid-link" onClick={() => dropOrphan(key, r)}>убрать</button>}
                  </li>
                )
              })}
            </ul>
          )}
          {removedByVor.map(([id, c]) => (
            <div key={id} className="bid-removed-vor">
              <b>«{titleOf.get(id)}»</b> — убрано по сравнению с «{c.priorTitle}»: {c.removed.map((p) => `${p.name}${p.unit ? `, ${p.unit}` : ''}`).join('; ')}
            </div>
          ))}
        </details>
      )}

      {myFiles?.length > 0 && (
        <details className="bid-removed">
          <summary>Ваши файлы с расценками, загруженные раньше: {myFiles.length}</summary>
          <ul className="bid-removed-list">
            {myFiles.map((f) => (
              <li key={f.id}>
                <span className="bid-removed-name">{f.vor_name ? `${f.vor_name}: ` : ''}{f.file_name}</span>
                <button type="button" className="bid-link" onClick={() => downloadMine(f)}>скачать</button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {importOpen && (
        <Suspense fallback={null}>
          <BidImportDialog
            positions={view.positions.filter((p) => !blockedKeys.has(p.key))}
            rates={rates}
            vat={vat}
            onApply={applyImport}
            onClose={() => setImportOpen(false)}
          />
        </Suspense>
      )}
      {viewDoc && (
        <Suspense fallback={null}>
          <BidSupplyDocViewer doc={viewDoc.doc} getView={viewDoc.view} loadBytes={viewDoc.load} onDownload={viewDoc.download}
            onClose={closeViewDoc} />
        </Suspense>
      )}
      {phoneBar && (
        <KpPhoneBar steps={steps} open={dialogOpen} onOpen={() => setDialogOpen(true)} onFirstEmpty={goFirstEmpty} anketaTo={anketaTo}
          onShowConfirm={showConfirm} canConfirm={full && needConfirm} mailHref={mailHref} onMail={markMailed} />
      )}
    </div>
  )
}

// Состояние записи цен в строке инструментов — коротко; ошибка — своей строкой над ней (SaveAlert): она нужна и на телефоне.
function SaveMark({ save, canEdit, preview, ratesState }) {
  if (ratesState === 'error') return null
  if (!canEdit) return <span className="bid-save">Только просмотр</span>
  if (save.busy || (save.failed > 0 && !save.error)) return <span className="bid-save" role="status">Сохраняем…</span>
  if (save.error || save.stale) return null
  if (preview) return <span className="bid-save is-preview" role="status" title="Просмотр от имени подрядчика: цены видны только вам, в базу не записываются">В базу не пишется</span>
  const at = save.savedAt?.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
  return (
    <span className="bid-save" role="status" title="Цены сохраняются сами и сразу видны отделу">
      {at ? <><IconCheck size={14} /><span className="is-long">Сохранено</span> {at}</> : <span className="is-long">Цены сохраняются сами</span>}
    </span>
  )
}

function SaveAlert({ save, ratesState, onRetry, onReload }) {
  if (ratesState === 'error') {
    return <div className="bid-note is-warn" role="alert">Ваши цены не загрузились. <button type="button" className="bid-link" onClick={onReload}>Повторить</button></div>
  }
  if (save.busy || !(save.error || save.stale)) return null
  return (
    <div className="bid-note is-warn" role="alert">
      {save.stale ? <>Остальные цены сохранены, {save.error}. <button type="button" className="bid-link" onClick={() => window.location.reload()}>Обновить страницу</button></>
        : <>Не сохранено: {save.failed} — {save.error} <button type="button" className="bid-link" onClick={onRetry}>Повторить</button></>}
    </div>
  )
}

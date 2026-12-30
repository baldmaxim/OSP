// Запуск стенда карточки тендера в браузере и замер сценария «ВОР → Сравнение КП».
// srcRoot — каталог с исходниками (текущий репозиторий или worktree исходной версии).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { chromium } from 'playwright'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const UI = path.join(HERE, '..', 'ui')
export const REPO = path.resolve(HERE, '..', '..', '..')

// Уже скачанная сборка Chromium другой ревизии рядом с той, что ждёт пакет (Playwright обновили, а браузер — нет): берётся
// самая новая. `expected` — путь вида …/ms-playwright/chromium-<ревизия>/…; ничего не скачивается.
function downloadedChromium(expected) {
  const at = expected.search(/[\\/]chromium-\d+[\\/]/)
  if (at < 0) return null
  const root = expected.slice(0, at)
  if (!fs.existsSync(root)) return null
  const builds = fs.readdirSync(root).filter((n) => /^chromium-\d+$/.test(n)).sort((a, b) => b.split('-')[1] - a.split('-')[1])
  const bins = ['chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-win/chrome.exe', 'chrome-win64/chrome.exe', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']
  return builds.flatMap((build) => bins.map((bin) => path.join(root, build, bin))).find((p) => fs.existsSync(p)) || null
}

// Браузер для тестов: сборка Playwright; иначе PSDC_BROWSER, установленные Chrome, Edge или Chromium, а в последнюю
// очередь — другая скачанная сборка Playwright. null — браузера на машине нет, тесты пропускаются.
export function browserLaunchOptions() {
  let expected = ''
  try {
    expected = chromium.executablePath()
    if (fs.existsSync(expected)) return {}
  } catch { /* сборка Playwright не скачана */ }
  const found = [
    process.env.PSDC_BROWSER,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean).find((p) => fs.existsSync(p)) || downloadedChromium(expected)
  return found ? { executablePath: found } : null
}

export async function startStand(srcRoot) {
  const norm = (p) => p.replace(/\\/g, '/').replace(/\.(js|jsx)$/, '').toLowerCase()
  const supabaseClient = norm(path.join(srcRoot, 'src', 'api', 'supabaseClient'))
  const roleCtx = norm(path.join(srcRoot, 'src', 'contexts', 'RoleContext'))
  const estimatApi = norm(path.join(srcRoot, 'src', 'api', 'estimat'))
  const counterpartyFocusApi = norm(path.join(srcRoot, 'src', 'api', 'counterpartyFocus'))
  const contractNumbersApi = norm(path.join(srcRoot, 'src', 'api', 'contractNumbers'))
  const supplyMapping = norm(path.join(srcRoot, 'src', 'api', 'estimatSupplyMapping'))
  const supplyRequestUi = norm(path.join(srcRoot, 'src', 'components', 'contractor', 'supplyRequestUi'))
  const port = 32000 + Math.floor(Math.random() * 300) // ниже портов исходящих соединений (32768–60999)
  const server = await createServer({
    configFile: false,
    root: UI,
    // Файлы сайта: языки распознавателя (public/ocr).
    publicDir: path.join(srcRoot, 'public'),
    logLevel: 'error',
    // PSDC_VITE_CACHE — свой каталог кэша Vite: параллельные прогоны разных деревьев не делят общий node_modules/.vite.
    ...(process.env.PSDC_VITE_CACHE ? { cacheDir: process.env.PSDC_VITE_CACHE } : {}),
    plugins: [react(), {
      name: 'tender-stand',
      enforce: 'pre',
      async resolveId(source, importer) {
        if (!importer) return null
        if (source.includes('src/pages/TenderDetailPage')) return path.join(srcRoot, 'src', 'pages', 'TenderDetailPage.jsx')
        if (source.includes('src/index.css')) return path.join(srcRoot, 'src', 'index.css')
        if (!source.startsWith('.')) return null
        const resolved = norm(path.resolve(path.dirname(importer), source))
        if (resolved === supabaseClient) return path.join(UI, 'fake-supabase.js')
        if (resolved === roleCtx) return path.join(UI, 'fake-role.jsx')
        if (resolved === estimatApi) return path.join(UI, 'fake-estimat.js')
        if (resolved === counterpartyFocusApi) return path.join(UI, 'fake-counterparty-focus.js')
        if (resolved === contractNumbersApi) return path.join(UI, 'fake-contract-numbers.js')
        if (resolved === supplyMapping) return path.join(UI, 'fake-supply-mapping.js')
        if (resolved === supplyRequestUi) return path.join(UI, 'fake-supply-request-ui.js')
        return null
      },
    }],
    resolve: { dedupe: ['react', 'react-dom', 'react-router-dom'] },
    server: { host: '127.0.0.1', port, strictPort: true, fs: { allow: [REPO, srcRoot] } },
    // pdf.js и docx-preview — сразу: иначе Vite находит их при первом распознавании PDF (просмотре .docx) и перезагружает
    // страницу посреди теста.
    optimizeDeps: { include: ['react', 'react-dom/client', 'react-router-dom', 'xlsx', 'pizzip', 'file-saver', 'pdfjs-dist/legacy/build/pdf.mjs', 'tesseract.js/dist/tesseract.esm.min.js', 'docx-preview'] },
  })
  await server.listen()
  return { server, url: `http://127.0.0.1:${port}/index.html` }
}

// Вкладки карточки: вид с 08.12.2026 — вкладки-карточки («Тендерный пакет», «Сводные КП») и подвкладка «ВОР»; прежний —
// «ВОР» и «Сравнение КП» рядом. Сценарий идёт и по исходной версии (bench-ui.mjs), поэтому селекторы покрывают оба вида.
const TAB_VOR = '.tsc-tab:has-text("Тендерный пакет"), .tender-tab:has-text("ВОР")'
const TAB_KP = '.tsc-tab:has-text("Сводные КП"), .tender-tab:has-text("Сравнение КП")'
const VOR_COUNT = '.tsc-seg [data-sub="vor"] .tender-tab-count, .tender-tab:has-text("ВОР") .tab-count'

// Сценарий пользователя. Возвращает метрики в мс и счётчики запросов.
// tolerant: шаг, не уложившийся в stepTimeout, записывается как «не дождались», сценарий
// на этом останавливается (нужно для замера исходной версии, где вкладка могла зависнуть).
export async function runScenario(browser, url, opts = {}) {
  if (!opts.tolerant) return runScenarioSteps(browser, url, opts, {})
  const m = {}
  try {
    await runScenarioSteps(browser, url, opts, m)
  } catch (e) {
    m.stoppedAt = m.currentStep
    m.stopReason = String(e.message || e).split('\n')[0]
  }
  return m
}

async function runScenarioSteps(browser, url, { items = 5000, cps = 10, latency = 120, stepTimeout = 180000 } = {}, m) {
  const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1600, height: 1000 } })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  // «Failed to load resource» — favicon стенда, к странице отношения не имеет.
  page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
  page.on('dialog', (d) => d.accept())
  // Чтение КП: страницами (выборки из таблицы) или одним вызовом tender_compare_proposals (миграция 20261123).
  const stats = () => page.evaluate(() => ({
    proposalSelects: window.__supabaseStats.requests.filter((r) => r.table === 'tender_counterparty_proposals' && r.op === 'select').length,
    proposalRpc: window.__supabaseStats.requests.filter((r) => r.table === 'rpc:tender_compare_proposals').length,
    maxActive: window.__supabaseStats.maxActive,
  }))
  const step = async (name, fn) => {
    m.currentStep = name
    const t = Date.now()
    await fn()
    return Date.now() - t
  }

  try {
    // Прогрев: первая загрузка компилирует модули dev-сервером — в замер не входит.
    await page.goto(`${url}?items=20&cps=2&latency=0`)
    await page.locator('.vor-table').waitFor({ timeout: 120000 })

    m.vorLoadMs = await step('загрузка ВОР', async () => {
      await page.goto(`${url}?items=${items}&cps=${cps}&latency=${latency}`)
      // ВОР загружен целиком: счётчик подвкладки «ВОР» показывает все позиции.
      await page.locator(VOR_COUNT, { hasText: new RegExp(`^${items}$`) }).first().waitFor({ timeout: stepTimeout })
      await page.locator('.vor-table tbody tr').first().waitFor({ timeout: stepTimeout })
    })
    m.vorDomRows = await page.locator('.vor-table tbody tr').count()

    const beforeCompare = await stats()
    m.compareLoadMs = await step('открытие Сравнения КП', async () => {
      await page.locator(TAB_KP).first().click()
      await page.locator('.proposals-table tbody tr').first().waitFor({ timeout: stepTimeout })
    })
    m.compareDomRows = await page.locator('.proposals-table tbody tr').count()
    const afterCompare = await stats()
    m.compareRequests = afterCompare.proposalSelects - beforeCompare.proposalSelects
      + afterCompare.proposalRpc - beforeCompare.proposalRpc

    // «учтено» у первой нерасценённой позиции.
    const checkbox = page.locator('.proposals-table .covered-check input').first()
    if (await checkbox.count()) {
      m.toggleMs = await step('отметка «учтено»', async () => {
        // Флажок управляемый: отмечается после ответа сервера, поэтому click, а не check.
        await checkbox.click({ timeout: stepTimeout })
        await page.locator('.proposals-table .covered-note-input').first().waitFor({ timeout: stepTimeout })
      })
      const afterToggle = await stats()
      m.toggleProposalSelects = afterToggle.proposalSelects - afterCompare.proposalSelects
        + afterToggle.proposalRpc - afterCompare.proposalRpc
    }

    // Уход на ВОР и возврат.
    await page.locator(TAB_VOR).first().click({ timeout: stepTimeout })
    await page.locator('.vor-table').waitFor({ timeout: stepTimeout })
    // Возврат показывает КП из памяти вкладки сразу, свежие — в фоне: «Загрузка…» не должна мелькнуть ни разу.
    await page.evaluate(() => {
      window.__compareLoadingSeen = false
      const seen = () => [...document.querySelectorAll('.proposals-empty')].some((e) => /Загрузка/.test(e.textContent))
      window.__compareLoadingObserver = new MutationObserver(() => { if (seen()) window.__compareLoadingSeen = true })
      window.__compareLoadingObserver.observe(document.body, { childList: true, subtree: true, characterData: true })
    })
    m.compareReturnMs = await step('возврат на Сравнение КП', async () => {
      await page.locator(TAB_KP).first().click({ timeout: stepTimeout })
      await page.locator('.proposals-table tbody tr').first().waitFor({ timeout: stepTimeout })
    })
    m.compareReturnShowedLoading = await page.evaluate(() => {
      window.__compareLoadingObserver.disconnect()
      return window.__compareLoadingSeen
    })

    m.materialsMs = await step('подвкладка «Материалы»', async () => {
      await page.locator('.proposals-subtab', { hasText: 'Материалы' }).click({ timeout: stepTimeout })
      await page.locator('.proposals-table-aggregate').waitFor({ timeout: stepTimeout })
    })

    m.maxParallelRequests = (await stats()).maxActive
    delete m.currentStep
    return m
  } finally {
    m.errors = errors
    await context.close().catch(() => {})
  }
}

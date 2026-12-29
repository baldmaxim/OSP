// Раздел «Договоры» кабинета подрядчика только читает (бета, §8 плана). Три проверки:
//   • в браузере: все экраны, заявка и акт до отправки и предъявления, выгрузки, файл и архив, «Повторить». После входа в раздел
//     каждый запрос к базе — select или функция чтения ПСДЦ, а по сети не уходит ничего, кроме GET;
//   • у функции файлов — только выдача ссылки на скачивание;
//   • по исходникам: что раздел импортирует (слова в тексте не в счёт) — в том числе через import() и re-export, и что
//     тянут за собой общие компоненты и утилиты.
// У каждой проверки есть заведомо плохой образец, на котором она обязана сработать.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import path from 'node:path'
import XLSX from 'xlsx'
import { chromium } from 'playwright'
import { parseAst, transformWithEsbuild } from 'vite'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { markTourSeen } from './lib/tour-seen.mjs'

const launch = browserLaunchOptions()
const WAIT = 120000
const RPC = ['psdc_get', 'psdc_get_rows', 'psdc_compare'].map((name) => `rpc:${name}`)

// ── Что считается записью ───────────────────────────────────────────────────

// log: requests — [{ table, op }] стенда, actions — действия s3-presign, network — [{ method, url }] страницы.
const breaches = ({ requests, actions, network }) => [
  ...requests.filter((r) => !(r.op === 'select' || (r.op === 'rpc' && RPC.includes(r.table)))).map((r) => `база: ${r.op} ${r.table}`),
  ...actions.filter((action) => action !== 'download').map((action) => `файлы: ${action}`),
  ...network.filter((r) => r.method !== 'GET').map((r) => `сеть: ${r.method} ${new URL(r.url).pathname}`),
]

// ── По исходникам ───────────────────────────────────────────────────────────

const SRC = path.join(REPO, 'src')
const SECTION = path.join(SRC, 'pages', 'contractor-contracts')
const SERVICE = path.join(SRC, 'services', 'contractorContracts.js')
const at = (file) => path.relative(SRC, file).split(path.sep).join('/')
// Всё, что разделу можно брать из src/services (кроме своего сервиса), поимённо; where — единственный файл, которому это можно.
// Остальные модули и имена — нарушение: в сервисах есть запись, и список запрещённых всегда отстаёт.
const ALLOWED = {
  'services/cabinetPreview.js': { names: ['cabinetSandbox'] },
  'services/psdc.js': { names: ['getPsdc', 'getPsdcRows', 'comparePsdc'], where: SERVICE },
  'services/counterpartyContracts.js': { names: ['counterpartyContractRoots'] },
  'services/s3.js': { names: ['fetchFileBytes'] },
}
const ours = (file) => file === SERVICE || file.startsWith(SECTION + path.sep)
// Общие модули вне src/services и src/api, которые раздел тянет за собой, проверяются так же; исключения — поимённо.
const OUTSIDE = {
  // Скачивание без новой вкладки (DocsTab берёт downloadS3File): у функции файлов — только подписанные ссылки на чтение.
  'components/FileDownload.jsx': { 'services/s3.js': ['requestContractTemplateUrl', 'requestDownloadUrl', 'requestVorFileUrl'] },
  // Постраничное чтение (сервис берёт fetchAllRows): свой запрос там один и только читает — это проверяется как в сервисе.
  'utils/fetchAllRows.js': { 'api/index.js': ['db'] },
}

// overrides — Map путь → текст: подмена файлов для заведомо плохих образцов.
const exists = (file, overrides) => overrides.has(file) || (fs.existsSync(file) && fs.statSync(file).isFile())
function resolve(from, source, overrides) {
  if (!source.startsWith('.') && !source.startsWith('/')) return null // пакет
  const base = source.startsWith('/') ? path.join(REPO, source) : path.resolve(path.dirname(from), source)
  return ['', '.js', '.jsx', '/index.js', '/index.jsx'].map((end) => path.normalize(base + end)).find((file) => exists(file, overrides)) || base
}

// Обход дерева разбора: visit(узел, цепочка родителей — ближний первым).
function walk(node, visit, parents = []) {
  if (!node || typeof node.type !== 'string') return
  visit(node, parents)
  const chain = [node, ...parents]
  for (const value of Object.values(node)) {
    for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child === 'object') walk(child, visit, chain)
  }
}

// Импорты файла: [{ source, names }]; '*' — весь модуль (import * as, export *, import()).
function importsOf(ast) {
  const found = []
  walk(ast, (node) => {
    if (node.type === 'ImportDeclaration') {
      found.push({
        source: node.source.value,
        names: node.specifiers.map((s) => (s.type === 'ImportSpecifier' ? s.imported.name : s.type === 'ImportDefaultSpecifier' ? 'default' : '*')),
        locals: node.specifiers.map((s) => s.local.name),
      })
    } else if (node.type === 'ExportNamedDeclaration' && node.source) {
      found.push({ source: node.source.value, names: node.specifiers.map((s) => s.local.name), locals: [] })
    } else if (node.type === 'ExportAllDeclaration') {
      found.push({ source: node.source.value, names: ['*'], locals: [] })
    } else if (node.type === 'ImportExpression') {
      found.push({ source: typeof node.source.value === 'string' ? node.source.value : null, names: ['*'], locals: [] })
    }
  })
  return found
}

// Каждое обращение к db в сервисе — только db.from(…).select(…).
function misusedDb(ast, local) {
  const bad = []
  walk(ast, (node, [member, call, next, outer]) => {
    if (node.type !== 'Identifier' || node.name !== local || member?.type === 'ImportSpecifier') return
    const reads = member?.type === 'MemberExpression' && member.object === node && !member.computed && member.property.name === 'from'
      && call?.type === 'CallExpression' && call.callee === member
      && next?.type === 'MemberExpression' && next.object === call && !next.computed && next.property.name === 'select'
      && outer?.type === 'CallExpression' && outer.callee === next
    if (!reads) bad.push(member?.type === 'MemberExpression' && member.object === node ? `db.${member.property.name}` : 'db')
  })
  return bad
}

// entries и всё, что из них импортируется, кроме самих src/services и src/api → { found: нарушения, seen: прочитанные файлы }.
async function inspect(entries, overrides = new Map()) {
  const found = []
  const seen = new Set()
  const queue = [...entries]
  while (queue.length) {
    const file = queue.shift()
    if (seen.has(file)) continue
    seen.add(file)
    const say = (message) => found.push(`${at(file)}: ${message}`)
    const text = overrides.get(file) ?? fs.readFileSync(file, 'utf8')
    const ast = parseAst((await transformWithEsbuild(text, file, { loader: 'jsx', jsx: 'automatic' })).code)
    for (const { source, names, locals } of importsOf(ast)) {
      if (source == null) { say('import() с вычисляемым путём'); continue }
      const target = resolve(file, source, overrides)
      if (!target) continue
      const module = at(target)
      if (ours(target) || !/^(api|services)\//.test(module)) { if (/\.jsx?$/.test(target)) queue.push(target); continue }
      if (module.startsWith('api/')) {
        if (file !== SERVICE && !OUTSIDE[at(file)]?.[module]) say('src/api — только в services/contractorContracts.js')
        else if (names.some((name) => name !== 'db')) say(`из src/api берётся не только db: ${names.join(', ')}`)
        else for (const bad of misusedDb(ast, locals[0])) say(`${bad}: разрешено только db.from(…).select(…)`)
      }
      if (!module.startsWith('services/')) continue
      const excepted = OUTSIDE[at(file)]?.[module]
      const limit = excepted ? { names: excepted } : ALLOWED[module]
      if (!limit) { say(`${module} разделу не нужен`); continue }
      const extra = names.filter((name) => !limit.names.includes(name))
      if (limit.where && file !== limit.where) say(`${module} — только в ${at(limit.where)}`)
      else if (extra.length) say(`из ${module} взято лишнее: ${extra.join(', ')}`)
    }
  }
  return { found, seen }
}

describe('Раздел «Договоры»: только чтение — по исходникам', () => {
  const sources = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? sources(path.join(dir, entry.name)) : /\.jsx?$/.test(entry.name) ? [path.join(dir, entry.name)] : []))

  it('раздел и его сервис не импортируют ничего, чем можно записать', async () => {
    const { found, seen } = await inspect([path.join(SECTION, 'index.js')])
    assert.deepEqual(found, [])
    // Всё, что лежит в разделе, достижимо от входа — значит, проверено.
    assert.deepEqual([...sources(SECTION), SERVICE].filter((file) => !seen.has(file)).map(at), [])
  })

  it('самопроверка: плохой импорт виден и за re-export с import(), и в сервисе', async () => {
    const bad = (name) => path.join(SECTION, '__bad__', name)
    const chain = (code) => new Map([
      [bad('entry.js'), "export { open } from './reexport.js'"],
      [bad('reexport.js'), "export const open = () => import('./deep.jsx')"],
      [bad('deep.jsx'), code],
    ])
    const samples = [
      ["import { db } from '../../../api'\nexport default () => <p>{String(db)}</p>", /src\/api — только/],
      ["export { supabase } from '../../../api/supabaseClient'", /src\/api — только/],
      ["import { getPsdc } from '../../../services/psdc'\nexport default getPsdc", /psdc\.js — только в/],
      ["import { attachContract } from '../../../services/counterpartyContracts'\nexport default attachContract", /лишнее: attachContract/],
      ["export * from '../../../services/s3'", /лишнее: \*/],
      ["import { uploadToS3 } from '../../../services/s3.js'\nexport default uploadToS3", /лишнее: uploadToS3/],
      ["export default () => import('../../../services/contractorBids')", /contractorBids\.js разделу не нужен/],
      ["import { deleteTenderDoc } from '../../../services/tenderDocs'\nexport default deleteTenderDoc", /tenderDocs\.js разделу не нужен/],
      ['export default (name) => import(`../../../services/${name}.js`)', /вычисляемым путём/],
    ]
    for (const [code, expected] of samples) {
      const { found } = await inspect([bad('entry.js')], chain(code))
      assert.equal(found.length, 1, `${code} → ${found.join('; ') || 'не замечено'}`)
      assert.match(found[0], expected)
    }

    // Общий компонент с загрузкой файлов — сам и через промежуточный модуль.
    const through = path.join(SRC, 'components', '__bad__', 'Upload.jsx')
    const outside = [
      [chain("import S3DocumentList from '../../../components/S3DocumentList'\nexport default S3DocumentList"),
        /^components\/S3DocumentList\.jsx: из services\/s3\.js взято лишнее: .*uploadFile/],
      [chain("import X from '../../../components/__bad__/Upload'\nexport default X")
        .set(through, "import { uploadToS3 } from '../../services/s3'\nexport default uploadToS3"),
      /^components\/__bad__\/Upload\.jsx: из services\/s3\.js взято лишнее: uploadToS3/],
    ]
    for (const [files, expected] of outside) {
      const { found } = await inspect([bad('entry.js')], files)
      assert.ok(found.some((message) => expected.test(message)), `${expected} → ${found.join('; ') || 'не замечено'}`)
    }

    const service = [
      ["import { db } from '../api'\nexport const x = () => db.rpc('psdc_log_export')", /db\.rpc: разрешено только/],
      ["import { db } from '../api'\nexport const x = () => db.from('contracts').update({ status: 'x' })", /db\.from: разрешено только/],
      ["import { db as base } from '../api'\nexport const x = base", /db: разрешено только/],
      ["import { db, functions } from '../api'\nexport const x = [db, functions]", /не только db/],
      ["import { exportPsdc } from './psdc'\nexport const x = exportPsdc", /лишнее: exportPsdc/],
    ]
    for (const [code, expected] of service) {
      const { found } = await inspect([SERVICE], new Map([[SERVICE, code]]))
      assert.equal(found.length, 1, `${code} → ${found.join('; ') || 'не замечено'}`)
      assert.match(found[0], expected)
    }
  })
})

// ── В браузере ──────────────────────────────────────────────────────────────

describe('Раздел «Договоры»: только чтение — в браузере', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 900000 }, () => {
  let stand
  let browser
  before(async () => {
    stand = await startStand(REPO)
    browser = await chromium.launch({ ...launch, headless: true })
  })
  after(async () => {
    await browser?.close()
    await stand?.server.close()
  })

  // Кабинет администратора в просмотре — сначала «Тендеры»: у них свои запросы, раздел считается с этого момента.
  async function open() {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1500, height: 950 }, acceptDownloads: true })
    await markTourSeen(context)
    const page = await context.newPage()
    const errors = []
    const network = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|Договоры:/.test(m.text())) errors.push(m.text()) })
    page.on('request', (r) => network.push({ method: r.method(), url: r.url() }))
    await page.goto(`${stand.url.replace('index.html', 'cabinet.html')}?latency=0&preview=1`)
    await page.locator('table.tenders-registry a.rg-open-btn').first().waitFor({ timeout: WAIT })
    await page.waitForLoadState('networkidle')
    await page.waitForFunction(() => window.__supabaseStats.active === 0)
    const mark = await page.evaluate(() => ({ requests: window.__supabaseStats.requests.length, actions: (window.__fakeS3Actions || []).length }))
    const sent = network.length
    // Что ушло с отметки.
    const log = async () => ({
      ...(await page.evaluate((from) => ({
        requests: window.__supabaseStats.requests.slice(from.requests).map((r) => ({ table: r.table, op: r.op })),
        actions: (window.__fakeS3Actions || []).slice(from.actions).map((a) => a.action),
      }), mark)),
      network: network.slice(sent),
    })
    return { page, errors, log, close: () => context.close() }
  }

  const button = (scope, name) => scope.getByRole('button', { name, exact: true })
  const field = (page, rowId) => page.locator(`.vor-grid tbody tr[data-vor-row="${rowId}"] input.ccn-qty`)
  const tab = (page, key) => page.locator(`#tsc-tab-${key}`)
  const table = (page) => page.locator('.vor-grid')
  const textbox = (page, name) => page.getByRole('textbox', { name, exact: true })
  const dialog = (page) => page.getByRole('dialog')
  const back = (page) => page.locator('.ccn-back').click()
  const pdf = (name) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF ${name}`) })

  async function download(page, locator) {
    const [file] = await Promise.all([page.waitForEvent('download', { timeout: WAIT }), locator.click()])
    assert.ok(fs.statSync(await file.path()).size > 0, `пустой файл ${file.suggestedFilename()}`)
    return file.suggestedFilename()
  }
  async function retry(page, text) {
    const alert = page.getByRole('alert').filter({ hasText: text })
    await alert.waitFor({ timeout: WAIT })
    await page.evaluate(() => { window.__fakeErrors = {} })
    await alert.getByRole('button', { name: 'Повторить' }).click()
    await alert.waitFor({ state: 'detached', timeout: WAIT })
  }

  it('все экраны, заявка и акт до конца, выгрузки и «Повторить»: только чтение базы и скачивание файлов', async () => {
    const { page, errors, log, close } = await open()
    const files = []
    const save = async (locator) => files.push(await download(page, locator))

    // Реестр: сбой чтения и «Повторить», вкладки и поиск.
    await page.evaluate(() => {
      window.__fakeErrors = { contracts: { message: 'сбой стенда' } }
      window.__psdcFails = true
      const real = window.__fakeRpc.psdc_get_rows
      window.__fakeRpc.psdc_get_rows = (args) => (window.__psdcFails ? { data: null, error: { message: 'сбой стенда' } } : real(args))
    })
    await page.locator('aside.sidebar nav.sidebar-nav').getByRole('link', { name: 'Договоры' }).click()
    await retry(page, 'сбой стенда')
    const row = (id) => page.locator(`.ccn-grid tr[data-contract="${id}"]`)
    await row('c-mono').waitFor({ timeout: WAIT })
    const search = page.getByRole('searchbox', { name: /Поиск по номеру договора/ })
    await search.fill('кровл')
    await search.fill('')
    await page.getByRole('tab', { name: /Завершённые/ }).click()
    await page.getByRole('tab', { name: /Действующие/ }).click()

    // Договор: ПДЦ и список файлов не читаются — у обоих «Повторить».
    await page.evaluate(() => { window.__fakeErrors = { s3_documents: { message: 'сбой стенда' } } })
    await row('c-mono').getByRole('link', { name: /Перейти к договору/ }).click()
    const pdcAlert = page.getByRole('alert').filter({ hasText: 'Не удалось загрузить ПДЦ' })
    await pdcAlert.waitFor({ timeout: WAIT })
    await page.evaluate(() => { window.__psdcFails = false })
    await pdcAlert.getByRole('button', { name: 'Повторить' }).click()
    await table(page).waitFor({ timeout: WAIT })
    await tab(page, 'docs').click()
    await retry(page, 'Не удалось загрузить список файлов')
    await tab(page, 'pdc').click()
    await save(button(page, 'Скачать ПДЦ'))

    await tab(page, 'materials').click()
    await table(page).waitFor({ timeout: WAIT })
    await save(button(page, 'Скачать'))
    await page.getByRole('tab', { name: 'Свод по материалам' }).click()
    await page.locator('label.bid-chip', { hasText: 'Все договоры объекта' }).click()
    await page.waitForFunction(() => [...document.querySelectorAll('.ccn-tool')].some((el) => el.textContent.includes('Скачать') && !el.disabled))
    await save(button(page, 'Скачать'))

    // Заявка по РП — с файлом счёта, до отправки.
    await tab(page, 'requests').click()
    await button(page, 'Новая заявка').click()
    await page.locator('.ccn-ways label', { hasText: 'Оплата по РП' }).click()
    await textbox(page, 'Поставщик').fill('ООО «Поставщик»')
    await textbox(page, '№ счёта').fill('1')
    await page.getByLabel(/^Дата счёта/).fill('2026-03-05')
    await textbox(page, 'Сумма счёта с НДС, ₽').fill('1000')
    await page.locator('input[type=file]').setInputFiles(pdf('Счёт.pdf'))
    await field(page, 'd1-m-1').fill('5')
    await button(page, 'Отправить заявку').click()
    await button(dialog(page), 'Отправить').click()
    await page.locator('.ccn-dochead .cab-chip', { hasText: 'Отправлена' }).waitFor()
    await save(button(page, 'Скачать «Счёт.pdf»'))
    await save(button(page, 'Скачать заявку'))
    // Заявка силами СУ-10.
    await back(page)
    await button(page, 'Новая заявка').click()
    await page.locator('.ccn-ways label', { hasText: 'Силами' }).click()
    await page.getByLabel(/^Поставка к/).fill('2026-04-01')
    await textbox(page, 'Место поставки').fill('Секция 1')
    await field(page, 'x-1').fill('1')
    await button(page, 'Отправить заявку').click()
    await button(dialog(page), 'Отправить').click()
    await page.locator('.ccn-dochead .cab-chip', { hasText: 'Отправлена' }).waitFor()

    // Акт: шаблон, загрузка КС-2, формы, скан, предъявление, выгрузки.
    await tab(page, 'acts').click()
    await button(page, 'Новый акт').click()
    await table(page).waitFor({ timeout: WAIT })
    await save(button(page, 'Шаблон КС-2'))
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Наименование', 'Ед. изм.', 'Количество'], ['Устройство приямка', 'м3', 2]]), 'КС-2')
    await button(page, 'Загрузить КС-2').click()
    await dialog(page).getByLabel('Файл КС-2').setInputFiles({ name: 'Объёмы.xlsx', mimeType: 'application/octet-stream', buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) })
    await button(dialog(page), 'Перенести в акт').click()
    await button(page, 'Сформировать КС-2 и КС-3').click()
    for (const form of ['КС-2 № 1.xlsx', 'КС-3 № 1.xlsx']) await save(button(page, `Скачать «${form}»`))
    await page.getByLabel('Подписанные сканы КС-2 и КС-3').first().setInputFiles(pdf('Скан.pdf'))
    await button(page, 'Предъявить').click()
    await button(dialog(page), 'Предъявить').click()
    await page.locator('.ccn-dochead .cab-chip', { hasText: 'Предъявлен' }).waitFor({ timeout: WAIT })
    for (const form of ['КС-2', 'КС-3']) await save(button(page.locator('.ccn-dochead'), form))
    await save(button(page, 'Скачать «Скан.pdf»'))
    await back(page)
    await save(button(page.locator('.ccn-list'), 'КС-2'))

    // «Документы»: файл портала и архив всех файлов.
    await tab(page, 'docs').click()
    await save(page.locator('[data-block="docs-contract"]').getByRole('button', { name: /Скачать/ }))
    await save(button(page, 'Скачать все документы'))

    // Смета по объекту: обе вкладки и выгрузка.
    await page.locator('.tsc-head').getByRole('link', { name: 'Договоры' }).click()
    await page.locator('.ccn-grid tr.ccn-object[data-object="co-1"]').getByRole('link', { name: /Смета по объекту/ }).click()
    await table(page).waitFor({ timeout: WAIT })
    await tab(page, 'sections').click()
    await page.locator('.vor-grid tbody tr.bid-kp-section').first().waitFor({ timeout: WAIT })
    await save(button(page, 'Скачать смету'))

    await page.waitForFunction(() => window.__supabaseStats.active === 0)
    const done = await log()
    assert.deepEqual(breaches(done), [])
    // Проверять было что: читались договоры, файлы и все три функции ПСДЦ, хранилище выдавало ссылки, файлы скачаны.
    const tables = new Set(done.requests.map((r) => r.table))
    for (const name of ['contracts', 's3_documents', ...RPC]) assert.ok(tables.has(name), `не читалось: ${name}`)
    assert.ok(done.actions.length >= 3, `ссылок на скачивание: ${done.actions.length}`)
    assert.equal(files.length, 15, files.join(', '))
    assert.deepEqual(errors, [])
    await close()
  })

  it('самопроверка: запись в базу, действие хранилища и отправка по сети замечаются', async () => {
    const { page, log, close } = await open()
    // Теми же адаптерами, что у приложения: запись, функция с записью в журнал, удаление файла и отправка мимо них.
    await page.evaluate(async (root) => {
      const { db, invokeFunction } = await import(`/@fs${root}/src/api/index.js`)
      await db.from('contracts').update({ status: 'x' }).eq('id', 'c-mono')
      await db.rpc('psdc_log_export', {})
      await invokeFunction('s3-presign', { body: { action: 'delete', s3_key: 'x' } })
      await fetch('/api/bid-file', { method: 'POST', body: '{}' })
    }, REPO.replace(/\\/g, '/').replace(/^(?!\/)/, '/'))
    assert.deepEqual(breaches(await log()), ['база: update contracts', 'база: rpc rpc:psdc_log_export', 'файлы: delete', 'сеть: POST /api/bid-file'])
    await close()
  })
})

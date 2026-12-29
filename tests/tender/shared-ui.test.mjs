// Слой общих UI-примитивов src/shared/ui: чип счётчика, баннер-ссылка, список ссылок, декор «калька».
// Первая часть — правила слоя без браузера (порядок импорта стилей, нет доменных слов, нет url(), data-URI и картинок; единственный рисунок — blueprint.svg).
// Вторая — Chromium и стенд tests/tender/ui, страница /__shared-ui (shared-ui-stand.jsx): компоненты в обёртках
// фиксированной ширины 20rem, 35.9rem, 36.1rem, 60rem, вне среза хаба и без CSS страницы. Тема — data-theme на <html>.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'

const LAYER = path.join(REPO, 'src', 'shared', 'ui')
const COMPONENTS = {
  'count-chip': 'CountChip',
  'link-banner': 'LinkBanner',
  'link-list': 'LinkList',
  'blueprint-decor': 'BlueprintDecor',
  'notice': 'Notice',
  'field-list': 'FieldList',
  'dialog': 'Dialog',
  'loading-state': 'LoadingState',
  'registry-table': 'RegistryTable',
  'virtual-table-body': 'VirtualTableBody',
  'icon-action': 'IconAction',
  'action-button': 'ActionButton',
  'guided-tour': 'GuidedTour',
  'action-menu': 'ActionMenu',
  'segmented': 'Segmented',
  'tabs': 'Tabs',
}
const readLayerFiles = (exts) => {
  const out = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (exts.includes(path.extname(entry.name))) out.push({ file: path.relative(REPO, file), text: fs.readFileSync(file, 'utf8') })
    }
  }
  walk(LAYER)
  return out
}
const noComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

describe('Слой src/shared/ui: правила без браузера', () => {
  it('каждый index.js импортирует из JS: базовый слой, затем токены слоя, затем свой CSS; экспортирует компонент', () => {
    for (const [dir, name] of Object.entries(COMPONENTS)) {
      const text = fs.readFileSync(path.join(LAYER, dir, 'index.js'), 'utf8')
      const imports = [...text.matchAll(/^import '([^']+)'/gm)].map((m) => m[1])
      // Окно строк без текста и цветов: базовый слой оно не подключает, чтобы не сдвигать порядок CSS у экранов (README слоя).
      const base = dir === 'virtual-table-body' ? [] : ['../../../styles/workUi.css', '../tokens.css']
      assert.deepEqual(imports, [...base, `./${name}.css`], dir)
      assert.match(text, new RegExp(`export \\{ default as ${name} \\} from '\\./${name}\\.jsx'`), dir)
    }
    const list = fs.readFileSync(path.join(LAYER, 'link-list', 'index.js'), 'utf8')
    assert.match(list, /export \{ default as LinkListItem \} from '\.\/LinkListItem\.jsx'/)
    for (const file of fs.readdirSync(path.join(LAYER, 'link-list'))) assert.ok(!/^index\.(jsx|ts)$/.test(file), file)
  })

  it('стили слоя: нет CSS-@import, нет prefers-color-scheme и light-dark(); токены — на :root и [data-theme=dark]', () => {
    for (const { file, text } of readLayerFiles(['.css'])) {
      const css = noComments(text)
      assert.ok(!/@import/.test(css), `${file}: @import`)
      assert.ok(!/prefers-color-scheme|light-dark\(/.test(css), `${file}: тема только через data-theme`)
    }
    const tokens = noComments(fs.readFileSync(path.join(LAYER, 'tokens.css'), 'utf8'))
    assert.match(tokens, /:root\s*\{[^}]*--sh-accent:\s*#245fe4/)
    assert.match(tokens, /\[data-theme='dark'\]\s*\{[^}]*--sh-line:\s*#8fbafb/)
    for (const name of ['--sh-accent', '--sh-accent-ink', '--sh-accent-soft', '--sh-line', '--sh-display', '--sh-display-lh', '--sh-display-lg', '--sh-display-lg-lh']) {
      assert.ok(tokens.includes(`${name}:`), name)
    }
  })

  it('в слое нет картинок, data-URI и url(); единственный рисунок — blueprint.svg (встроенный через ?raw); бюджет: CSS декора ≤ 150 строк, SVG ≤ 40 000 байт', () => {
    const DECOR = path.join('src', 'shared', 'ui', 'blueprint-decor')
    const drawing = path.join(DECOR, 'blueprint.svg')
    const drawingImport = "import siteDrawing from './blueprint.svg?raw'"
    // Все файлы слоя: кроме кода допустим ровно один неисполняемый файл — рисунок; растровых и прочих картинок нет.
    const files = []
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(file)
        else files.push(path.relative(REPO, file))
      }
    }
    walk(LAYER)
    const images = files.filter((file) => /\.(svg|png|jpe?g|gif|webp|avif|ico|bmp)$/i.test(file))
    assert.deepEqual(images, [drawing], 'в слое единственный рисунок — blueprint.svg')

    for (const { file, text } of readLayerFiles(['.css', '.jsx', '.js'])) {
      let code = noComments(text)
      if (file === path.join(DECOR, 'BlueprintDecor.jsx')) {
        assert.equal(code.split(drawingImport).length - 1, 1, 'BlueprintDecor.jsx импортирует blueprint.svg?raw ровно один раз')
        code = code.replace(drawingImport, '') // единственная допустимая ссылка на .svg
      }
      assert.ok(!/url\(|data:|<svg|<img|<image|\.svg|\.png/i.test(code), `${file}: url()/svg/img/data:`)
    }

    const svg = fs.readFileSync(path.join(REPO, drawing), 'utf8')
    assert.ok(Buffer.byteLength(svg) <= 40000, `blueprint.svg: ${Buffer.byteLength(svg)} байт`)
    assert.match(svg, /^<svg\b/, 'blueprint.svg начинается с корня <svg>')
    assert.equal((svg.match(/<svg\b/g) || []).length, 1, 'в blueprint.svg один корень <svg>')
    assert.ok(!/url\(|data:|<image|<script|<style|<foreignObject|href=|\son[a-z]+\s*=/i.test(svg), 'blueprint.svg: нет url(), data:, <image, <script, <style, <foreignObject, href=, обработчиков on*')

    const decorCss = fs.readFileSync(path.join(LAYER, 'blueprint-decor', 'BlueprintDecor.css'), 'utf8')
    assert.ok(decorCss.split('\n').length <= 150, `строк CSS декора: ${decorCss.split('\n').length}`)
  })

  it('в слое нет знаний о предметной области, а корням не ставится класс ui-work (иначе сменится шрифт)', () => {
    // Единственное исключение — путь иконок components/icons (файл называется TenderHubIcons): временно, до переноса иконок в слой.
    for (const { file, text } of readLayerFiles(['.css', '.jsx', '.js'])) {
      const own = text.replaceAll('components/icons/TenderHubIcons', 'components/icons/Icons')
      assert.ok(!/тендер|tender|\bvors?\b|kp-review|cost-plan|договор|контрагент|supabase/i.test(own), `${file}: доменные слова`)
      assert.ok(!/\bui-work\b/.test(own), `${file}: класс ui-work`)
    }
  })

  it('README слоя на месте и описывает правила', () => {
    const readme = fs.readFileSync(path.join(LAYER, 'README.md'), 'utf8')
    for (const part of ['index.js', '--sh-chip-h', '@container', 'no-restricted-imports', 'ui-sr-only']) assert.ok(readme.includes(part), part)
  })
})

const launch = browserLaunchOptions()
const REM = 16
const WIDTHS = ['20rem', '35.9rem', '36.1rem', '60rem']

describe('Общие UI-примитивы на стенде /__shared-ui', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  // Помощники страницы: разбор цвета (rgb(), rgba(), color(srgb …)), наложение прозрачного слоя, фон элемента с учётом
  // предков, контраст по WCAG.
  const helpers = () => {
    const parse = (css) => {
      let m = /^rgba?\(([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+%?))?\)$/.exec(css.trim())
      if (m) return [+m[1], +m[2], +m[3], m[4] == null ? 1 : (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4])]
      m = /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.e-]+%?))?\)$/.exec(css.trim())
      if (m) return [+m[1] * 255, +m[2] * 255, +m[3] * 255, m[4] == null ? 1 : (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4])]
      throw new Error(`цвет не разобран: ${css}`)
    }
    const over = (top, bottom) => {
      const a = top[3] + bottom[3] * (1 - top[3])
      return [0, 1, 2].map((i) => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / a).concat(a)
    }
    const lum = ([r, g, b]) => {
      const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    const ratio = (fg, bg) => {
      const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x)
      return (hi + 0.05) / (lo + 0.05)
    }
    // Фон элемента: его слой поверх слоёв предков до первого непрозрачного.
    const bgOf = (el) => {
      const layers = []
      for (let node = el; node; node = node.parentElement) {
        layers.push(parse(getComputedStyle(node).backgroundColor))
        if (layers[layers.length - 1][3] >= 1) break
      }
      return layers.reduceRight((acc, layer) => (acc ? over(layer, acc) : layer), null)
    }
    // Цвет текста поверх фона элемента: у прозрачного цвета — наложение.
    const fgOf = (el, bg) => over(parse(getComputedStyle(el).color), bg)
    const contrast = (el) => ratio(fgOf(el, bgOf(el)), bgOf(el))
    return { parse, over, ratio, bgOf, fgOf, contrast }
  }

  async function open({ theme = 'light', viewport = { width: 1100, height: 900 }, reducedMotion, forcedColors, mobile } = {}) {
    const context = await browser.newContext({
      locale: 'ru-RU',
      viewport,
      reducedMotion,
      forcedColors,
      ...(mobile ? { hasTouch: true, isMobile: true } : {}),
    })
    await context.addInitScript(`window.__h = (${helpers.toString()})()`)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(`${stand.url}?route=/__shared-ui`)
    await page.locator('[data-stand="shared-ui"]').waitFor({ timeout: 120000 })
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    return { page, context, errors, close: () => context.close().catch(() => {}) }
  }
  const section = (page, width) => page.locator(`[data-width="${width}"]`)

  it('индикатор загрузки над подписью виден в обеих темах и учитывает настройку движения', async () => {
    const { page, errors, close } = await open({ viewport: { width: 390, height: 844 } })
    try {
      const state = page.locator('[data-stand-block="loading-state"]').getByRole('status')
      const spinner = state.locator('.sh-loading-state__spinner')
      const label = state.getByText('Загружаем записи…', { exact: true })
      assert.ok(await label.isVisible())
      assert.equal(await spinner.getAttribute('aria-hidden'), 'true')

      const style = () => spinner.evaluate((element) => {
        const css = getComputedStyle(element)
        return { accent: css.borderTopColor, track: css.borderRightColor, animation: css.animationName }
      })
      const ringBox = await spinner.boundingBox()
      const labelBox = await label.boundingBox()
      assert.ok(ringBox.y + ringBox.height < labelBox.y)
      assert.ok(Math.abs(ringBox.x + ringBox.width / 2 - labelBox.x - labelBox.width / 2) < 1)
      const light = await style()
      assert.notEqual(light.accent, light.track)
      assert.equal(light.animation, 'sh-loading-state-spin')

      await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
      const dark = await style()
      assert.notEqual(dark.accent, light.accent)
      assert.notEqual(dark.accent, dark.track)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      assert.equal((await style()).animation, 'none')
      assert.ok(await spinner.isVisible())
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('список: в обёртке 35.9rem чипы под названием, стрелка в первой строке; в 36.1rem — в строке; с 1234 нет обрезки и выхода за край', async () => {
    const { page, errors, close } = await open()
    try {
      const measure = (width) => section(page, width).locator('[data-case="list-ready"]').evaluate((nav) => {
        const r = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom } }
        const card = r(nav.querySelector('ul'))
        return [...nav.querySelectorAll('li')].map((li) => {
          const chips = [...li.querySelectorAll('.sh-count-chip')]
          return {
            title: li.querySelector('.sh-link-list__title').textContent,
            row: r(li.querySelector('a')),
            main: r(li.querySelector('.sh-link-list__main')),
            titleBox: r(li.querySelector('.sh-link-list__title')),
            go: r(li.querySelector('.sh-link-list__go')),
            chips: chips.map(r),
            card,
            // Обрезка текста: у названия и у каждого чипа содержимое не шире самого элемента.
            clipped: [li.querySelector('.sh-link-list__title'), ...chips].filter((el) => el.scrollWidth > el.clientWidth + 1).length,
            listOverflow: nav.querySelector('ul').scrollWidth - nav.querySelector('ul').clientWidth,
          }
        })
      })
      for (const width of ['35.9rem', '36.1rem']) {
        const wrapperRight = (await section(page, width).evaluate((el) => el.getBoundingClientRect().right))
        const rows = await measure(width)
        const withChips = rows.filter((row) => row.chips.length)
        assert.equal(withChips.length, 5, width)
        for (const row of withChips) {
          const at = `${width}: ${row.title}`
          if (width === '35.9rem') {
            for (const chip of row.chips) assert.ok(chip.top >= row.titleBox.bottom - 1, `${at}: чипы под названием ${JSON.stringify({ chip, title: row.titleBox })}`)
            assert.ok(row.go.top < row.chips[0].top, `${at}: стрелка в первой строке`)
            assert.ok(Math.abs(row.go.right - (row.row.right - 16)) <= 1.5, `${at}: стрелка справа`)
            assert.ok(Math.abs(row.chips[0].left - row.main.left) <= 1.5, `${at}: чипы с левого края строки`)
          } else {
            for (const chip of row.chips) assert.ok(chip.left >= row.titleBox.right - 1, `${at}: чипы справа от названия ${JSON.stringify({ chip, title: row.titleBox })}`)
            assert.ok(row.chips[0].top < row.titleBox.bottom && row.chips[0].bottom > row.titleBox.top, `${at}: первый чип в строке с названием`)
            assert.ok(row.go.left >= row.chips[row.chips.length - 1].right - 1, `${at}: стрелка правее чипов`)
          }
          for (const chip of row.chips) {
            assert.ok(chip.left >= row.card.left && chip.right <= row.card.right + 0.5, `${at}: чип внутри карточки`)
            assert.ok(chip.right <= wrapperRight + 0.5, `${at}: чип внутри обёртки`)
          }
          assert.equal(row.clipped, 0, `${at}: обрезка текста`)
          assert.ok(row.listOverflow <= 0, `${at}: горизонтальный выход списка`)
        }
      }
      // 20rem: список тоже без выхода за край.
      for (const row of await measure('20rem')) {
        assert.equal(row.clipped, 0, `20rem: ${row.title}`)
        assert.ok(row.listOverflow <= 0, `20rem: ${row.title}`)
        for (const chip of row.chips) assert.ok(chip.right <= row.card.right + 0.5, `20rem: чип внутри карточки: ${row.title}`)
      }
      // Страница в целом без горизонтальной прокрутки.
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'прокрутка по горизонтали')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('баннер: grid в 20rem перестраивается (отступы __body меньше, чем в 60rem), без крана и зданий; site — с краном и четырьмя зданиями', async () => {
    const { page, errors, close } = await open()
    try {
      const geometry = (width, kind) => section(page, width).locator(`[data-case="banner-${kind}"]`).evaluate((wrap) => {
        const banner = wrap.querySelector('.sh-link-banner')
        const body = banner.querySelector('.sh-link-banner__body')
        const cs = getComputedStyle(body)
        const title = getComputedStyle(banner.querySelector('.sh-link-banner__title'))
        const cta = banner.querySelector('.sh-link-banner__cta').getBoundingClientRect()
        const box = banner.getBoundingClientRect()
        return {
          bannerWidth: box.width,
          paddingLeft: parseFloat(cs.paddingLeft),
          paddingTop: parseFloat(cs.paddingTop),
          minHeight: parseFloat(cs.minHeight),
          height: box.height,
          titleSize: parseFloat(title.fontSize),
          ctaHeight: cta.height,
          scrollOverflow: banner.scrollWidth - banner.clientWidth,
        }
      })
      const narrow = await geometry('20rem', 'grid')
      const wide = await geometry('60rem', 'grid')
      assert.ok(narrow.paddingLeft < wide.paddingLeft && narrow.paddingTop < wide.paddingTop, JSON.stringify({ narrow, wide }))
      assert.equal(wide.paddingLeft, 2.25 * REM, 'в 60rem — крупные отступы')
      assert.equal(narrow.paddingLeft, 1.125 * REM, 'в 20rem — малые отступы')
      assert.ok(narrow.titleSize < wide.titleSize, 'заголовок меньше')
      assert.equal(narrow.minHeight, 9.5 * REM)
      assert.equal(wide.minHeight, 12 * REM)
      assert.equal(narrow.ctaHeight, 2.25 * REM)
      assert.equal(wide.ctaHeight, 2.5 * REM)
      // Базовая ступень между порогами: обе обёртки у порога 36rem дают разные ступени.
      const below = await geometry('35.9rem', 'grid')
      const above = await geometry('36.1rem', 'grid')
      assert.ok(below.paddingLeft < above.paddingLeft, `порог 36rem: ${below.paddingLeft} / ${above.paddingLeft}`)
      for (const g of [narrow, below, above, wide]) assert.ok(g.scrollOverflow <= 0, 'баннер без горизонтального выхода')

      // Разметка декора: у grid — только корень (сетка в ::before); у site — корень, сцена и ровно один встроенный svg
      // (рисунок заказчика), в нём нет вложенных svg; никаких img и прочих картинок.
      const parts = (width, kind) => section(page, width).locator(`[data-case="banner-${kind}"] .sh-blueprint`).evaluate((root) => ({
        rootChildren: root.children.length,
        scene: root.querySelectorAll('.sh-blueprint__scene').length,
        sceneChildren: [...root.querySelectorAll('.sh-blueprint__scene')].map((el) => el.children.length),
        svg: root.querySelectorAll('svg').length,
        svgDirect: root.querySelectorAll('.sh-blueprint__scene > svg').length,
        svgAriaHidden: root.querySelector('svg')?.getAttribute('aria-hidden') ?? null,
        viewBox: root.querySelector('svg')?.getAttribute('viewBox') ?? null,
        otherMedia: root.querySelectorAll('img, image, picture, canvas, object, embed, video').length,
      }))
      for (const width of WIDTHS) {
        assert.deepEqual(await parts(width, 'grid'), { rootChildren: 0, scene: 0, sceneChildren: [], svg: 0, svgDirect: 0, svgAriaHidden: null, viewBox: null, otherMedia: 0 }, `grid ${width}: только сетка`)
        assert.deepEqual(await parts(width, 'site'), { rootChildren: 1, scene: 1, sceneChildren: [1], svg: 1, svgDirect: 1, svgAriaHidden: 'true', viewBox: '0 0 560 220', otherMedia: 0 }, `site ${width}: сцена с одним встроенным svg`)
      }
      // site: сцена видна и привязана к правому нижнему углу баннера, на узком — меньше.
      const scene = (width) => section(page, width).locator('[data-case="banner-site"]').evaluate((wrap) => {
        const b = wrap.querySelector('.sh-link-banner').getBoundingClientRect()
        const s = wrap.querySelector('.sh-blueprint__scene').getBoundingClientRect()
        return { height: s.height, bannerHeight: b.height, bottomGap: b.bottom - s.bottom, rightGap: b.right - s.right }
      })
      const wideScene = await scene('60rem')
      const narrowScene = await scene('20rem')
      assert.ok(Math.abs(wideScene.height - wideScene.bannerHeight) <= 2 && Math.abs(wideScene.bottomGap) <= 2 && Math.abs(wideScene.rightGap) <= 2, JSON.stringify(wideScene))
      assert.ok(narrowScene.height / narrowScene.bannerHeight < 0.9, `на ≤24rem сцена меньше: ${JSON.stringify(narrowScene)}`)
      assert.ok(narrowScene.rightGap < -20, 'на узком баннере сцена сдвинута вправо за край')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('декор: встроенный рисунок (у site один svg, у grid ни одного), без картинок, url() и data-URI; aria-hidden, pointer-events: none; не перекрывает текст баннера', async () => {
    const { page, errors, close } = await open()
    try {
      for (const width of WIDTHS) {
        for (const kind of ['grid', 'site']) {
          const wrapper = section(page, width).locator(`[data-case="banner-${kind}"]`)
          await wrapper.scrollIntoViewIfNeeded() // elementFromPoint работает только в видимой области окна
          const result = await wrapper.evaluate((wrap) => {
            const root = wrap.querySelector('.sh-blueprint')
            const all = [root, ...root.querySelectorAll('*')]
            const urls = []
            for (const el of all) {
              for (const pseudo of [null, '::before', '::after']) {
                const cs = getComputedStyle(el, pseudo)
                for (const prop of ['backgroundImage', 'maskImage', 'webkitMaskImage', 'borderImageSource', 'listStyleImage', 'content']) {
                  if (/url\(/i.test(cs[prop] || '')) urls.push(`${el.className} ${pseudo} ${prop}`)
                }
              }
            }
            const title = wrap.querySelector('.sh-link-banner__title').getBoundingClientRect()
            const hit = document.elementFromPoint(title.left + title.width / 2, title.top + title.height / 2)
            const rs = getComputedStyle(root)
            return {
              svg: root.querySelectorAll('svg').length,
              media: root.querySelectorAll('img, image, picture, canvas, object, embed, video').length,
              html: /<img|<image|url\(|data:/i.test(root.outerHTML),
              urls,
              ariaHidden: root.getAttribute('aria-hidden'),
              pointerEvents: rs.pointerEvents,
              position: rs.position,
              textOnTop: !!hit && !!hit.closest('.sh-link-banner__text'),
              decorBehindText: all.every((el) => !el.contains(hit)),
              inBanner: root.parentElement === wrap.querySelector('.sh-link-banner'),
              sibling: root.nextElementSibling === wrap.querySelector('.sh-link-banner__body'),
            }
          })
          const at = `${kind} ${width}`
          assert.equal(result.svg, kind === 'site' ? 1 : 0, `${at}: число встроенных svg`)
          assert.equal(result.media, 0, `${at}: img, image, picture, canvas, object, embed, video`)
          assert.equal(result.html, false, `${at}: разметка декора без img, url(, data:`)
          assert.deepEqual(result.urls, [], `${at}: url() в стилях`)
          assert.equal(result.ariaHidden, 'true', at)
          assert.equal(result.pointerEvents, 'none', at)
          assert.equal(result.position, 'absolute', at)
          assert.ok(result.textOnTop && result.decorBehindText, `${at}: текст над декором`)
          assert.ok(result.inBanner && result.sibling, `${at}: декор — соседний с __body слой баннера`)
        }
      }
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('баннер и строки — обычные ссылки: нет button и вложенных ссылок, «кнопка» — span; подсказка и доступные имена читаются раздельно', async () => {
    const { page, errors, close } = await open()
    try {
      const banner = section(page, '60rem').locator('[data-case="banner-site"] .sh-link-banner')
      assert.equal(await banner.evaluate((el) => el.tagName), 'A')
      assert.equal(await banner.getAttribute('href'), '/stand/target')
      assert.equal(await banner.getAttribute('title'), 'Баннер, декор site')
      assert.equal(await banner.locator('button, a, [role="button"]').count(), 0)
      assert.equal(await banner.locator('.sh-link-banner__cta').evaluate((el) => el.tagName), 'SPAN')
      assert.equal((await banner.locator('.sh-link-banner__cta').textContent()).trim(), 'Открыть реестр')
      assert.match(await banner.locator('.sh-link-banner__meta').textContent(), /1\s234\s*в работе/)

      const list = section(page, '60rem').locator('[data-case="list-ready"] nav')
      assert.equal(await list.getAttribute('aria-label'), 'Готовые значения')
      assert.equal(await list.evaluate((el) => el.tagName), 'NAV')
      assert.equal(await list.locator('ul > li').count(), 6)
      assert.equal(await list.locator('li > a').count(), 6)
      assert.equal(await list.locator('button, a a').count(), 0)
      // Имена строк: Chromium ставит пробел перед скрытой запятой — сводим к «Название, 5 в работе, 4 не начаты».
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Accessibility.enable')
      const { nodes } = await cdp.send('Accessibility.getFullAXTree')
      const linkNames = nodes.filter((n) => n.role?.value === 'link' && n.name?.value).map((n) => n.name.value.replace(/\s+,/g, ',').replace(/\s+:/g, ':').replace(/\u00a0/g, ' '))
      for (const expected of [
        'Две пары, 1 234 в работе, 1 234 не начаты',
        'Три чипа, 8 в работе, 9 не начаты, 1 234 ожидают КП',
        'Предупреждение, 162 на проверке',
        'Нули, 0 в работе, 0 ожидают КП',
        'Без чипов',
        'Загрузка',
        'Ошибка счётчика, на проверке: не удалось загрузить',
        'Смешанное, 7 в работе, не начаты: не удалось загрузить',
        'Реестр, 1 234 в работе Открыть реестр',
      ]) assert.ok(linkNames.includes(expected), `нет имени «${expected}» среди ${JSON.stringify([...new Set(linkNames)])}`)
      // Значки и стрелки скрыты от диктора.
      assert.equal(await list.locator('.sh-link-list__icon[aria-hidden="true"], .sh-link-list__go[aria-hidden="true"]').count(), 12)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('чипы: число по-русски с неразрывным пробелом, tabular-nums, data-* на корне; loading — заглушка той же высоты, aria-hidden; failed — «— подпись» с подсказкой', async () => {
    const { page, errors, close } = await open()
    try {
      for (const width of WIDTHS) {
        const info = await section(page, width).evaluate((sec) => {
          const h = (el) => el.getBoundingClientRect().height
          const ready = [...sec.querySelectorAll('[data-case="list-ready"] .sh-count-chip')]
          const loading = [...sec.querySelectorAll('[data-case="list-states"] .sh-count-chip--loading')]
          const failed = [...sec.querySelectorAll('[data-case="list-states"] .sh-count-chip--failed')]
          const value = sec.querySelector('[data-counter="a-accent"] .sh-count-chip__value')
          return {
            readyHeights: [...new Set(ready.map(h))],
            loadingHeights: [...new Set(loading.map(h))],
            failedHeights: [...new Set(failed.map(h))],
            loadingHidden: loading.every((el) => el.getAttribute('aria-hidden') === 'true' && el.textContent === ''),
            failedTitles: failed.map((el) => el.getAttribute('title')),
            failedText: failed.map((el) => el.textContent.replace(/\s+/g, ' ').trim()),
            valueText: value.textContent,
            numeric: getComputedStyle(value).fontVariantNumeric,
            dataCounter: sec.querySelector('.sh-count-chip[data-counter="b-warn"]') !== null,
            busy: sec.querySelector('[data-case="list-states"] nav').getAttribute('aria-busy'),
            readyBusy: sec.querySelector('[data-case="list-ready"] nav').getAttribute('aria-busy'),
          }
        })
        assert.equal(info.readyHeights.length, 1, `${width}: все готовые чипы одной высоты ${info.readyHeights}`)
        assert.deepEqual(info.loadingHeights, info.readyHeights, `${width}: заглушка той же высоты, что чип`)
        assert.deepEqual(info.failedHeights, info.readyHeights, `${width}: failed той же высоты`)
        assert.equal(info.readyHeights[0], width === '20rem' || width === '35.9rem' ? 1.625 * REM : 1.75 * REM, width)
        assert.equal(info.loadingHidden, true, width)
        assert.deepEqual(info.failedTitles, ['Не удалось загрузить', 'Не удалось загрузить'])
        assert.ok(info.failedText.every((t) => /—/.test(t)), JSON.stringify(info.failedText))
        assert.equal(info.valueText, (1234).toLocaleString('ru-RU'))
        assert.match(info.valueText, /^1\u00a0234$/)
        assert.match(info.numeric, /tabular-nums/)
        assert.equal(info.dataCounter, true)
        assert.equal(info.busy, 'true')
        assert.equal(info.readyBusy, null)
      }
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('ноль: нейтральный тон при любом tone, приглушённо без opacity, контраст ≥ 4,5:1 — в обеих темах', async () => {
    for (const theme of ['light', 'dark']) {
      const { page, errors, close } = await open({ theme })
      try {
        const info = await section(page, '60rem').evaluate((sec) => {
          const { bgOf, contrast } = window.__h
          const chip = (key) => sec.querySelector(`[data-counter="${key}"]`)
          const read = (el) => {
            const cs = getComputedStyle(el)
            const opacities = []
            for (let node = el; node && node !== sec; node = node.parentElement) opacities.push(getComputedStyle(node).opacity)
            return { bg: cs.backgroundColor, color: cs.color, valueColor: getComputedStyle(el.querySelector('.sh-count-chip__value')).color, opacities, contrast: contrast(el.querySelector('.sh-count-chip__label')), valueContrast: contrast(el.querySelector('.sh-count-chip__value')), bgRgba: bgOf(el) }
          }
          return {
            zeroAccent: read(chip('d-zero-accent')),
            zeroWarn: read(chip('d-zero-warn')),
            accent: read(chip('a-accent')),
            neutral: read(chip('a-neutral')),
            warn: read(chip('b-warn')),
          }
        })
        const at = theme
        assert.equal(info.zeroAccent.bg, info.zeroWarn.bg, `${at}: ноль не зависит от тона (фон)`)
        assert.equal(info.zeroAccent.color, info.zeroWarn.color, `${at}: ноль не зависит от тона (текст)`)
        for (const other of [info.accent, info.warn]) {
          assert.notEqual(info.zeroAccent.bg, other.bg, `${at}: ноль отличается от цветного тона`)
        }
        assert.notEqual(info.zeroAccent.color, info.neutral.color, `${at}: ноль приглушён сильнее обычного нейтрального`)
        for (const zero of [info.zeroAccent, info.zeroWarn]) {
          assert.ok(zero.opacities.every((o) => o === '1'), `${at}: opacity ${zero.opacities}`)
          assert.ok(zero.contrast >= 4.5 && zero.valueContrast >= 4.5, `${at}: контраст нуля ${zero.contrast.toFixed(2)} / ${zero.valueContrast.toFixed(2)}`)
          assert.equal(zero.bgRgba[3], 1, `${at}: фон нуля непрозрачный`)
        }
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
  })

  it('контраст текста чипов всех тонов (число и подпись) ≥ 4,5:1 в обеих темах, в покое и при наведении строки; кнопка баннера — тоже', async () => {
    for (const theme of ['light', 'dark']) {
      const { page, errors, close } = await open({ theme })
      try {
        const sec = section(page, '60rem')
        const measure = () => sec.evaluate((el) => {
          const { contrast } = window.__h
          const out = []
          for (const chip of el.querySelectorAll('.sh-link-list .sh-count-chip:not(.sh-count-chip--loading)')) {
            const tone = chip.className.replace('sh-count-chip ', '')
            out.push({ tone, text: chip.textContent.trim(), label: contrast(chip.querySelector('.sh-count-chip__label')), value: chip.querySelector('.sh-count-chip__value') ? contrast(chip.querySelector('.sh-count-chip__value')) : null })
          }
          const banner = el.querySelector('[data-case="banner-site"]')
          out.push({ tone: 'cta', text: 'Открыть реестр', label: contrast(banner.querySelector('.sh-link-banner__cta')), value: null })
          const tile = banner.querySelector('.sh-count-chip')
          out.push({ tone: 'banner-chip', text: tile.textContent.trim(), label: contrast(tile.querySelector('.sh-count-chip__label')), value: contrast(tile.querySelector('.sh-count-chip__value')) })
          return out
        })
        const rest = await measure()
        const tones = new Set(rest.map((r) => r.tone))
        for (const tone of ['sh-count-chip--accent', 'sh-count-chip--neutral', 'sh-count-chip--warn', 'sh-count-chip--zero', 'sh-count-chip--failed', 'cta']) assert.ok(tones.has(tone), `${theme}: нет тона ${tone} в ${[...tones]}`)
        // Наведение на строку с тремя чипами («Три чипа») и на строку предупреждения.
        const hoverRows = []
        for (const title of ['Три чипа', 'Предупреждение']) {
          await sec.locator('[data-case="list-ready"] li', { hasText: title }).locator('a').hover()
          await page.waitForTimeout(400)
          hoverRows.push(...await measure())
        }
        for (const r of [...rest, ...hoverRows]) {
          assert.ok(r.label >= 4.5, `${theme}: ${r.tone} «${r.text}» подпись ${r.label.toFixed(2)}`)
          if (r.value != null) assert.ok(r.value >= 4.5, `${theme}: ${r.tone} «${r.text}» число ${r.value.toFixed(2)}`)
        }
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
  })

  it('янтарный тон — прежние значения: светлая — фон rgba(217, 119, 6, 0.12) и весь текст #92400e; тёмная — фон rgba(245, 158, 11, 0.16), подпись #fbbf24, число #fcd34d', async () => {
    const read = (page) => section(page, '60rem').locator('[data-counter="b-warn"]').evaluate((chip) => ({
      bg: getComputedStyle(chip).backgroundColor,
      label: getComputedStyle(chip.querySelector('.sh-count-chip__label')).color,
      value: getComputedStyle(chip.querySelector('.sh-count-chip__value')).color,
    }))
    const light = await open({ theme: 'light' })
    try {
      assert.deepEqual(await read(light.page), { bg: 'rgba(217, 119, 6, 0.12)', label: 'rgb(146, 64, 14)', value: 'rgb(146, 64, 14)' })
    } finally { await light.close() }
    const dark = await open({ theme: 'dark' })
    try {
      assert.deepEqual(await read(dark.page), { bg: 'rgba(245, 158, 11, 0.16)', label: 'rgb(251, 191, 36)', value: 'rgb(252, 211, 77)' })
    } finally { await dark.close() }
  })

  it('темы: фон баннера, линии декора и цвета чипов в тёмной теме отличаются от светлой; токены слоя заданы в обеих', async () => {
    const read = async (theme) => {
      const { page, close } = await open({ theme })
      try {
        return await section(page, '60rem').evaluate((sec) => {
          const banner = sec.querySelector('[data-case="banner-site"] .sh-link-banner')
          const decor = banner.querySelector('.sh-blueprint')
          const root = getComputedStyle(document.documentElement)
          const drawing = decor.querySelector('svg')
          const face = drawing.querySelector('[fill^="var(--elevation"]')
          return {
            bannerBg: getComputedStyle(banner).backgroundImage,
            lineColor: getComputedStyle(decor).color,
            drawingStroke: getComputedStyle(drawing).stroke,
            faceFill: getComputedStyle(face).fill,
            accentChip: getComputedStyle(sec.querySelector('[data-counter="a-accent"]')).backgroundColor,
            listBg: getComputedStyle(sec.querySelector('[data-case="list-ready"] ul')).backgroundColor,
            tokens: ['--sh-accent', '--sh-accent-ink', '--sh-accent-soft', '--sh-line', '--sh-display', '--sh-display-lh', '--sh-display-lg', '--sh-display-lg-lh']
              .map((name) => [name, root.getPropertyValue(name).trim()]),
          }
        })
      } finally { await close() }
    }
    const light = await read('light')
    const dark = await read('dark')
    for (const key of ['bannerBg', 'lineColor', 'drawingStroke', 'faceFill', 'accentChip', 'listBg']) assert.notEqual(light[key], dark[key], key)
    for (const [name, value] of [...light.tokens, ...dark.tokens]) assert.ok(value, name)
    const byName = (tokens) => Object.fromEntries(tokens)
    assert.equal(byName(light.tokens)['--sh-accent'], '#245fe4')
    assert.equal(byName(dark.tokens)['--sh-accent'], '#245fe4')
    assert.equal(byName(light.tokens)['--sh-line'], '#3371dd')
    assert.equal(byName(dark.tokens)['--sh-line'], '#8fbafb')
    assert.notEqual(byName(light.tokens)['--sh-accent-ink'], byName(dark.tokens)['--sh-accent-ink'])
    assert.deepEqual(byName(light.tokens), { ...byName(light.tokens), '--sh-display': '1.5rem', '--sh-display-lh': '2rem', '--sh-display-lg': '1.75rem', '--sh-display-lg-lh': '2.25rem' })
  })

  it('типографика и шрифт: Golos Text портала наследуется (класс ui-work не ставится), размеры — ступени --ui-* и --sh-display*', async () => {
    const { page, errors, close } = await open()
    try {
      const info = await section(page, '60rem').evaluate((sec) => {
        const fs = (el) => { const cs = getComputedStyle(el); return `${cs.fontSize}/${cs.lineHeight}/${cs.fontWeight}` }
        return {
          rootFont: getComputedStyle(document.documentElement).fontFamily,
          titleFont: getComputedStyle(sec.querySelector('.sh-link-list__title')).fontFamily,
          chipFont: getComputedStyle(sec.querySelector('.sh-count-chip')).fontFamily,
          bannerFont: getComputedStyle(sec.querySelector('.sh-link-banner__title')).fontFamily,
          bannerTitle: fs(sec.querySelector('.sh-link-banner__title')),
          rowTitle: fs(sec.querySelector('.sh-link-list__title')),
          chipValue: fs(sec.querySelector('.sh-count-chip__value')),
          chipLabel: fs(sec.querySelector('.sh-count-chip__label')),
          meta: fs(sec.querySelector('.sh-link-banner__meta')),
          cta: fs(sec.querySelector('.sh-link-banner__cta')),
          uiWork: document.querySelectorAll('.ui-work').length,
          thp: document.querySelectorAll('.thp, [class^="thp-"], [class*=" thp-"]').length,
        }
      })
      assert.equal(info.titleFont, info.rootFont)
      assert.equal(info.chipFont, info.rootFont)
      assert.equal(info.bannerFont, info.rootFont)
      assert.match(info.rootFont, /Golos Text/)
      assert.equal(info.bannerTitle, '28px/36px/600', 'в 60rem — --sh-display-lg')
      assert.equal(info.rowTitle, '16px/24px/600')
      assert.equal(info.chipValue, '14px/20px/600')
      assert.equal(info.chipLabel, '12px/16px/400')
      assert.equal(info.meta, '14px/20px/500')
      assert.equal(info.cta, '14px/20px/600')
      assert.equal(info.uiWork, 0)
      assert.equal(info.thp, 0, 'на странице нет элементов среза хаба (.thp)')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('фокус с клавиатуры: у баннера outline 2px и offset 2px, у строк — 2px и отрицательный offset', async () => {
    const { page, errors, close } = await open()
    try {
      const outline = () => page.evaluate(() => {
        const el = document.activeElement
        const cs = getComputedStyle(el)
        return { cls: el.className, width: cs.outlineWidth, style: cs.outlineStyle, offset: cs.outlineOffset, color: cs.outlineColor, primary: getComputedStyle(document.documentElement).getPropertyValue('--primary-color').trim() }
      })
      await page.keyboard.press('Tab')
      const banner = await outline()
      assert.match(banner.cls, /sh-link-banner/)
      assert.deepEqual([banner.width, banner.style, banner.offset], ['2px', 'solid', '2px'])
      assert.equal(banner.color, 'rgb(8, 145, 178)', 'цвет — --primary-color портала')
      // Перебор по Tab до первой строки списка.
      let row
      for (let i = 0; i < 6; i += 1) {
        await page.keyboard.press('Tab')
        const now = await outline()
        if (/sh-link-list__link/.test(now.cls)) { row = now; break }
      }
      assert.ok(row, 'Tab дошёл до строки списка')
      assert.deepEqual([row.width, row.style, row.offset], ['2px', 'solid', '-2px'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('наведение — сдвиг стрелки; при prefers-reduced-motion — без сдвига и переходов', async () => {
    const check = async (reducedMotion) => {
      const { page, close } = await open({ reducedMotion })
      try {
        const row = section(page, '60rem').locator('[data-case="list-ready"] li').first().locator('a')
        const arrow = row.locator('.sh-link-list__go svg')
        const cta = section(page, '60rem').locator('[data-case="banner-site"] .sh-link-banner__cta svg')
        const before = await arrow.evaluate((el) => getComputedStyle(el).transform)
        await row.hover()
        await page.waitForTimeout(450)
        const rowHover = await arrow.evaluate((el) => ({ transform: getComputedStyle(el).transform, transition: getComputedStyle(el).transitionDuration }))
        await section(page, '60rem').locator('[data-case="banner-site"] .sh-link-banner').hover()
        await page.waitForTimeout(450)
        const bannerHover = await cta.evaluate((el) => ({ transform: getComputedStyle(el).transform, transition: getComputedStyle(el).transitionDuration }))
        return { before, rowHover, bannerHover }
      } finally { await close() }
    }
    const normal = await check(undefined)
    assert.equal(normal.before, 'none')
    assert.equal(normal.rowHover.transform, 'matrix(1, 0, 0, 1, 3, 0)')
    assert.equal(normal.bannerHover.transform, 'matrix(1, 0, 0, 1, 3, 0)')
    const reduced = await check('reduce')
    assert.equal(reduced.rowHover.transform, 'none')
    assert.equal(reduced.bannerHover.transform, 'none')
    assert.equal(reduced.rowHover.transition, '0s')
    assert.equal(reduced.bannerHover.transition, '0s')
  })

  it('forced-colors: active — декор скрыт, текст и ссылки остаются', async () => {
    const { page, errors, close } = await open({ forcedColors: 'active' })
    try {
      for (const kind of ['grid', 'site']) {
        assert.equal(await section(page, '60rem').locator(`[data-case="banner-${kind}"] .sh-blueprint`).evaluate((el) => getComputedStyle(el).display), 'none', kind)
      }
      assert.equal(await section(page, '60rem').locator('[data-case="banner-site"] .sh-link-banner__title').isVisible(), true)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('телефон (pointer: coarse): строка списка ≥ 3.5rem, «кнопка» баннера ≥ 2.75rem', async () => {
    const { page, errors, close } = await open({ mobile: true, viewport: { width: 390, height: 844 } })
    try {
      assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), true)
      for (const width of ['20rem', '35.9rem']) {
        const heights = await section(page, width).evaluate((sec) => ({
          rows: [...sec.querySelectorAll('.sh-link-list__link')].map((a) => a.getBoundingClientRect().height),
          cta: [...sec.querySelectorAll('.sh-link-banner__cta')].map((a) => a.getBoundingClientRect().height),
        }))
        assert.ok(heights.rows.length >= 9 && heights.rows.every((h) => h >= 3.5 * REM - 0.5), `${width}: строки ${heights.rows}`)
        assert.ok(heights.cta.length === 2 && heights.cta.every((h) => h >= 2.75 * REM - 0.5), `${width}: кнопка ${heights.cta}`)
      }
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('стенд независим от среза хаба: на странице нет элементов .thp', async () => {
    const { page, errors, close } = await open()
    try {
      assert.equal(await page.locator('.thp').count(), 0)
      assert.equal(await page.locator('[class*="thp-"]').count(), 0)
      assert.equal(await page.locator('[class*="thm-"], [class*="thub-"]').count(), 0, 'и от прежнего хаба')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('окно: щелчок по подложке закрывает только с dismissOnBackdrop и не во время операции; нажатие внутри окна — не щелчок мимо', async () => {
    const { page, errors, close } = await open()
    try {
      const dialog = page.getByRole('dialog')
      const outside = () => page.mouse.click(5, 5)
      await page.locator('[data-dialog="plain"]').click()
      await outside()
      assert.equal(await dialog.count(), 1, 'без свойства окно остаётся')
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })

      await page.locator('[data-dialog="dismiss"]').click()
      await dialog.getByText('Текст окна').click()
      assert.equal(await dialog.count(), 1, 'щелчок внутри окна')
      const box = await dialog.getByText('Текст окна').boundingBox()
      await page.mouse.move(box.x + 2, box.y + 2)
      await page.mouse.down()
      await page.mouse.move(5, 5)
      await page.mouse.up()
      assert.equal(await dialog.count(), 1, 'выделение, отпущенное за окном')
      await outside()
      await dialog.waitFor({ state: 'detached' })

      await page.locator('[data-dialog="busy"]').click()
      await outside()
      assert.equal(await dialog.count(), 1, 'идёт операция')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('окно sheet: на телефоне — панель у нижнего края, свайп вниз закрывает; короче порога, прерванный или при busy — нет; на компьютере — обычное окно', async () => {
    // Палец по шапке: from → шаги → отпустили (или жест прерван).
    const swipe = (page, dy, end = 'touchend') => page.locator('.sh-dialog__head').evaluate((el, { dy, end }) => {
      const at = (y) => [new Touch({ identifier: 1, target: el, clientX: 100, clientY: y })]
      const fire = (type, y) => el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' || type === 'touchcancel' ? [] : at(y), changedTouches: at(y) }))
      fire('touchstart', 300)
      fire('touchmove', 300 + dy / 2)
      fire('touchmove', 300 + dy)
      const moved = el.parentElement.style.transform
      fire(end, 300 + dy)
      return moved
    }, { dy, end })
    const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    try {
      const { page, errors } = phone
      const dialog = page.getByRole('dialog')
      const button = page.locator('[data-dialog="sheet"]')
      await button.click()
      const box = await dialog.boundingBox()
      assert.ok(Math.abs(box.y + box.height - 844) < 1, `панель у нижнего края: ${JSON.stringify(box)}`)
      assert.ok(box.height < 844 * 0.85 + 1 && box.y > 100, `высота по содержимому: ${box.height}`)
      assert.equal(await swipe(page, 60), 'translateY(60px)', 'панель идёт за пальцем')
      assert.equal(await dialog.count(), 1, 'ниже порога — остаётся')
      assert.equal(await dialog.evaluate((el) => el.style.transform), '', 'и возвращается на место')
      await swipe(page, -120)
      assert.equal(await dialog.count(), 1, 'вверх панель не тянется')
      await swipe(page, 200, 'touchcancel')
      assert.equal(await dialog.count(), 1, 'прерванный жест не закрывает')
      assert.equal(await dialog.evaluate((el) => el.style.transform), '')
      await swipe(page, 120)
      await dialog.waitFor({ state: 'detached' })
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.dialog), 'sheet', 'фокус вернулся на кнопку')

      await page.locator('[data-dialog="sheet-busy"]').click()
      assert.equal(await swipe(page, 200), '', 'идёт операция — панель стоит')
      assert.equal(await dialog.count(), 1)
      assert.deepEqual(errors, [])
    } finally { await phone.close() }
    const desk = await open({ viewport: { width: 1366, height: 768 } })
    try {
      const { page } = desk
      await page.locator('[data-dialog="sheet"]').click()
      const box = await page.getByRole('dialog').boundingBox()
      assert.ok(box.y > 20 && box.y + box.height < 748, `на компьютере — обычное окно: ${JSON.stringify(box)}`)
      assert.equal(await swipe(page, 200), '', 'и не тянется')
      assert.equal(await page.getByRole('dialog').count(), 1)
    } finally { await desk.close() }
  })
})

// ── Чип контакта `ContactChip` (волна 18.12.2026, реестр кабинета подрядчика) — отдельный блок ──────────────────────────────────
describe('Слой src/shared/ui: чип контакта — правила без браузера', () => {
  it('index.js: базовый слой → токены слоя → свой CSS; экспорт компонента; нет доменных слов, ui-work, @import и prefers-color-scheme', () => {
    const dir = path.join(LAYER, 'contact-chip')
    const index = fs.readFileSync(path.join(dir, 'index.js'), 'utf8')
    assert.deepEqual([...index.matchAll(/^import '([^']+)'/gm)].map((m) => m[1]), ['../../../styles/workUi.css', '../tokens.css', './ContactChip.css'])
    assert.match(index, /export \{ default as ContactChip \} from '\.\/ContactChip\.jsx'/)
    assert.deepEqual(fs.readdirSync(dir).sort(), ['ContactChip.css', 'ContactChip.jsx', 'index.js'])
    const css = noComments(fs.readFileSync(path.join(dir, 'ContactChip.css'), 'utf8'))
    assert.ok(!/@import|prefers-color-scheme|light-dark\(/.test(css), 'тема — только data-theme')
    assert.match(css, /container-type:\s*inline-size/)
    assert.match(css, /@container \(max-width: 36rem\)/)
    // Классы слоя — с префиксом sh-.
    for (const cls of css.matchAll(/\.([a-z][\w-]*)/gi)) {
      if (/^\d/.test(cls[1])) continue
      assert.match(cls[1], /^sh-contact-chip|^is-(done|failed)$/, `класс «${cls[1]}» без префикса слоя`)
    }
    const jsx = fs.readFileSync(path.join(dir, 'ContactChip.jsx'), 'utf8')
    assert.ok(!/from '\.\.\/\.\.\/\.\.\/(utils|services|api|contexts|hooks|pages)/.test(jsx), 'слой не импортирует приложение')
  })

  it('README слоя описывает чип контакта', () => {
    const readme = fs.readFileSync(path.join(LAYER, 'README.md'), 'utf8')
    for (const part of ['ContactChip', 'contact-chip', 'copyAriaLabel', 'navigator.clipboard']) assert.ok(readme.includes(part), part)
  })
})

describe('Чип контакта на стенде /__shared-ui', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  async function openChips({ theme = 'light', viewport = { width: 1100, height: 900 }, mobile } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, ...(mobile ? { hasTouch: true, isMobile: true } : {}) })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
    await page.goto(`${stand.url}?route=/__shared-ui`)
    await page.locator('[data-stand-block="contact-chip"]').waitFor({ timeout: 120000 })
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
    // Буфер обмена — подмена: стенду не нужны разрешения браузера; запись — в window.__copied.
    await page.evaluate(() => {
      window.__copied = []
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (v) => { window.__copied.push(v) } } })
    })
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  // Текст элемента без крайних пробелов — как и в labelIs ниже, по textContent (скрытая подпись для диктора тоже учитывается).
  const text = async (locator) => (await locator.textContent() ?? '').trim()
  // Контраст по WCAG (свой помощник блока: цвета rgb()/rgba() и color(srgb …), фон — слои предков до первого непрозрачного).
  const contrastHelper = () => {
    const parse = (css) => {
      let m = /^rgba?\(([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+%?))?\)$/.exec(css.trim())
      if (m) return [+m[1], +m[2], +m[3], m[4] == null ? 1 : (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4])]
      m = /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.e-]+%?))?\)$/.exec(css.trim())
      if (m) return [+m[1] * 255, +m[2] * 255, +m[3] * 255, m[4] == null ? 1 : (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4])]
      throw new Error(`цвет не разобран: ${css}`)
    }
    const over = (top, bottom) => {
      const a = top[3] + bottom[3] * (1 - top[3])
      return [0, 1, 2].map((i) => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / a).concat(a)
    }
    const lum = ([r, g, b]) => {
      const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    const bgOf = (el) => {
      const layers = []
      for (let node = el; node; node = node.parentElement) {
        layers.push(parse(getComputedStyle(node).backgroundColor))
        if (layers[layers.length - 1][3] >= 1) break
      }
      return layers.reduceRight((acc, layer) => (acc ? over(layer, acc) : layer), null)
    }
    return (el) => {
      const bg = bgOf(el)
      const fg = over(parse(getComputedStyle(el).color), bg)
      const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x)
      return (hi + 0.05) / (lo + 0.05)
    }
  }
  const wrap = (page, name) => page.locator(`[data-chip-width="${name}"]`)
  const geometry = (loc) => loc.evaluate((root) => {
    const r = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, width: b.width, height: b.height } }
    const text = root.querySelector('.sh-contact-chip__copy-text').getBoundingClientRect()
    return {
      wrap: r(root.parentElement), body: r(root.querySelector('.sh-contact-chip__body')), copy: r(root.querySelector('.sh-contact-chip__copy')),
      copyTextW: text.width, copyTextVisible: text.width > 2,
      valueCut: root.querySelector('.sh-contact-chip__value').scrollWidth - root.querySelector('.sh-contact-chip__value').clientWidth,
    }
  })

  it('пороги контейнера: в 35.9rem чип на всю ширину, копирование значком; в 36.1rem и 60rem — таблетка по содержимому справа, с подписью «Скопировать»', async () => {
    const { page, errors, close } = await openChips({ viewport: { width: 1100, height: 900 } })
    try {
      const narrow = await geometry(wrap(page, '20rem').locator('.sh-contact-chip'))
      const edge = await geometry(wrap(page, '35.9rem').locator('.sh-contact-chip'))
      assert.ok(Math.abs(narrow.body.width - narrow.wrap.width) <= 1, `20rem: на всю ширину ${narrow.body.width} из ${narrow.wrap.width}`)
      assert.ok(Math.abs(edge.body.width - edge.wrap.width) <= 1, `35.9rem: на всю ширину ${edge.body.width} из ${edge.wrap.width}`)
      for (const g of [narrow, edge]) {
        assert.ok(!g.copyTextVisible && g.copy.width <= 33, `узкий: копирование значком (кнопка ${g.copy.width}, подпись ${g.copyTextW})`)
        assert.equal(g.valueCut, 0, 'адрес целиком')
      }
      for (const name of ['36.1rem', '60rem']) {
        const wide = await geometry(wrap(page, name).locator('.sh-contact-chip'))
        assert.ok(wide.body.width < wide.wrap.width - 40, `${name}: таблетка по содержимому, а не на всю ширину (${wide.body.width} из ${wide.wrap.width})`)
        assert.ok(Math.abs(wide.body.right - wide.wrap.right) <= 1, `${name}: прижата вправо (align="end")`)
        assert.ok(wide.copyTextVisible, `${name}: у кнопки видна подпись`)
      }
      assert.equal(await text(wrap(page, '60rem').locator('.sh-contact-chip__copy')), 'Скопировать')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('ссылка: mailto, доступное имя кнопки содержит видимую подпись; без href значение — не ссылка; значок и подпись левее значения', async () => {
    const { page, errors, close } = await openChips()
    try {
      const chip = wrap(page, '60rem').locator('[data-chip="mail"]')
      assert.equal(await chip.getByRole('link', { name: 'desk@example.ru' }).getAttribute('href'), 'mailto:desk@example.ru')
      assert.equal(await text(chip.locator('.sh-contact-chip__label')), 'Связь с отделом')
      const copy = chip.getByRole('button', { name: 'Скопировать адрес desk@example.ru' })
      assert.equal(await copy.count(), 1)
      assert.ok((await copy.getAttribute('aria-label')).includes(await text(copy)), 'видимая подпись входит в имя (WCAG 2.5.3)')
      assert.equal(await chip.locator('.sh-contact-chip__icon').getAttribute('aria-hidden'), 'true')
      const plain = wrap(page, 'plain').locator('[data-chip="plain"]')
      assert.equal(await plain.locator('a').count(), 0, 'без href — не ссылка')
      assert.equal(await plain.locator('.sh-contact-chip__icon').count(), 0, 'без значка — без пустого кружка')
      assert.equal(await plain.getByRole('button', { name: 'Копировать +7 495 000-00-00' }).count(), 1, 'своя подпись копирования и имя по умолчанию «<подпись> <значение>»')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('копирование: значение — в буфер, подпись «Скопировано» и сообщение для диктора, затем прежняя; сбой буфера — «Не удалось скопировать»', async () => {
    const { page, errors, close } = await openChips()
    try {
      const chip = wrap(page, '60rem').locator('[data-chip="mail"]')
      const copy = chip.locator('.sh-contact-chip__copy')
      const labelIs = (width, label) => page.waitForFunction(([w, l]) => document.querySelector(`[data-chip-width="${w}"] .sh-contact-chip__copy`).textContent.trim() === l, [width, label], { timeout: 5000 })
      await copy.click()
      await labelIs('60rem', 'Скопировано')
      assert.deepEqual(await page.evaluate(() => window.__copied), ['desk@example.ru'])
      assert.ok(await copy.evaluate((el) => el.classList.contains('is-done')))
      assert.equal(await chip.locator('[role="status"]').getAttribute('aria-live'), 'polite')
      assert.equal(await text(chip.locator('[role="status"]')), 'Скопировано')
      await labelIs('60rem', 'Скопировать')
      assert.equal(await text(chip.locator('[role="status"]')), '')
      // Свои подписи и сбой: copy возвращает false.
      const plain = wrap(page, 'plain').locator('[data-chip="plain"] .sh-contact-chip__copy')
      await plain.click()
      await labelIs('plain', 'Готово')
      const failing = wrap(page, 'failing').locator('[data-chip="failing"] .sh-contact-chip__copy')
      await failing.click()
      await labelIs('failing', 'Не удалось скопировать')
      assert.ok(await failing.evaluate((el) => el.classList.contains('is-failed')))
      assert.deepEqual(await page.evaluate(() => window.__copied), ['desk@example.ru', '+7 495 000-00-00'], 'при сбое в буфер ничего не попало')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('длинный адрес в 20rem: чип в пределах обёртки, адрес обрезан многоточием, кнопка на месте, полный адрес — в подсказке', async () => {
    const { page, errors, close } = await openChips()
    try {
      const g = await geometry(wrap(page, 'long').locator('.sh-contact-chip'))
      assert.ok(g.body.right <= g.wrap.right + 1 && g.body.left >= g.wrap.left - 1, `чип в пределах обёртки: ${JSON.stringify(g.body)} / ${JSON.stringify(g.wrap)}`)
      assert.ok(g.valueCut > 0, `длинный адрес обрезан многоточием, а не вылезает (запас ${g.valueCut}px)`)
      assert.ok(g.copy.right <= g.wrap.right + 1, 'кнопка копирования осталась на месте, внутри обёртки')
      assert.equal(await wrap(page, 'long').locator('.sh-contact-chip__value').getAttribute('title'), 'very.long.mailbox.name.for.requests@subdomain.example-company-name.ru')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('контраст подписи, значения и кнопки ≥ 4,5:1 в обеих темах; в тёмной цвета отличаются от светлой', async () => {
    const seen = {}
    for (const theme of ['light', 'dark']) {
      const { page, errors, close } = await openChips({ theme })
      try {
        seen[theme] = await wrap(page, '60rem').locator('[data-chip="mail"]').evaluate((root, source) => {
          const contrast = (new Function(`return (${source})()`))()
          const q = (sel) => root.querySelector(sel)
          return {
            label: contrast(q('.sh-contact-chip__label')), value: contrast(q('.sh-contact-chip__value')), copy: contrast(q('.sh-contact-chip__copy')),
            bodyBg: getComputedStyle(q('.sh-contact-chip__body')).backgroundColor,
          }
        }, contrastHelper.toString())
        for (const key of ['label', 'value', 'copy']) assert.ok(seen[theme][key] >= 4.5, `${theme}: контраст «${key}» ${seen[theme][key].toFixed(2)}`)
        assert.deepEqual(errors, [])
      } finally { await close() }
    }
    assert.notEqual(seen.light.bodyBg, seen.dark.bodyBg, 'фон таблетки зависит от темы')
  })

  it('фокус с клавиатуры: у ссылки и кнопки outline 2px; касание (pointer: coarse): кнопка копирования не меньше 2,5rem', async () => {
    const { page, errors, close } = await openChips()
    try {
      const chip = wrap(page, '60rem').locator('[data-chip="mail"]')
      await chip.locator('a').focus()
      await page.keyboard.press('Tab')
      const info = await chip.locator('.sh-contact-chip__copy').evaluate((el) => ({ focused: el === document.activeElement, outline: getComputedStyle(el).outlineWidth, style: getComputedStyle(el).outlineStyle }))
      assert.deepEqual(info, { focused: true, outline: '2px', style: 'solid' })
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => window.__copied.length === 1, null, { timeout: 5000 })
      assert.deepEqual(await page.evaluate(() => window.__copied), ['desk@example.ru'], 'Enter на кнопке копирует')
      await page.keyboard.press('Shift+Tab')
      assert.equal(await chip.locator('a').evaluate((el) => el === document.activeElement && getComputedStyle(el).outlineWidth), '2px', 'у ссылки при фокусе с клавиатуры — outline 2px')
      assert.deepEqual(errors, [])
    } finally { await close() }
    const touch = await openChips({ viewport: { width: 390, height: 844 }, mobile: true })
    try {
      const g = await geometry(wrap(touch.page, '20rem').locator('.sh-contact-chip'))
      assert.ok(g.copy.width >= 2.5 * REM - 0.5 && g.copy.height >= 2.5 * REM - 0.5, `касание: кнопка ${g.copy.width}×${g.copy.height}`)
      assert.deepEqual(touch.errors, [])
    } finally { await touch.close() }
  })
})

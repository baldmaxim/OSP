// Кабинет подрядчика в браузере (миграция 20261102, стенд tests/tender/ui/cabinet.html, данные в памяти):
//   • реестр как у сотрудника («Тендеры — Основное строительство»), вкладки «Открытые» (идущие тендеры) и «Завершённые» (волна 18.12.2026,
//     решение В6: итог в «Ваше участие», прямая ссылка, у учётки с регистрации вкладки нет); семь столбцов (решение 18.12.2026, превью П1):
//     №, объект (адрес всегда второй строкой), описание работ (до трёх строк), участие, приём КП («до дд.мм.гггг»), ответственный
//     инженер (телефон под именем), кнопка «Перейти к тендеру» в одну строку; сортировка по любому столбцу, кроме кнопки (по умолчанию —
//     по №, aria-sort), «Участвую» — переключатель (role="switch"), поиск ищет по №, объекту, адресу и описанию работ; над реестром —
//     заголовок и чип почты тендерного отдела (письмо и «Скопировать»), он остаётся и без тендеров; прошлых тендеров и раздела договоров нет
//     (раздел «Договоры» — бета только в просмотре администратора: contractor-contracts-access.test.mjs);
//   • решения пользователя 04.12.2026 и волны 18.12.2026: шапки и вкладок нет — боковая панель в режиме подрядчика (стенд — тот же
//     ContractorLayout, что в App.jsx): под логотипом только название организации (подписи «Кабинет подрядчика» нет ни в панели, ни в
//     мобильной полосе), «Тендеры» без счётчика, нижним блоком «Моя компания» и «Выйти» (пункта «Профиль» нет); уведомлений у подрядчика
//     нет; «Моя компания» — адрес ?tab=company (прямая ссылка и F5 открывают её же); описание, срок работ и тендерный пакет — в окне
//     тендера; плашка «Идёт тендерная процедура» — в шапке тендера, не в строке;
//   • тендер — экран на две вкладки («Тендерный пакет» и «Отправка КП», src/pages/contractor-tender; свои проверки экрана — стенд
//     contractor-tender-stand, contractor-tender-screen.test.mjs): открытый тендер без заявки — файлов и расценки нет, «Участвовать и
//     расценить» — заявка, затем файл ВОР скачивается и разбирается: «Материалы» и «Работы» — по листам, «КП» — по листу «КП», с «Типом»,
//     «Коэф. расхода», «Примечанием» и заливками выгрузки;
//   • цена пишется сама (bid_rates_save) — с ключами позиции и объёмом; сумма и итоги пересчитываются;
//   • «Цены из файла»: свой прайс сопоставляется с позициями, цены ставятся с отметкой «из файла»;
//   • подтверждение КП (решения 24.12.2026, миграция 20270413; &kp=none — без неё, прежнее поведение): «Подтвердить» в ИТОГО — только
//     при всех ценах и заполненной анкете, окно «Как отправить КП» открывается само, значки «заполненное КП» — после подтверждения;
//     правка цены или ответа снимает его; в закрытом тендере без подтверждения значки есть, кнопки нет; блок о письме — всегда; открыть
//     окно самому — «Инструкции» в шапке тендера (решение 28.12.2026);
//   • анкета — в «Моей компании» (вкладки «Анкета» в расценке нет): при пустых полях — предупреждение со ссылкой туда, там блок «Для
//     тендера № N» и возврат. Поля — из списка администратора (скрытого нет), ответ пишется при уходе из поля; ставка НДС — выбор из
//     списка (22, 7, 5, 0 %; 20 %, 10 % и «Без НДС» убраны 23.10.2026): пока не выбрана — «не указана» в итогах,
//     выбрана — «в т. ч. НДС» по этой ставке;
//   • «Особые условия» с «Главного листа» файла ВОР — над вкладками, свёрнуты до заголовка; внутри — отдельным блоком примечания из ВОР;
//   • администратор: реестр расценок → КП → «Актуальные тендеры» (до 10.12.2026 — отдельная вкладка) — сводка без завершённых
//     тендеров, подробности организации, позиции списком, поля анкеты; сотрудник с правом «Реестр расценок» — только позиции.
//   • решения пользователя 24.11.2026 (миграция 20270301): расценка на сайте — основной путь, по каждой ведомости сразу (сводка по ВОР,
//     не расценённое — помечено; с 28.12.2026 — красным), что изменилось в ВОР (стенд ?vorChanges=1, ?heldVor=1), цены снабжения с разрешения отдела (?supply=…),
//     блок инженера «Подрядчики на сайте: цены снабжения»;
//   • решение пользователя 25.11.2026 (миграция 20270302): у взятой цены снабжения — «счёт» поставщика этой позиции (своя цена — счёта
//     нет); с просьбы пользователя 25.11.2026 — своя колонка «Счёт» рядом с «Ценой СУ-10» и окно просмотра (ссылка службы «показать»,
//     в просмотре от имени подрядчика — обычный путь файлов, счёт и у цены, взятой в черновике, 20270305); прошлые цены — одним
//     запросом по ключам позиций тендера (без функции — как раньше);
//   • решения пользователя 11.11.2026 (стенд ?bidFiles=1 — миграция 20270113): шаблонов нет; свои файлы с расценками, загруженные тогда, —
//     списком для скачивания (новых не принимаем: файл с ценами расценивает сайт); «файлы ВОР — только в расценке» отменено 18.12.2026:
//     они и в «Тендерном пакете» (скачивание), и в «Отправке КП»;
//   • просьба пользователя 27.11.2026 («слишком много информации — как в „Сравнении КП“»): сводка ВОР — одной таблицей (ИТОГО и НДС
//     внизу), скачать исходный и расценённый ВОР — значками без текста слева; в таблице позиций без цены выделено только поле цены (с
//     28.12.2026 — красным), строка не заливается, строки — через одну подложкой.
import fs from 'node:fs'
import PizZip from 'pizzip'
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { markTourSeen } from './lib/tour-seen.mjs'
import { bidItemKey, bidUnitKey } from '../../src/utils/bidPrice.js'

const launch = browserLaunchOptions()

describe('Кабинет подрядчика: расценка на сайте', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 600000 }, () => {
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

  // init — скрипт до загрузки стенда (page.addInitScript): например, свои данные поверх cabinet-seed.js.
  // touch — сенсорное устройство: наведения нет (hover: none).
  async function open(query = '', viewport = { width: 1500, height: 950 }, { init = null, touch = false } = {}) {
    const context = await browser.newContext({ locale: 'ru-RU', viewport, hasTouch: touch, isMobile: touch })
    await markTourSeen(context)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
    page.on('dialog', (d) => d.accept())
    if (init) await page.addInitScript(init)
    await page.goto(`${stand.url.replace('index.html', 'cabinet.html')}?latency=0${query}`)
    return { page, errors, close: () => context.close().catch(() => {}) }
  }
  const calls = (page, fn) => page.evaluate((name) => window.__bidCalls.filter((c) => c.fn === name), fn)
  // Из реестра — в экран тендера (шапка .tsc-head); «Перейти к тендеру № N» — имя ссылки: видимая подпись входит в него.
  const openTender = async (page, num) => {
    await page.getByRole('link', { name: `Перейти к тендеру № ${num}` }).click()
    await page.locator('.tsc-head').waitFor({ timeout: 60000 })
  }
  // Карточки вкладок экрана тендера и вкладки реестра («Открытые» / «Завершённые»).
  const tabCard = (page, key) => page.locator(`.tsc-tab[data-tab="${key}"]`)
  const listTab = (page, name) => page.locator('.cab-registry .tender-tabs').getByRole('tab', { name })
  // «Отправка КП» у тендера, где доступ уже есть (участник, заявка): после открытия рабочее место на месте.
  const openOffer = async (page) => {
    await tabCard(page, 'offer').click()
    await page.locator('.bid-ws').waitFor({ timeout: 60000 })
  }
  // Боковая панель кабинета (Sidebar в режиме подрядчика): разделы — ссылками.
  const sidebar = (page) => page.locator('aside.sidebar')
  const goCompany = (page) => sidebar(page).getByRole('link', { name: 'Моя компания' }).click()
  const goTenders = (page) => sidebar(page).getByRole('link', { name: /^Тендеры/ }).click()
  // Виды расценки — переключатель в строке инструментов; счётчик — «с ценой / всего» (по выбранной ведомости).
  const bidTab = (page, name) => page.locator('.bid-tools [role="tab"]', { hasText: name })
  const bidCount = (page, name, all) => bidTab(page, name).locator('.tender-tab-count', { hasText: new RegExp(` / ${all}$`) })
  // Сводка — дерево «Ведомости ВОР»: строка «Объединённый ВОР», ведомости под ней, суммы столбцами (count, material, work, total).
  const vorTotal = (page) => page.locator('.bid-vs-wrap .doc-tree-row.is-parent')
  const vorRow = (page, name) => page.locator('.bid-vs-wrap .doc-tree-node', { has: page.getByRole('tab', { name, exact: true }) })
  const sum = (row, key) => row.locator(`.bid-sum.is-${key}`)
  const sumText = (row, key) => text(sum(row, key).locator('b'))
  // Путь КП — строкой над сводкой: price, anketa, confirm, mail; done — выполненные шаги.
  const step = (page, key) => page.locator(`.kp-line [data-step="${key}"]`)
  const stepKeys = (page, sel = 'li') => page.locator(`.kp-line .kp-steps ${sel}`).evaluateAll((els) => els.map((el) => el.dataset.step))
  // Номера тендеров реестра сверху вниз.
  const registryOrder = (page) => page.locator('table.tenders-registry tbody tr td.tp-num').allTextContents()

  it('заявка → файл ВОР → материалы, работы и «КП»; цена пишется сама, итоги пересчитываются', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      await openTender(page, 857)
      const head = page.locator('.tsc-head')
      assert.equal(await head.locator('.tsc-facts-line [data-col="responsible"] .tsc-person').textContent(), 'Иванов Иван Иванович', 'ответственный инженер — ФИО целиком, без инициалов')
      assert.equal(await head.locator('a[href^="tel:"]').getAttribute('href'), 'tel:+77010000000')
      assert.equal(await page.locator('.bid-ws').count(), 0, 'без заявки расценки нет')
      assert.equal(await page.locator('.ctp-files').count(), 0, 'без заявки файлов нет')

      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      await step(page, 'price').waitFor({ timeout: 60000 })
      assert.equal(await page.locator('[data-note="offer"]').count(), 0, 'порядок показывают шаги, а не пояснение')
      assert.equal((await calls(page, 'bid_request')).length, 1)
      await page.getByRole('button', { name: 'Исходный ВОР «ВОР паркинга.xlsx»' }).waitFor({ timeout: 30000 })
      // Решение 18.12.2026 (отмена решения 11.11.2026): файл ВОР — и в «Тендерном пакете» (скачивание), и в «Отправке КП».
      await tabCard(page, 'package').click()
      // Блоки пакета раскрыты сразу (решение владельца 28.12.2026).
      await page.locator('.ctp-fname-text', { hasText: 'ВОР паркинга.xlsx' }).waitFor()
      await tabCard(page, 'offer').click()
      await page.getByRole('button', { name: 'Исходный ВОР «ВОР паркинга.xlsx»' }).waitFor()

      await bidCount(page, 'Материалы', 2).waitFor({ timeout: 30000 })
      assert.equal(await bidTab(page, 'Работы').locator('.tender-tab-count').textContent(), '0 / 2')

      const concrete = page.locator('.bid-vor tbody tr', { hasText: 'Бетон В25 W8' })
      assert.match(await concrete.locator('.bid-col-vol').textContent(), /130,5/)
      await concrete.locator('.bid-money-input').fill('7800,5')
      await concrete.locator('.bid-money-input').press('Enter')
      await page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 10000 })
      const saves = await calls(page, 'bid_rates_save')
      assert.equal(saves.length, 1)
      const row = saves[0].rows[0]
      assert.equal(row.kind, 'material')
      assert.equal(row.name, 'Бетон В25 W8')
      assert.equal(row.volume, 130.5)
      assert.equal(row.price, 7800.5)
      assert.equal(row.source, 'manual')
      assert.ok(row.key && row.unit_key === 'м3', JSON.stringify(row))
      assert.match(await concrete.locator('.bid-col-sum').textContent(), /1\s017\s965,25/)
      const total = vorTotal(page)
      assert.equal(await sumText(total, 'material'), '1 017 965,25')
      assert.match(await sum(total, 'material').getAttribute('title'), /без цены 1 из 2/, 'сколько расценено — в подсказке')
      assert.equal(await sumText(total, 'count'), '1 из 4')
      assert.equal(await bidTab(page, 'Материалы').locator('.tender-tab-count').textContent(), '1 / 2')
      // Ведомость одна — одной строкой с её названием: без ветки и без выбора.
      assert.equal(await page.locator('.bid-vs-wrap .doc-tree-node, .bid-vs-wrap [role="tab"]').count(), 0)
      assert.equal(await text(total.locator('.doc-tree-label')), 'ВОР паркинга')

      await bidTab(page, 'КП').click()
      const kp = page.locator('.bid-kp-table')
      await kp.waitFor()
      const section = kp.locator('tr.bid-kp-section', { hasText: 'Плита паркинга' })
      assert.match(await section.textContent(), /939\s960,25/, 'материалы раздела: 7800,5 × 120,5')
      assert.ok(await kp.locator('tr', { hasText: 'Армирование плиты' }).locator('td', { hasText: 'нет цены' }).count() > 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('отдел обновил ВОР, пока страница открыта: позиции нет — остальные цены записаны, она из очереди ушла, без повторов по кругу', async () => {
    const { page, errors, close } = await open()
    try {
      await openTender(page, 857)
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      const concrete = page.locator('.bid-vor tbody tr', { hasText: 'Бетон В25 W8' })
      await concrete.waitFor({ timeout: 60000 })
      // Как bid_rates_save после замены ведомости: арматуры в ВОР больше нет — отказ всей порции.
      await page.evaluate(() => {
        const real = window.__fakeRpc.bid_rates_save
        window.__fakeRpc.bid_rates_save = (args) => (args.p_rows.some((r) => /Арматура/.test(r.name))
          ? (window.__bidCalls.push({ fn: 'bid_rates_save', p_tender: args.p_tender, rows: args.p_rows, failed: true }),
            { data: null, error: { code: '22023', message: 'Позиции нет в ВОР этого тендера — обновите страницу' } })
          : real(args))
      })
      const rebar = page.locator('.bid-vor tbody tr', { hasText: 'Арматура А500С d12' })
      await concrete.locator('.bid-money-input').fill('7800')
      await concrete.locator('.bid-money-input').press('Enter')
      await rebar.locator('.bid-money-input').fill('90000')
      await rebar.locator('.bid-money-input').press('Enter')
      const lost = page.getByRole('alert').filter({ hasText: 'Остальные цены сохранены' })
      await lost.waitFor({ timeout: 10000 })
      assert.match(await text(lost), /не записано 1 поз\. \(«Арматура А500С d12»\): их нет в актуальной ВОР/)
      const before = (await calls(page, 'bid_rates_save')).length
      assert.ok(before >= 2 && before <= 4, `деление порции: ${before} вызова`)
      assert.ok((await calls(page, 'bid_rates_save')).some((c) => !c.failed && c.rows.some((r) => r.name === 'Бетон В25 W8')), 'бетон записан')
      await page.waitForTimeout(2000)
      assert.equal((await calls(page, 'bid_rates_save')).length, before, 'без повторов по кругу')
      assert.deepEqual(errors.filter((m) => !/Позиции нет/.test(m)), [])
    } finally {
      await close()
    }
  })

  it('реестр: идёт ли тендер — по статусу, а не по сроку; № по центру; от чего отказались — нет; пакета и плашки статуса в строке нет (пакет — на экране тендера, статус там не показывается), ответственный — с телефоном под именем', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      assert.equal(await page.getByRole('link', { name: 'Перейти к тендеру № 910' }).count(), 0, 'организация отказалась — тендера нет')
      const row = (num) => page.locator('table.tenders-registry tbody tr', { has: page.getByRole('link', { name: `Перейти к тендеру № ${num}` }) })

      // Срок прошёл, статус тот же: это идущий тендер — без красного и без «просрочено».
      const late = row(911)
      assert.doesNotMatch(await late.getAttribute('class') || '', /overdue/)
      assert.equal(await late.locator('.is-overdue').count(), 0)
      assert.equal(await page.locator('table.tenders-registry tbody tr').count(), 3)
      // Плашки статуса в строке нет (решение пользователя 04.12.2026): реестр показывает только идущие тендеры — она была бы у всех.
      assert.equal(await page.locator('table.tenders-registry tbody').getByText('Идёт тендерная процедура').count(), 0, 'плашка статуса — не в строке')

      // Столбца «Тендерный пакет» нет: ссылка на пакет — только в окне тендера (ниже), в строке её не должно быть.
      assert.equal(await row(857).locator('a[href="https://disk.example.ru/pack"]').count(), 0, 'пакет — в окне тендера, не в реестре')
      // Ответственный: имя, телефон — отдельной строкой под именем.
      const resp = row(857).locator('td[data-label="Ответственный инженер"]')
      assert.match(await resp.textContent(), /Иванов/)
      assert.equal(await resp.locator('a[href^="tel:"]').getAttribute('href'), 'tel:+77010000000')
      assert.match(await resp.textContent(), /\+7 701 000-00-00/)
      assert.ok(await resp.evaluate((td) => {
        const phone = td.querySelector('a[href^="tel:"]').getBoundingClientRect()
        const name = td.firstElementChild.getBoundingClientRect()
        return phone.top >= name.bottom - 1
      }), 'телефон — под именем ответственного')

      const align = (sel) => page.locator(sel).first().evaluate((el) => getComputedStyle(el).textAlign)
      assert.equal(await align('table.tenders-registry thead th.cab-th-num'), 'center')
      assert.equal(await align('table.tenders-registry tbody td.tp-num'), 'center')

      // Тот же тендер открыт: ссылка на пакет отдела — в «Тендерном пакете» экрана; статуса тендера на экране подрядчика нет (только участие), о
      // просрочке ни слова.
      await openTender(page, 911)
      const head = page.locator('.tsc-head')
      assert.equal(await page.getByRole('link', { name: 'Тендерный пакет целиком (ссылка отдела)' }).getAttribute('href'), 'https://disk.example.ru/late')
      assert.equal(await text(head.locator('.ctp-none')), 'Не участвуете')
      assert.doesNotMatch(await text(page.locator('.tsc')), /Идёт тендерная процедура|Идет тендерная процедура|истёк|просроч/i)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('файл ВОР — кнопкой у ведомости; шаблона КП и «Шаблона Excel» нет; «Состава работ» рядом с расценкой нет; отказ убирает тендер', async () => {
    const { page, errors, close } = await open('&legacyItems=1')
    try {
      await openTender(page, 905)
      await openOffer(page)
      const vorBtn = page.getByRole('button', { name: 'Исходный ВОР «ВОР фасада.xlsx»' })
      await vorBtn.waitFor({ timeout: 60000 })
      const [saved] = await Promise.all([page.waitForEvent('download'), vorBtn.click()])
      assert.equal(saved.suggestedFilename(), 'ВОР фасада.xlsx')
      // Решение пользователя 24.11.2026: файл — не основной путь, «Исходный ВОР» (с 25.11.2026; было «ВОР») — кнопка у ведомости в сводке.
      assert.match(await vorBtn.getAttribute('class'), /tsc-xlsx doc-tree-addon/, 'значком вплотную к плашке ведомости')
      // Решение пользователя 11.11.2026: шаблонов нет, даже если смета во вкладке «ВОР» есть.
      assert.equal(await page.getByRole('button', { name: 'Скачать шаблон' }).count(), 0)
      assert.equal(await page.getByRole('button', { name: 'Шаблон Excel' }).count(), 0)
      // Прежний путь (шаблон КП, смета во вкладке «ВОР») экран тендера не поддерживает.
      assert.equal(await page.getByRole('heading', { name: /Коммерческое предложение по шаблону|Состав работ/ }).count(), 0)
      assert.equal(await page.getByRole('button', { name: 'Загрузить КП' }).count(), 0)

      await page.getByRole('button', { name: 'Отказаться от участия' }).click()
      await page.locator('table.tenders-registry').waitFor()
      assert.deepEqual(await calls(page, 'contractor_set_participation'), [{ fn: 'contractor_set_participation', p_tender: 't-inv', p_status: 'declined' }])
      assert.equal(await page.getByRole('link', { name: 'Перейти к тендеру № 905' }).count(), 0, 'после отказа тендера в кабинете нет')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // Заполненный ВОР стенда (тот же, что отдел даёт подрядчику): цены за единицу на листах «Материалы» и «Работы».
  function pricedVor({ concrete, rebar, slab, reinforce = '' }) {
    const wb = XLSX.utils.book_new()
    const add = (name, aoa) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name)
    add('Главный лист', [['', 'Особые условия, которые необходимо учесть'], ['', 'ГУ в размере 5 % (Пять процентов)']])
    add('Материалы', [
      ['№ п/п', 'Наименование', 'Ед. изм.', 'Объём', 'Цена за ед. с доставкой и НДС', 'Итого'],
      [1, 'Бетон В25 W8', 'м3', 130.5, concrete, ''],
      [2, 'Арматура А500С d12', 'т', 3.25, rebar, ''],
    ])
    add('Работы', [
      ['№ п/п', 'Наименование', 'Ед. изм.', 'Объём', 'Цена за ед. с НДС', 'Итого'],
      [1, 'Устройство монолитной плиты', 'м3', 130.5, slab, ''],
      [2, 'Армирование плиты', 'т', 3.25, reinforce, ''],
    ])
    return { name: 'ВОР с расценками.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: Buffer.from(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })) }
  }
  const text = (loc) => loc.evaluate((el) => el.innerText.replace(/\s+/g, ' ').trim())
  // Красный и зелёный сравниваем с тем, что сейчас дают токены на этой странице, а не с числом: значение токена меняется вместе с базовыми
  // стилями, и набор не должен краснеть от их отката.
  const paint = (page, css) => page.evaluate((value) => {
    const probe = document.body.appendChild(document.createElement('i'))
    probe.style.color = value
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  }, css)
  const background = (loc) => loc.evaluate((el) => getComputedStyle(el).backgroundColor)

  // Решение пользователя 24.11.2026: расценка на сайте — основной путь, по каждой ведомости сразу, как только есть доступ; не расценённое
  // помечено (с 28.12.2026 — красным); позиции — с сервера (книгу не скачиваем), файл, который служба не разобрала, — в браузере.
  it('расценка по ведомостям сразу: сводка по ВОР с суммами, неполное помечено, строка выбирает ведомость; позиции с сервера', async () => {
    const { page, errors, close } = await open('&bidFiles=1')
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      const before = await page.evaluate(() => window.__supabaseStats.requests.length)
      await openTender(page, 857)
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      const summary = page.locator('.bid-vs-wrap')
      await summary.waitFor({ timeout: 60000 })
      const row = (name) => vorRow(page, name)
      const total = vorTotal(page)
      await row('ВОР корпус 2').waitFor({ timeout: 60000 })
      // Решение владельца 25.12.2026: сводка — деревом документов, как у сотрудника: «Объединённый ВОР» и ведомости под ним, суммы —
      // столбцами (подписи — в строке «Объединённый ВОР»); скачать исходный — значком у плашки (подпись — для диктора и в подсказке).
      const tree = page.getByRole('tablist', { name: 'Ведомости ВОР' })
      assert.equal(await tree.count(), 1)
      assert.deepEqual(await summary.locator('.doc-tree-label').allTextContents(), ['Объединённый ВОР', 'ВОР корпус 2', 'ВОР паркинга'], 'ведомости — по имени')
      // Ставка в анкете не выбрана — в подписях сумм НДС не назван; шаг «Заполнить анкету» ведёт в анкету.
      assert.deepEqual(await total.locator('.bid-sum i').allTextContents(), ['с ценой', 'Материалы, ₽', 'Работы, ₽', 'Итого, ₽'])
      assert.match(await text(step(page, 'anketa').getByRole('link')), /^осталось \d+ пол/)
      const icons = row('ВОР паркинга').locator('button:not([role="tab"])')
      assert.equal(await icons.count(), 1, 'расценённый — только после подтверждения')
      assert.deepEqual(await icons.evaluateAll((els) => els.map((e) => e.innerText.trim())), [''], 'значки — без текста')
      assert.deepEqual(await icons.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label'))), ['Исходный ВОР «ВОР паркинга.xlsx»'])
      assert.equal(await summary.getByRole('button', { name: /расценённ|заполненное КП/i }).count(), 0)
      assert.equal(await summary.getByRole('button', { name: 'Подтвердить' }).isDisabled(), true)
      // Ничего не расценено — «с ценой 0 из N» помечено неполным в каждой строке (2 ВОР + «Объединённый»), сумм ещё нет.
      assert.equal(await summary.locator('.bid-sum.is-incomplete').count(), 3)
      assert.deepEqual(await summary.locator('.bid-sum.is-count b').allTextContents(), ['0 из 4', '0 из 4', '0 из 4'], 'позиции в ведомостях те же')
      assert.equal(await text(page.locator('.bid-chip.is-missing')), 'Без цены 2')
      assert.equal(await page.locator('.bid-vor tbody tr.is-unpriced').count(), 2)
      // Просьба пользователя 27.11.2026: строка без цены не заливается — выделено только поле цены (с 28.12.2026 — красным, как в книге ВОР).
      const unpriced = page.locator('.bid-vor tbody tr.is-unpriced').first()
      await page.mouse.move(0, 0)
      const colors = await unpriced.evaluate((tr) => ({
        name: getComputedStyle(tr.querySelector('.bid-col-name')).backgroundColor,
        price: getComputedStyle(tr.querySelector('.bid-col-price')).backgroundColor,
        sum: getComputedStyle(tr.querySelector('.bid-col-sum')).backgroundColor,
        input: getComputedStyle(tr.querySelector('.bid-money-input')).backgroundColor,
        border: getComputedStyle(tr.querySelector('.bid-money-input')).borderTopColor,
      }))
      const row0 = await page.locator('.bid-vor tbody tr').first().getAttribute('class')
      const plain = /is-alt/.test(await unpriced.getAttribute('class')) ? 'rgb(244, 246, 249)' : 'rgb(255, 255, 255)'
      assert.equal(colors.name, plain, `строка не заливается (${row0})`)
      assert.equal(colors.price, plain, 'ячейка цены — как строка')
      assert.equal(colors.sum, plain, 'ячейка суммы — как строка')
      assert.equal(colors.input, await paint(page, 'var(--danger-light)'), 'поле цены — красным (--danger-light)')
      assert.equal(colors.border, await paint(page, 'var(--danger-muted)'), 'рамка поля цены — --danger-muted')
      // Строки — через одну подложкой (классом по номеру строки), наименование — тёмным, полужирнее.
      assert.deepEqual(await page.locator('.bid-vor tbody tr').evaluateAll((els) => els.map((e) => e.classList.contains('is-alt'))), [false, true])
      assert.equal(await page.locator('.bid-vor tbody tr .bid-name').first().evaluate((el) => getComputedStyle(el).fontWeight), '500')

      // Цена бетона — одна на тендер, суммы — по каждой ведомости (130,5 м3 в каждой).
      const concrete = page.locator('.bid-vor tbody tr', { hasText: 'Бетон В25 W8' })
      assert.match(await concrete.locator('.bid-col-vol').textContent(), /261/, 'все ВОР — объём суммой')
      await concrete.locator('.bid-money-input').fill('7800')
      await concrete.locator('.bid-money-input').press('Enter')
      await page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 10000 })
      assert.equal(await sumText(row('ВОР паркинга'), 'material'), '1 017 900,00')
      assert.match(await sum(row('ВОР паркинга'), 'material').getAttribute('title'), /без цены 1 из 2/)
      assert.equal(await sumText(total, 'material'), '2 035 800,00')
      assert.equal(await page.locator('.bid-vor tbody tr.is-priced').count(), 1)
      assert.notEqual(await background(concrete.locator('.bid-money-input')), await paint(page, 'var(--danger-light)'),
        'расценённая позиция — поле цены без красного')

      // Строка сводки — ведомость таблицы: объём и сумма — по ней.
      const parking = page.getByRole('tab', { name: 'ВОР паркинга', exact: true })
      await parking.click()
      assert.equal(await parking.getAttribute('aria-selected'), 'true')
      assert.match(await concrete.locator('.bid-col-vol').textContent(), /130,5/)
      assert.match(await concrete.locator('.bid-col-sum').textContent(), /1\s017\s900,00/)
      await page.getByRole('tab', { name: /^Объединённый ВОР/ }).click()
      assert.equal(await parking.getAttribute('aria-selected'), 'false')
      assert.match(await concrete.locator('.bid-col-vol').textContent(), /261/, 'снова все ВОР')

      // Скачать ВОР отдела — у ведомости; «ВОР паркинга» пришёл с сервера (не скачивался), корпус 2 служба не разобрала — разбор в браузере.
      const [saved] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Исходный ВОР «ВОР корпус 2.xlsx»' }).click()])
      assert.equal(saved.suggestedFilename(), 'ВОР корпус 2.xlsx')
      const reqs = await page.evaluate((n) => window.__supabaseStats.requests.slice(n).map((r) => r.table), before)
      assert.ok(reqs.includes('rpc:bid_positions'))
      assert.equal(await page.locator('.bid-pairs, .bid-files').count(), 0, 'своего ВОР рядом с ведомостью больше нет')
      // Файлы тендера — в «Тендерном пакете» (решение 18.12.2026): ВОР — и здесь, и в расценке; РД — отдельным блоком.
      await tabCard(page, 'package').click()
      assert.match(await text(tabCard(page, 'package').locator('small')), /^ВОР 2 · РД 2 · документов 1$/)
      assert.deepEqual((await page.locator('.ctp-block[data-block="vor"] .ctp-fname-text').allTextContents()).sort(), ['ВОР корпус 2.xlsx', 'ВОР паркинга.xlsx'])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // Ради этого экран и переделан (решения владельца 25.12.2026): раньше на ноутбуке таблица начиналась ниже первого экрана.
  it('1366×768: с одной ведомостью таблица цен начинается выше 370 px, с двумя — на первом экране; страница вбок не прокручивается', async () => {
    for (const [query, limit] of [['', 370], ['&bidFiles=1', 440]]) {
      const { page, errors, close } = await open(query, { width: 1366, height: 768 })
      try {
        await joinAndRead(page)
        const top = await page.locator('.bid-vor thead').evaluate((el) => el.getBoundingClientRect().top + window.scrollY)
        assert.ok(top < limit, `таблица с ${Math.round(top)} px, предел ${limit}`)
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
  })

  // Решения владельца 28.12.2026: «КП» — как в выгрузке ВОР; без цены — красным; «ГУ» — словами; примечания из ВОР — отдельным блоком.
  it('«КП»: «Тип», «Коэф. расхода», «Примечание»; цена без значения красная, с ценой — зелёная; сумма вида красная, пока он расценён не весь; «ГУ» словами и примечания из ВОР', async () => {
    const { page, errors, close } = await open()
    try {
      await joinAndRead(page)
      const red = await paint(page, 'var(--danger-light)')
      const emptyCell = await paint(page, 'color-mix(in srgb, var(--danger-muted) 40%, var(--danger-light))')
      const green = await paint(page, 'var(--success-light)')
      const total = vorTotal(page)
      const incomplete = async () => {
        const out = []
        for (const kind of ['material', 'work']) if (await background(sum(total, kind).locator('b')) === red) out.push(kind)
        return out
      }
      assert.deepEqual(await incomplete(), ['material', 'work'], 'ничего не расценено')

      await bidTab(page, 'КП').click()
      const kp = page.locator('.bid-kp-table')
      await kp.waitFor()
      const headers = await kp.locator('thead th').allTextContents()
      for (const title of ['Тип', 'Коэф. расхода по материалу', 'Примечание']) assert.ok(headers.includes(title), `${title}: ${headers}`)
      const row = (kind, name) => kp.locator(`tbody tr.bid-kp-${kind}`, { hasText: name }).first()
      const cell = (tr, key) => tr.locator(`td.vor-c-${key}`)
      const concrete = row('material', 'Бетон В25 W8')
      const slab = row('work', 'Устройство монолитной плиты')
      assert.deepEqual([await text(cell(concrete, 'type')), await text(cell(concrete, 'ratio')), await text(cell(concrete, 'note'))],
        ['Основной', '1,02', 'Поставка с доставкой на объект'])
      assert.equal(await cell(concrete, 'note').locator('.bid-kp-note').getAttribute('title'), 'Поставка с доставкой\nна объект', 'переносы — из книги')
      assert.deepEqual([await text(cell(slab, 'type')), await text(cell(slab, 'note'))], ['Основная', 'Бетонирование захватками'])
      assert.equal(await text(cell(row('work', 'Армирование плиты'), 'note')), '', 'незаполненное отделом — пустой ячейкой')
      // На широком экране длинное примечание — три строки, целиком в подсказке.
      const long = cell(row('material', 'Арматура А500С d12'), 'note').locator('.bid-kp-note')
      assert.ok(await long.evaluate((el) => el.scrollHeight > el.clientHeight), 'три строки')
      assert.match(await long.getAttribute('title'), /после приёмки$/)
      // Заливки выгрузки: строка работы отличается от строки материала.
      await page.mouse.move(0, 0)
      assert.notEqual(await background(cell(slab, 'name')), await background(cell(concrete, 'name')))
      for (const [tr, key] of [[concrete, 'pm'], [slab, 'pm'], [slab, 'pw']]) {
        assert.equal(await background(cell(tr, key)), emptyCell, `${key}: без цены — красная`)
        assert.equal(await text(cell(tr, key)), 'нет цены')
      }

      // Цена бетона: у материала и у работы (цена материалов на единицу) — зелёные; цена самой работы ещё пуста.
      const price = async (tab, name) => {
        await bidTab(page, tab).click()
        const input = page.locator('.bid-vor tbody tr', { hasText: name }).locator('.bid-money-input')
        await input.fill('1000')
        await input.press('Tab')
      }
      await price('Материалы', 'Бетон В25 W8')
      assert.deepEqual(await incomplete(), ['material', 'work'], 'арматура без цены — материалы расценены не все')
      await bidTab(page, 'КП').click()
      await page.mouse.move(0, 0)
      assert.equal(await background(cell(concrete, 'pm')), green)
      assert.equal(await background(cell(slab, 'pm')), green)
      assert.equal(await background(cell(slab, 'pw')), emptyCell)
      await price('Материалы', 'Арматура А500С d12')
      assert.deepEqual(await incomplete(), ['work'], 'материалы расценены все')
      await price('Работы', 'Устройство монолитной плиты')
      await price('Работы', 'Армирование плиты')
      assert.deepEqual(await incomplete(), [])

      const conditions = page.locator('.bid-conditions')
      await conditions.locator('summary').click()
      assert.deepEqual(await conditions.locator(':scope > ul > li').allTextContents(),
        ['Гарантийное удержание в размере 5 % (Пять процентов)', 'Гарантия на материалы/оборудование 60 мес.'])
      const notes = conditions.getByRole('region', { name: 'Примечания из ВОР' })
      assert.equal(await notes.locator('p').textContent(), 'В единичных расценках должно быть учтено')
      assert.deepEqual(await notes.locator('li').evaluateAll((els) => els.map((li) => [...li.children].map((el) => el.textContent))),
        [['1.', 'Доставка и разгрузка материалов до места работ.'], ['2.', 'Вывоз строительного мусора.']])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('ошибка цен снабжения — красным из токена, и в тёмной теме', async () => {
    for (const theme of ['light', 'dark']) {
      const init = theme === 'dark' ? () => localStorage.setItem('theme', 'dark') : null
      const { page, errors, close } = await open('&supply=granted', undefined, { init })
      try {
        await joinAndRead(page)
        await page.evaluate(() => { window.__fakeRpc.bid_supply_take = () => ({ data: null, error: { code: '57014', message: 'сервер не ответил' } }) })
        await page.getByRole('button', { name: /^Взять для позиций без цены/ }).click()
        const note = page.locator('.bid-supply-note.is-error')
        await note.waitFor()
        assert.equal(await note.evaluate((el) => getComputedStyle(el).color), await paint(page, 'var(--danger-color)'), theme)
        assert.deepEqual(errors.filter((m) => !/сервер не ответил/.test(m)), [])
      } finally {
        await close()
      }
    }
  })

  it('телефон 390: «КП», «Материалы» и «Работы» — не ниже 40 px, в каком бы порядке ни подключились стили', async () => {
    const { page, errors, close } = await open('', { width: 390, height: 900 })
    try {
      await joinAndRead(page)
      const check = async (order) => {
        const heights = await page.locator('.bid-tools [role="tab"]').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)))
        assert.equal(heights.length, 3)
        assert.ok(heights.every((h) => h >= 40), `${order}: ${heights}`)
      }
      await check('как подключились')
      // Стили переключателя подключает сам TenderSubTabs, и порядок файлов ничем не обещан: переносим их в конец.
      await page.evaluate(() => document.head.append(document.querySelector('style[data-vite-dev-id$="/TenderSubTabs.css"]')))
      await check('стили переключателя — последними')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // Подсказки на сенсорном экране нет: в раскрытой позиции примечание видно целиком.
  it('телефон 390: длинное «Примечание» позиции в «КП» — целиком, с переносами книги', async () => {
    const { page, errors, close } = await open('', { width: 390, height: 900 })
    try {
      await joinAndRead(page)
      await bidTab(page, 'КП').click()
      const position = page.locator('.bid-kp-table .vor-list > li', { hasText: 'Арматура А500С d12' }).first()
      await position.locator('.vor-row-main').click()
      const note = position.locator('.bid-kp-note')
      await note.waitFor()
      const [full, visible] = await note.evaluate((el) => [el.scrollHeight, el.clientHeight])
      assert.equal(full, visible, `обрезано: ${visible} из ${full} px`)
      const shown = await note.innerText()
      assert.equal(shown.split('\n').length, 5, `переносы книги: ${JSON.stringify(shown)}`)
      // Последние слова — внутри видимой части примечания.
      assert.ok(await note.evaluate((el) => {
        const node = el.firstChild
        const range = document.createRange()
        range.setStart(node, node.length - 'после приёмки'.length)
        range.setEnd(node, node.length)
        const words = range.getBoundingClientRect()
        return words.height > 0 && words.bottom <= el.getBoundingClientRect().bottom + 1
      }), 'последние слова видны')
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('сенсорный планшет 1024: в таблице «КП» длинное «Примечание» — целиком, с переносами книги', async () => {
    const { page, errors, close } = await open('', { width: 1024, height: 768 }, { touch: true })
    try {
      assert.ok(await page.evaluate(() => matchMedia('(hover: none)').matches), 'контекст без наведения')
      await joinAndRead(page)
      await bidTab(page, 'КП').click()
      const note = page.locator('.bid-kp-table tbody tr', { hasText: 'Арматура А500С d12' }).first().locator('.bid-kp-note')
      await note.waitFor()
      const [full, visible] = await note.evaluate((el) => [el.scrollHeight, el.clientHeight])
      assert.equal(full, visible, `обрезано: ${visible} из ${full} px`)
      assert.equal((await note.innerText()).split('\n').length, 5, 'переносы книги')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // На телефоне ведомости свёрнуты под кнопку, в строке видны «с ценой» и «Итого» — без прокрутки вбок.
  it('телефон: сводка ВОР — «Объединённый ВОР» с суммой, ведомости раскрываются кнопкой; всё в пределах экрана, страница вбок не прокручивается', async () => {
    const { page, errors, close } = await open('&bidFiles=1', { width: 390, height: 900 })
    try {
      await openTender(page, 857)
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      const more = page.getByRole('button', { name: 'Выбрать ведомость: 2' })
      await more.waitFor({ timeout: 60000 })
      const row = vorRow(page, 'ВОР паркинга')
      assert.equal(await row.isVisible(), false, 'ведомости свёрнуты')
      const within = async (locator, name) => {
        for (const el of await locator.all()) {
          const box = await el.boundingBox()
          assert.ok(box && box.x >= 0 && box.x + box.width <= 390, `${name} в пределах экрана: ${JSON.stringify(box)}`)
        }
      }
      const shown = (scope) => scope.locator('.bid-sum').evaluateAll((els) => els.filter((e) => e.getClientRects().length).map((e) => e.innerText.replace(/\s+/g, ' ').trim()))
      assert.deepEqual(await shown(vorTotal(page)), ['с ценой 0 из 4', 'Итого, ₽ —'])
      await within(vorTotal(page).locator('.bid-sum:visible, button'), 'строка «Объединённый ВОР»')
      await within(page.getByRole('button', { name: 'Подтвердить' }), 'кнопка «Подтвердить»')

      await more.click()
      assert.equal(await row.isVisible(), true)
      assert.equal((await shown(row)).length, 2, 'у ведомости — те же две величины с подписями')
      await within(row.locator('.bid-sum:visible, button'), 'строка ведомости')
      await page.getByRole('button', { name: 'Свернуть ведомости' }).click()
      assert.equal(await row.isVisible(), false)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'страница вбок не прокручивается')
      assert.equal(await page.locator('.bid-vs-wrap').evaluate((e) => e.scrollWidth - e.clientWidth), 0, 'сводка — без прокрутки вбок')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // Расценить все четыре позиции № 857 по 1000 (листы «Материалы» и «Работы»).
  const priceAll = async (page, skip = []) => {
    for (const [sheet, names] of [['Материалы', ['Бетон В25 W8', 'Арматура А500С d12']], ['Работы', ['Устройство монолитной плиты', 'Армирование плиты']]]) {
      await bidTab(page, sheet).click()
      for (const name of names) {
        if (skip.includes(name)) continue
        const input = page.locator('.bid-vor tbody tr', { hasText: name }).locator('.bid-money-input')
        await input.fill('1000')
        await input.press('Tab')
      }
    }
  }
  const joinAndRead = async (page) => {
    await openTender(page, 857)
    await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
    await bidCount(page, 'Материалы', 2).waitFor({ timeout: 60000 })
  }
  const kpDialog = (page) => page.getByRole('dialog', { name: 'Как отправить КП' })
  // Поле с ценой в фокусе показывает «сырое» число (перерисовка сбрасывает выделение): сначала фокус, потом набор поверх.
  const retype = async (page, input, value) => {
    await input.focus()
    await page.waitForTimeout(100)
    await input.fill(value)
  }

  // Решения владельца 24.12.2026: «Подтвердить» — при всех ценах и анкете; окно открывается само и при каждом входе во вкладку, пока КП
  // не подтверждено; значки «заполненное КП» — после подтверждения; правка цены его снимает.
  it('подтверждение КП: окно при 100 %, закрытие Escape и подложкой, повторный вход; после подтверждения — значки и дата, правка цены снимает', async () => {
    const { page, errors, close } = await open('&formDone=1')
    try {
      await joinAndRead(page)
      const summary = page.locator('.bid-vs-wrap')
      const confirm = summary.getByRole('button', { name: 'Подтвердить' })
      await page.locator('.kp-left', { hasText: 'без цены 4' }).waitFor({ state: 'attached' }) // на широком экране — подсказкой у кнопки
      assert.match(await page.locator('.kp-confirm').getAttribute('title'), /без цены 4/)
      assert.equal(await confirm.isDisabled(), true)
      assert.equal(await summary.getByRole('button', { name: /заполненное КП/i }).count(), 0)
      // Путь КП — четыре шага строкой над сводкой: анкета заполнена, цен нет; «Подтвердить» — только в строке «Объединённый ВОР».
      assert.deepEqual(await stepKeys(page), ['price', 'anketa', 'confirm', 'mail'], 'шаги видны всегда')
      assert.deepEqual(await stepKeys(page, 'li.is-done'), ['anketa'])
      assert.deepEqual(await stepKeys(page, 'li[aria-current="step"]'), ['price'])
      assert.match(await text(step(page, 'price')), /0 из 4/)
      assert.match(await text(step(page, 'confirm')), /после шагов 1 и 2/)
      assert.equal(await page.locator('.kp-line').getByRole('button', { name: 'Подтвердить' }).count(), 0)
      assert.match(await step(page, 'mail').getByRole('link', { name: 'tender.osp@su10.ru' }).getAttribute('href'), /^mailto:tender\.osp@su10\.ru\?subject=/)
      assert.equal(await kpDialog(page).count(), 0)
      // «Инструкции» — кнопкой в шапке тендера (решение 28.12.2026), «?» в строке шагов нет. Открытые до расценки и закрытые, они не
      // отменяют самооткрытия окна при 100 %.
      const how = page.locator('.tsc-head').getByRole('button', { name: 'Инструкции' })
      assert.equal(await page.getByRole('button', { name: 'Как отправить КП' }).count(), 0)
      await how.click()
      await kpDialog(page).getByRole('button', { name: 'Закрыть' }).last().click()
      await kpDialog(page).waitFor({ state: 'detached' })

      await priceAll(page)
      const dialog = kpDialog(page)
      await dialog.waitFor({ timeout: 15000 })
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' })
      await page.waitForTimeout(500)
      assert.equal(await dialog.count(), 0, 'закрытое в этом заходе само не открывается')
      // Ушли в пакет и вернулись — окно снова; на пакете его нет; щелчок по подложке закрывает.
      await tabCard(page, 'package').click()
      assert.equal(await dialog.count(), 0)
      await tabCard(page, 'offer').click()
      await dialog.waitFor()
      await page.mouse.click(8, 8)
      await dialog.waitFor({ state: 'detached' })
      await how.click()
      assert.deepEqual(await dialog.locator('.kp-steps li').evaluateAll((els) => els.map((el) => el.dataset.step)), ['price', 'anketa', 'confirm', 'mail'], 'в окне — те же шаги')
      await dialog.getByRole('button', { name: 'Закрыть' }).last().click()

      assert.deepEqual(await stepKeys(page, 'li.is-done'), ['price', 'anketa'])
      assert.deepEqual(await stepKeys(page, 'li[aria-current="step"]'), ['confirm'])
      await confirm.click()
      await page.locator('.kp-line [data-step="confirm"].is-done').waitFor({ timeout: 10000 })
      assert.match(await text(step(page, 'confirm')), /\d\d\.\d\d\.\d{4}, \d\d:\d\d/, 'дата — в шаге')
      assert.match(await summary.getByRole('link', { name: 'Написать' }).getAttribute('title'), /^КП подтверждено \d\d\.\d\d\.\d{4}, \d\d:\d\d/)
      const sent = await calls(page, 'bid_kp_confirm')
      assert.equal(sent.length, 1)
      assert.equal(sent[0].p_hashes.length, 4)
      assert.ok(sent[0].p_hashes.every((h) => /^[0-9a-f]{16}$/.test(h)), 'вместо ключей позиций — отпечатки')
      assert.equal(sent[0].p_docs.length, 1, 'ведомости, показанные на странице')
      assert.deepEqual([sent[0].p_priced, sent[0].p_skipped], [sent[0].p_docs, []])
      // Ведомость одна — и значок один: «Скачать заполненное КП» в её строке.
      assert.equal(await summary.locator('button.is-priced').count(), 1)
      assert.equal(await dialog.count(), 0)
      const [file] = await Promise.all([page.waitForEvent('download'), summary.getByRole('button', { name: 'Скачать заполненное КП' }).click()])
      assert.match(file.suggestedFilename(), /ВОР.*\.(xlsx|zip)$/)
      // «Написать» — в строке «Объединённый ВОР»; после щелчка выполнен и последний шаг.
      await page.evaluate(() => document.addEventListener('click', (e) => { if (e.target.closest('a[href^="mailto:"]')) e.preventDefault() }))
      await summary.getByRole('link', { name: 'Написать' }).click()
      await page.locator('.kp-line [data-step="mail"].is-done').waitFor()
      assert.equal(await page.locator('.kp-line li.is-done').count(), 4)
      // Повторный вход после подтверждения окна не открывает.
      await tabCard(page, 'package').click()
      await tabCard(page, 'offer').click()
      await page.waitForTimeout(500)
      assert.equal(await dialog.count(), 0)

      // Правка цены снимает подтверждение — и до, и после ухода с вкладки.
      const input = page.locator('.bid-vor tbody tr', { hasText: 'Армирование плиты' }).locator('.bid-money-input')
      await retype(page, input, '1100')
      await input.press('Tab')
      await summary.getByText('изменились после подтверждения').waitFor()
      await summary.getByRole('button', { name: 'Подтвердить' }).waitFor()
      assert.equal(await summary.getByRole('button', { name: /заполненное КП/i }).count(), 0)
      assert.match(await text(page.locator('.kp-line [data-step="confirm"].is-warn')), /подтвердите снова/)
      assert.deepEqual(await stepKeys(page, 'li.is-done'), ['price', 'anketa'], 'и письмо надо отправить снова')
      await page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 10000 })
      await tabCard(page, 'package').click()
      await tabCard(page, 'offer').click()
      await dialog.waitFor()
      await dialog.getByRole('button', { name: 'Подтвердить КП' }).click()
      await dialog.getByText(/^КП подтверждено /).waitFor({ timeout: 10000 })
      assert.equal((await calls(page, 'bid_kp_confirm')).length, 2)

      // Цена набрана и сразу — в «Мою компанию»: уходя, расценка её дописывает, и по возвращении она на месте.
      await dialog.getByRole('button', { name: 'Закрыть' }).last().click()
      await dialog.waitFor({ state: 'detached' })
      await retype(page, input, '1200')
      await goCompany(page)
      await page.locator('.cab-org').waitFor()
      await page.waitForFunction(() => window.__bidCalls.some((c) => c.fn === 'bid_rates_save' && c.rows.some((r) => r.price === 1200)), null, { timeout: 10000 })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('запись цены не прошла — КП не подтверждается, база не спрашивается', async () => {
    const { page, errors, close } = await open('&formDone=1')
    try {
      await joinAndRead(page)
      await priceAll(page, ['Армирование плиты'])
      await page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 10000 })
      await page.evaluate(() => { window.__fakeRpc.bid_rates_save = () => ({ data: null, error: { code: '57014', message: 'сервер не ответил' } }) })
      const input = page.locator('.bid-vor tbody tr', { hasText: 'Армирование плиты' }).locator('.bid-money-input')
      await input.fill('1000')
      await input.press('Tab')
      const dialog = kpDialog(page)
      await dialog.waitFor({ timeout: 15000 })
      await dialog.getByRole('button', { name: 'Подтвердить КП' }).click()
      await dialog.getByRole('alert').filter({ hasText: 'не все цены записались' }).waitFor({ timeout: 20000 })
      assert.deepEqual(await calls(page, 'bid_kp_confirm'), [])
      assert.deepEqual(errors.filter((m) => !/сервер не ответил/.test(m)), [])
    } finally {
      await close()
    }
  })

  it('ведомость не скачалась — подтверждения нет; без позиций — подтвердить можно, про неё сказано', async () => {
    for (const kind of ['missing', 'empty']) {
      const { page, errors, close } = await open(`&formDone=1&vor2=${kind}`)
      try {
        await joinAndRead(page)
        await priceAll(page)
        const summary = page.locator('.bid-vs-wrap')
        if (kind === 'missing') {
          await page.locator('.kp-left', { hasText: 'не загрузилась' }).waitFor({ state: 'attached', timeout: 30000 })
          assert.equal(await summary.getByRole('button', { name: 'Подтвердить' }).isDisabled(), true)
          await page.waitForTimeout(800)
          assert.equal(await kpDialog(page).count(), 0)
        } else {
          await kpDialog(page).waitFor({ timeout: 30000 })
          await page.keyboard.press('Escape')
          await summary.getByText('Ведомость «ВОР кровли» не разобрана и в КП не вошла.').waitFor()
          assert.equal(await summary.getByRole('button', { name: 'Подтвердить' }).isDisabled(), false)
          // То же — в окне, и после подтверждения: пометка не пропадает, в базу ушли показанные ведомости и невошедшая.
          const dialog = kpDialog(page)
          await page.getByRole('button', { name: 'Инструкции' }).click()
          await dialog.getByText('Ведомость «ВОР кровли» не разобрана и в КП не вошла.').waitFor()
          await dialog.getByRole('button', { name: 'Подтвердить КП' }).click()
          await dialog.getByText(/^КП подтверждено /).waitFor({ timeout: 10000 })
          await dialog.getByText('Ведомость «ВОР кровли» не разобрана и в КП не вошла.').waitFor()
          await dialog.getByRole('button', { name: 'Закрыть' }).last().click()
          await page.locator('.kp-line [data-step="confirm"].is-done').waitFor()
          await summary.getByText('Ведомость «ВОР кровли» не разобрана и в КП не вошла.').waitFor()
          const [sent] = await calls(page, 'bid_kp_confirm')
          assert.deepEqual(sent.p_skipped, ['doc-vor-bad'])
          assert.equal(sent.p_docs.length, 2)
          assert.equal(sent.p_priced.length, 1)
          assert.ok(!sent.p_priced.includes('doc-vor-bad'))
        }
        assert.deepEqual(errors.filter((m) => !/кровли|vor2|хранилищ|download/i.test(m)), [], kind)
      } finally {
        await close()
      }
    }
  })

  it('закрытый тендер без подтверждения — значки есть, кнопки и окна нет; без функций подтверждения (прежний портал) — как раньше', async () => {
    {
      const { page, errors, close } = await open(routeTo('/contractor?tender=t-fin-second&view=offer'))
      try {
        const summary = page.locator('.bid-vs-wrap')
        await summary.getByText('КП не подтверждено').waitFor({ timeout: 120000 })
        await summary.getByRole('button', { name: 'Скачать заполненное КП' }).waitFor({ timeout: 30000 })
        assert.equal(await summary.getByRole('button', { name: 'Подтвердить' }).count(), 0)
        assert.deepEqual(await stepKeys(page), ['confirm', 'mail'], 'расценивать и заполнять уже нельзя')
        assert.match(await text(step(page, 'confirm')), /не подтверждено/)
        assert.equal(await page.locator('.kp-line [aria-current]').count(), 0, 'текущего шага нет')
        assert.equal(await kpDialog(page).count(), 0)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
    {
      const { page, errors, close } = await open('&formDone=1&kp=none')
      try {
        await joinAndRead(page)
        const summary = page.locator('.bid-vs-wrap')
        await summary.getByRole('button', { name: 'Скачать все расценённые ВОР' }).waitFor({ timeout: 30000 })
        assert.equal(await summary.locator('button.is-priced').count(), 1, 'ведомость одна — и значок один')
        await priceAll(page)
        await page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 10000 })
        await page.waitForTimeout(500)
        assert.equal(await summary.getByRole('button', { name: 'Подтвердить' }).count(), 0)
        assert.equal(await kpDialog(page).count(), 0)
        assert.deepEqual(await stepKeys(page), ['price', 'anketa', 'mail'], 'шага «Подтвердить КП» нет')
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
  })

  it('телефон: подтверждённое КП — значки и «Написать» в пределах экрана; панель снизу открывает окно с шагами и датой', async () => {
    const { page, errors, close } = await open('&formDone=1&kpDone=1', { width: 390, height: 900 })
    try {
      await joinAndRead(page)
      const summary = page.locator('.bid-vs-wrap')
      await summary.getByRole('link', { name: 'Написать' }).waitFor({ timeout: 30000 })
      for (const button of await page.locator('.bid-vs-wrap button.is-priced:visible, .bid-vs-wrap a, .kp-bar button, .kp-bar a').all()) {
        const box = await button.boundingBox()
        assert.ok(box && box.x >= 0 && box.x + box.width <= 390, `в пределах экрана: ${JSON.stringify(box)}`)
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0)
      assert.equal(await page.locator('.kp-line').count(), 0, 'строки шагов на телефоне нет — вместо неё панель')
      const bar = page.locator('.kp-bar')
      assert.match(await text(bar), /Шаг 4 из 4 Зафиксировать письмом/)
      await bar.locator('.kp-bar-main').click()
      await kpDialog(page).getByText(/^КП подтверждено /).waitFor()
      const box = await kpDialog(page).boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= 390, `окно во всю ширину: ${JSON.stringify(box)}`)
      assert.ok(Math.abs(box.y + box.height - 900) < 1, 'окно — панелью у нижнего края')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('телефон: панель ведёт по шагам — «К пустой» ставит курсор в цену, при вводе панель прячется, «К кнопке» ставит фокус на «Подтвердить»', async () => {
    const { page, errors, close } = await open('&formDone=1', { width: 390, height: 844 })
    try {
      await joinAndRead(page)
      const bar = page.locator('.kp-bar')
      assert.match(await text(bar), /Шаг 1 из 4 Расценить ВОР/)
      const fixed = await bar.boundingBox()
      assert.ok(Math.abs(fixed.y + fixed.height - 844) < 1, `панель у нижнего края экрана: ${JSON.stringify(fixed)}`)
      const focusedPrice = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') || '')
      await bar.getByRole('button', { name: 'К пустой' }).click()
      await page.waitForFunction(() => document.activeElement?.classList.contains('bid-money-input'))
      assert.match(await focusedPrice(), /^Цена за единицу: /)
      assert.equal(await bar.isVisible(), false, 'пока вводят цену, панель не занимает место над клавиатурой')
      const field = await page.evaluate(() => { const r = document.activeElement.getBoundingClientRect(); return { top: r.top, bottom: r.bottom } })
      assert.ok(field.top >= 0 && field.bottom <= 844, `поле на виду: ${JSON.stringify(field)}`)

      // Материалы расценены — «К пустой» переходит к работам.
      for (const name of ['Бетон В25 W8', 'Арматура А500С d12']) {
        const input = page.getByRole('textbox', { name: `Цена за единицу: ${name}` })
        await input.fill('1000')
        await input.press('Tab')
      }
      await page.evaluate(() => document.activeElement?.blur())
      assert.match(await text(bar), /Шаг 1 из 4/)
      await bar.getByRole('button', { name: 'К пустой' }).click()
      await page.waitForFunction(() => /Цена за единицу: (Устройство|Армирование)/.test(document.activeElement?.getAttribute('aria-label') || ''))
      assert.equal(await bidTab(page, 'Работы').getAttribute('aria-selected'), 'true')
      for (const name of ['Устройство монолитной плиты', 'Армирование плиты']) {
        const input = page.getByRole('textbox', { name: `Цена за единицу: ${name}` })
        await input.fill('1000')
        await input.press('Tab')
      }
      // Всё расценено и заполнено — окно открылось само; закрываем и идём кнопкой панели.
      await kpDialog(page).waitFor({ timeout: 15000 })
      await kpDialog(page).getByRole('button', { name: 'Закрыть' }).last().click()
      await kpDialog(page).waitFor({ state: 'detached' })
      await page.evaluate(() => document.activeElement?.blur())
      assert.match(await text(bar), /Шаг 3 из 4 Подтвердить КП/)
      await bar.getByRole('button', { name: 'К кнопке' }).click()
      await page.waitForFunction(() => document.activeElement?.hasAttribute('data-kp-confirm'))
      assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Подтвердить')
      assert.deepEqual(await calls(page, 'bid_kp_confirm'), [], 'сама панель ничего не подтверждает')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('запись цен идёт дольше обычного — «Подтвердить» дожидается её, а не отказывает', async () => {
    const { page, errors, close } = await open('&formDone=1')
    try {
      await joinAndRead(page)
      await priceAll(page, ['Армирование плиты'])
      await page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 10000 })
      await page.evaluate(() => {
        const real = window.__fakeRpc.bid_rates_save
        window.__fakeRpc.bid_rates_save = (args) => new Promise((resolve) => { window.__release = () => resolve(real(args)) })
      })
      const input = page.locator('.bid-vor tbody tr', { hasText: 'Армирование плиты' }).locator('.bid-money-input')
      await input.fill('1000')
      await input.press('Tab')
      const dialog = kpDialog(page)
      await dialog.waitFor({ timeout: 15000 })
      await dialog.getByRole('button', { name: 'Подтвердить КП' }).click()
      await page.waitForTimeout(6500)
      assert.equal(await dialog.getByRole('alert').count(), 0, 'отказа нет — запись ещё идёт')
      assert.equal(await dialog.getByRole('button', { name: 'Подтверждаем…' }).isDisabled(), true)
      assert.deepEqual(await calls(page, 'bid_kp_confirm'), [])
      await page.evaluate(() => window.__release())
      await dialog.getByText(/^КП подтверждено /).waitFor({ timeout: 10000 })
      assert.equal((await calls(page, 'bid_kp_confirm')).length, 1)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('отметка есть, а позиций без цены прибавилось — «подтвердите снова»; в закрытом тендере устаревшее подтверждение — «… · устарело»', async () => {
    {
      // Отметка действует по базе (тот же набор файлов), а цен у позиций нет.
      const { page, errors, close } = await open('&formDone=1&kpDone=1&unpriced=1')
      try {
        await joinAndRead(page)
        const summary = page.locator('.bid-vs-wrap')
        await summary.getByText('Отдел обновил ВОР — проверьте цены и подтвердите КП снова').waitFor({ timeout: 30000 })
        assert.equal(await summary.getByText('изменились после подтверждения').count(), 0, 'подрядчик ничего не правил')
        assert.equal(await summary.getByRole('link', { name: 'Написать' }).count(), 0)
        assert.equal(await page.locator('.kp-line [data-step="confirm"].is-done').count(), 0)
        assert.equal(await summary.getByRole('button', { name: 'Подтвердить' }).isDisabled(), true)
        assert.equal(await summary.getByRole('button', { name: /заполненное КП/i }).count(), 0)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
    {
      // База говорит «устарело» по анкете и по ВОР — причины названы.
      const { page, errors, close } = await open('&formDone=1&kpDone=1')
      try {
        await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
        await page.evaluate(() => { window.__fakeKp['t-open'].stale_form = true })
        await joinAndRead(page)
        const summary = page.locator('.bid-vs-wrap')
        await summary.getByText('В анкете появились новые поля — заполните и подтвердите КП снова').waitFor({ timeout: 30000 })
        assert.equal(await summary.getByText(/Отдел обновил ВОР|изменились после подтверждения/).count(), 0)
        // Всё расценено и заполнено, а КП надо подтвердить снова — окно открывается само; закрываем.
        await kpDialog(page).waitFor({ timeout: 15000 })
        await page.keyboard.press('Escape')
        await kpDialog(page).waitFor({ state: 'detached' })
        await page.evaluate(() => { Object.assign(window.__fakeKp['t-open'], { stale_form: false, stale_vor: true }) })
        await tabCard(page, 'package').click()
        await goTenders(page)
        await openTender(page, 857)
        await openOffer(page)
        await summary.getByText('Отдел обновил ВОР — проверьте цены и подтвердите КП снова').waitFor({ timeout: 30000 })
        assert.equal(await summary.getByText('появились новые поля').count(), 0)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
    {
      const { page, errors, close } = await open()
      try {
        await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
        await page.evaluate(() => { window.__fakeKp['t-fin-second'] = { confirmed_at: '2026-10-28T12:40:00Z', items: 4, reset_at: null, stale_vor: true } })
        await listTab(page, 'Завершённые').click()
        await openTender(page, 641)
        await openOffer(page)
        const summary = page.locator('.bid-vs-wrap')
        await summary.getByText('· устарело').waitFor({ timeout: 60000 })
        assert.match(await text(summary), /подтверждено 28\.10\.2026, \d\d:\d\d · устарело/)
        assert.match(await text(step(page, 'confirm')), /28\.10\.2026, \d\d:\d\d · устарело/)
        assert.equal(await summary.getByText('КП не подтверждено').count(), 0)
        assert.equal(await summary.getByRole('button', { name: 'Подтвердить' }).count(), 0)
        assert.equal(await kpDialog(page).count(), 0)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
  })

  it('отметка не прочиталась — это не «прежний портал»: «Не загрузилось» и «Повторить»', async () => {
    const { page, errors, close } = await open('&formDone=1')
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      await page.evaluate(() => {
        window.__kpStateReal = window.__fakeRpc.bid_kp_state
        window.__fakeRpc.bid_kp_state = () => ({ data: null, error: { code: '57014', message: 'сервер не ответил' } })
      })
      await joinAndRead(page)
      const summary = page.locator('.bid-vs-wrap')
      await summary.getByText('Не загрузилось').waitFor({ timeout: 30000 })
      assert.equal(await summary.getByRole('button', { name: 'Подтвердить' }).count(), 0)
      assert.match(await text(page.locator('.kp-line [data-step="confirm"].is-warn')), /не загрузилось/)
      assert.equal(await summary.getByRole('button', { name: /заполненное КП|расценённые ВОР|Расценённый ВОР/i }).count(), 0, 'значки — после подтверждения')
      const note = page.getByRole('alert').filter({ hasText: 'Состояние подтверждения КП не загрузилось' })
      await page.evaluate(() => { window.__fakeRpc.bid_kp_state = window.__kpStateReal })
      await note.getByRole('button', { name: 'Повторить' }).click()
      await summary.getByRole('button', { name: 'Подтвердить' }).waitFor({ timeout: 10000 })
      assert.equal(await note.count(), 0)
      assert.deepEqual(errors.filter((m) => !/сервер не ответил|Подтверждение КП/.test(m)), [])
    } finally {
      await close()
    }
  })

  it('анкета не заполнена — в шаге и в окне это ссылка в «Мою компанию» → «Для тендера», в подсказке кнопки — текстом; карточка компании не читается — анкета на месте', async () => {
    const { page, errors, close } = await open('&cardFail=1')
    try {
      await joinAndRead(page)
      await priceAll(page)
      const link = step(page, 'anketa').getByRole('link')
      await link.waitFor()
      assert.match(await text(link), /^осталось \d+ пол/)
      const confirm = page.locator('.bid-vs-wrap').getByRole('button', { name: 'Подтвердить' })
      assert.equal(await confirm.isDisabled(), true)
      // Чего не хватает — в подсказке кнопки и в её описании для диктора; невидимой ссылки, ловящей фокус, там нет.
      assert.match(await page.locator('.kp-confirm').getAttribute('title'), /анкета — не заполнено/)
      const hint = await confirm.getAttribute('aria-describedby')
      assert.match(await page.evaluate((id) => document.getElementById(id).textContent, hint), /анкета — не заполнено/)
      assert.equal(await page.locator('.bid-vs-wrap .kp-left a').count(), 0)
      await page.getByRole('button', { name: 'Инструкции' }).click()
      await kpDialog(page).getByRole('link', { name: /^анкета — не заполнено/ }).click()
      await page.getByRole('heading', { name: /^Для тендера № 857/ }).waitFor({ timeout: 30000 })
      assert.equal(await kpDialog(page).count(), 0)
      // Карточка не прочиталась — плашка на месте раздела «Компания», остальное нарисовано.
      await page.getByRole('alert').filter({ hasText: 'Сведения о компании не загрузились: Сбой чтения карточки' }).waitFor()
      await page.getByRole('heading', { name: 'Учётная запись' }).waitFor()
      await page.getByRole('link', { name: /Вернуться к тендеру № 857/ }).click()
      await page.locator('.bid-ws').waitFor({ timeout: 30000 })
      // И ссылка шага.
      await link.click()
      await page.getByRole('heading', { name: /^Для тендера № 857/ }).waitFor()
      assert.deepEqual(errors.filter((m) => !/Сбой чтения карточки/.test(m)), [])
    } finally {
      await close()
    }
  })

  it('карточка компании не читается: поля из карточки — только чтение, остальные поля о компании заполняются', async () => {
    const { page, errors, close } = await open('&cardFail=1&formLinks=1')
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      await goCompany(page)
      const section = page.locator('.cab-section', { has: page.getByRole('heading', { name: 'Для анкеты тендеров' }) })
      const row = (label) => section.locator('.cab-org-row', { hasText: label })
      for (const label of ['Наименование контрагента', 'Ставка НДС', 'Ссылка на сайт компании']) {
        await row(label).getByText('сведения карточки не загрузились').waitFor({ timeout: 30000 })
        assert.equal(await row(label).locator('input, textarea, select').count(), 0, label)
      }
      assert.equal(await section.getByText('в карточке компании не указано').count(), 0)
      assert.equal(await row('Наличие СРО').locator('textarea').count(), 1, 'поле без связи с карточкой — как раньше')
      assert.deepEqual(await calls(page, 'bid_company_save'), [])
      assert.deepEqual(errors.filter((m) => !/Сбой чтения карточки/.test(m)), [])
    } finally {
      await close()
    }
  })

  // Карточка не прочиталась — это не «в карточке пусто»: ответы «Моей компании» на её поля не должны переписать анкету тендера.
  it('карточка компании не читается: её поля в анкете не переписываются и КП не подтверждается; «Повторить» возвращает обычную работу', async () => {
    const { page, errors, close } = await open('&cardFail=1&formLinks=1&companyStale=1&kpDone=1')
    try {
      await joinAndRead(page)
      const formSaves = () => calls(page, 'bid_form_save')
      // Ответ о компании без связи с карточкой («Наличие СРО») записывается в анкету как обычно — по этой записи видно, что сверка прошла.
      await page.waitForFunction(() => window.__bidCalls.some((c) => c.fn === 'bid_form_save'), null, { timeout: 30000 })
      assert.deepEqual((await formSaves()).map((c) => c.answers), [{ 'f-sro': 'да, 500 000 ₽' }])
      const stored = () => page.evaluate(() => Object.fromEntries(Object.entries(window.__fakeDb.tender_bid_forms
        .find((f) => f.tender_id === 't-open' && f.counterparty_id === 'cp-alpha').answers).map(([k, v]) => [k, v.value])))
      const answers = await stored()
      assert.deepEqual([answers['f-name'], answers['f-vat'], answers['f-site']], ['ООО Альфа', '22 %', undefined])

      // Понятное состояние: плашка с повтором; подтвердить нельзя, а цены вводятся и пишутся.
      const note = page.locator('.bid-ws .bid-note', { hasText: 'Сведения о компании не загрузились' })
      await note.getByRole('button', { name: 'Повторить' }).waitFor()
      const confirm = page.locator('.bid-vs-wrap').getByRole('button', { name: 'Подтвердить' })
      await confirm.waitFor()
      assert.equal(await confirm.isDisabled(), true)
      assert.equal(await page.locator('.kp-confirm').getAttribute('title'), 'Сведения о компании не загрузились')
      await bidTab(page, 'Материалы').click()
      const price = page.locator('.bid-vor tbody tr', { hasText: 'Бетон В25 W8' }).locator('.bid-money-input')
      await retype(page, price, '1500')
      await price.press('Tab')
      await page.waitForFunction(() => window.__bidCalls.some((c) => c.fn === 'bid_rates_save' && c.rows.some((r) => r.price === 1500)), null, { timeout: 10000 })
      assert.equal(await confirm.isDisabled(), true)
      assert.equal((await calls(page, 'bid_kp_confirm')).length, 0)

      // Связь восстановилась: «Повторить» читает карточку, в анкету дописывается её поле без значения в карточке — и КП подтверждается.
      await page.evaluate(() => { window.__fakeRpc.contractor_org_card = window.__cardRpc })
      await note.getByRole('button', { name: 'Повторить' }).click()
      await page.waitForFunction(() => window.__bidCalls.filter((c) => c.fn === 'bid_form_save').length === 2, null, { timeout: 30000 })
      assert.deepEqual((await formSaves()).at(-1).answers, { 'f-site': 'alpha.ru' })
      await kpDialog(page).getByRole('button', { name: 'Подтвердить' }).click()
      await page.waitForFunction(() => window.__fakeKp['t-open'].reset_at === null, null, { timeout: 30000 })
      assert.equal((await calls(page, 'bid_kp_confirm')).length, 1)
      assert.equal(await note.count(), 0)
      assert.equal((await stored())['f-vat'], '22 %')
      assert.deepEqual(errors.filter((m) => !/Сбой чтения карточки/.test(m)), [])
    } finally {
      await close()
    }
  })

  // Ни одно поле анкеты не связано с карточкой — её сбой расценке и подтверждению не мешает.
  it('карточка компании не читается, а в анкете нет её полей: КП подтверждается как обычно', async () => {
    const { page, errors, close } = await open('&cardFail=1&formDone=1')
    try {
      await joinAndRead(page)
      await priceAll(page)
      await kpDialog(page).getByRole('button', { name: 'Подтвердить' }).click()
      await page.waitForFunction(() => window.__fakeKp['t-open']?.confirmed_at, null, { timeout: 30000 })
      assert.equal(await page.locator('.bid-ws .bid-note', { hasText: 'Сведения о компании не загрузились' }).count(), 0)
      assert.deepEqual(errors.filter((m) => !/Сбой чтения карточки/.test(m)), [])
    } finally {
      await close()
    }
  })

  // Расценка с непрочитанными сведениями о компании: плашка с повтором и кнопка подтверждения; анкета № 857 организации в «базе».
  const companyNote = (page) => page.locator('.bid-ws .bid-note', { hasText: 'Сведения о компании не загрузились' })
  const confirmButton = (page) => page.locator('.bid-vs-wrap').getByRole('button', { name: 'Подтвердить' })
  const companySection = (page, name) => page.locator('.cab-section', { has: page.getByRole('heading', { name, exact: true }) })
  const storedForm = (page) => page.evaluate(() => Object.fromEntries(Object.entries(window.__fakeDb.tender_bid_forms
    .find((f) => f.tender_id === 't-open' && f.counterparty_id === 'cp-alpha').answers).map(([k, v]) => [k, v.value])))
  const confirmBlocked = async (page) => {
    await companyNote(page).getByRole('button', { name: 'Повторить' }).waitFor({ timeout: 30000 })
    // Подсказка кнопки появляется, когда прочитаны цены, анкета и отметка: к этому времени сверка анкеты уже прошла бы.
    await page.locator('.kp-confirm[title="Сведения о компании не загрузились"]').waitFor({ timeout: 30000 })
    assert.equal(await confirmButton(page).isDisabled(), true)
  }
  // Подтверждение снято: в строке ВОР — кнопка «Подтвердить».
  const openStale = async (query) => {
    const view = await open(query)
    await view.page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
    await view.page.evaluate(() => { window.__fakeKp['t-open'].reset_at = '2026-10-29T00:00:00Z' })
    await joinAndRead(view.page)
    return view
  }
  const restoreAndConfirm = async (page) => {
    await page.evaluate(() => {
      delete window.__fakeErrors.bid_company_answers
      if (window.__cardRpc) window.__fakeRpc.contractor_org_card = window.__cardRpc
    })
    await companyNote(page).getByRole('button', { name: 'Повторить' }).click()
    // Карточка и ответы приходят порознь: сведения могут записаться одной записью или двумя.
    await page.waitForFunction(() => {
      const saved = Object.assign({}, ...window.__bidCalls.filter((c) => c.fn === 'bid_form_save').map((c) => c.answers))
      return 'f-sro' in saved && 'f-site' in saved
    }, null, { timeout: 30000 })
    assert.deepEqual(Object.assign({}, ...(await calls(page, 'bid_form_save')).map((c) => c.answers)), { 'f-sro': 'да, 500 000 ₽', 'f-site': 'alpha.ru' })
    await kpDialog(page).getByRole('button', { name: 'Подтвердить' }).click()
    await page.waitForFunction(() => window.__fakeKp['t-open'].reset_at === null, null, { timeout: 30000 })
    assert.equal((await calls(page, 'bid_kp_confirm')).length, 1)
    assert.equal(await companyNote(page).count(), 0)
    const answers = await storedForm(page)
    assert.deepEqual([answers['f-vat'], answers['f-sro'], answers['f-site']], ['22 %', 'да, 500 000 ₽', 'alpha.ru'])
  }
  const companyErrors = (errors) => errors.filter((m) => !/Сбой чтения|permission denied|Ответы о компании/.test(m))

  // Отказ в доступе к функции называет её в тексте — это не «функции нет».
  it('отказ в доступе к карточке компании — тоже сбой чтения: анкета не переписывается, КП не подтверждается', async () => {
    const { page, errors, close } = await open('&cardFail=denied&formLinks=1&companyStale=1&kpDone=1')
    try {
      await joinAndRead(page)
      await page.waitForFunction(() => window.__bidCalls.some((c) => c.fn === 'bid_form_save'), null, { timeout: 30000 })
      assert.deepEqual((await calls(page, 'bid_form_save')).map((c) => c.answers), [{ 'f-sro': 'да, 500 000 ₽' }])
      await confirmBlocked(page)
      assert.deepEqual(companyErrors(errors), [])
    } finally {
      await close()
    }
  })

  it('не прочитались ни карточка, ни ответы о компании: «Повторить» читает оба, и только потом КП подтверждается', async () => {
    const { page, errors, close } = await openStale('&cardFail=1&answersFail=1&formLinks=1&companyStale=1&kpDone=1')
    try {
      await confirmBlocked(page)
      assert.deepEqual(await calls(page, 'bid_form_save'), [])
      await restoreAndConfirm(page)
      assert.deepEqual(companyErrors(errors), [])
    } finally {
      await close()
    }
  })

  it('не прочитались только ответы о компании: КП ждёт повтора, а в «Моей компании» нечего вписать поверх непрочитанного', async () => {
    const { page, errors, close } = await openStale('&answersFail=1&formLinks=1&companyStale=1&kpDone=1')
    try {
      await confirmBlocked(page)
      assert.deepEqual(await calls(page, 'bid_form_save'), [])
      await step(page, 'anketa').getByRole('link').click()
      const block = page.getByRole('region', { name: /Для тендера № 857/ })
      await block.locator('.cab-org-row').first().waitFor({ timeout: 30000 })
      assert.deepEqual(await block.locator('dt label').allTextContents(), ['Информация о посещении объекта'], 'только поля этого тендера')
      const company = companySection(page, 'Для анкеты тендеров')
      await company.getByRole('button', { name: 'Повторить' }).waitFor()
      assert.equal(await company.locator('input, textarea, select').count(), 0)
      await page.getByRole('link', { name: /Вернуться к тендеру № 857/ }).click()
      await confirmBlocked(page)
      await restoreAndConfirm(page)
      assert.deepEqual(companyErrors(errors), [])
    } finally {
      await close()
    }
  })

  it('«Моя компания» после сбоя: «Повторить» читает карточку и ответы, поля возвращаются', async () => {
    const { page, errors, close } = await open('&cardFail=1&answersFail=1&formLinks=1&companyStale=1')
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      await goCompany(page)
      const card = companySection(page, 'Компания')
      const company = companySection(page, 'Для анкеты тендеров')
      await card.getByRole('button', { name: 'Повторить' }).waitFor({ timeout: 30000 })
      await company.getByRole('button', { name: 'Повторить' }).waitFor()
      await page.evaluate(() => {
        delete window.__fakeErrors.bid_company_answers
        window.__fakeRpc.contractor_org_card = window.__cardRpc
      })
      await card.getByRole('button', { name: 'Повторить' }).click()
      await company.getByLabel('Наличие СРО').waitFor({ timeout: 30000 })
      await page.locator('.cab-org-linked', { hasText: 'название, ставка НДС' }).waitFor()
      assert.equal(await page.getByRole('button', { name: 'Повторить' }).count(), 0)
      assert.equal(await company.getByLabel('Наличие СРО').inputValue(), 'да, 500 000 ₽')
      assert.deepEqual(companyErrors(errors), [])
    } finally {
      await close()
    }
  })

  // Запись анкеты или ответа о компании: сервер не отвечает (fail), потом снова отвечает (heal).
  const fail = (page, fn) => page.evaluate((name) => {
    window.__real = { ...(window.__real || {}), [name]: window.__fakeRpc[name] }
    window.__fakeRpc[name] = () => ({ data: null, error: { code: '57014', message: 'сервер не ответил' } })
  }, fn)
  const heal = (page, fn) => page.evaluate((name) => { window.__fakeRpc[name] = window.__real[name] }, fn)
  // Карточка отвечает, только когда тест разрешит: пока ждёт — повтор идёт.
  const holdCard = (page) => page.evaluate(() => {
    window.__fakeRpc.contractor_org_card = () => new Promise((resolve) => { window.__releaseCard = () => resolve(window.__cardRpc()) })
  })
  const releaseCard = async (page) => {
    await page.waitForFunction(() => window.__releaseCard, null, { timeout: 30000 })
    await page.evaluate(() => window.__releaseCard())
  }
  // Кнопка повтора, пока читаем: на месте и не нажимается.
  const assertReading = async (scope) => {
    const busy = scope.getByRole('button', { name: 'Читаем…' })
    await busy.waitFor({ timeout: 5000 })
    assert.equal(await busy.isDisabled(), true)
  }

  it('«Моя компания»: «Повторить» не стирает незаписанный ответ о компании и его ошибку, экран сходится с записанным', async () => {
    const { page, errors, close } = await open('&cardFail=1&formLinks=1&companyStale=1')
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      await goCompany(page)
      const card = companySection(page, 'Компания')
      const company = companySection(page, 'Для анкеты тендеров')
      const sro = company.getByLabel('Наличие СРО')
      const failure = company.getByText('Не сохранилось: сервер не ответил')
      await sro.waitFor({ timeout: 30000 })
      await fail(page, 'bid_company_save')
      await sro.fill('да, 900 000 ₽')
      await sro.blur()
      await failure.waitFor()

      await holdCard(page)
      await card.getByRole('button', { name: 'Повторить' }).click()
      await assertReading(card)
      assert.equal(await page.getByText('Загрузка…').count(), 0)
      assert.equal(await sro.inputValue(), 'да, 900 000 ₽')
      assert.equal(await failure.count(), 1)

      await releaseCard(page)
      await page.locator('.cab-org-linked', { hasText: 'название, ставка НДС' }).waitFor()
      assert.equal(await sro.inputValue(), 'да, 900 000 ₽')
      assert.equal(await failure.count(), 1)

      // Связь вернулась: уход из поля дописывает набранное — на экране то же, что в базе.
      await heal(page, 'bid_company_save')
      await sro.focus()
      await sro.blur()
      await company.locator('.cab-org-state.is-saved').waitFor()
      const stored = await page.evaluate(() => window.__fakeDb.bid_company_answers.find((r) => r.counterparty_id === 'cp-alpha').answers['f-sro'].value)
      assert.equal(stored, await sro.inputValue())
      assert.equal(stored, 'да, 900 000 ₽')
      assert.deepEqual(companyErrors(errors), [])
    } finally {
      await close()
    }
  })

  it('«Моя компания»: «Повторить» не стирает незаписанный ответ по тендеру и его ошибку, экран сходится с записанным', async () => {
    const { page, errors, close } = await openStale('&answersFail=1&formLinks=1&companyStale=1&kpDone=1')
    try {
      await confirmBlocked(page)
      await step(page, 'anketa').getByRole('link').click()
      const block = page.getByRole('region', { name: /Для тендера № 857/ })
      const company = companySection(page, 'Для анкеты тендеров')
      const visit = block.getByLabel('Информация о посещении объекта')
      await visit.waitFor({ timeout: 30000 })
      await fail(page, 'bid_form_save')
      await visit.fill('были 30.12')
      await visit.blur()
      await block.getByText('сервер не ответил').waitFor()

      await page.evaluate(() => {
        delete window.__fakeErrors.bid_company_answers
        const held = new Promise((resolve) => { window.__releaseAnswers = resolve })
        window.__fakeHold = ({ table }) => (table === 'bid_company_answers' ? { wait: held } : undefined)
      })
      await company.getByRole('button', { name: 'Повторить' }).click()
      await assertReading(company)
      assert.equal(await visit.inputValue(), 'были 30.12')
      await block.getByText('сервер не ответил').waitFor({ timeout: 5000 })

      await page.evaluate(() => window.__releaseAnswers())
      await company.getByLabel('Наличие СРО').waitFor({ timeout: 30000 })
      assert.equal(await visit.inputValue(), 'были 30.12')
      await block.getByText('сервер не ответил').waitFor({ timeout: 5000 })

      // Связь вернулась: автоповтор дописывает то, что на экране.
      await heal(page, 'bid_form_save')
      await page.waitForFunction(() => window.__fakeDb.tender_bid_forms
        .find((f) => f.tender_id === 't-open' && f.counterparty_id === 'cp-alpha').answers['f-visit']?.value === 'были 30.12', null, { timeout: 90000 })
      assert.equal(await visit.inputValue(), (await storedForm(page))['f-visit'])
      assert.deepEqual(companyErrors(errors), [])
    } finally {
      await close()
    }
  })

  // Всем полям о компании значение даёт карточка — ответы «Моей компании» ничего бы не изменили.
  it('не прочитались только ответы о компании, а все поля о компании — из карточки: КП подтверждается', async () => {
    const { page, errors, close } = await open('&answersFail=1&formLinks=1&companyStale=1&kpDone=1')
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      await page.evaluate(() => {
        window.__fakeKp['t-open'].reset_at = '2026-10-29T00:00:00Z'
        for (const f of window.__fakeDb.bid_form_fields) if (f.id === 'f-sro' || f.id === 'f-site') f.is_active = false
        window.__fakeTouch('bid_form_fields')
      })
      await joinAndRead(page)
      await kpDialog(page).getByRole('button', { name: 'Подтвердить' }).click()
      await page.waitForFunction(() => window.__fakeKp['t-open'].reset_at === null, null, { timeout: 30000 })
      assert.equal(await companyNote(page).count(), 0)
      assert.deepEqual(companyErrors(errors), [])
    } finally {
      await close()
    }
  })

  // Сведения из «Моей компании» не записались в анкету тендера, потом записались: плашки об этом не остаётся.
  const syncNote = (page) => page.locator('.bid-ws .bid-note', { hasText: 'не записались в анкету тендера' })
  const openSyncFailed = async (query) => {
    const view = await open(query)
    await view.page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
    await view.page.evaluate(() => { window.__fakeKp['t-open'].reset_at = '2026-10-29T00:00:00Z' })
    await fail(view.page, 'bid_form_save')
    await joinAndRead(view.page)
    await syncNote(view.page).waitFor({ timeout: 30000 })
    await heal(view.page, 'bid_form_save')
    return view
  }

  it('запись сведений в анкету не прошла, а подтверждение КП её дописало: плашка уходит', async () => {
    const { page, errors, close } = await openSyncFailed('&formLinks=1&companyStale=1&kpDone=1')
    try {
      await kpDialog(page).getByRole('button', { name: 'Подтвердить' }).click()
      await page.waitForFunction(() => window.__fakeKp['t-open'].reset_at === null, null, { timeout: 30000 })
      assert.equal((await storedForm(page))['f-sro'], 'да, 500 000 ₽')
      assert.equal(await syncNote(page).count(), 0)
      assert.deepEqual(companyErrors(errors), [])
    } finally {
      await close()
    }
  })

  it('запись сведений в анкету не прошла, а после «Повторить» прошла: плашка уходит; пока читаем, кнопка не нажимается', async () => {
    const { page, errors, close } = await openSyncFailed('&cardFail=1&formLinks=1&companyStale=1&kpDone=1')
    try {
      await confirmBlocked(page)
      await holdCard(page)
      await companyNote(page).getByRole('button', { name: 'Повторить' }).click()
      await assertReading(companyNote(page))
      assert.equal(await confirmButton(page).isDisabled(), true)
      await releaseCard(page)
      await syncNote(page).waitFor({ state: 'detached', timeout: 30000 })
      assert.equal((await storedForm(page))['f-sro'], 'да, 500 000 ₽')
      assert.equal(await companyNote(page).count(), 0)
      assert.deepEqual(companyErrors(errors), [])
    } finally {
      await close()
    }
  })

  // Нечего ждать: полей о компании в анкете нет, а функции карточки на старой базе нет вовсе.
  it('сбой ответов о компании без её полей в анкете и база без функции карточки расценке не мешают', async () => {
    for (const query of ['&answersFail=1&formDone=1', '&cardFail=missing&formDone=1&formLinks=1']) {
      const { page, errors, close } = await open(query)
      try {
        await joinAndRead(page)
        await priceAll(page)
        await kpDialog(page).getByRole('button', { name: 'Подтвердить' }).click()
        await page.waitForFunction(() => window.__fakeKp['t-open']?.confirmed_at, null, { timeout: 30000 })
        assert.equal(await companyNote(page).count(), 0, query)
        assert.deepEqual(companyErrors(errors), [], query)
      } finally {
        await close()
      }
    }
  })

  it('что изменилось в ВОР: отметки в строках и в сводке, убранное — списком, цену можно перенести; неподтверждённая версия — не в расценке', async () => {
    const { page, errors, close } = await open('&vorChanges=1&heldVor=1')
    try {
      await openTender(page, 857)
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      const summary = page.locator('.bid-vs-wrap')
      // Новая версия, которую отдел не подтвердил: видна, но не расценивается и в итог не входит; позиций не удваивает.
      // Её ждём первой: пока прочитана одна ведомость, сводка — одной строкой, со второй она становится деревом.
      const held = summary.locator('.doc-tree-node', { hasText: 'не входит в итог' })
      await held.waitFor({ timeout: 60000 })
      const changed = vorRow(page, 'ВОР паркинга').locator('.bid-vs-badge.is-changed')
      await changed.waitFor({ timeout: 60000 })
      assert.match(await text(changed), /Отдел обновил ВОР 20\.10\.2026: новых 1 · убрано 1 · изменено 1/)
      assert.equal(await held.locator('.bid-sum').count(), 0, 'сумм у неё нет')
      assert.match(await text(held), /ВОР паркинга изм\.1.*не входит в итог.*ждёт подтверждения отдела/)
      await bidCount(page, 'Материалы', 2).waitFor()
      const concrete = page.locator('.bid-vor tbody tr', { hasText: 'Бетон В25 W8' })
      assert.match(await concrete.locator('.bid-col-vol').textContent(), /130,5/, 'объём только актуальной ведомости')
      assert.match(await text(concrete.locator('.bid-change')), /объём: было 100 м3/)

      await bidTab(page, 'Работы').click()
      assert.match(await text(page.locator('.bid-vor tbody tr', { hasText: 'Армирование плиты' }).locator('.bid-change')), /новая/)
      await page.getByLabel('Изменения ВОР').check()
      assert.equal(await page.locator('.bid-vor tbody tr').count(), 1)

      // Убранное — списком; своя цена убранной позиции — «перенести» на похожую без цены.
      const removed = page.locator('details.bid-removed', { hasText: 'Убрано из ВОР' })
      assert.match(await text(removed), /Демонтаж опалубки/)
      assert.match(await text(removed), /ваша цена 15 000,00 ₽/)
      await removed.getByRole('button', { name: /перенести на «Армирование плиты, т»/ }).click()
      await page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 10000 })
      const rows = (await calls(page, 'bid_rates_save')).flatMap((c) => c.rows)
      assert.deepEqual(rows.map((r) => [r.name, r.price]).sort((x, y) => x[0].localeCompare(y[0], 'ru')),
        [['Армирование плиты', 15000], ['Армирование плиты перекрытия', null]], 'цена — на похожую позицию, у убранной — снята')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('цены снабжения без разрешения: просьба скрыта (решение 24.12.2026 № 6)', async () => {
    // Открыть «Отправку КП» № 857 и дождаться чтения разрешения и кадра после него — иначе «0 блоков» мог бы значить «ещё не дорисовано».
    const openSupply = async (query) => {
      const view = await open(query)
      const { page } = view
      await openTender(page, 857)
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      await bidCount(page, 'Материалы', 2).waitFor({ timeout: 60000 })
      await page.waitForFunction(() => window.__supabaseStats.requests.some((r) => r.table === 'tender_bid_supply_access'))
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      return view
    }
    for (const status of ['none', 'requested', 'denied']) {
      const { page, errors, close } = await openSupply(`&supply=${status}`)
      try {
        assert.equal(await page.locator('.bid-supply').count(), 0, status)
        assert.equal(await page.getByRole('button', { name: /Попросить (разрешение|снова)/ }).count(), 0, status)
        assert.equal(await page.locator('th', { hasText: 'Цена СУ-10' }).count(), 0, status)
        assert.equal((await calls(page, 'bid_supply_request')).length, 0, status)
        assert.equal((await calls(page, 'bid_supply_prices')).length, 0, status)
        assert.deepEqual(errors, [], status)
      } finally {
        await close()
      }
    }
    // Положительный контроль с тем же ожиданием: с включённой просьбой блок на месте.
    const { page, errors, close } = await openSupply('&supply=requested&supplyRequest=1')
    try {
      await page.locator('.bid-supply.is-wait').waitFor({ timeout: 10000 })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('цены снабжения: попросить → ждёт отдела; разрешено — колонка «Цена СУ-10», взять для позиций без цены и заменить свою; цену пишет база', async () => {
    let { page, errors, close } = await open('&supply=none&supplyRequest=1')
    try {
      await openTender(page, 857)
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      const bar = page.locator('.bid-supply')
      await bar.waitFor({ timeout: 60000 })
      assert.match(await text(bar), /Отдел может разрешить взять наши цены материалов/)
      await bar.getByRole('button', { name: 'Попросить разрешение' }).click()
      await bar.filter({ hasText: 'ждёт решения отдела' }).waitFor({ timeout: 10000 })
      assert.equal((await calls(page, 'bid_supply_request')).length, 1)
      assert.equal(await page.locator('th', { hasText: 'Цена СУ-10' }).count(), 0, 'без разрешения цен снабжения нет')
      assert.equal((await calls(page, 'bid_supply_prices')).length, 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }

    ;({ page, errors, close } = await open('&supply=granted'))
    try {
      await openTender(page, 857)
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      const bar = page.locator('.bid-supply.is-granted')
      await bar.waitFor({ timeout: 60000 })
      assert.match(await text(bar), /у 1 поз\. материалов/)
      const concrete = page.locator('.bid-vor tbody tr', { hasText: 'Бетон В25 W8' })
      await page.locator('th', { hasText: 'Цена СУ-10' }).waitFor()
      assert.match(await text(concrete.locator('.bid-col-supply')), /7 500,00/)

      await bar.getByRole('button', { name: 'Взять для позиций без цены (1)' }).click()
      await concrete.locator('.bid-source', { hasText: 'цена снабжения' }).waitFor({ timeout: 10000 })
      const take = await calls(page, 'bid_supply_take')
      assert.equal(take.length, 1)
      assert.equal(take[0].replace, false)
      assert.equal(take[0].rows[0].price, undefined, 'цену браузер не присылает')
      assert.match(await concrete.locator('.bid-money-input').inputValue(), /^7\s?500(,00)?$/)
      assert.equal(await concrete.locator('.bid-take').count(), 0, 'уже взята — «взять» нет')

      // Своя цена — отметка уходит; «Заменить мои цены» — снова цена снабжения.
      await concrete.locator('.bid-money-input').fill('7000')
      await concrete.locator('.bid-money-input').press('Enter')
      await page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 10000 })
      assert.equal(await concrete.locator('.bid-source').count(), 0)
      await bar.getByRole('button', { name: 'Заменить мои цены (1)' }).click()
      await concrete.locator('.bid-source', { hasText: 'цена снабжения' }).waitFor({ timeout: 10000 })
      assert.equal((await calls(page, 'bid_supply_take')).at(-1).replace, true)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }

    // Решение пользователя 25.11.2026: у взятой цены снабжения — счёт поставщика; своя цена — счёта нет. Просьба пользователя 25.11.2026
    // «не вижу столбец со счётом и возможностью его посмотреть»: своя колонка «Счёт» рядом с «Ценой СУ-10», кнопка — окно просмотра по
    // ссылке службы «показать»; «Скачать» в окне — ссылкой на скачивание.
    // Скачивание ждём по имени файла: рамка с PDF в браузере без просмотрщика PDF сама может начать скачивание.
    const invoiceDownload = (p) => p.waitForEvent('download', { predicate: (d) => d.suggestedFilename() === 'Счёт ПСК № 072813.pdf' })
    ;({ page, errors, close } = await open('&supply=granted'))
    try {
      await openTender(page, 857)
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      const bar = page.locator('.bid-supply.is-granted')
      await bar.waitFor({ timeout: 60000 })
      const concrete = page.locator('.bid-vor tbody tr', { hasText: 'Бетон В25 W8' })
      const invoice = concrete.getByRole('button', { name: 'Счёт снабжения «Счёт ПСК № 072813.pdf»: Бетон В25 W8' })
      const heads = (await page.locator('.bid-vor thead th').allTextContents()).map((h) => h.trim())
      assert.equal(heads[heads.indexOf('Цена СУ-10, ₽') + 1], 'Счёт', 'колонка «Счёт» — сразу после «Цены СУ-10»')
      assert.equal(await invoice.count(), 0, 'цену не брали — счёта нет')
      assert.equal(await text(concrete.locator('.bid-col-supdoc')), '—')
      assert.doesNotMatch(await text(bar), /колонке «Счёт»/)

      await bar.getByRole('button', { name: 'Взять для позиций без цены (1)' }).click()
      await invoice.waitFor({ timeout: 10000 })
      assert.equal(await invoice.textContent(), 'счёт')
      assert.equal(await text(concrete.locator('.bid-source')), 'цена снабжения', 'счёт — только в колонке, под ценой его нет')
      assert.match(await text(bar), /У взятой цены в колонке «Счёт»/)
      const docCalls = (await calls(page, 'bid_supply_docs'))
      assert.ok(docCalls.length >= 2, 'счета — вместе с ценами и снова после «взять»')

      await invoice.click()
      const viewer = page.getByRole('dialog', { name: 'Счёт снабжения «Счёт ПСК № 072813.pdf»' })
      const frame = viewer.locator('iframe.s3-doc-modal-frame')
      await frame.waitFor({ timeout: 10000 })
      assert.match(await frame.getAttribute('src'), /^data:application\/pdf/, 'PDF — по ссылке «показать», не из памяти страницы')
      const [saved] = await Promise.all([invoiceDownload(page), viewer.getByRole('button', { name: 'Скачать', exact: true }).click()])
      assert.equal(saved.suggestedFilename(), 'Счёт ПСК № 072813.pdf')
      // Ключа файла у подрядчика нет — ссылки выдаёт служба по id: окну — «показать» (в разработке StrictMode зовёт эффект окна дважды),
      // «Скачать» — одна ссылка на скачивание.
      const svc = await page.evaluate(() => window.__supplyDocCalls)
      assert.ok(svc.every((c) => c.tender_id === 't-open' && c.document_id === 'doc-supply-inv'), JSON.stringify(svc))
      assert.ok(svc.some((c) => c.view === true), 'окно — ссылкой «показать»')
      assert.equal(svc.filter((c) => c.view !== true).length, 1, '«Скачать» — ссылкой на скачивание')
      await page.keyboard.press('Escape')
      assert.equal(await viewer.count(), 0, 'Escape закрывает окно')

      // Своя цена — счёта нет сразу (до перечитывания); снова цена снабжения — счёт снова.
      await concrete.locator('.bid-money-input').fill('7000')
      await concrete.locator('.bid-money-input').press('Enter')
      assert.equal(await invoice.count(), 0)
      await page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 10000 })
      await concrete.getByRole('button', { name: /Взять цену снабжения/ }).click()
      await invoice.waitFor({ timeout: 10000 })
      assert.equal(await page.locator('.bid-doc-link').count(), 1, 'у работ и у материалов без цены снабжения счетов нет')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }

    // Просмотр от имени подрядчика: счёт виден, окно и скачивание — обычным путём файлов (сотруднику строка файла видна), служба не зовётся.
    ;({ page, errors, close } = await open('&supply=granted&supplyTaken=1&preview=1'))
    try {
      await openTender(page, 857)
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      const invoice = page.getByRole('button', { name: 'Счёт снабжения «Счёт ПСК № 072813.pdf»: Бетон В25 W8' })
      await invoice.waitFor({ timeout: 60000 })
      assert.deepEqual((await calls(page, 'bid_supply_docs')).map((c) => c.p_counterparty), ['cp-alpha'], 'организация просмотра')
      await invoice.click()
      const viewer = page.getByRole('dialog', { name: 'Счёт снабжения «Счёт ПСК № 072813.pdf»' })
      await viewer.locator('iframe.s3-doc-modal-frame').waitFor({ timeout: 10000 })
      const [saved] = await Promise.all([invoiceDownload(page), viewer.getByRole('button', { name: 'Скачать', exact: true }).click()])
      assert.equal(saved.suggestedFilename(), 'Счёт ПСК № 072813.pdf')
      assert.deepEqual(await page.evaluate(() => window.__supplyDocCalls), [])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }

    // Просмотр от имени подрядчика, цена взята в черновике (20270305: база отдаёт администратору счета всех открытых позиций): счёт
    // появляется у взятой цены, как у подрядчика, — а до «взять» его нет, и подсказка та же, что у подрядчика. «Взять» в просмотре есть
    // (кабинет 1 в 1, 25.11.2026; прежняя проверка «в просмотре кнопок нет» была до этого), но в базу ничего не уходит.
    ;({ page, errors, close } = await open('&supply=granted&preview=1'))
    try {
      await openTender(page, 857)
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      const bar = page.locator('.bid-supply.is-granted')
      await bar.waitFor({ timeout: 60000 })
      const invoice = page.getByRole('button', { name: 'Счёт снабжения «Счёт ПСК № 072813.pdf»: Бетон В25 W8' })
      assert.equal(await invoice.count(), 0, 'цену в черновике не брали — счёта нет')
      assert.doesNotMatch(await text(bar), /колонке «Счёт»/)
      await bar.getByRole('button', { name: 'Взять для позиций без цены (1)' }).click()
      await invoice.waitFor({ timeout: 10000 })
      assert.match(await text(bar), /У взятой цены в колонке «Счёт»/)
      assert.equal((await calls(page, 'bid_supply_take')).length, 0, 'черновик просмотра — в базу не пишется')
      assert.equal((await calls(page, 'bid_supply_request')).length, 0)
      await invoice.click()
      await page.getByRole('dialog', { name: 'Счёт снабжения «Счёт ПСК № 072813.pdf»' }).locator('iframe.s3-doc-modal-frame').waitFor({ timeout: 10000 })
      assert.deepEqual(await page.evaluate(() => window.__supplyDocCalls), [])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('прошлые цены: один запрос по ключам позиций тендера (последняя цена, без цен снабжения); без функции — постранично, как раньше', async () => {
    for (const query of ['', '&historyFn=0']) {
      const { page, errors, close } = await open(query)
      try {
        await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
        // Своя цена арматуры в тендере № 905 (старая и новая) — в подсказку идёт новая; ключ позиции — как у разбора ВОР.
        await page.evaluate(([item, unit, concrete, m3, withSupply]) => {
          const base = { counterparty_id: 'cp-alpha', kind: 'material', item_key: item, unit_key: unit, name: 'Арматура А500С d12', unit: 'т', volume: 1, total: 1, note: null, source: 'manual' }
          window.__fakeDb.tender_bid_rates.push({ ...base, id: 'h-1', tender_id: 't-inv', price: 61000, updated_at: '2026-09-01T00:00:00Z' },
            { ...base, id: 'h-2', tender_id: 't-inv', price: 64000, updated_at: '2026-10-01T00:00:00Z' })
          // Цена бетона, взятая у снабжения в другом тендере, — не своя цена: в подсказку не идёт. Только для функции: прежний путь отбирает
          // это .neq('source', 'supply'), а подделка базы стенда .neq не разбирает.
          if (withSupply) {
            window.__fakeDb.tender_bid_rates.push({ ...base, id: 'h-3', tender_id: 't-inv', item_key: concrete, unit_key: m3, name: 'Бетон В25 W8', unit: 'м3',
              price: 7500, source: 'supply', updated_at: '2026-10-02T00:00:00Z' })
          }
        }, [bidItemKey('Арматура А500С d12'), bidUnitKey('т'), bidItemKey('Бетон В25 W8'), bidUnitKey('м3'), !query])
        await openTender(page, 857)
        await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
        const rebar = page.locator('.bid-vor tbody tr', { hasText: 'Арматура А500С d12' })
        await rebar.locator('.bid-hint', { hasText: 'ваша цена в тендере № 905' }).waitFor({ timeout: 60000 })
        assert.match(await text(rebar.locator('.bid-hint')), /64 000,00 ₽/, 'последняя цена')
        await page.getByRole('button', { name: 'Мои прошлые цены: 1' }).waitFor()
        const viaFn = await calls(page, 'bid_rate_history')
        if (query) assert.equal(viaFn.length, 0)
        else {
          assert.deepEqual(viaFn.map((c) => [c.p_tender, c.keys]), [['t-open', 4]], 'один запрос: 4 позиции тендера')
          assert.equal(await page.locator('.bid-vor tbody tr', { hasText: 'Бетон В25 W8' }).locator('.bid-hint').count(), 0, 'цена снабжения — не подсказка')
        }
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
  })

  it('анкета и «Моя компания» — одни сведения: название и НДС — из карточки, СРО и сайт — один ответ на компанию, посещение — по тендеру', async () => {
    const { page, errors, close } = await open('&formLinks=1')
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      // «Моя компания» из меню: что из карточки само стоит в анкете; СРО — заполнить один раз здесь. Блока тендера без перехода нет.
      await goCompany(page)
      const own = page.locator('.cab-org-form')
      await own.waitFor({ timeout: 30000 })
      assert.match(await text(page.locator('.cab-org-linked')), /название, ставка НДС/)
      assert.equal(await own.getByLabel('Наименование контрагента').count(), 0, 'из карточки — не здесь, а в карточке выше')
      assert.equal(await page.getByRole('link', { name: /Вернуться к тендеру/ }).count(), 0)
      await own.getByLabel('Наличие СРО').fill('да, 500 000 ₽')
      await own.getByLabel('Наличие СРО').blur()
      await own.locator('.cab-org-state.is-saved').waitFor()
      assert.deepEqual((await calls(page, 'bid_company_save')).map((c) => c.answers), [{ 'f-sro': 'да, 500 000 ₽' }])

      // Тендер: ответы о компании сами записались в анкету тендера; пустые сайт и посещение — предупреждением со ссылкой.
      await goTenders(page)
      await openTender(page, 857)
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      const warn = step(page, 'anketa').getByRole('link', { name: 'осталось 2 поля' })
      await warn.waitFor({ timeout: 60000 })
      assert.equal(await bidTab(page, 'Анкета').count(), 0, 'вкладки «Анкета» в расценке нет')
      await page.waitForFunction(() => window.__fakeDb.tender_bid_forms.some((f) => f.tender_id === 't-open' && f.answers['f-sro']), null, { timeout: 30000 })
      const form = await page.evaluate(() => window.__fakeDb.tender_bid_forms.find((f) => f.tender_id === 't-open').answers)
      assert.deepEqual([form['f-name']?.value, form['f-vat']?.value, form['f-sro']?.value], ['ООО Альфа', '22 %', 'да, 500 000 ₽'], 'отдел видит анкету заполненной')

      await warn.click()
      await page.getByRole('heading', { name: 'Для тендера № 857 · ЖК Primavera к14' }).waitFor()
      const block = page.getByRole('region', { name: /Для тендера № 857/ })
      await block.locator('.cab-org-row').first().waitFor()
      assert.deepEqual(await block.locator('dt label').allTextContents(), ['Информация о посещении объекта'], 'только поля этого тендера')
      await block.getByLabel('Информация о посещении объекта').fill('были 05.11')
      await block.getByLabel('Информация о посещении объекта').blur()
      await block.locator('.cab-org-state.is-saved').waitFor()
      assert.deepEqual((await calls(page, 'bid_form_save')).at(-1), { fn: 'bid_form_save', p_tender: 't-open', answers: { 'f-visit': 'были 05.11' } })
      // Сайта в карточке нет — ответ один на компанию, в разделе ниже.
      const site = page.locator('.cab-org-form').getByLabel('Ссылка на сайт компании')
      await site.fill('alpha.ru')
      await site.blur()
      await page.waitForFunction(() => window.__bidCalls.filter((c) => c.fn === 'bid_company_save').length === 2)
      assert.deepEqual((await calls(page, 'bid_company_save')).at(-1).answers, { 'f-site': 'alpha.ru' })

      // Назад в тендер — на «Отправку КП», предупреждения больше нет.
      await page.getByRole('link', { name: '← Вернуться к тендеру № 857' }).click()
      await page.locator('.bid-ws').waitFor({ timeout: 60000 })
      await bidCount(page, 'Материалы', 2).waitFor({ timeout: 60000 })
      await page.locator('.kp-line [data-step="anketa"].is-done').waitFor({ timeout: 10000 })
      assert.equal(await step(page, 'anketa').getByRole('link').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('просмотр от имени подрядчика: настоящее подтверждение организации видно; анкета и правки — в черновик, RPC записи не вызываются', async () => {
    const writes = async (page) => [...await calls(page, 'bid_rates_save'), ...await calls(page, 'bid_form_save'), ...await calls(page, 'bid_company_save'), ...await calls(page, 'bid_kp_confirm')]
    {
      // Анкета заполнена, КП подтверждено: правка цены в черновике снимает подтверждение на экране, в базе отметка цела.
      const { page, errors, close } = await open('&formLinks=1&preview=1&kpDone=1&formDone=1')
      try {
        await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
        await openTender(page, 857)
        await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
        await page.locator('.kp-line [data-step="confirm"].is-done', { hasText: '28.10.2026' }).waitFor({ timeout: 60000 })
        assert.equal((await calls(page, 'bid_kp_state'))[0].p_counterparty, 'cp-alpha')
        const input = page.locator('.bid-vor tbody tr', { hasText: 'Бетон В25 W8' }).locator('.bid-money-input')
        await input.fill('1234')
        await input.press('Tab')
        await page.locator('.bid-vs-wrap', { hasText: 'изменились после подтверждения' }).waitFor({ timeout: 10000 })
        assert.equal(await page.evaluate(() => window.__fakeKp['t-open'].reset_at), null)
        assert.deepEqual(await writes(page), [])
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
    {
      const { page, errors, close } = await open('&formLinks=1&preview=1')
      try {
        await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
        await openTender(page, 857)
        await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
        await step(page, 'anketa').getByRole('link').click()
        const block = page.getByRole('region', { name: /Для тендера № 857/ })
        const visit = block.getByLabel('Информация о посещении объекта')
        await visit.waitFor({ timeout: 30000 })
        await visit.fill('черновик')
        await visit.blur()
        await block.locator('.cab-org-state.is-saved').waitFor()
        // Ушли и вернулись — ответ из черновика на месте.
        await page.getByRole('link', { name: '← Вернуться к тендеру № 857' }).click()
        await step(page, 'anketa').getByRole('link').click()
        await visit.waitFor({ timeout: 30000 })
        assert.equal(await visit.inputValue(), 'черновик')
        assert.deepEqual(await writes(page), [])
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
  })

  it('«Моя компания»: номер на сайте — во вкладке (шапки у кабинета нет); контактные лица; статуса и примечаний отдела нет', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      assert.equal(await page.locator('.cab-header, .cab-company-number').count(), 0, 'шапки с названием и номером на сайте нет')
      await goCompany(page)
      const company = page.locator('.cab-org')
      await company.locator('.cab-org-row', { hasText: 'Номер на сайте' }).locator('dd', { hasText: '1234' }).waitFor()
      assert.ok(await company.getByText('ООО Альфа', { exact: true }).count(), 'название компании — в самой вкладке')
      assert.match(await company.locator('.cab-org-row', { hasText: 'Ставка НДС' }).textContent(), /22 %/)
      const persons = company.locator('.cab-org-contact')
      assert.equal(await persons.count(), 2)
      assert.equal(await persons.first().locator('a[href^="tel:"]').count(), 1)
      assert.equal(await persons.nth(1).locator('a[href="mailto:smeta@alpha.ru"]').count(), 1)
      assert.doesNotMatch(await company.textContent(), /служебное/)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('просмотр от имени подрядчика: кабинет 1 в 1 (цены, заявка, учётная запись) — правится на экране, в базу ничего не записывается, чужих цен нет', async () => {
    const { page, errors, close } = await open('&preview=1')
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      const row = (num) => page.getByRole('link', { name: `Перейти к тендеру № ${num}` })
      for (const num of [857, 905, 911]) await row(num).waitFor()
      // Во вкладке «Открытые»: отказ (910), завершённые (704 — «Подведение итогов», они — во вкладке «Завершённые»), без объекта (950), удалённый (951),
      // на материалы (952).
      for (const num of [910, 704, 950, 951, 952]) assert.equal(await row(num).count(), 0, `тендер № ${num}: отказ, прошлый, без объекта, удалённый, на материалы`)
      const open857 = page.locator('table.tenders-registry tbody tr', { has: row(857) })
      assert.equal(await open857.locator('a[href="https://disk.example.ru/pack"]').count(), 0, 'пакета в строке реестра нет — он в окне тендера')
      assert.match(await open857.textContent(), /Иванов/)
      // В панели — организация просмотра (RoleContext подставляет её в contractorInfo), а не пусто.
      assert.equal(await text(sidebar(page).locator('.sidebar-org')), 'ООО Альфа')

      await goCompany(page)
      const company = page.locator('.cab-org')
      await company.getByText('7707083893').waitFor()
      assert.match(await company.locator('.cab-org-row', { hasText: 'Номер на сайте' }).textContent(), /1234/)
      assert.equal(await company.locator('.cab-org-contact').count(), 2)
      assert.doesNotMatch(await company.textContent(), /служебное/)
      assert.equal(await company.getByRole('heading', { name: 'Учётная запись' }).count(), 1, 'учётная запись — как у подрядчика (учётки организации)')
      // Смена пароля в просмотре сменила бы пароль администратора — вместо формы пояснение.
      if (await company.getByRole('button', { name: 'Сменить пароль' }).count()) {
        await company.getByRole('button', { name: 'Сменить пароль' }).click()
        await company.locator('.cab-note', { hasText: 'пароль организации здесь не меняется' }).waitFor()
        assert.equal(await company.locator('input[type=password]').count(), 0)
      }

      await goTenders(page)
      await openTender(page, 857)
      assert.equal(await page.locator('.cab-note', { hasText: 'Просмотр от имени подрядчика' }).count(), 0, 'пометка — в полосе просмотра, не на странице')
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      await page.getByRole('button', { name: 'Исходный ВОР «ВОР паркинга.xlsx»' }).waitFor({ timeout: 60000 })
      await bidCount(page, 'Материалы', 2).waitFor({ timeout: 60000 })
      await page.locator('.bid-save', { hasText: 'В базу не пишется' }).waitFor()
      assert.match(await sum(vorTotal(page), 'material').getAttribute('title'), /без цены 2 из 2/, 'цена другой организации в просмотр не попала')
      await page.getByRole('button', { name: 'Загрузить файл с ценами' }).waitFor()
      // Цену можно ввести, как подрядчику: она остаётся на экране (черновик просмотра), в базу не уходит.
      const input = page.locator('.bid-vor .bid-money-input:not([disabled])').first()
      await input.fill('1234')
      await input.press('Tab')
      await page.waitForTimeout(1200)
      assert.match(await sum(vorTotal(page), 'material').getAttribute('title'), /без цены 1 из 2/, 'цена встала в сводку')
      assert.deepEqual(await calls(page, 'bid_request'), [], 'заявка не записана')
      assert.deepEqual(await calls(page, 'bid_rates_save'), [], 'цена не записана')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('скорость (25.11.2026): ВОР в браузере качаются по нескольку сразу, не больше 4; список файлов тендера — один запрос; просмотр — позиции с сервера (20270304), без неё — разбор в браузере', async () => {
    // Пять корпусов сверх «ВОР паркинга» (копии книги под своими ключами), заявка «ООО Альфа»; хранилище отвечает через 300 мс.
    const corpora = () => {
      let fdb
      Object.defineProperty(window, '__fakeDb', {
        configurable: true,
        get() { return fdb },
        set(v) {
          fdb = v
          for (let i = 1; i <= 5; i++) {
            const key = `tenders/t-open/korpus-${i}.xlsx`
            window.__fakeFiles[key] = window.__fakeFiles['tenders/t-open/vor.xlsx']
            v.s3_documents.push({ id: `doc-k${i}`, owner_type: 'tender', owner_id: 't-open', doc_category: 'vor_statement', file_name: `ВОР корпус ${i}.xlsx`,
              s3_key: key, mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size_bytes: 9000 + i, created_at: '2026-10-22T10:00:00Z' })
          }
          v.tender_bid_requests.push({ id: 'req-speed', tender_id: 't-open', counterparty_id: 'cp-alpha', status: 'pending', requested_at: '2026-10-20T10:00:00Z' })
        },
      })
      window.__fakeRemoteFiles = true
      window.__fakeFileDelay = 300
    }
    const vorKeys = (page) => page.evaluate(() => (window.__fakeFileRequests || []).filter((k) => /^tenders\/t-open\/.*\.xlsx$/.test(k)))
    {
      // Просмотр, база раньше 20270304: функция отказывает администратору — шесть ведомостей разбираются в браузере.
      const { page, errors, close } = await open('&preview=1', undefined, { init: corpora })
      try {
        await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
        const before = await page.evaluate(() => window.__supabaseStats.requests.length)
        await openTender(page, 857)
        await openOffer(page) // у организации в просмотре уже есть заявка (pending): «Отправка КП» доступна
        await page.waitForFunction(() => !document.body.innerText.includes('Читаем ведомости')
          && document.querySelectorAll('.bid-vs-wrap .doc-tree-node').length >= 6, null, { timeout: 60000 })
        assert.equal((await calls(page, 'bid_positions')).length, 1, 'сначала — разбор службы')
        assert.equal((await vorKeys(page)).length, 6, 'все шесть ведомостей скачаны')
        const atOnce = await page.evaluate(() => window.__fakeFileMaxInFlight)
        assert.ok(atOnce >= 2 && atOnce <= 4, `одновременно скачивалось ${atOnce}: нужно по нескольку, но не больше 4`)
        // Просьба пользователя 27.11.2026: ведомости — одним списком, каждая — своей строкой.
        const rowsOf = await page.evaluate(() => [...document.querySelectorAll('.bid-vs-wrap .doc-tree-node')]
          .map((e) => Math.round(e.getBoundingClientRect().top)))
        assert.equal(new Set(rowsOf).size, rowsOf.length, 'каждая ведомость — своей строкой')
        // Под позицией — не перечень всех шести ВОР, а число; названия — в подсказке.
        const docs = page.locator('.bid-vor tbody tr', { hasText: 'Бетон В25 W8' }).locator('.bid-docs')
        assert.equal(await text(docs), 'во всех ВОР (6)')
        assert.equal((await docs.getAttribute('title')).split('\n').length, 6)
        const tables = await page.evaluate((n) => window.__supabaseStats.requests.slice(n).map((r) => r.table), before)
        assert.equal(tables.filter((t) => t === 's3_documents').length, 1, 'документы тендера и ведомости расценки — один запрос списка файлов')
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
    {
      // Просмотр после 20270304: позиции — разбор службы, книги ВОР не скачиваются.
      const { page, errors, close } = await open('&preview=1&previewPositions=1')
      try {
        await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
        await openTender(page, 857)
        await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
        await bidCount(page, 'Материалы', 2).waitFor({ timeout: 60000 })
        assert.ok((await calls(page, 'bid_positions')).length >= 1)
        assert.deepEqual(await vorKeys(page), [], 'книга ВОР не скачивалась')
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
  })

  it('непрочитанный файл ВОР не задерживает «ВОР с ценами» остальных: в архиве он — как есть и в списке', async () => {
    const broken = () => {
      let fdb
      Object.defineProperty(window, '__fakeDb', {
        configurable: true,
        get() { return fdb },
        set(v) {
          fdb = v
          const key = 'tenders/t-open/broken.xlsx'
          window.__fakeFiles[key] = window.__fakeFiles['tenders/t-open/notes.txt'] || new Uint8Array([80, 75, 3, 4, 0, 0, 0, 0]).buffer
          v.s3_documents.push({ id: 'doc-broken', owner_type: 'tender', owner_id: 't-open', doc_category: 'vor_statement', file_name: 'ВОР битый.xlsx',
            s3_key: key, mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size_bytes: 8, created_at: '2026-10-22T10:00:00Z' })
        },
      })
      window.__fakeRemoteFiles = true
    }
    // &kp=none: значки расценённых ВОР видны без подтверждения — проверяется сам архив.
    const { page, errors, close } = await open('&bidFiles=1&kp=none', undefined, { init: broken })
    try {
      await openTender(page, 857)
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      const concrete = page.locator('.bid-vor tbody tr', { hasText: 'Бетон В25 W8' })
      await concrete.locator('.bid-money-input').fill('7800')
      await concrete.locator('.bid-money-input').press('Enter')
      await page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 10000 })
      await page.waitForFunction(() => !document.body.innerText.includes('Читаем ведомости'), null, { timeout: 60000 })

      const [one] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Расценённый ВОР «ВОР паркинга.xlsx»' }).click()])
      assert.match(one.suggestedFilename(), /^ВОР паркинга.*\.xlsx$/)
      const [all] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать все расценённые ВОР' }).click()])
      const names = Object.keys(new PizZip(fs.readFileSync(await all.path())).files)
      assert.ok(names.includes('Цены не вписаны.txt'), names.join(', '))
      assert.equal(names.filter((n) => n.endsWith('.xlsx')).length, 3, names.join(', ')) // паркинг, корпус 2 и битый как есть
      assert.match(await text(page.locator('.bid-ws')), /цены не вписаны в «ВОР битый»/)
      assert.deepEqual(errors.filter((m) => !/broken|битый|central directory|zip/i.test(m)), [])
    } finally {
      await close()
    }
  })

  it('«Цены из файла»: свой прайс — сопоставление, цены «из файла»; своя цена заменяется только по отметке', async () => {
    const { page, errors, close } = await open()
    try {
      await openTender(page, 857)
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      await bidCount(page, 'Работы', 2).waitFor({ timeout: 60000 })
      await page.getByRole('button', { name: 'Загрузить файл с ценами' }).click()
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ['Наименование', 'Ед. изм.', 'Цена с НДС'],
        ['бетон  в25 w8', 'м3', 7700],
        ['Устройство монолитной плиты', 'м3', 2500],
        ['Кирпич облицовочный', 'шт', 30],
      ]), 'Прайс')
      const buffer = Buffer.from(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
      await page.locator('.bid-modal input[type=file]').setInputFiles({ name: 'Прайс Альфа.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer })
      await page.locator('.bid-import-table tbody tr').first().waitFor({ timeout: 30000 })
      assert.equal(await page.locator('.bid-import-table tbody tr').count(), 3)
      assert.match(await page.locator('.bid-filters-total', { hasText: 'сопоставлено' }).textContent(), /сопоставлено 2 из 3 · поставим цен: 2/)
      await page.getByRole('button', { name: 'Поставить цены: 2' }).click()
      await page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 10000 })
      const rows = (await calls(page, 'bid_rates_save')).flatMap((c) => c.rows)
      assert.deepEqual(rows.map((r) => [r.name, r.price, r.source]).sort(), [
        ['Бетон В25 W8', 7700, 'import'], ['Устройство монолитной плиты', 2500, 'import'],
      ])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // Переменные меню (--sb-*) были объявлены только на самом меню: полоса телефона оставалась прозрачной.
  it('телефон: полоса меню — в цветах меню, в обеих темах', async () => {
    for (const theme of ['light', 'dark']) {
      const init = theme === 'dark' ? () => localStorage.setItem('theme', 'dark') : null
      const { page, errors, close } = await open('', { width: 390, height: 844 }, { init, touch: true })
      try {
        await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
        const paint = (selector, side) => page.locator(selector).evaluate((el, edge) => {
          const s = getComputedStyle(el)
          return { bg: s.backgroundColor, color: s.color, line: `${s[`border${edge}Width`]} ${s[`border${edge}Color`]}` }
        }, side)
        const menu = await paint('aside.sidebar', 'Right')
        assert.notEqual(menu.bg, 'rgba(0, 0, 0, 0)', theme)
        assert.deepEqual(await paint('.mobile-topbar', 'Bottom'), menu, theme)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
  })

  // Окно со своим z-index 1000 оставалось под полосой меню (1250): крестик было не нажать.
  it('телефон: окно «Цены из файла» — поверх полосы меню, крестик нажимается', async () => {
    const { page, errors, close } = await open('', { width: 390, height: 844 }, { touch: true })
    try {
      await joinAndRead(page)
      await page.getByRole('button', { name: 'Загрузить файл с ценами' }).click()
      const dialog = page.getByRole('dialog', { name: 'Цены из файла' })
      const cross = dialog.getByRole('button', { name: 'Закрыть' })
      await cross.waitFor()
      assert.equal(await cross.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        return top === el ? 'крестик' : top?.className
      }), 'крестик')
      await cross.click()
      await dialog.waitFor({ state: 'detached' })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Цены из файла» (просьба пользователя 25.11.2026): несколько файлов сразу; своя цена остаётся, пока не выбрали «Заменить все мои цены»; потом — вернуть все прежние, заменить всё, отменить загрузку', async () => {
    const { page, errors, close } = await open()
    try {
      await openTender(page, 857)
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      const row = (name) => page.locator('.bid-vor tbody tr', { hasText: name })
      const priceIs = (name, re) => page.waitForFunction(([n, src]) => {
        const tr = [...document.querySelectorAll('.bid-vor tbody tr')].find((t) => t.textContent.includes(n))
        return new RegExp(src).test(String(tr?.querySelector('.bid-money-input')?.value || '').replace(/\s/g, ' '))
      }, [name, re.source], { timeout: 10000 })
      await row('Бетон В25 W8').waitFor({ timeout: 60000 })
      await row('Бетон В25 W8').locator('.bid-money-input').fill('7800')
      await row('Бетон В25 W8').locator('.bid-money-input').press('Enter')
      await page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 10000 })

      const file = (rows, name) => {
        const wb = XLSX.utils.book_new()
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Наименование', 'Ед. изм.', 'Цена с НДС'], ...rows]), 'Прайс')
        return { name, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })) }
      }
      await page.getByRole('button', { name: 'Загрузить файл с ценами' }).click()
      await page.locator('.bid-modal input[type=file]').setInputFiles([
        file([['Бетон В25 W8', 'м3', 9100]], 'ВОР 1 — свой.xlsx'), file([['Арматура А500С d12', 'т', 65000]], 'ВОР 2 — свой.xlsx'),
      ])
      const conflicts = page.locator('.bid-import-conflicts')
      await conflicts.waitFor({ timeout: 30000 })
      assert.equal(await page.locator('.bid-import-table tbody tr').count(), 2, 'строки обоих файлов')
      assert.match(await text(conflicts), /У 1 поз\. уже стоит ваша цена, а в файле — другая\. Сейчас все ваши цены остаются/)
      assert.equal(await page.locator('.bid-modal-foot .cab-btn-primary').textContent(), 'Поставить цены: 1', 'по умолчанию своя цена не заменяется')
      await conflicts.getByRole('button', { name: 'Заменить все мои цены (1)' }).click()
      await page.getByRole('button', { name: 'Поставить цены: 2' }).click()
      await page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 10000 })
      await priceIs('Бетон В25 W8', /^9 100,00$/)
      await priceIs('Арматура А500С d12', /^65 000,00$/)

      const log = page.locator('.bid-import-log')
      assert.match(await text(log.locator('.bid-import-log-text')), /новых цен — 1, у 1 поз\. ваша цена и цена файла различаются \(сейчас из файла — 1, ваши — 0\)/)
      assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('osp.bidImportLog:'))), ['osp.bidImportLog:t-open:cp-alpha'],
        'прежние цены — в браузере, по тендеру и организации')
      await log.getByRole('button', { name: 'Вернуть все мои прежние цены (1)' }).click()
      await priceIs('Бетон В25 W8', /^7 800,00$/)
      await priceIs('Арматура А500С d12', /^65 000,00$/)
      await log.getByRole('button', { name: 'Заменить всё ценами файла (1)' }).click()
      await priceIs('Бетон В25 W8', /^9 100,00$/)
      await log.getByRole('button', { name: 'Отменить загрузку целиком' }).click()
      await priceIs('Бетон В25 W8', /^7 800,00$/)
      await priceIs('Арматура А500С d12', /^$/)
      await page.locator('.bid-save', { hasText: 'Сохранено' }).waitFor({ timeout: 10000 })
      const last = new Map((await calls(page, 'bid_rates_save')).flatMap((c) => c.rows).map((r) => [r.name, [r.price, r.source]]))
      assert.deepEqual(last.get('Бетон В25 W8'), [7800, 'manual'], 'прежняя цена — с прежним источником')
      assert.deepEqual(last.get('Арматура А500С d12'), [null, 'manual'], 'новая цена из файла убрана')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('анкета: в «Моей компании» по ссылке из расценки — без скрытых полей, ответ при уходе из поля; ставка НДС — из списка, видна в шаге и в подсказке итога', async () => {
    const { page, errors, close } = await open()
    try {
      await openTender(page, 857)
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      // Особые условия «Главного листа» — свёрнутым блоком над вкладками: свёрнуто — один заголовок, список — по щелчку (решение 28.12.2026).
      const conditions = page.locator('.bid-conditions')
      await conditions.locator('summary').waitFor({ timeout: 60000 })
      assert.equal(await text(conditions), 'Особые условия')
      await conditions.locator('summary').click()
      await conditions.locator('li', { hasText: 'Гарантийное удержание в размере 5 %' }).waitFor()
      assert.equal(await conditions.locator(':scope > ul > li').count(), 2)
      // Ставка не выбрана — в подписи итога её нет, в «КП» — «не указана»; шаг ведёт в «Мою компанию».
      const anketa = step(page, 'anketa').getByRole('link', { name: 'осталось 2 поля' })
      await anketa.waitFor()
      assert.equal(await text(sum(vorTotal(page), 'total').locator('i')), 'Итого, ₽')
      await bidTab(page, 'КП').click()
      await page.getByRole('button', { name: 'ставка НДС не указана — анкета' }).first().waitFor()
      await anketa.click()
      const block = page.getByRole('region', { name: /Для тендера № 857/ })
      await block.locator('.cab-org-row').first().waitFor({ timeout: 30000 })
      assert.equal(await block.locator('.cab-org-row').count(), 2)
      assert.equal(await page.getByText('Скрытое поле').count(), 0)
      await block.getByLabel('Наименование контрагента').fill('ООО «Альфа»')
      await block.getByLabel('Наименование контрагента').press('Tab')
      await block.locator('.cab-org-state.is-saved').first().waitFor({ timeout: 10000 })
      const vat = block.getByLabel('Ставка НДС')
      assert.deepEqual(await vat.locator('option').allTextContents(), ['— выберите —', '22 %', '7 %', '5 %', '0 %'])
      await vat.selectOption('22 %')
      await block.locator('.cab-org-state.is-saved').nth(1).waitFor({ timeout: 10000 })
      assert.deepEqual((await calls(page, 'bid_form_save')).map((s) => s.answers), [{ 'f-name': 'ООО «Альфа»' }, { 'f-vat': '22 %' }])
      const back = page.getByRole('link', { name: '← Вернуться к тендеру № 857' })
      await back.click()
      await page.locator('.kp-line [data-step="anketa"].is-done', { hasText: 'НДС: 22 %' }).waitFor({ timeout: 60000 })
      assert.equal(await step(page, 'anketa').getByRole('link').count(), 0)
      assert.equal(await page.getByRole('button', { name: 'ставка НДС не указана — анкета' }).count(), 0)
      // Цена → в т. ч. НДС 22 %: 1000 × 130,5 = 130 500 → НДС 23 532,79.
      const concrete = page.locator('.bid-vor tbody tr', { hasText: 'Бетон В25 W8' })
      await concrete.locator('.bid-money-input').fill('1000')
      await concrete.locator('.bid-money-input').press('Enter')
      await page.waitForFunction(() => /23\s532,79/.test(document.querySelector('.doc-tree-row.is-parent .bid-sum.is-total')?.title || ''), null, { timeout: 10000 })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('реестр: как у сотрудника, вкладка «Открытые» — только идущие тендеры; семь столбцов (№, Объект, Описание работ, Ваше участие, Приём КП, Ответственный инженер, кнопка); срока работ и пакета нет; прошлых тендеров (они — во вкладке «Завершённые») и договоров нет; поиск, «Участвую»', async () => {
    const { page, errors, close } = await open()
    try {
      const table = page.locator('table.tenders-registry')
      await table.waitFor({ timeout: 120000 })
      assert.equal(await page.locator('.tenders-page.ui-work.tp-dense.cab-registry').count(), 1, 'те же стили, что реестр сотрудника')
      const rows = table.locator('tbody > tr')
      assert.equal(await rows.count(), 3, 'три идущих тендера, отказавшегося нет')
      assert.equal(await table.getByText('Слаботочные системы').count(), 0, 'прошлый тендер (704) не показан')
      // Шапки страницы и вкладок нет: «Тендеры» и «Моя компания» — в боковой панели, раздела договоров нет и там.
      assert.equal(await page.locator('.cab-header, .cab-tabs, .cab-tab').count(), 0, 'шапки и вкладок страницы нет')
      // Единственные вкладки — «Открытые / Завершённые» реестра (как в реестре сотрудника, с числами): 3 идущих и 6 завершённых.
      assert.equal(await page.locator('[role="tablist"]').count(), 1)
      assert.deepEqual((await page.locator('.cab-registry .tender-tabs [role="tab"]').allTextContents()), ['Открытые3', 'Завершённые6'])
      assert.equal(await listTab(page, 'Открытые').getAttribute('aria-selected'), 'true')
      assert.deepEqual(await sidebar(page).locator('.nav-label').allTextContents(), ['Тендеры', 'Моя компания'], 'раздела договоров и «Профиля» нет')

      // Семь столбцов в этом порядке; последний — столбец кнопки (подпись — только для диктора).
      const heads = table.locator('thead th')
      assert.equal(await heads.count(), 7)
      assert.equal(await table.locator('colgroup col').count(), 7)
      const titles = (await heads.allTextContents()).map((h) => h.replace(/[↑↓]/g, '').trim())
      assert.deepEqual(titles.slice(0, 6), ['№', 'Объект', 'Описание работ', 'Ваше участие', 'Приём КП', 'Ответственный инженер'])
      for (const gone of ['Срок работ', 'Срок тендерных', 'Тендерный пакет', 'Участник', 'ВОР', 'План', 'материал', 'Примечание', 'Победител']) {
        assert.ok(!titles.join('|').includes(gone), `столбец «${gone}» в реестре подрядчика не показывается: ${titles.join('|')}`)
      }
      assert.ok(!titles.includes('КП'), 'столбца «КП» нет (есть «Приём КП»)')
      const last = heads.nth(6)
      assert.equal(await last.getAttribute('class'), null, 'столбец кнопки не сортируется')
      assert.equal(await last.locator('button').count(), 0)
      assert.equal(await last.evaluate((th) => th.innerText.replace(/\s+/g, ' ').trim()), 'Открыть', 'подпись только для диктора (ui-sr-only)')
      assert.equal(await last.locator('.ui-sr-only').count(), 1)

      const row = rows.filter({ has: page.getByRole('link', { name: 'Перейти к тендеру № 857' }) })
      assert.equal(await row.locator('td').count(), 7)
      assert.match(await row.locator('td').first().textContent(), /857/)
      assert.match(await row.textContent(), /ЖК Primavera к14/)
      assert.match(await row.textContent(), /Не участвуете/)
      // Приём КП — «до дд.мм.гггг» по сроку окончания; начала срока («20.10») в строке нет.
      assert.match(await text(row.locator('td[data-label="Приём КП"]')), /^до 30\.11\.2026( осталось \d+ дн\.)?$/)
      assert.doesNotMatch(await row.textContent(), /20\.10/, 'срок «с … по …» заменён на «до …»')
      assert.equal(await row.locator('a[href^="tel:"]').getAttribute('href'), 'tel:+77010000000')
      // Описание работ — теперь в строке (решение 18.12.2026; прежнее «в окне тендера, не в строке» отменено).
      assert.equal(await text(row.locator('td[data-label="Описание работ"]')), 'Бетонные полы паркинга')
      assert.equal(await row.locator('a[target="_blank"]').count(), 0, 'пакета в строке нет')
      // Адрес — всегда второй строкой, без кнопки «Показать адрес».
      assert.equal(await row.getByRole('button', { name: /адрес/i }).count(), 0, 'кнопки «Показать адрес» нет')
      assert.equal(await page.locator('.tp-addr-toggle, .tp-addr-block').count(), 0)
      assert.equal(await row.locator('.tp-obj-address').textContent(), 'Москва')

      // Кнопка «Перейти к тендеру»: контурная (рамка, без заливки, цвет ссылки), подпись в одну строку, помещается в свою ячейку.
      const btn = row.getByRole('link', { name: 'Перейти к тендеру № 857' })
      assert.equal((await btn.textContent()).trim(), 'Перейти к тендеру')
      const look = await btn.evaluate((el) => {
        const cs = getComputedStyle(el)
        const box = el.getBoundingClientRect()
        const cell = el.parentElement.getBoundingClientRect()
        const lineHeight = parseFloat(cs.lineHeight)
        return { background: cs.backgroundColor, color: cs.color, border: cs.borderTopWidth, borderColor: cs.borderTopColor, line: cs.textDecorationLine,
          fits: box.left >= cell.left && box.right <= cell.right, height: box.height, lineHeight,
          padY: parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + 2 * parseFloat(cs.borderTopWidth), scroll: el.scrollWidth - el.clientWidth }
      })
      assert.equal(look.background, 'rgba(0, 0, 0, 0)', 'кнопка контурная: без заливки')
      assert.equal(look.border, '1px', 'рамка')
      assert.notEqual(look.borderColor, 'rgba(0, 0, 0, 0)')
      assert.notEqual(look.color, 'rgb(255, 255, 255)', 'цвет ссылки, не белый на заливке')
      assert.equal(look.line, 'none')
      assert.ok(look.fits, 'кнопка в пределах ячейки')
      assert.ok(look.height >= 28, `высота ${look.height}`)
      assert.ok(look.scroll <= 0, `подпись помещается в кнопку: ${look.scroll}`)
      // Одна строка: высота кнопки — минимум (2rem) или строка + отступы, но не две строки текста.
      assert.ok(look.height < look.lineHeight * 2 + look.padY - 1, `подпись в одну строку, высота кнопки ${look.height}`)

      // Поиск — и по описанию работ (оно теперь и в строке), и по адресу.
      const search = page.locator('.cab-registry .tp-search')
      await search.fill('фасад')
      assert.equal(await rows.count(), 1)
      assert.deepEqual(await registryOrder(page), ['905'], 'найден по описанию «Фасадные работы»')
      await search.fill('дорогомиловская')
      assert.deepEqual(await registryOrder(page), ['905'], 'найден по адресу')
      await search.fill('нет такого')
      assert.equal(await text(rows.first()), 'По запросу ничего не найдено.')
      assert.equal(await rows.first().locator('td').getAttribute('colspan'), '7', 'пустая строка — на все семь столбцов')
      await search.fill('')
      assert.equal(await rows.count(), 3)

      // «Участвую» — переключатель (прежние вкладки «Все тендеры» / «Участвую» убраны): включён — только свои, выключен — все.
      // Имя для диктора — «Участвую» без числа; число — рядом на экране и в подсказке (описание переключателя).
      const mine = page.getByRole('switch', { name: 'Участвую', exact: true })
      assert.equal(await mine.getAttribute('aria-checked'), 'false')
      assert.equal(await text(mine.locator('.cab-switch-count')), '1', 'сколько тендеров с участием')
      assert.equal(await mine.getAttribute('title'), 'Тендеров с вашим участием: 1')
      assert.match(await text(page.locator('.cab-registry .cab-shown')), /Показано 3 из 3/)
      await mine.click()
      assert.equal(await mine.getAttribute('aria-checked'), 'true')
      assert.deepEqual(await registryOrder(page), ['905'])
      assert.match(await text(page.locator('.cab-registry .cab-shown')), /Показано 1 из 3/)
      // Вместе с поиском — оба условия: «Благоустройство» (911) — не из своих.
      await search.fill('благоустройство')
      assert.equal(await text(rows.first()), 'По запросу ничего не найдено.')
      await search.fill('')
      await mine.click()
      assert.equal(await mine.getAttribute('aria-checked'), 'false')
      assert.equal(await rows.count(), 3)
      // С клавиатуры: фокус на переключателе, пробел включает и выключает.
      await mine.focus()
      await page.keyboard.press('Space')
      assert.equal(await mine.getAttribute('aria-checked'), 'true')
      await page.keyboard.press('Space')
      assert.equal(await mine.getAttribute('aria-checked'), 'false')

      // Открытие и возврат (стенд — MemoryRouter: кнопку браузера здесь не проверить).
      await openTender(page, 857)
      await page.locator('.tsc-crumbs').getByRole('link', { name: 'Тендеры' }).click()
      await table.waitFor()
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('реестр, 1280: столбцы в нужном порядке и ширинах; адрес — второй строкой под названием (длинный переносится в своей ячейке); описание — до трёх строк с «Показать полностью»; срок «до дд.мм.гггг»; без выхода за окно', async () => {
    const { page, errors, close } = await open('', { width: 1280, height: 900 })
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      const grid = await page.evaluate(() => {
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
        const table = document.querySelector('table.tenders-registry')
        const ths = [...table.querySelectorAll('thead th')].map((th) => th.getBoundingClientRect())
        const wrap = table.parentElement
        return {
          lefts: ths.map((r) => Math.round(r.left)), widths: ths.map((r) => +(r.width / rem).toFixed(2)),
          tableMinRem: parseFloat(getComputedStyle(table).minWidth) / rem,
          pageOver: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          wrapOver: wrap.scrollWidth - wrap.clientWidth,
        }
      })
      assert.deepEqual(grid.lefts, [...grid.lefts].sort((x, y) => x - y), 'столбцы идут слева направо в порядке шапки')
      // Ширины в rem: 3,25 / авто / авто / 8,25 / 6,75 / 9 / 9 (допуск 0,25rem на границы ячеек); объект и описание делят остаток поровну
      // (решение владельца 28.12.2026).
      const fixed = [3.25, null, null, 8.25, 6.75, 9, 9]
      fixed.forEach((w, i) => { if (w != null) assert.ok(Math.abs(grid.widths[i] - w) < 0.25, `столбец ${i + 1}: ${grid.widths[i]}rem вместо ${w}rem (${grid.widths})`) })
      assert.ok(Math.abs(grid.widths[1] - grid.widths[2]) < 0.5, `объект и описание — одной ширины: ${grid.widths}`)
      assert.ok(grid.widths[2] > 12, `описанию остаётся не меньше 12rem: ${grid.widths[2]}`)
      assert.equal(grid.tableMinRem, 59, 'min-width таблицы 59rem')
      assert.ok(grid.pageOver <= 1, `страница шире окна на ${grid.pageOver}px`)
      assert.ok(grid.wrapOver <= 1, `таблица прокручивается внутри обёртки на ${grid.wrapOver}px при 1280`)

      // 905: длинный адрес — второй строкой под названием, внутри своей ячейки; кнопки «Показать адрес» нет.
      const row = page.locator('table.tenders-registry tbody tr', { has: page.getByRole('link', { name: 'Перейти к тендеру № 905' }) })
      const obj = await row.locator('td').nth(1).evaluate((td) => {
        const name = td.firstElementChild.getBoundingClientRect()
        const addr = td.querySelector('.tp-obj-address').getBoundingClientRect()
        const cell = td.getBoundingClientRect()
        return { below: addr.top >= name.bottom - 1, within: addr.right <= cell.right + 0.5 && addr.left >= cell.left - 0.5,
          lines: Math.round(addr.height / (parseFloat(getComputedStyle(td.querySelector('.tp-obj-address')).lineHeight) || 16)), nameText: td.firstElementChild.textContent }
      })
      assert.equal(obj.nameText, 'ЖК Примавера')
      assert.ok(obj.below, 'адрес — под названием')
      assert.ok(obj.within, 'адрес не выходит за ячейку')
      assert.ok(obj.lines >= 3, `длинный адрес переносится на несколько строк: ${obj.lines}`)
      assert.equal(await row.locator('.tp-obj-address').textContent(), 'Москва, Большая Дорогомиловская улица, дом 10, корпус 2, строение 5, подъезд 3, этаж 12')
      // 911 — без адреса: второй строки нет.
      const noAddr = page.locator('table.tenders-registry tbody tr', { has: page.getByRole('link', { name: 'Перейти к тендеру № 911' }) })
      assert.equal(await noAddr.locator('.tp-obj-address').count(), 0)

      // Описание 905 — три строки и «Показать полностью»; полный текст в DOM; раскрытие и сворачивание.
      const desc = row.locator('td[data-label="Описание работ"]')
      const clamp = desc.locator('.ui-clamp')
      const full = await clamp.textContent()
      assert.match(full, /гарантийное обслуживание фасада\.$/, 'полный текст — в DOM')
      const lines = () => clamp.evaluate((el) => {
        const cs = getComputedStyle(el)
        const lineHeight = Number.isFinite(parseFloat(cs.lineHeight)) ? parseFloat(cs.lineHeight) : parseFloat(cs.fontSize) * 1.3
        return Math.round(el.clientHeight / lineHeight)
      })
      assert.equal(await lines(), 3, 'до трёх строк')
      const toggle = desc.getByRole('button', { name: 'Показать полностью' })
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
      await toggle.click()
      assert.ok((await lines()) > 3, 'раскрыто целиком')
      await desc.getByRole('button', { name: 'Свернуть' }).click()
      assert.equal(await lines(), 3)
      // Короткое описание — без кнопки.
      const short = page.locator('table.tenders-registry tbody tr', { has: page.getByRole('link', { name: 'Перейти к тендеру № 857' }) }).locator('td[data-label="Описание работ"]')
      assert.equal(await short.getByRole('button').count(), 0)

      // Срок — «до дд.мм.гггг» целиком в одной строке; 911 (2020) — просрочка без красного и без «осталось».
      const dates = await page.locator('table.tenders-registry tbody td[data-label="Приём КП"]').allInnerTexts()
      assert.deepEqual(dates.map((d) => d.replace(/\s+/g, ' ').trim()).sort(), ['до 01.12.2026', 'до 15.01.2020', 'до 30.11.2026'])
      assert.equal(await page.locator('table.tenders-registry tbody .rg-until').evaluateAll((els) => els.every((e) => getComputedStyle(e).whiteSpace === 'nowrap')), true)
      assert.equal(await page.locator('table.tenders-registry tbody .rg-soon').count(), 0, 'срок не близко — «осталось N дн.» нет')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('реестр: срок близко — под «до дд.мм.гггг» строка «осталось N дн.» (по свойству ячейки); дальше трёх дней и прошёл — нет', async () => {
    // Стенд ?soonDays=N: срок приёма № 857 — через N дней от сегодняшнего (по часам браузера), № 905 — через N + 5.
    const soon = async (days) => {
      const { page, errors, close } = await open(`&soonDays=${days}`, { width: 1280, height: 900 })
      try {
        await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
        const cell = (num) => page.locator('table.tenders-registry tbody tr', { has: page.getByRole('link', { name: `Перейти к тендеру № ${num}` }) }).locator('td[data-label="Приём КП"]')
        const result = { c857: await text(cell(857)), c905: await text(cell(905)), c911: await text(cell(911)), errors }
        await close()
        return result
      } catch (e) { await close(); throw e }
    }
    const two = await soon(2)
    assert.match(two.c857, /^до \d{2}\.\d{2}\.\d{4} осталось 2 дн\.$/, 'срок через два дня — предупреждение')
    assert.match(two.c905, /^до \d{2}\.\d{2}\.\d{4}$/, 'через семь дней — без предупреждения')
    assert.equal(two.c911, 'до 15.01.2020', 'срок прошёл — без «осталось» (и без красного: статус идущего тендера)')
    assert.deepEqual(two.errors, [])
    const four = await soon(4)
    assert.match(four.c857, /^до \d{2}\.\d{2}\.\d{4}$/, 'через четыре дня — ещё не близко (предупреждение с трёх)')
  })

  it('реестр: сортировка по № (сразу, по возрастанию), объекту, участию, приёму КП и ответственному; aria-sort у одного столбца; кнопка «Перейти к тендеру» не сортирует; с клавиатуры', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      const th = (name) => page.locator('table.tenders-registry thead th', { hasText: name })
      const sortState = async () => page.locator('table.tenders-registry thead th').evaluateAll((els) => els.map((e) => [e.getAttribute('aria-sort'), e.classList.contains('is-sorted')]))
      const NONE = [null, false]

      // По умолчанию — № по возрастанию.
      assert.deepEqual(await registryOrder(page), ['857', '905', '911'])
      assert.deepEqual(await sortState(), [['ascending', true], NONE, NONE, NONE, NONE, NONE, NONE])
      assert.match(await text(th('№')), /↑/)

      await th('№').click()
      assert.deepEqual(await registryOrder(page), ['911', '905', '857'])
      assert.deepEqual(await sortState(), [['descending', true], NONE, NONE, NONE, NONE, NONE, NONE])
      assert.match(await text(th('№')), /↓/)
      await th('№').click()
      assert.deepEqual(await registryOrder(page), ['857', '905', '911'])

      // Приём КП — по сроку окончания: 911 (2020), 857 (30.11.2026), 905 (01.12.2026); второй щелчок — наоборот.
      await th('Приём КП').click()
      assert.deepEqual(await registryOrder(page), ['911', '857', '905'])
      assert.deepEqual(await sortState(), [NONE, NONE, NONE, NONE, ['ascending', true], NONE, NONE], 'признак — у нового столбца, у № снят')
      await th('Приём КП').click()
      assert.deepEqual(await registryOrder(page), ['905', '857', '911'])
      assert.equal(await th('Приём КП').getAttribute('aria-sort'), 'descending')

      // Ваше участие: сначала те, кто участвует (905 — приглашён), затем не участвующие — между собой по номеру.
      await th('Ваше участие').click()
      assert.deepEqual(await registryOrder(page), ['905', '857', '911'])
      assert.equal(await th('Ваше участие').getAttribute('aria-sort'), 'ascending')
      await th('Ваше участие').click()
      assert.deepEqual(await registryOrder(page), ['857', '911', '905'])

      // Объект: русская сортировка — «ЖК Примавера» (905, 911; равные — по номеру) раньше «ЖК Primavera к14» (857, латиница).
      await th('Объект').click()
      assert.deepEqual(await registryOrder(page), ['905', '911', '857'])
      assert.equal(await th('Объект').getAttribute('aria-sort'), 'ascending')
      await th('Объект').click()
      assert.deepEqual(await registryOrder(page), ['857', '905', '911'])

      // Описание работ: «Бетонные полы паркинга» (857), «Благоустройство» (911), «Фасадные работы…» (905) — по алфавиту.
      await th('Описание работ').click()
      assert.deepEqual(await registryOrder(page), ['857', '911', '905'])
      assert.deepEqual(await sortState(), [NONE, NONE, ['ascending', true], NONE, NONE, NONE, NONE])
      await th('Описание работ').click()
      assert.deepEqual(await registryOrder(page), ['905', '911', '857'])
      assert.equal(await th('Описание работ').getAttribute('aria-sort'), 'descending')

      // Ответственный инженер: Иванов, Петров, Сидоров.
      await th('Ответственный инженер').click()
      assert.deepEqual(await registryOrder(page), ['857', '905', '911'])
      assert.deepEqual(await sortState(), [NONE, NONE, NONE, NONE, NONE, ['ascending', true], NONE])
      await th('Ответственный инженер').click()
      assert.deepEqual(await registryOrder(page), ['911', '905', '857'])

      // Столбец кнопки не сортирует: порядок и признак прежние.
      await page.locator('table.tenders-registry thead th').nth(6).click()
      assert.deepEqual(await registryOrder(page), ['911', '905', '857'])
      assert.deepEqual(await sortState(), [NONE, NONE, NONE, NONE, NONE, ['descending', true], NONE])

      // С клавиатуры: в заголовке — кнопка (Tab, Enter, пробел); нажатие переключает сортировку один раз.
      const btn = th('Приём КП').locator('button.cab-sort-btn')
      await btn.focus()
      await page.keyboard.press('Enter')
      assert.deepEqual(await registryOrder(page), ['911', '857', '905'])
      assert.equal(await th('Приём КП').getAttribute('aria-sort'), 'ascending')
      await page.keyboard.press('Space')
      assert.deepEqual(await registryOrder(page), ['905', '857', '911'])
      assert.equal(await th('Приём КП').getAttribute('aria-sort'), 'descending')

      // Сортировка работает и вместе с отбором: «Участвую» оставляет одну строку при любой сортировке.
      await page.getByRole('switch', { name: /Участвую/ }).click()
      assert.deepEqual(await registryOrder(page), ['905'])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('реестр, меньше статусов (решение 24.12.2026 № 2): заявка на рассмотрении — «Участник», отклонённая — «Отклонена»; в сортировке заявка стоит вместе с участниками', async () => {
    // Заявка «ООО Альфа» на открытый № 857 — на рассмотрении, на открытый № 911 (без приглашения) — отклонена.
    const requests = () => {
      let fdb
      Object.defineProperty(window, '__fakeDb', {
        configurable: true,
        get() { return fdb },
        set(v) {
          fdb = v
          v.tender_bid_requests.push(
            { id: 'req-pending', tender_id: 't-open', counterparty_id: 'cp-alpha', status: 'pending', requested_at: '2026-10-20T10:00:00Z' },
            { id: 'req-rejected', tender_id: 't-late', counterparty_id: 'cp-alpha', status: 'rejected', requested_at: '2026-10-20T10:00:00Z' },
          )
        },
      })
    }
    const { page, errors, close } = await open('', undefined, { init: requests })
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      const chip = (num) => page.locator('table.tenders-registry tbody tr', { has: page.locator('td.tp-num', { hasText: String(num) }) })
        .locator('td[data-label="Ваше участие"] .cab-chip')
      assert.equal(await text(chip(857)), 'Участник')
      assert.match(await chip(857).getAttribute('class'), /\bis-done\b/)
      assert.equal(await text(chip(911)), 'Отклонена')
      assert.match(await chip(911).getAttribute('class'), /\bis-off\b/)
      assert.equal(await page.getByText(/рассмотрени/).count(), 0)

      // 857 (заявка) и 905 (приглашение) — одна группа, внутри по номеру; отклонённый 911 — после них.
      const th = (name) => page.locator('table.tenders-registry thead th', { hasText: name })
      await th('№').click()
      assert.deepEqual(await registryOrder(page), ['911', '905', '857'])
      await th('Ваше участие').click()
      assert.deepEqual(await registryOrder(page), ['857', '905', '911'])
      await th('Ваше участие').click()
      assert.deepEqual(await registryOrder(page), ['911', '857', '905'])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('боковая панель кабинета: под логотипом только название организации, без подписи; «Тендеры» без счётчика; нижним блоком «Моя компания» и «Выйти», «Профиля» нет; уведомлений нет; раздел — в адресе, из окна тендера «Тендеры» возвращает реестр', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      const side = sidebar(page)
      // Под логотипом — только название организации (решение 04.12.2026), целиком — и в подсказке. Подписи «Кабинет подрядчика» нет
      // (п. 3 волны 18.12.2026): условный рендер, а не скрытый элемент.
      const org = side.locator('.sidebar-brand .sidebar-org')
      assert.equal(await side.locator('.sidebar-subtitle').count(), 0, 'подписи под логотипом нет')
      assert.equal(await side.getByText('Кабинет подрядчика').count(), 0, 'слов «Кабинет подрядчика» в панели нет')
      assert.equal(await text(org), 'ООО Альфа')
      assert.equal(await org.getAttribute('title'), 'ООО Альфа')
      assert.ok(await org.evaluate((el) => el.getBoundingClientRect().top >= el.parentElement.querySelector('.sidebar-title').getBoundingClientRect().bottom - 1),
        'название — строкой под логотипом')
      // Основной раздел — «Тендеры», счётчика у него нет (решение пользователя 04.12.2026); нижний блок — «Моя компания» и «Выйти».
      assert.deepEqual(await side.locator('nav.sidebar-nav .nav-label').allTextContents(), ['Тендеры'])
      assert.equal(await side.locator('.nav-badge').count(), 0, 'счётчиков в панели подрядчика нет')
      assert.equal(await text(side.getByRole('link', { name: /^Тендеры/ })), 'Тендеры')
      assert.deepEqual((await side.locator('.sidebar-footer .nav-label, .sidebar-footer .logout-label').allTextContents()).map((t) => t.trim()),
        ['Моя компания', 'Выйти'])
      assert.equal(await side.getByText('Профиль').count(), 0, 'пункта «Профиль» нет (учётная запись и пароль — в «Моей компании»)')
      assert.equal(await side.getByText('Уведомления').count(), 0, 'уведомлений у подрядчика нет')
      assert.equal(await side.locator('a[href="/notifications"]').count(), 0)
      // Разделы — ссылками; у «Моей компании» адрес с ?tab=company; на /profile подрядчик не ведёт (только сотруднику).
      assert.equal(await side.getByRole('link', { name: /^Тендеры/ }).getAttribute('href'), '/contractor')
      assert.equal(await side.getByRole('link', { name: 'Моя компания' }).getAttribute('href'), '/contractor?tab=company')
      assert.equal(await side.locator('a[href="/profile"]').count(), 0, 'на /profile подрядчика вернуло бы в кабинет')
      assert.equal(await side.getByRole('link', { name: /^Тендеры/ }).getAttribute('aria-current'), 'page')
      assert.equal(await side.getByRole('link', { name: 'Моя компания' }).getAttribute('aria-current'), null)

      // «Моя компания»: раздел меняется, реестра нет; активный пункт — он.
      await goCompany(page)
      await page.locator('.cab-org').waitFor({ timeout: 30000 })
      assert.equal(await page.locator('table.tenders-registry').count(), 0)
      assert.equal(await side.getByRole('link', { name: 'Моя компания' }).getAttribute('aria-current'), 'page')
      assert.equal(await side.getByRole('link', { name: /^Тендеры/ }).getAttribute('aria-current'), null)
      assert.equal(await side.locator('.nav-item.active').count(), 1)

      // «Тендеры» — снова реестр; открытый тендер: «Тендеры» ведёт из окна тендера в реестр.
      await goTenders(page)
      await page.locator('table.tenders-registry').waitFor()
      assert.equal(await side.getByRole('link', { name: 'Моя компания' }).getAttribute('aria-current'), null)
      await openTender(page, 857)
      assert.equal(await page.locator('table.tenders-registry').count(), 0)
      await goTenders(page)
      await page.locator('table.tenders-registry').waitFor()
      assert.equal(await page.locator('.tsc-head').count(), 0)

      // «Моя компания» (учётная запись и пароль — там): подсвечен только этот пункт.
      await goCompany(page)
      await page.locator('.cab-org').waitFor({ timeout: 30000 })
      assert.equal(await page.locator('table.tenders-registry').count(), 0)
      assert.equal(await side.getByRole('link', { name: 'Моя компания' }).getAttribute('aria-current'), 'page')
      assert.equal(await side.locator('.nav-item.active').count(), 1)
      assert.equal(await page.getByTestId('stand-location').count(), 0, 'кабинет не покинут')

      // «Выйти».
      await side.getByRole('button', { name: 'Выйти' }).click()
      await page.getByTestId('stand-location').filter({ hasText: 'Вход подрядчика' }).waitFor({ timeout: 10000 })
      assert.equal(await page.evaluate(() => window.__loggedOut), 1, 'сессия закрыта, подрядчика отправляют на его вход (/partner)')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('боковая панель: длинное название организации — в две строки с многоточием, целиком в подсказке; в свёрнутом меню скрыто, на телефоне — в выезжающей панели', async () => {
    const name = 'Общество с ограниченной ответственностью «Строительно-монтажное управление № 17 Северо-Западного региона»'
    const { page, errors, close } = await open(`&orgName=${encodeURIComponent(name)}`, { width: 1280, height: 720 })
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      const side = sidebar(page)
      const org = side.locator('.sidebar-org')
      assert.equal(await org.getAttribute('title'), name)
      const box = await org.evaluate((el) => {
        const lh = parseFloat(getComputedStyle(el).lineHeight)
        const side = el.closest('aside').getBoundingClientRect()
        const r = el.getBoundingClientRect()
        return { lines: Math.round(r.height / lh), clipped: el.scrollHeight > el.clientHeight + 1, inside: r.right <= side.right + 0.5 }
      })
      assert.deepEqual(box, { lines: 2, clipped: true, inside: true }, 'две строки, остальное обрезано, в пределах панели')

      // Свёрнутое меню: шапка с логотипом, подписью и названием скрыта, пункты — иконками.
      await side.getByRole('button', { name: 'Свернуть меню' }).click()
      await page.waitForFunction(() => document.querySelector('aside.sidebar').classList.contains('is-collapsed'))
      assert.equal(await org.isVisible(), false, 'в свёрнутом меню название не видно')
      assert.equal(await side.getByRole('link', { name: 'Моя компания' }).getAttribute('title'), 'Моя компания')
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      assert.ok(overflow <= 1, `страница шире окна на ${overflow}px`)
      await side.getByRole('button', { name: 'Развернуть меню' }).click()
      await page.waitForFunction(() => !document.querySelector('aside.sidebar').classList.contains('is-collapsed'))
      assert.equal(await org.isVisible(), true)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('прямая ссылка ?tab=company (и F5): сразу «Моя компания», пункт панели активен; без параметра — реестр', async () => {
    const { page, errors, close } = await open('&route=%2Fcontractor%3Ftab%3Dcompany')
    try {
      await page.locator('.cab-org').waitFor({ timeout: 120000 })
      assert.equal(await page.locator('table.tenders-registry').count(), 0)
      assert.equal(await sidebar(page).getByRole('link', { name: 'Моя компания' }).getAttribute('aria-current'), 'page')
      assert.equal(await sidebar(page).getByRole('link', { name: /^Тендеры/ }).getAttribute('aria-current'), null)
      assert.equal(await page.locator('.cab-header, .cab-tabs, [role="tablist"]').count(), 0)
      await goTenders(page)
      await page.locator('table.tenders-registry').waitFor()
      assert.equal(await sidebar(page).getByRole('link', { name: /^Тендеры/ }).getAttribute('aria-current'), 'page')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('телефон: меню — выезжающая панель; «Моя компания» открывает раздел и закрывает меню', async () => {
    const { page, errors, close } = await open('', { width: 390, height: 844 })
    try {
      await page.getByRole('link', { name: 'Перейти к тендеру № 857' }).waitFor({ timeout: 120000 })
      const side = sidebar(page)
      // В верхней полосе — только логотип: подписи «Кабинет подрядчика» нет (п. 3.1 волны 18.12.2026).
      assert.equal(await page.locator('.mobile-topbar .mobile-topbar-sub').count(), 0, 'подписи под логотипом в полосе нет')
      assert.equal(await page.locator('.mobile-topbar').getByText('Кабинет подрядчика').count(), 0)
      assert.equal(await page.locator('.mobile-topbar .mobile-topbar-brand .brand-logo').count(), 1, 'логотип на месте')
      const topbar = await page.locator('.mobile-topbar').evaluate((el) => ({ scroll: el.scrollWidth, width: el.clientWidth }))
      assert.ok(topbar.scroll <= topbar.width + 1, `верхняя полоса не шире экрана: ${JSON.stringify(topbar)}`)
      assert.equal(await side.evaluate((el) => el.classList.contains('is-open')), false, 'меню закрыто')
      await page.getByRole('button', { name: 'Открыть меню' }).click()
      assert.equal(await side.evaluate((el) => el.classList.contains('is-open')), true)
      // В выезжающей панели — название организации под логотипом, без подписи и без «Профиля».
      await side.locator('.sidebar-org').waitFor({ state: 'visible' })
      assert.equal(await text(side.locator('.sidebar-org')), 'ООО Альфа')
      assert.equal(await side.locator('.sidebar-subtitle').count(), 0)
      assert.equal(await side.getByText('Профиль').count(), 0)
      await goCompany(page)
      await page.locator('.cab-org').waitFor({ timeout: 30000 })
      assert.equal(await side.evaluate((el) => el.classList.contains('is-open')), false, 'после выбора раздела меню закрылось')
      assert.equal(await side.getByRole('link', { name: 'Моя компания' }).getAttribute('aria-current'), 'page', '«Моя компания» подсвечена')
      // «Моя компания» из уже открытой «Моей компании» — тот же адрес, но меню всё равно закрывается (иначе нажатие выглядит пустым).
      await page.getByRole('button', { name: 'Открыть меню' }).click()
      assert.equal(await side.evaluate((el) => el.classList.contains('is-open')), true)
      await goCompany(page)
      await page.waitForFunction(() => !document.querySelector('aside.sidebar').classList.contains('is-open'), null, { timeout: 5000 })
      assert.equal(await page.locator('.cab-org').count(), 1, 'раздел тот же — «Моя компания»')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('отметка участия — функцией кабинета; договоры не запрашиваются; прямых обращений к таблицам организации и тендеров нет', async () => {
    const { page, errors, close } = await open()
    try {
      await openTender(page, 905)
      await openOffer(page)
      await page.getByRole('button', { name: 'Отказаться от участия' }).click()
      await page.waitForFunction(() => window.__bidCalls.some((c) => c.fn === 'contractor_set_participation'))
      assert.deepEqual(await calls(page, 'contractor_set_participation'), [{ fn: 'contractor_set_participation', p_tender: 't-inv', p_status: 'declined' }])
      await page.locator('table.tenders-registry').waitFor()
      assert.equal(await page.getByRole('link', { name: 'Перейти к тендеру № 905' }).count(), 0, 'после отказа тендера в кабинете нет')
      const direct = await page.evaluate(() => window.__supabaseStats.requests.map((r) => r.table))
      assert.ok(!direct.includes('rpc:contractor_contracts'), 'договоры кабинету не нужны')
      for (const table of ['tenders', 'objects', 'contracts', 'contract_counterparties', 'counterparties', 'tender_counterparties']) {
        assert.ok(!direct.includes(table), `прямое обращение к ${table}`)
      }
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('телефон: реестр карточками с подписями (семь ячеек, «Описание работ» и «Ответственный инженер»), адрес второй строкой, кнопка «Перейти к тендеру» в одну строку на всю карточку; без прокрутки страницы вбок', async () => {
    const { page, errors, close } = await open('', { width: 390, height: 844 })
    try {
      await page.getByRole('link', { name: 'Перейти к тендеру № 857' }).waitFor({ timeout: 60000 })
      const listOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      assert.ok(listOverflow <= 1, `реестр шире экрана на ${listOverflow}px`)
      const button = await page.getByRole('link', { name: 'Перейти к тендеру № 857' }).boundingBox()
      assert.ok(button.width > 200, `кнопка на всю карточку, ширина ${button.width}`)
      assert.ok(button.height >= 40, `кнопка под палец, высота ${button.height}`)
      assert.ok(button.height < 56, `подпись «Перейти к тендеру» в одну строку, высота ${button.height}`)
      // Ячейки карточки — с подписями (data-label): шапки таблицы на телефоне нет; срока работ и пакета среди них нет.
      const card = page.locator('table.tenders-registry tbody tr').filter({ has: page.getByRole('link', { name: 'Перейти к тендеру № 857' }) })
      assert.deepEqual(await card.locator('td').evaluateAll((els) => els.map((e) => e.getAttribute('data-label'))),
        ['№', 'Объект', 'Описание работ', 'Ваше участие', 'Приём КП', 'Ответственный инженер', null])
      assert.deepEqual(await card.locator('td[data-label]').evaluateAll((els) => els.map((e) => getComputedStyle(e, '::before').content)),
        ['"№"', '"Объект"', '"Описание работ"', '"Ваше участие"', '"Приём КП"', '"Ответственный инженер"'], 'подписи видны над значениями')
      assert.equal(await page.locator('table.tenders-registry thead').evaluate((el) => getComputedStyle(el).display), 'none')
      // Адрес — второй строкой под названием и в пределах карточки (905 — длинный).
      const long = page.locator('table.tenders-registry tbody tr').filter({ has: page.getByRole('link', { name: 'Перейти к тендеру № 905' }) })
      const geo = await long.locator('td[data-label="Объект"]').evaluate((td) => {
        const name = td.firstElementChild.getBoundingClientRect()
        const addr = td.querySelector('.tp-obj-address').getBoundingClientRect()
        const cell = td.getBoundingClientRect()
        return { below: addr.top >= name.bottom - 1, within: addr.right <= cell.right + 0.5 }
      })
      assert.ok(geo.below && geo.within, `адрес под названием и внутри карточки: ${JSON.stringify(geo)}`)
      // Карточки без вертикальных линий (разделители столбцов — только на компьютере).
      assert.deepEqual(await card.locator('td').evaluateAll((els) => els.map((e) => getComputedStyle(e).borderLeftWidth)), Array(7).fill('0px'))
      const mine = await page.getByRole('switch', { name: /Участвую/ }).boundingBox()
      assert.ok(mine.height >= 40 && mine.x + mine.width <= 390, `переключатель под палец и в пределах экрана: ${JSON.stringify(mine)}`)
      await openTender(page, 857)
      await page.getByRole('button', { name: 'Участвовать и расценить' }).click()
      await bidCount(page, 'Материалы', 2).waitFor({ timeout: 60000 })
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      assert.ok(overflow <= 1, `страница шире экрана на ${overflow}px`)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // Чип почты тендерного отдела над реестром (shared/ui/contact-chip): письмо — mailto:, «Скопировать» — буфер обмена
  // (navigator.clipboard подменён: стенду не нужны разрешения браузера). На телефоне — во всю ширину под заголовком, копирование значком.
  const fakeClipboard = () => {
    window.__copied = []
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value) => { window.__copied.push(value) } } })
  }

  it('почта тендерного отдела: чип справа от заголовка; письмо — mailto:tender.osp@su10.ru; «Скопировать» кладёт адрес в буфер и подтверждает', async () => {
    const { page, errors, close } = await open('', { width: 1280, height: 900 }, { init: fakeClipboard })
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      const chip = page.locator('.cab-registry .sh-contact-chip')
      assert.equal(await chip.count(), 1)
      assert.equal(await text(chip.locator('.sh-contact-chip__label')), 'Связь с тендерным отделом')
      const mail = chip.getByRole('link', { name: 'tender.osp@su10.ru' })
      assert.equal(await mail.getAttribute('href'), 'mailto:tender.osp@su10.ru')
      // Справа от заголовка в одной строке шапки.
      const pos = await page.evaluate(() => {
        const h2 = document.querySelector('.cab-registry .page-header h2').getBoundingClientRect()
        const c = document.querySelector('.cab-registry .sh-contact-chip__body').getBoundingClientRect()
        const headEl = document.querySelector('.cab-registry .page-header')
        const head = headEl.getBoundingClientRect()
        const cs = getComputedStyle(headEl)
        const inner = head.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth)
        return { sameRow: c.top < h2.bottom && c.bottom > h2.top, right: c.left > h2.right, flush: inner - c.right }
      })
      assert.ok(pos.sameRow && pos.right, `чип справа от заголовка: ${JSON.stringify(pos)}`)
      assert.ok(Math.abs(pos.flush) <= 2, `чип прижат к правому краю содержимого шапки: ${pos.flush}px`)

      const copy = chip.getByRole('button', { name: 'Скопировать адрес tender.osp@su10.ru' })
      assert.equal(await text(copy), 'Скопировать', 'на компьютере у кнопки видна подпись')
      await copy.click()
      await page.waitForFunction(() => document.querySelector('.cab-registry .sh-contact-chip__copy').textContent.trim() === 'Скопировано', null, { timeout: 5000 })
      assert.deepEqual(await page.evaluate(() => window.__copied), ['tender.osp@su10.ru'])
      assert.equal(await text(chip.locator('[role="status"]')), 'Скопировано', 'итог — и для диктора')
      await page.waitForFunction(() => document.querySelector('.cab-registry .sh-contact-chip__copy').textContent.trim() === 'Скопировать', null, { timeout: 5000 })
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('почта тендерного отдела, телефон: чип во всю ширину под заголовком, копирование значком (имя — в aria-label), адрес целиком', async () => {
    const { page, errors, close } = await open('', { width: 390, height: 844 }, { init: fakeClipboard })
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      const geo = await page.evaluate(() => {
        const h2 = document.querySelector('.cab-registry .page-header h2').getBoundingClientRect()
        const body = document.querySelector('.cab-registry .sh-contact-chip__body').getBoundingClientRect()
        const slot = document.querySelector('.cab-registry .cab-head-contact').getBoundingClientRect()
        const headEl = document.querySelector('.cab-registry .page-header')
        const cs = getComputedStyle(headEl)
        const headInner = headEl.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth)
        const value = document.querySelector('.cab-registry .sh-contact-chip__value')
        const copy = document.querySelector('.cab-registry .sh-contact-chip__copy')
        const copyText = copy.querySelector('.sh-contact-chip__copy-text').getBoundingClientRect()
        return { below: body.top >= h2.bottom - 1, full: Math.round(body.width), head: Math.round(headInner), slot: Math.round(slot.width),
          valueCut: value.scrollWidth - value.clientWidth, copyW: Math.round(copy.getBoundingClientRect().width), copyTextW: copyText.width,
          over: document.documentElement.scrollWidth - document.documentElement.clientWidth }
      })
      assert.ok(geo.below, 'чип — под заголовком')
      assert.ok(Math.abs(geo.full - geo.head) <= 2 && Math.abs(geo.slot - geo.head) <= 2, `чип во всю ширину содержимого шапки: чип ${geo.full}, место ${geo.slot}, шапка ${geo.head}`)
      assert.equal(geo.valueCut, 0, 'адрес помещается целиком, без многоточия')
      assert.ok(geo.copyW <= 40, `копирование — значком, ширина кнопки ${geo.copyW}`)
      assert.ok(geo.copyTextW <= 1, 'подпись «Скопировать» на экране не занимает места')
      assert.ok(geo.over <= 1, `страница шире экрана на ${geo.over}px`)
      const copy = page.getByRole('button', { name: 'Скопировать адрес tender.osp@su10.ru' })
      await copy.click()
      assert.deepEqual(await page.evaluate(() => window.__copied), ['tender.osp@su10.ru'])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('тендеров нет: шапка реестра и чип почты остаются, под ними сообщение; поиска и таблицы нет', async () => {
    for (const [width, height] of [[1280, 900], [390, 844]]) {
      const { page, errors, close } = await open('&noTenders=1', { width, height }, { init: fakeClipboard })
      try {
        await page.locator('.cab-registry .cab-state').waitFor({ timeout: 120000 })
        assert.equal(await text(page.locator('.cab-registry .page-header h2')), 'Открытые тендеры', `${width}: заголовок`)
        assert.equal(await page.locator('.cab-registry .sh-contact-chip').count(), 1, `${width}: чип почты на месте`)
        assert.equal(await page.getByRole('link', { name: 'tender.osp@su10.ru' }).getAttribute('href'), 'mailto:tender.osp@su10.ru')
        assert.equal(await text(page.locator('.cab-registry .cab-state')), 'Открытых тендеров сейчас нет. Как только отдел объявит тендер, он появится здесь.')
        assert.equal(await page.locator('table.tenders-registry, .tp-filters').count(), 0, `${width}: без таблицы и поиска`)
        const order = await page.evaluate(() => {
          const head = document.querySelector('.cab-registry .page-header').getBoundingClientRect()
          const state = document.querySelector('.cab-registry .cab-state').getBoundingClientRect()
          return { under: state.top >= head.bottom - 1, over: document.documentElement.scrollWidth - document.documentElement.clientWidth }
        })
        assert.ok(order.under, `${width}: сообщение под шапкой`)
        assert.ok(order.over <= 1, `${width}: страница шире окна на ${order.over}px`)
        await page.getByRole('button', { name: 'Скопировать адрес tender.osp@su10.ru' }).click()
        assert.deepEqual(await page.evaluate(() => window.__copied), ['tender.osp@su10.ru'], `${width}: копирование работает и без тендеров`)
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
  })

  it('реестр в тёмной теме: разметка и кнопка те же, текст читается (у подрядчика переключателя нет — тема из браузера), чип почты с контрастной подписью', async () => {
    const { page, errors, close } = await open('', { width: 1280, height: 900 }, { init: () => localStorage.setItem('theme', 'dark') })
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark')
      const info = await page.evaluate(() => {
        // Цвет: rgb()/rgba() — 0…255, color(srgb …) (так Chromium отдаёт color-mix) — 0…1.
        const lum = (css) => {
          const m = css.match(/-?[\d.]+(?:e-?\d+)?/g).map(Number).slice(0, 3)
          const [r, g, b] = css.startsWith('color(') ? m.map((v) => v * 255) : m
          const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
        }
        const bgOf = (el) => { for (let n = el; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if (!/(rgba\(.*, 0\)|transparent|\/ 0\))$/.test(c)) return c } return 'rgb(0, 0, 0)' }
        const ratio = (el) => { const [a, b] = [lum(getComputedStyle(el).color), lum(bgOf(el))].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05) }
        const q = (sel) => document.querySelector(sel)
        return {
          desc: ratio(q('table.tenders-registry tbody td[data-label="Описание работ"] .ui-clamp')),
          addr: ratio(q('table.tenders-registry tbody .tp-obj-address')),
          btn: ratio(q('table.tenders-registry a.rg-open-btn')),
          label: ratio(q('.cab-registry .sh-contact-chip__label')),
          value: ratio(q('.cab-registry .sh-contact-chip__value')),
        }
      })
      for (const key of ['desc', 'addr', 'btn', 'label', 'value']) assert.ok(info[key] >= 4.5, `контраст «${key}» ${info[key].toFixed(2)} < 4,5`)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // ── Завершённые тендеры (волна 18.12.2026, решение В6; превью П1 и П2), поток B2b ──────────────────────────────────────────────────────
  // Стенд: № 704 — «Подведение итогов»; № 640 — победил, 641 — второе место (дешевле на 7 %), 642 — отказались, 643 — «Перезапуск», 646 — заявка
  // отклонена; № 644 «Приостановка тендера» и № 645 «Подготовка ВОР» подрядчику не показываются. Итог каждой строки — bid_tender_result.
  const doneRow = (page, num) => page.locator('table.tenders-registry tbody tr', { has: page.getByRole('link', { name: `Перейти к тендеру № ${num}` }) })
  const doneCell = (page, num) => doneRow(page, num).locator('td[data-label="Ваше участие"]')
  const routeTo = (path) => `&route=${encodeURIComponent(path)}`
  const resultCalls = (page) => calls(page, 'bid_tender_result')

  it('вкладка «Завершённые»: строки по правилу В6, итог в «Ваше участие», запрос итога — по одному на видимую строку, не больше одного на строку', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      assert.deepEqual(await page.locator('.cab-registry .tender-tabs [role="tab"]').allTextContents(), ['Открытые3', 'Завершённые6'])
      assert.equal(await text(page.locator('.cab-registry .page-header h2')), 'Открытые тендеры')
      assert.equal((await resultCalls(page)).length, 0, 'пока открыта вкладка «Открытые», итоги не запрашиваются')

      // Поиск остаётся при смене вкладки: итог запрашивается только у видимой строки («кровля» — № 641).
      const search = page.locator('.cab-registry .tp-search')
      await search.fill('кровля')
      await listTab(page, 'Завершённые').click()
      assert.equal(await text(page.locator('.cab-registry .page-header h2')), 'Завершённые тендеры')
      assert.equal(await listTab(page, 'Завершённые').getAttribute('aria-selected'), 'true')
      assert.equal(await listTab(page, 'Открытые').getAttribute('aria-selected'), 'false')
      assert.deepEqual(await registryOrder(page), ['641'])
      await doneCell(page, 641).getByText('Вы на 2-м месте').waitFor()
      assert.deepEqual((await resultCalls(page)).map((c) => c.p_tender), ['t-fin-second'], 'скрытым поиском строкам итог не запрашивался')
      await search.fill('')

      // Все шесть строк — по возрастанию №; «Приостановки» (644) и «Подготовки ВОР» (645) нет.
      assert.deepEqual(await registryOrder(page), ['640', '641', '642', '643', '646', '704'])
      await page.waitForFunction(() => !document.querySelector('table.tenders-registry').innerText.includes('Загрузка итога'), null, { timeout: 30000 })
      assert.equal(await page.getByRole('link', { name: /Перейти к тендеру № 64[45]/ }).count(), 0)
      await doneCell(page, 704).getByText('Итоги подводятся').waitFor()
      await doneCell(page, 646).getByText('Тендер завершён').waitFor()
      assert.match(await text(page.locator('.cab-registry .cab-shown')), /Показано 6 из 6/)

      // Итог каждой строки (подписи — как в шапке экрана тендера; победитель, суммы и доли других участников не отдаются).
      assert.match(await text(doneCell(page, 640)), /^Вы победили часть работ: монолитные работы$/)
      assert.equal(await doneCell(page, 640).locator('.cab-chip.is-win').count(), 1)
      assert.match(await text(doneCell(page, 641)), /^Вы на 2-м месте победитель дешевле на 7 %$/)
      assert.equal(await doneCell(page, 641).locator('.cab-chip.is-place').count(), 1)
      assert.equal(await text(doneCell(page, 642)), 'Тендер завершён', 'отказались от участия — итога нет')
      assert.equal(await doneCell(page, 642).locator('.cab-chip').count(), 0, 'без итога — приглушённый текст, не плашка')
      assert.equal(await text(doneCell(page, 643)), 'Тендер перезапущен')
      assert.equal(await text(doneCell(page, 646)), 'Тендер завершён', 'заявка отклонена — итога нет')
      assert.equal(await text(doneCell(page, 704)), 'Итоги подводятся')
      assert.equal(await doneCell(page, 704).locator('.cab-chip.is-wait').count(), 1)
      // «Приём КП» — «до дд.мм.гггг», без «осталось N дн.»; «Участвую» у завершённых нет.
      assert.equal(await text(doneRow(page, 640).locator('td[data-label="Приём КП"]')), 'до 01.09.2026')
      assert.equal(await page.getByRole('switch').count(), 0)
      assert.equal(await page.locator('.cab-registry .cab-shown').count(), 1)

      // Не больше одного запроса на строку: ровно шесть, подрядчик зовёт функцию без учётки (организацию определяет сервер).
      const asked = await resultCalls(page)
      assert.deepEqual(asked.map((c) => c.p_tender).sort(), ['t-fin-closed', 't-fin-req', 't-fin-second', 't-fin-win', 't-mine', 't-restart'])
      assert.ok(asked.every((c) => c.p_account === null), 'p_account пуст')
      // Туда и обратно, поиск, сортировка — новых запросов нет.
      await listTab(page, 'Открытые').click()
      await page.locator('table.tenders-registry').waitFor()
      assert.deepEqual(await registryOrder(page), ['857', '905', '911'])
      await listTab(page, 'Завершённые').click()
      await search.fill('сети')
      assert.deepEqual(await registryOrder(page), ['642'])
      await search.fill('')
      // Сортировка по итогу: победил, второе место, итоги подводятся, перезапуск, прочее (равные — по №).
      await page.locator('table.tenders-registry thead th', { hasText: 'Ваше участие' }).click()
      assert.deepEqual(await registryOrder(page), ['640', '641', '704', '643', '642', '646'])
      assert.equal((await resultCalls(page)).length, 6)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('«Завершённые»: пусто — «Завершённых тендеров пока нет», вкладки на месте; организация без завершённых — вкладка с нулём', async () => {
    const { page, errors, close } = await open('&noTenders=1')
    try {
      await page.locator('.cab-registry .cab-state').waitFor({ timeout: 120000 })
      assert.deepEqual(await page.locator('.cab-registry .tender-tabs [role="tab"]').allTextContents(), ['Открытые0', 'Завершённые0'])
      await listTab(page, 'Завершённые').click()
      assert.equal(await text(page.locator('.cab-registry .page-header h2')), 'Завершённые тендеры')
      assert.equal(await text(page.locator('.cab-registry .cab-state')), 'Завершённых тендеров пока нет.')
      assert.equal(await page.locator('table.tenders-registry, .tp-filters').count(), 0)
      assert.equal(await page.locator('.cab-registry .sh-contact-chip').count(), 1, 'чип почты и здесь')
      assert.equal((await resultCalls(page)).length, 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('завершённый тендер: открывается из реестра и по прямой ссылке; итог в шапке, файлы пакета, расценка только для чтения; «Тендеры» в пути возвращает на вкладку «Завершённые»', async () => {
    {
      const { page, errors, close } = await open()
      try {
        await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
        await listTab(page, 'Завершённые').click()
        await doneCell(page, 641).getByText('Вы на 2-м месте').waitFor()
        await openTender(page, 641)
        const chip = page.locator('.tsc-head [data-chip="place"]')
        await chip.waitFor()
        assert.equal(await text(chip), 'Вы на 2-м месте победитель дешевле на 7 %')
        assert.equal(await page.getByRole('button', { name: /Участвовать и расценить/ }).count(), 0, 'завершённый тендер заново не подают')
        // Файлы пакета — скачиванием (без предпросмотра): ВОР и документы.
        await page.locator('.ctp-fname-text', { hasText: 'ВОР кровли.xlsx' }).waitFor({ timeout: 60000 })
        assert.deepEqual(await page.locator('.ctp-block[data-block="vor"] .ctp-fname-text').allTextContents(), ['ВОР кровли.xlsx'])
        await page.locator('.ctp-fname-text', { hasText: 'Условия тендера.pdf' }).waitFor()
        assert.deepEqual(await page.locator('.ctp-block[data-block="docs"] .ctp-fname-text').allTextContents(), ['Условия тендера.pdf'])
        assert.equal(await page.locator('.s3-doc-preview').count(), 0, 'предпросмотра документов нет')
        // «Отправка КП» — только чтение: ни отказа, ни загрузки цен.
        await openOffer(page)
        assert.match(await text(page.locator('[data-note="offer"]')), /^Приём КП завершён — расценка и анкета только для чтения\.$/)
        assert.equal(await text(tabCard(page, 'offer').locator('small')), 'только чтение')
        assert.equal(await page.getByRole('button', { name: 'Отказаться от участия' }).count(), 0)
        assert.equal(await page.locator('.bid-money-input:not([disabled])').count(), 0)
        assert.equal((await calls(page, 'bid_rates_save')).length, 0)
        // «Тендеры» — на вкладку «Завершённые», с которой пришли.
        const back = page.locator('.tsc-crumbs').getByRole('link', { name: 'Тендеры' })
        assert.equal(await back.getAttribute('href'), '/contractor?list=done')
        await back.click()
        await page.locator('table.tenders-registry').waitFor()
        assert.equal(await text(page.locator('.cab-registry .page-header h2')), 'Завершённые тендеры')
        assert.deepEqual(errors, [])
      } finally {
        await close()
      }
    }
    for (const [id, label, note] of [['t-fin-win', 'Вы победили', 'часть работ: монолитные работы'], ['t-fin-closed', 'Тендер завершён', null], ['t-restart', 'Тендер перезапущен', null]]) {
      // Прямая ссылка (и F5): строка реестра не нужна.
      const { page, errors, close } = await open(routeTo(`/contractor?tender=${id}`))
      try {
        await page.locator('.tsc-head').waitFor({ timeout: 120000 })
        const box = page.locator('.tsc-head .ctp-result')
        await box.waitFor()
        assert.equal(await text(box.locator('.cab-chip')), label, id)
        assert.equal(await box.locator('small').count() ? await text(box.locator('small')) : null, note, id)
        assert.equal(await page.getByRole('button', { name: /Участвовать и расценить/ }).count(), 0, id)
        assert.deepEqual(errors, [], id)
      } finally {
        await close()
      }
    }
  })

  it('прямая ссылка на тендер, которого кабинет не показывает: «Приостановка», «Подготовка ВОР», отказавшийся открытый — «Этот тендер недоступен»', async () => {
    for (const id of ['t-susp', 't-prep', 't-decl', 'нет-такого']) {
      const { page, errors, close } = await open(routeTo(`/contractor?tender=${id}`))
      try {
        await page.locator('.cab-state', { hasText: 'Этот тендер недоступен' }).waitFor({ timeout: 120000 })
        assert.equal(await page.locator('.tsc-head').count(), 0, id)
        await page.getByRole('link', { name: '← Все тендеры' }).click()
        await page.locator('table.tenders-registry').waitFor()
        assert.deepEqual(errors, [], id)
      } finally {
        await close()
      }
    }
  })

  it('№ 704: до итогов — «Итоги подводятся» (строка и шапка экрана), после итогов — итог', async () => {
    const cases = [
      ['', /^Итоги подводятся$/, 'wait', /^Итоги подводятся$/],
      ['&done704=win', /^Вы победили$/, 'win', /^Вы победили$/],
      ['&done704=second', /^Вы на 2-м месте победитель дешевле на 12 %$/, 'place', /^Вы на 2-м месте победитель дешевле на 12 %$/],
    ]
    for (const [query, inRow, tone, inHead] of cases) {
      const { page, errors, close } = await open(query)
      try {
        await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
        assert.equal(await page.getByRole('link', { name: 'Перейти к тендеру № 704' }).count(), 0, `${query}: в «Открытых» его нет`)
        await listTab(page, 'Завершённые').click()
        await doneCell(page, 704).locator('.cab-chip').waitFor()
        assert.match(await text(doneCell(page, 704)), inRow, query)
        await openTender(page, 704)
        const chip = page.locator(`.tsc-head [data-chip="${tone}"]`)
        await chip.waitFor()
        assert.match(await text(chip), inHead, query)
        assert.equal(await text(tabCard(page, 'offer').locator('small')), 'только чтение', query)
        assert.deepEqual(errors, [], query)
      } finally {
        await close()
      }
    }
  })

  it('старая база без функции bid_tender_result: строки и экран пишут «Тендер завершён» без итога, ошибок в консоли нет', async () => {
    const { page, errors, close } = await open('&resultFn=none')
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      await listTab(page, 'Завершённые').click()
      await page.waitForFunction(() => document.querySelectorAll('table.tenders-registry tbody td[data-label="Ваше участие"]').length === 6
        && ![...document.querySelectorAll('table.tenders-registry tbody td[data-label="Ваше участие"]')].some((td) => /Загрузка/.test(td.innerText)))
      assert.deepEqual(await page.locator('table.tenders-registry tbody td[data-label="Ваше участие"]').allInnerTexts(), Array(6).fill('Тендер завершён'))
      await openTender(page, 641)
      await page.locator('.tsc-head .ctp-result').waitFor()
      assert.equal(await text(page.locator('.tsc-head .ctp-result')), 'Тендер завершён')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('вкладки реестра на 390 и в тёмной теме: помещаются в окно, переключаются; завершённые — карточками с подписью «Ваше участие» и итогом', async () => {
    const { page, errors, close } = await open('', { width: 390, height: 844 }, { init: () => localStorage.setItem('theme', 'dark') })
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark')
      const tabs = page.locator('.cab-registry .tender-tabs')
      const box = await tabs.boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= 390 + 1, `вкладки в пределах окна: ${JSON.stringify(box)}`)
      for (const name of ['Открытые', 'Завершённые']) {
        const b = await listTab(page, name).boundingBox()
        assert.ok(b.height >= 32, `вкладка «${name}» — высота ${b.height}`)
      }
      await listTab(page, 'Завершённые').click()
      await doneCell(page, 641).getByText('Вы на 2-м месте').waitFor()
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('table.tenders-registry thead')).display), 'none', 'карточки, шапки таблицы нет')
      assert.equal(await doneCell(page, 641).evaluate((td) => getComputedStyle(td, '::before').content), '"Ваше участие"')
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      assert.ok(over <= 1, `страница шире экрана на ${over}px`)
      // Читаемость в тёмной теме: подписи вкладок отличаются от фона не слабее 3:1 (вкладки — те же, что у реестра сотрудника).
      const contrast = await page.evaluate(() => {
        const lum = (css) => {
          const m = css.match(/-?[\d.]+(?:e-?\d+)?/g).map(Number).slice(0, 3)
          const [r, g, b] = css.startsWith('color(') ? m.map((v) => v * 255) : m
          const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
        }
        const bgOf = (el) => { for (let n = el; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if (!/(rgba\(.*, 0\)|transparent|\/ 0\))$/.test(c)) return c } return 'rgb(0, 0, 0)' }
        const ratio = (el) => { const [a, b] = [lum(getComputedStyle(el).color), lum(bgOf(el))].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05) }
        const tabs = [...document.querySelectorAll('.cab-registry .tender-tab')]
        return { active: ratio(tabs.find((t) => t.classList.contains('active'))), idle: ratio(tabs.find((t) => !t.classList.contains('active'))) }
      })
      for (const [key, value] of Object.entries(contrast)) assert.ok(value >= 3, `контраст «${key}» ${value.toFixed(2)} < 3`)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  // Просмотр от имени подрядчика — по учётке (решение 18.12.2026): у «ООО Альфа» две учётки — заведённая отделом и с регистрации на сайте.
  // Список применяет правило выбранной учётки до чтения реестра и документов, итог — bid_tender_result(p_tender, p_account).
  const ACC = '&preview=1&accounts=1&previewPositions=1'
  const requestedTenders = (page) => page.evaluate(() => window.__supabaseStats.requests.filter((r) => r.table === 'tenders').map((r) => r.ids))

  it('просмотр от имени обычной учётки: реестр с вкладками, «Завершённые», итог по её учётке, документы; прямая ссылка и F5 — то же', async () => {
    const { page, errors, close } = await open(`${ACC}&account=acc-alpha-dept`)
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      assert.deepEqual(await page.locator('.cab-registry .tender-tabs [role="tab"]').allTextContents(), ['Открытые3', 'Завершённые6'])
      assert.equal(await text(sidebar(page).locator('.sidebar-org')), 'ООО Альфа')
      await listTab(page, 'Завершённые').click()
      await doneCell(page, 640).getByText('Вы победили').waitFor()
      await doneCell(page, 704).getByText('Итоги подводятся').waitFor()
      await page.waitForFunction(() => !document.querySelector('table.tenders-registry').innerText.includes('Загрузка итога'), null, { timeout: 30000 })
      const asked = await resultCalls(page)
      assert.equal(asked.length, 6)
      assert.ok(asked.every((c) => c.p_account === 'acc-alpha-dept'), 'итог — по выбранной учётке: ' + JSON.stringify(asked))
      // Список своих прошлых тендеров читается таблицами порциями по id (функция кабинета администратору отказывает).
      assert.ok((await requestedTenders(page)).some((ids) => ids && ids.includes('t-fin-win')), 'прошлые тендеры организации прочитаны')

      // Завершённый тендер: из реестра — экран, итог по учётке, файлы пакета.
      await openTender(page, 641)
      await page.locator('.tsc-head [data-chip="place"]').waitFor()
      await page.locator('.ctp-fname-text', { hasText: 'ВОР кровли.xlsx' }).waitFor()
      assert.equal(await page.locator('[data-note="join"]').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
    // Прямая ссылка на завершённый тендер и F5: просмотр, учётка и итог по ней — на месте (стенд — MemoryRouter: адрес задаёт ?route=).
    const direct = await open(`${ACC}&account=acc-alpha-dept${routeTo('/contractor?tender=t-fin-second')}`)
    try {
      await direct.page.locator('.tsc-head [data-chip="place"]').waitFor({ timeout: 120000 })
      await direct.page.reload()
      await direct.page.locator('.tsc-head [data-chip="place"]').waitFor({ timeout: 120000 })
      const asked = await resultCalls(direct.page)
      assert.ok(asked.length >= 1 && asked.every((c) => c.p_tender === 't-fin-second' && c.p_account === 'acc-alpha-dept'), JSON.stringify(asked))
      assert.deepEqual(direct.errors, [])
    } finally {
      await direct.close()
    }
  })

  it('просмотр от имени учётки с регистрации: вкладки «Завершённые» нет, прошлые тендеры не читаются, итога и файлов тендера нет; прямая ссылка на завершённый — «недоступен»', async () => {
    const { page, errors, close } = await open(`${ACC}&account=acc-alpha-site`)
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      assert.equal(await page.locator('.cab-registry .tender-tabs').count(), 0, 'вкладок нет')
      assert.deepEqual(await registryOrder(page), ['857', '905', '911'])
      assert.equal(await page.getByRole('link', { name: 'Перейти к тендеру № 704' }).count(), 0)
      // Правило учётки применено до чтения: свои прошлые тендеры по id не запрашивались, итог не спрашивался.
      assert.ok((await requestedTenders(page)).every((ids) => ids == null), 'прошлые тендеры не читались')
      assert.equal((await resultCalls(page)).length, 0)
      // Идущий тендер — как у учётки с регистрации: пакет — только файлы ВОР по ведомостям службы, документов s3_documents нет.
      await openTender(page, 905)
      await page.locator('.ctp-fname-text', { hasText: 'ВОР фасада.xlsx' }).waitFor({ timeout: 60000 })
      assert.equal(await page.locator('.tsc-seg').count(), 0, 'подвкладок пакета нет')
      const tables = await page.evaluate(() => [...new Set(window.__supabaseStats.requests.map((r) => r.table))])
      assert.ok(!tables.includes('s3_documents'), 'файлы тендера учётке с регистрации не читаются: ' + tables)
      assert.ok(tables.includes('rpc:bid_positions'))
      await openOffer(page)
      assert.equal(await page.getByRole('button', { name: 'Отказаться от участия' }).count(), 0, 'отказа от участия нет')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
    const direct = await open(`${ACC}&account=acc-alpha-site${routeTo('/contractor?tender=t-fin-second')}`)
    try {
      await direct.page.locator('.cab-state', { hasText: 'Этот тендер недоступен' }).waitFor({ timeout: 120000 })
      assert.equal((await resultCalls(direct.page)).length, 0)
      assert.deepEqual(direct.errors, [])
    } finally {
      await direct.close()
    }
  })

  it('просмотр: переключение между двумя учётками одной организации и F5 — у каждой свой реестр; без выбранной учётки — по организации, но итог не спрашивается (первая учётка — не та, от чьего имени смотрят)', async () => {
    const { page, errors, close } = await open(`${ACC}&account=acc-alpha-dept`)
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      assert.equal(await page.locator('.cab-registry .tender-tabs').count(), 1)
      const base = page.url().split('?')[0]
      const go = async (query) => {
        await page.goto(`${base}?latency=0${query}`)
        await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      }
      // Другая учётка той же организации — вкладок нет.
      await go(`${ACC}&account=acc-alpha-site`)
      assert.equal(await page.locator('.cab-registry .tender-tabs').count(), 0)
      // F5 на ней — то же.
      await page.reload()
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      assert.equal(await page.locator('.cab-registry .tender-tabs').count(), 0)
      // Обратно — вкладки и итог по первой учётке.
      await go(`${ACC}&account=acc-alpha-dept`)
      await listTab(page, 'Завершённые').click()
      await doneCell(page, 640).getByText('Вы победили').waitFor()
      assert.ok((await resultCalls(page)).length > 0 && (await resultCalls(page)).every((c) => c.p_account === 'acc-alpha-dept'))
      // Учётка не выбрана (у организации они есть): реестр — по организации, как раньше (признак «с регистрации» — только если так заведены все
      // учётки), но итог не спрашивается: «первая учётка» — не та, от чьего имени смотрят. Строки и экран — «Тендер завершён».
      await go(ACC)
      assert.equal(await page.locator('.cab-registry .tender-tabs').count(), 1, 'признак «с регистрации» — только если так заведены все учётки')
      await listTab(page, 'Завершённые').click()
      await page.locator('table.tenders-registry tbody td[data-label="Ваше участие"]').first().waitFor()
      assert.deepEqual(await page.locator('table.tenders-registry tbody td[data-label="Ваше участие"]').allInnerTexts(), Array(6).fill('Тендер завершён'))
      await openTender(page, 641)
      await page.locator('.tsc-head .ctp-result').waitFor()
      assert.equal(await text(page.locator('.tsc-head .ctp-result')), 'Тендер завершён')
      assert.equal((await resultCalls(page)).length, 0, 'bid_tender_result не вызывается ни строками, ни экраном')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
    // Выбранной учётки уже нет (удалена или заблокирована): показать «организацию» значило бы показать больше — только сообщение.
    const gone = await open(`${ACC}&account=acc-gone`)
    try {
      await gone.page.locator('.cab-state-error', { hasText: 'Учётка организации не найдена' }).waitFor({ timeout: 120000 })
      assert.match(await text(gone.page.locator('.cab-state-error')), /Откройте просмотр заново\.$/)
      assert.equal(await gone.page.locator('table.tenders-registry').count(), 0)
      assert.deepEqual(gone.errors, [])
    } finally {
      await gone.close()
    }
  })

  it('просмотр: выбранную учётку прочитать не удалось (сбой чтения) — только сообщение, без молчаливого перехода на организацию; без выбранной учётки сбой реестру не мешает', async () => {
    const failRead = () => { window.__fakeErrors = { ...(window.__fakeErrors || {}), user_roles: { code: 'XX000', message: 'сбой чтения учёток' } } }
    // Консоль: сбой чтения самой учётки пишется (console.error), других ошибок быть не должно.
    const rest = (errors) => errors.filter((m) => !/Учётка организации/.test(m))
    const chosen = await open(`${ACC}&account=acc-alpha-dept`, undefined, { init: failRead })
    try {
      await chosen.page.locator('.cab-state-error', { hasText: 'Не удалось прочитать учётку — откройте просмотр заново' }).waitFor({ timeout: 120000 })
      assert.equal(await chosen.page.locator('table.tenders-registry').count(), 0, 'реестра «по организации» вместо учётки нет')
      assert.equal((await resultCalls(chosen.page)).length, 0)
      assert.deepEqual(rest(chosen.errors), [])
    } finally {
      await chosen.close()
    }
    const byOrg = await open('&preview=1', undefined, { init: failRead })
    try {
      await byOrg.page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      assert.deepEqual(await registryOrder(byOrg.page), ['857', '905', '911'])
      assert.deepEqual(rest(byOrg.errors), [])
    } finally {
      await byOrg.close()
    }
  })

  it('итоги в строках: ушедшая из видимых до начала чтения строка снимается с очереди и при возврате читается; идущий запрос дочитывается; новое чтение реестра — итоги заново', async () => {
    const { page, errors, close } = await open()
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      // Ответы функции держим вручную: четыре запроса идут, два ждут в очереди (читается не больше четырёх сразу).
      await page.evaluate(() => {
        window.__started = []
        window.__pending = []
        const real = window.__fakeRpc.bid_tender_result
        window.__fakeRpc.bid_tender_result = (args) => new Promise((resolve) => {
          window.__started.push(args.p_tender)
          if (window.__auto) resolve(real(args))
          else window.__pending.push(() => resolve(real(args)))
        })
      })
      const release = () => page.evaluate(() => window.__pending.splice(0).forEach((f) => f()))
      const started = () => page.evaluate(() => window.__started.length)
      await listTab(page, 'Завершённые').click()
      await page.waitForFunction(() => window.__started.length === 4)
      // Поиск оставляет одну строку («сети» — № 642): № 646 и № 704 ждали в очереди — их там больше нет.
      const search = page.locator('.cab-registry .tp-search')
      await search.fill('сети')
      assert.deepEqual(await registryOrder(page), ['642'])
      await release()
      await doneCell(page, 642).getByText('Тендер завершён').waitFor()
      await page.waitForTimeout(500)
      assert.equal(await started(), 4, 'снятые с очереди строки не читались')
      // Вернулись — прочитались (остальные четыре, уже идущие, дочитаны и сохранены, повторно не спрашиваются).
      await search.fill('')
      await page.waitForFunction(() => window.__started.length === 6)
      await release()
      await doneCell(page, 704).getByText('Итоги подводятся').waitFor()
      await doneCell(page, 640).getByText('Вы победили').waitFor()
      assert.deepEqual((await resultCalls(page)).map((c) => c.p_tender).sort(), ['t-fin-closed', 't-fin-req', 't-fin-second', 't-fin-win', 't-mine', 't-restart'])

      // Реестр перечитан (отказ от участия в открытом тендере → loadAll): итоги относятся к прежнему списку и читаются заново.
      await page.evaluate(() => { window.__auto = true })
      await listTab(page, 'Открытые').click()
      await openTender(page, 905)
      await openOffer(page)
      await page.getByRole('button', { name: 'Отказаться от участия' }).click()
      await page.locator('table.tenders-registry').waitFor()
      await listTab(page, 'Завершённые').click()
      await doneCell(page, 641).getByText('Вы на 2-м месте').waitFor({ timeout: 30000 })
      assert.equal(await page.evaluate(() => window.__started.length), 12, 'итоги прочитаны заново для нового списка')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('просмотр по организации без учёток (как раньше): реестр, «Завершённые» и завершённый тендер по прямой ссылке открываются, итог не спрашивается (администратору без учётки функция отказывает) — «Тендер завершён»', async () => {
    const { page, errors, close } = await open('&preview=1')
    try {
      await page.locator('table.tenders-registry').waitFor({ timeout: 120000 })
      assert.deepEqual(await registryOrder(page), ['857', '905', '911'])
      await listTab(page, 'Завершённые').click()
      // № 647 — завершённый тендер на материалы, где организация участник: в таблицах он есть, в «Завершённых» просмотра его быть не должно.
      assert.deepEqual(await registryOrder(page), ['640', '641', '642', '643', '646', '704'])
      assert.equal(await page.getByRole('link', { name: 'Перейти к тендеру № 647' }).count(), 0)
      assert.deepEqual(await page.locator('table.tenders-registry tbody td[data-label="Ваше участие"]').allInnerTexts(), Array(6).fill('Тендер завершён'))
      assert.equal((await resultCalls(page)).length, 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
    // Завершённый тендер по прямой ссылке: экран тоже не зовёт функцию без учётки — «Тендер завершён», без итога и без ошибки в консоли.
    const direct = await open(`&preview=1${routeTo('/contractor?tender=t-fin-second')}`)
    try {
      await direct.page.locator('.tsc-head .ctp-result').waitFor({ timeout: 120000 })
      assert.equal(await text(direct.page.locator('.tsc-head .ctp-result')), 'Тендер завершён')
      assert.equal(await direct.page.locator('.tsc-head [data-chip="place"]').count(), 0)
      assert.equal((await resultCalls(direct.page)).length, 0, 'bid_tender_result не вызывается')
      assert.deepEqual(direct.errors, [])
    } finally {
      await direct.close()
    }
  })

  it('инженер: заявка с сайта в раскрытой строке реестра — организация и кто подал; «Сделать участником»', async () => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1600, height: 1000 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
    try {
      await page.goto(`${stand.url}?route=/tenders/construction&tenders=5&items=20&cps=2&latency=0`)
      const rows = page.locator('table.tenders-registry > tbody > tr')
      await rows.first().waitFor({ timeout: 120000 })
      // Заявка на каждый тендер стенда: какая строка ни раскройся — блок есть.
      await page.evaluate(() => {
        window.__fakeDb.tender_bid_requests = window.__fakeDb.tenders.map((t, i) => ({
          id: `req-${i}`, tender_id: t.id, counterparty_id: 'cp-site', status: 'pending',
          requested_by_name: 'Сайтов С. С.', requested_at: '2026-10-23T09:30:00Z', counterparties: { id: 'cp-site', name: 'ООО Сайт', inn: '7700000009' },
        }))
        window.__decided = []
        window.__fakeRpc = { ...(window.__fakeRpc || {}), bid_decide: ({ p_request, p_accept }) => {
          window.__decided.push({ p_request, p_accept })
          const r = window.__fakeDb.tender_bid_requests.find((x) => x.id === p_request)
          r.status = p_accept ? 'accepted' : 'rejected'
          return { data: r.status, error: null }
        } }
      })
      await rows.first().locator('.expand-toggle').click()
      const block = page.locator('.bidreq')
      await block.waitFor({ timeout: 10000 })
      assert.match(await block.textContent(), /Заявки с сайта1 ждут решения/)
      assert.match(await block.textContent(), /ООО Сайт · ИНН 7700000009Сайтов С\. С\., /)
      await block.getByRole('button', { name: 'Сделать участником' }).click()
      await block.waitFor({ state: 'detached', timeout: 10000 })
      const decided = await page.evaluate(() => window.__decided)
      assert.equal(decided.length, 1)
      assert.equal(decided[0].p_accept, true)
      assert.deepEqual(errors, [])
    } finally {
      await context.close().catch(() => {})
    }
  })

  it('инженер: в «Тендерах на материалы» — только «просят цены: N» (ссылка в расценку, столбец раскрыт); кнопки и окна «Цены подрядчикам» нет', async () => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1600, height: 1000 } })
    // Просьба подрядчика основного тендера tender-13 — в «базе» стенда с самого начала: счётчик читается вместе с реестром.
    await context.addInitScript(() => {
      let fakeDb
      Object.defineProperty(window, '__fakeDb', {
        configurable: true,
        get: () => fakeDb,
        set: (v) => {
          fakeDb = v
          v.tender_bid_supply_access = [{ tender_id: 'tender-13', counterparty_id: 'cp-site', status: 'requested', requested_at: '2026-11-20T09:00:00Z' }]
        },
      })
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()) })
    try {
      // Основное строительство: блока цен снабжения в раскрытой строке нет.
      await page.goto(`${stand.url}?route=/tenders/construction&tenders=5&items=20&cps=2&latency=0`)
      const rows = page.locator('table.tenders-registry > tbody > tr')
      await rows.first().waitFor({ timeout: 120000 })
      await rows.first().locator('.expand-toggle').click()
      await page.locator('.expanded-cp-row').first().waitFor({ timeout: 10000 })
      assert.equal(await page.locator('.bidreq.bidsup').count(), 0, 'в реестре основного строительства блока нет')

      // «Тендеры на материалы»: у тендера, чей основной (tender-13) получил просьбу, — ссылка в расценку со столбцом «Цены подрядчику».
      await page.goto(`${stand.url}?route=/tenders/materials&tenders=13&matTenders=1&latency=0`)
      await page.locator('table.tenders-registry > tbody > tr').first().waitFor({ timeout: 120000 })
      const link = page.getByRole('link', { name: 'просят цены: 1' })
      await link.first().waitFor({ timeout: 10000 })
      assert.match(await link.first().getAttribute('href'), /\/tenders\/materials\/.+\/pricing\?prices=contractors$/)
      assert.equal(await page.getByRole('button', { name: /Цены подрядчикам/ }).count(), 0, 'отдельного окна больше нет')

      // Снабжение (раздел «Тендеры на материалы» с правкой) ссылки не видит: решает только инженер ОСП или администратор.
      await page.goto(`${stand.url}?route=/tenders/materials&tenders=13&matTenders=1&latency=0&asRole=snabjenie`)
      await page.locator('table.tenders-registry > tbody > tr').first().waitFor({ timeout: 120000 })
      await page.waitForTimeout(300)
      assert.equal(await page.getByRole('link', { name: /просят цены/ }).count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await context.close().catch(() => {})
    }
  })

  it('администратор: реестр расценок → КП → «Актуальные тендеры»: сводка, подробности, позиции, анкета', async () => {
    const { page, errors, close } = await open('&page=admin&kpDone=1')
    try {
      const tab = page.getByRole('tab', { name: 'Актуальные тендеры' })
      await tab.waitFor({ timeout: 120000 })
      assert.equal(await tab.getAttribute('aria-selected'), 'true', 'прежняя ссылка ?tab=bids открывает «Актуальные тендеры»')
      assert.equal(await page.getByRole('tab', { name: 'Расценки от подрядчиков (КП)' }).getAttribute('aria-selected'), 'true')
      assert.equal(await page.getByRole('tab', { name: /актуальные тендеры\)/ }).count(), 0, 'отдельной вкладки больше нет')
      const row = page.locator('.cbp-table tbody tr', { hasText: 'ООО Альфа' })
      await row.waitFor({ timeout: 60000 })
      assert.equal(await page.getByText('ООО Бета (завершён)').count(), 0, 'завершённый тендер — в реестре КП, не здесь')
      assert.match(await row.textContent(), /Заявка: ждёт решения/)
      assert.match(await row.textContent(), /1\s344\s150,00/)
      assert.match(await row.textContent(), /22 %/)
      // Подтверждение КП (миграция 20270413) — столбцом «КП» и в шапке подробностей.
      assert.equal(await page.locator('.cbp-table thead th', { hasText: /^КП$/ }).count(), 1)
      const mark = row.getByTitle('Позиций при подтверждении: 4')
      assert.match(await text(mark), /^подтверждено 28\.10, \d\d:\d\d$/)
      await row.click()
      const drawer = page.locator('.cbp-drawer')
      assert.match(await text(drawer.locator('.cbp-drawer-head')), /КП: подтверждено 28\.10/)
      await drawer.locator('tbody tr', { hasText: 'Бетон В25 W8' }).waitFor()
      assert.match(await drawer.locator('tbody tr', { hasText: 'Бетон В25 W8' }).textContent(), /из файла/)
      await drawer.getByRole('button', { name: /Анкета \(1\)/ }).click()
      await drawer.locator('.cbp-answers dd', { hasText: 'ООО Альфа' }).waitFor()
      await page.keyboard.press('Escape')
      // Позиции списком: цена, подрядчик, тендер, как введена.
      await page.getByRole('tab', { name: 'Позиции' }).click()
      const pos = page.locator('.cbp-table tbody tr', { hasText: 'Бетон В25 W8' })
      await pos.waitFor({ timeout: 10000 })
      assert.match(await pos.textContent(), /7\s800,00.*ООО Альфа.*№ 857.*из файла/)
      await page.getByRole('tab', { name: 'Поля анкеты' }).click()
      await page.locator('.cbp-field').first().waitFor()
      assert.equal(await page.locator('.cbp-field').count(), 3, 'администратор видит и скрытые')
      assert.equal(await page.locator('.cbp-field.is-off').count(), 1)
      // Ставку НДС не удалить и не скрыть; её варианты — списком.
      const vatRow = page.locator('.cbp-field', { has: page.locator('.cbp-chip-vat') })
      assert.equal(await vatRow.getByRole('button', { name: 'Скрыть' }).count(), 0)
      assert.equal(await vatRow.getByRole('button', { name: 'Удалить поле' }).isDisabled(), true)
      const vatOptions = vatRow.getByLabel('Варианты списка')
      assert.match(await vatOptions.inputValue(), /^22 %\n7 %\n5 %\n0 %$/)
      // Прежний список (20 %, 10 %, «Без НДС») — «вернуть ставки по умолчанию» оставляет 22, 7, 5, 0 %.
      await vatOptions.fill('22 %\n20 %\n10 %\n7 %\n5 %\n0 %\nБез НДС')
      await vatRow.getByRole('button', { name: 'вернуть ставки по умолчанию' }).click()
      assert.match(await vatOptions.inputValue(), /^22 %\n7 %\n5 %\n0 %$/)
      assert.equal(await vatRow.getByRole('button', { name: 'вернуть ставки по умолчанию' }).count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
    // Ведомость, не вошедшая в подтверждённое КП, названа в столбце «КП» и в карточке.
    const skipped = await open('&page=admin&kpDone=1&kpSkipped=1')
    try {
      const row = skipped.page.locator('.cbp-table tbody tr', { hasText: 'ООО Альфа' })
      await row.locator('.cbp-kp-skipped', { hasText: 'Ведомость «ВОР кровли» не разобрана и в КП не вошла.' }).waitFor({ timeout: 120000 })
      await row.locator('.cbp-date').first().click()
      await skipped.page.locator('.cbp-drawer-head .cbp-kp-skipped', { hasText: 'ВОР кровли' }).waitFor()
      assert.deepEqual(skipped.errors, [])
    } finally {
      await skipped.close()
    }
    // Функции подтверждений нет (прежний портал) — столбца «КП» нет.
    const old = await open('&page=admin&kp=none')
    try {
      await old.page.locator('.cbp-table tbody tr', { hasText: 'ООО Альфа' }).waitFor({ timeout: 120000 })
      assert.equal(await old.page.locator('.cbp-table thead th', { hasText: /^КП$/ }).count(), 0)
      assert.deepEqual(old.errors, [])
    } finally {
      await old.close()
    }
  })

  it('сотрудник с правом «Реестр расценок» (не администратор): «Актуальные тендеры» — позиции, без сводки и анкеты', async () => {
    const { page, errors, close } = await open('&page=admin&employee=1')
    try {
      const tab = page.getByRole('tab', { name: 'Актуальные тендеры' })
      await tab.waitFor({ timeout: 120000 })
      assert.equal(await tab.getAttribute('aria-selected'), 'true')
      const pos = page.locator('.cbp-table tbody tr', { hasText: 'Бетон В25 W8' })
      await pos.waitFor({ timeout: 60000 })
      assert.match(await pos.textContent(), /7\s800,00.*ООО Альфа.*№ 857/)
      assert.equal(await page.getByRole('tab', { name: 'Тендеры и подрядчики' }).count(), 0, 'сводка — только администратору')
      assert.equal(await page.getByRole('tab', { name: 'Поля анкеты' }).count(), 0, 'анкета — только администратору')
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })

  it('администратор: свои ВОР подрядчиков — число и сумма в сводке, список в подробностях, скачивание своим маршрутом', async () => {
    const { page, errors, close } = await open('&page=admin&bidFiles=1')
    try {
      const row = page.locator('.cbp-table tbody tr', { hasText: 'ООО Альфа' })
      await row.waitFor({ timeout: 120000 })
      // Столбец — по подписи шапки: перед ним может стоять «КП» (есть только с функцией подтверждений).
      const column = (await page.locator('.cbp-table thead th').allTextContents()).indexOf('ВОР с расценками')
      assert.match(await row.locator('td').nth(column).textContent(), /^1\s*1\s620\s400,00$/, 'ВОР с расценками: 1 файл на 1 620 400,00')
      await page.locator('.cbp-stats', { hasText: 'по загруженным ВОР' }).waitFor()
      await row.click()
      const drawer = page.locator('.cbp-drawer')
      const fileRow = drawer.locator('tbody tr', { hasText: 'ВОР паркинга' })
      await fileRow.waitFor({ timeout: 10000 })
      assert.match(await fileRow.textContent(), /Альфа — ВОР паркинга\.xlsx.*1\s294\s150,00.*326\s250,00.*1\s620\s400,00/)
      const [saved] = await Promise.all([page.waitForEvent('download'), fileRow.getByRole('button', { name: 'Альфа — ВОР паркинга.xlsx' }).click()])
      assert.equal(saved.suggestedFilename(), 'Альфа — ВОР паркинга.xlsx')
      assert.deepEqual(await page.evaluate(() => window.__bidFileCalls.map((c) => [c.admin, c.file_id])), [[true, 'bf-alpha']])
      assert.deepEqual(errors, [])
    } finally {
      await close()
    }
  })
})

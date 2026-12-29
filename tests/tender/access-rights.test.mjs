// «Администрирование» → «Права доступа»: одна вкладка вместо трёх («Роли», «Права доступа», «Просмотр от имени роли»), 03.11.
// Правила ключа — без браузера; вкладка — стенд route=/stand/access-rights.
//   • добавить роль — рядом с выбором роли, только название, ключ выдаётся сам; системные роли не меняются;
//   • «Подрядчик» — в списке ролей: вместо галочек выбор организации и просмотр кабинета;
//   • права сохраняются сразу; просмотр от имени любой роли — отсюда же.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startStand, browserLaunchOptions, REPO } from './lib/stand.mjs'
import { roleKeyFromLabel, sameRoleLabel } from '../../src/utils/roleKey.js'
import { SECTIONS, RETIRED_SECTIONS } from '../../src/contexts/roleConstants.js'

describe('Ключ новой роли', () => {
  it('из названия: латиница, цифры, «_», начинается с буквы', () => {
    assert.equal(roleKeyFromLabel('Прораб'), 'prorab')
    assert.equal(roleKeyFromLabel('Отдел по удорожанию'), 'otdel_po_udorozhaniyu')
    assert.equal(roleKeyFromLabel('  Юрист ОСП № 2 '), 'yurist_osp_2')
    assert.equal(roleKeyFromLabel('Гл. инженер (ГО)'), 'gl_inzhener_go')
    assert.equal(roleKeyFromLabel('Съёмщик'), 'semschik')
    assert.equal(roleKeyFromLabel('Site Manager'), 'site_manager')
    for (const label of ['Прораб', 'Отдел № 7', '123', '!!!', '', 'я'.repeat(200), 'Hello Мир']) {
      assert.match(roleKeyFromLabel(label), /^[a-z][a-z0-9_]*$/, label)
    }
    assert.equal(roleKeyFromLabel('123'), 'role_123')
    assert.equal(roleKeyFromLabel('!!!'), 'role')
    assert.ok(roleKeyFromLabel('я'.repeat(200)).length <= 45)
  })
  it('занятый ключ не выдаётся', () => {
    assert.equal(roleKeyFromLabel('Прораб', ['prorab']), 'prorab_2')
    assert.equal(roleKeyFromLabel('Прораб', ['prorab', 'prorab_2', 'prorab_3']), 'prorab_4')
  })
  it('те же названия — без регистра и лишних пробелов', () => {
    assert.equal(sameRoleLabel(' Прораб  участка', 'прораб участка'), true)
    assert.equal(sameRoleLabel('Прораб', 'Прорабы'), false)
  })
})

const launch = browserLaunchOptions()

describe('Вкладка «Права доступа»', { skip: !launch && 'Нет Chromium/Chrome/Edge', timeout: 300000 }, () => {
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

  const open = async ({ extra = '', init } = {}) => {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1400, height: 900 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(msg.text()) })
    const dialogs = []
    page.on('dialog', (d) => { dialogs.push(d.message()); d.accept() })
    if (init) await page.addInitScript(init)
    await page.goto(`${stand.url}?route=/stand/access-rights&latency=0${extra}`)
    const role = page.getByLabel('Роль', { exact: true })
    await role.waitFor({ timeout: 120000 })
    return { page, role, errors, dialogs, close: () => context.close().catch(() => {}) }
  }
  const dbRows = (page, table) => page.evaluate((t) => window.__fakeDb[t], table)

  it('добавить роль: только название, ключ сам, роль сразу выбрана; повтор названия — отказ', async () => {
    const { page, role, errors, close } = await open()
    try {
      await page.getByRole('button', { name: '+ Добавить роль' }).click()
      await page.getByLabel('Название новой роли').fill('Прораб участка')
      await page.getByRole('button', { name: 'Добавить', exact: true }).click()
      await page.locator('.perm-feedback.ok').waitFor()
      const row = (await dbRows(page, 'roles')).find((r) => r.label === 'Прораб участка')
      assert.equal(row.key, 'prorab_uchastka')
      assert.equal(row.is_system, false)
      assert.equal(await role.inputValue(), 'prorab_uchastka', 'новая роль сразу выбрана — можно отмечать права')
      assert.equal(await page.locator('.perm-editor').count(), 0)
      await page.locator('.permissions-list-table').waitFor()
      assert.equal(await page.getByLabel('Сметные цены EstiMat: просмотр').isChecked(), false)
      assert.equal((await dbRows(page, 'role_permissions')).some(p => p.role === row.key && p.section === 'estimat_prices'), false)

      await page.getByRole('button', { name: '+ Добавить роль' }).click()
      await page.getByLabel('Название новой роли').fill('  прораб   УЧАСТКА ')
      await page.getByRole('button', { name: 'Добавить', exact: true }).click()
      await page.locator('.perm-feedback.err', { hasText: 'уже есть' }).waitFor()
      assert.equal((await dbRows(page, 'roles')).filter((r) => /прораб/i.test(r.label)).length, 1)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('переименовать и удалить — только заведённые администратором', async () => {
    const { page, role, errors, dialogs, close } = await open()
    try {
      assert.equal(await role.inputValue(), 'engineer')
      assert.equal(await page.getByRole('button', { name: /^Переименовать роль/ }).count(), 0, 'системную — нельзя')
      assert.equal(await page.getByRole('button', { name: /^Удалить роль/ }).count(), 0)

      await role.selectOption('smetno')
      await page.getByRole('button', { name: /^Переименовать роль/ }).click()
      await page.getByLabel(/^Новое название роли/).fill('Сметчики')
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await page.locator('.perm-feedback.ok').waitFor()
      const row = (await dbRows(page, 'roles')).find((r) => r.key === 'smetno')
      assert.equal(row.label, 'Сметчики', 'ключ прежний — меняется только название')

      await page.getByRole('button', { name: /^Удалить роль/ }).click()
      await page.waitForFunction(() => !window.__fakeDb.roles.some((r) => r.key === 'smetno'))
      assert.match(dialogs[0], /Удалить роль «Сметчики»/)
      assert.equal(await role.inputValue(), 'engineer', 'после удаления — другая роль')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('права: галочки сохраняются сразу; редактирование включает просмотр', async () => {
    const { page, errors, close } = await open()
    try {
      const view = page.getByLabel('Реестр по договорам: просмотр')
      const edit = page.getByLabel('Реестр по договорам: редактирование')
      await view.waitFor()
      assert.equal(await page.getByLabel('Тендеры: просмотр').isChecked(), true, 'прежние права на месте')
      assert.equal(await edit.isChecked(), false)
      await edit.click()
      await page.waitForFunction(() => window.__fakeDb.role_permissions.some((p) => p.section === 'contracts'))
      await page.locator('.perm-feedback.ok').waitFor()
      assert.equal(await edit.isChecked(), true)
      assert.equal(await view.isChecked(), true)
      const row = (await dbRows(page, 'role_permissions')).find((p) => p.section === 'contracts')
      assert.deepEqual([row.role, row.can_view, row.can_edit], ['engineer', true, true])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('направления тендеров — четыре строки только с просмотром: правка недоступна, галочка пишет can_view без can_edit', async () => {
    const { page, role, errors, close } = await open()
    try {
      const labels = {
        tenders_dept_construction: 'Тендеры: ОС (основное строительство)',
        tenders_dept_warranty: 'Тендеры: ГО (гарантийный отдел)',
        tenders_dept_joint: 'Тендеры: совместные',
        tenders_dept_other: 'Тендеры: прочее',
      }
      await page.getByLabel('Тендеры: просмотр').waitFor()
      for (const label of Object.values(labels)) {
        assert.equal(await page.getByRole('row', { name: new RegExp(`^${label.replace(/[().]/g, '\\$&')}`) }).count(), 1, `строка «${label}»`)
        const edit = page.getByLabel(`${label}: редактирование`)
        assert.equal(await edit.isDisabled(), true, `${label}: правка недоступна`)
        assert.equal(await edit.isChecked(), false)
        assert.equal(await page.getByLabel(`${label}: просмотр`).isChecked(), false, `${label}: новой роли галочки не ставятся сами`)
      }
      // Общее «Тендеры: редактирование» остаётся обычной галочкой.
      assert.equal(await page.getByLabel('Тендеры: редактирование').isDisabled(), false)
      const warrantyView = page.getByLabel(`${labels.tenders_dept_warranty}: просмотр`)
      await warrantyView.click()
      await page.waitForFunction(() => window.__fakeDb.role_permissions.some(p => p.section === 'tenders_dept_warranty'))
      await page.locator('.perm-feedback.ok').waitFor()
      const row = (await dbRows(page, 'role_permissions')).find(p => p.section === 'tenders_dept_warranty')
      assert.deepEqual([row.role, row.can_view, row.can_edit], ['engineer', true, false])
      // Нажатие на недоступную «Редактирование» ничего не пишет.
      await page.getByLabel(`${labels.tenders_dept_warranty}: редактирование`).click({ force: true }).catch(() => {})
      assert.equal((await dbRows(page, 'role_permissions')).find(p => p.section === 'tenders_dept_warranty').can_edit, false)
      await role.selectOption('smetno')
      assert.equal(await warrantyView.isChecked(), false, 'для другой роли выдачи нет')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('сметные цены EstiMat — отдельный ручной просмотр, без редактирования', async () => {
    const { page, role, errors, close } = await open()
    try {
      const view = page.getByLabel('Сметные цены EstiMat: просмотр')
      const edit = page.getByLabel('Сметные цены EstiMat: редактирование')
      await view.waitFor()
      assert.equal(await view.isChecked(), false, 'право не следует из просмотра тендеров')
      assert.equal(await edit.isDisabled(), true)
      assert.equal(await edit.isChecked(), false)
      await view.click()
      await page.waitForFunction(() => window.__fakeDb.role_permissions.some(p => p.section === 'estimat_prices' && p.can_view))
      await page.locator('.perm-feedback.ok').waitFor()
      assert.equal(await view.isChecked(), true)
      const row = (await dbRows(page, 'role_permissions')).find(p => p.section === 'estimat_prices')
      assert.deepEqual([row.role, row.can_view, row.can_edit], ['engineer', true, false])
      await role.selectOption('smetno')
      assert.equal(await view.isChecked(), false, 'для другой роли выдачи нет')
      await role.selectOption('engineer')
      assert.equal(await view.isChecked(), true)
      await view.click()
      await page.waitForFunction(() => window.__fakeDb.role_permissions.some(p => p.section === 'estimat_prices' && !p.can_view))
      await page.locator('.perm-feedback.ok').waitFor()
      assert.equal(await view.isChecked(), false)
      assert.equal(await edit.isChecked(), false)
      await role.selectOption('contractor')
      assert.equal(await view.count(), 0, 'подрядчику выдача недоступна')
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('права выбранной роли — одним запросом по известным разделам, при реестре >1000 и удалении другой роли', async () => {
    const { page, errors, close } = await open({
      extra: '&maxRows=1000&rightsWide=1',
      init: () => {
        window.__rightsQueries = []
        window.__fakeHold = ({ table, op, filters }) => {
          if (table !== 'role_permissions' || op !== 'select') return {}
          window.__rightsQueries.push(filters)
          if (window.__rightsQueries.length === 1) return { wait: new Promise(resolve => { window.__finishRights = resolve }) }
          return {}
        }
      },
    })
    try {
      await page.waitForFunction(() => !!window.__finishRights)
      assert.equal(await page.locator('.permissions-list-table').count(), 0)
      const queries = await page.evaluate(() => window.__rightsQueries)
      assert.equal(queries.length, 1)
      assert.deepEqual(queries[0], [
        { op: 'eq', col: 'role', val: 'engineer' },
        { op: 'in', col: 'section', val: Object.keys(SECTIONS).filter(s => !RETIRED_SECTIONS.has(s)) },
      ])
      await page.evaluate(() => {
        // Удалили постороннюю роль, пока наш запрос в пути. Никакого смещения страниц.
        window.__fakeDb.roles = window.__fakeDb.roles.filter(r => r.key !== 'wide_0')
        window.__fakeDb.role_permissions = window.__fakeDb.role_permissions.filter(p => p.role !== 'wide_0')
        window.__fakeTouch('role_permissions')
        window.__finishRights()
      })
      const view = page.getByLabel('Сметные цены EstiMat: просмотр')
      await view.waitFor()
      assert.equal(await view.isChecked(), true)
      assert.equal(await page.evaluate(() => window.__rightsQueries.length), 1)
      await view.click()
      await page.waitForFunction(() => window.__fakeDb.role_permissions.find(p => p.id === 'zz-price')?.can_view === false)
      await page.locator('.perm-feedback.ok').waitFor()
      assert.equal(await view.isChecked(), false)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('смена роли отменяет показ старой матрицы; при ошибке новой роли только повтор её запроса', async () => {
    const { page, role, errors, close } = await open({
      extra: '&maxRows=1000&rightsWide=1',
      init: () => {
        let engineerRead = 0, smetnoRead = 0
        window.__rightsQueries = []
        window.__fakeHold = ({ table, op, filters }) => {
          if (table !== 'role_permissions' || op !== 'select') return {}
          const roleKey = filters.find(f => f.col === 'role')?.val
          window.__rightsQueries.push(roleKey)
          if (roleKey === 'engineer' && ++engineerRead === 1) {
            return { wait: new Promise(resolve => { window.__finishEngineer = resolve }) }
          }
          if (roleKey === 'smetno' && ++smetnoRead === 1) return { error: { code: 'TEST', message: 'Ошибка новой роли' } }
          return {}
        }
      },
    })
    try {
      await page.waitForFunction(() => !!window.__finishEngineer)
      await role.selectOption('smetno')
      const alert = page.getByRole('alert').filter({ hasText: 'Не удалось загрузить права выбранной роли' })
      await alert.waitFor()
      assert.equal(await page.locator('.permissions-list-table').count(), 0)
      await page.evaluate(() => window.__finishEngineer())
      await page.waitForFunction(() => window.__supabaseStats.active === 0)
      assert.equal(await alert.isVisible(), true, 'поздний ответ инженера не подменяет отказ другой роли')
      assert.equal(await page.getByLabel('Сметные цены EstiMat: просмотр').count(), 0)
      await page.getByRole('button', { name: 'Повторить', exact: true }).click()
      const view = page.getByLabel('Сметные цены EstiMat: просмотр')
      await view.waitFor()
      assert.equal(await view.isChecked(), false, 'у новой роли своей выдачи нет')
      await role.selectOption('engineer')
      await view.waitFor()
      assert.equal(await view.isChecked(), true)
      assert.deepEqual(await page.evaluate(() => window.__rightsQueries), ['engineer', 'smetno', 'smetno', 'engineer'])
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('устаревший id после пересоздания роли: не обещаем отзыв, перечитываем новую выдачу и повторяем явно', async () => {
    const { page, role, errors, close } = await open()
    try {
      await role.selectOption('smetno')
      const view = page.getByLabel('Сметные цены EstiMat: просмотр')
      await view.click()
      await page.locator('.perm-feedback.ok').waitFor()
      assert.equal(await view.isChecked(), true)
      await page.evaluate(() => {
        const current = window.__fakeDb.roles.find(r => r.key === 'smetno')
        // Другой администратор удалил роль, создал тот же ключ, выдал новое право.
        window.__fakeDb.roles = window.__fakeDb.roles.filter(r => r.key !== current.key)
        window.__fakeDb.roles.push({ ...current })
        window.__fakeDb.role_permissions = window.__fakeDb.role_permissions.filter(p => p.role !== current.key)
        window.__fakeDb.role_permissions.push({ id: 'new-price-id', role: current.key, section: 'estimat_prices', can_view: true, can_edit: false })
        window.__fakeTouch('role_permissions')
      })
      await view.click()
      await page.locator('.perm-feedback.err', { hasText: 'Не удалось подтвердить изменение прав' }).waitFor()
      assert.equal(await page.locator('.perm-feedback.ok').count(), 0, 'UPDATE 0 не успех')
      await view.waitFor()
      assert.equal(await view.isChecked(), true, 'новая выдача видна после reload')
      assert.equal((await dbRows(page, 'role_permissions')).find(p => p.id === 'new-price-id').can_view, true)
      await view.click()
      await page.waitForFunction(() => window.__fakeDb.role_permissions.find(p => p.id === 'new-price-id')?.can_view === false)
      await page.locator('.perm-feedback.ok').waitFor()
      assert.equal(await view.isChecked(), false)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('удаление роли останавливается после первого отказа и перечитывает права', async () => {
    const { page, role, errors, close } = await open()
    try {
      await role.selectOption('smetno')
      const view = page.getByLabel('Сметные цены EstiMat: просмотр')
      await view.click()
      await page.waitForFunction(() => window.__fakeDb.role_permissions.some(p => p.role === 'smetno' && p.section === 'estimat_prices' && p.can_view))
      const remove = page.getByRole('button', { name: /^Удалить роль/ })
      await page.evaluate(() => {
        window.__fakeHold = ({ table, op }) => table === 'role_permissions' && op === 'delete'
          ? { error: { code: 'TEST', message: 'Нет удаления прав' } } : {}
      })
      await remove.click()
      await page.locator('.perm-feedback.err', { hasText: 'Нет удаления прав' }).waitFor()
      await view.waitFor()
      assert.equal(await view.isChecked(), true, 'не удалённая выдача остаётся видна')
      assert.equal(await page.evaluate(() => window.__supabaseStats.requests.some(r => r.table === 'user_roles' && r.op === 'update' || r.table === 'roles' && r.op === 'delete')), false)
      await page.evaluate(() => {
        window.__fakeHold = ({ table, op }) => table === 'user_roles' && op === 'update'
          ? { error: { code: 'TEST', message: 'Нет перевода пользователей' } } : {}
      })
      await remove.click()
      await page.locator('.perm-feedback.err', { hasText: 'Нет перевода пользователей' }).waitFor()
      await view.waitFor()
      assert.equal(await view.isChecked(), false, 'фактически удалённые права перечитаны')
      assert.equal(await page.evaluate(() => window.__supabaseStats.requests.some(r => r.table === 'roles' && r.op === 'delete')), false)
      assert.equal((await dbRows(page, 'roles')).some(r => r.key === 'smetno'), true)
      await page.evaluate(() => { window.__fakeHold = null })
      await remove.click()
      await page.waitForFunction(() => !window.__fakeDb.roles.some(r => r.key === 'smetno'))
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Подрядчик» — в списке ролей: выбор организации вместо галочек, просмотр кабинета', async () => {
    const { page, role, errors, close } = await open()
    try {
      assert.equal(await page.evaluate(() => window.__counterpartiesRequested || 0), 0, 'контрагенты — только когда нужны')
      assert.deepEqual(await role.locator('optgroup').evaluateAll((g) => g.map((x) => x.label)), ['Сотрудники', 'Внешние пользователи'])
      assert.equal(await role.locator('optgroup[label="Сотрудники"] option[value="contractor"]').count(), 0)
      await role.selectOption('contractor')
      assert.equal(await page.locator('.permissions-list-table').count(), 0, 'разделов с галочками у подрядчика нет')
      assert.match(await page.locator('.perm-admin-notice').innerText(), /только в своём кабинете/)
      assert.equal(await page.getByRole('button', { name: /^Переименовать роль/ }).count(), 0)

      const go = page.getByRole('button', { name: 'Посмотреть как подрядчик' })
      await go.click()
      assert.match(await page.locator('.perm-preview-error').innerText(), /Выберите организацию/)
      assert.equal(await page.evaluate(() => window.__rolePreview || null), null, 'без организации режим не включается')

      await page.locator('.perm-preview .fdrop-trigger').click()
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'ООО Подрядчик Два' }).click()
      // У организации без учёток выбора учётки нет — просмотр по организации, как раньше (в состоянии просмотра учётки нет).
      assert.equal(await page.locator('.perm-preview-field', { hasText: 'Учётка организации' }).count(), 0)
      await page.locator('.perm-preview-note', { hasText: 'нет одобренных учёток' }).waitFor()
      await go.click()
      await page.waitForFunction(() => window.__rolePreview)
      assert.deepEqual(await page.evaluate(() => window.__rolePreview), {
        role: 'contractor', objectIds: [], counterparty: { id: 'cp-2', name: 'ООО Подрядчик Два' },
      })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  // Волна 18.12.2026, поток B2b: просмотр от имени подрядчика — по учётке организации (она видит свой кабинет: с регистрации — без завершённых
  // тендеров и итога, заведённая отделом — со всем). Учётка идёт в состояние просмотра (accountId) и оттуда — в кабинет и в итог тендера.
  it('«Подрядчик»: у организации есть учётки — просмотр по выбранной (первая выбрана сразу, заблокированной в списке нет), в просмотр уходит её идентификатор', async () => {
    const { page, role, errors, close } = await open({ extra: '&accounts=1' })
    try {
      await role.selectOption('contractor')
      await page.locator('.perm-preview .fdrop-trigger').first().click()
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'ООО Подрядчик Два' }).click()
      const field = page.locator('.perm-preview-field', { hasText: 'Учётка организации' })
      await field.waitFor()
      assert.match(await field.locator('.fdrop-trigger').innerText(), /Петров П\. П\./, 'первая учётка выбрана сразу')
      await field.locator('.fdrop-trigger').click()
      const options = await page.locator('.fdrop-panel .fdrop-option').allInnerTexts()
      assert.equal(options.length, 2, 'заблокированной учётки в списке нет')
      assert.ok(options.some((o) => /Сайтов С\. С\./.test(o) && /с регистрации на сайте/.test(o)), options.join(' | '))
      assert.ok(!options.some((o) => /Блоков/.test(o)))
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'Сайтов' }).click()

      await page.getByRole('button', { name: 'Посмотреть как подрядчик' }).click()
      await page.waitForFunction(() => window.__rolePreview)
      // Учётка с регистрации на сайте — с признаком: по нему боковая панель не показывает раздел «Договоры».
      assert.deepEqual(await page.evaluate(() => window.__rolePreview), {
        role: 'contractor', objectIds: [], counterparty: { id: 'cp-2', name: 'ООО Подрядчик Два' }, accountId: 'acc-2-site', selfRegistered: true,
      })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Подрядчик»: учётки организации не прочитались — сообщение, просмотр недоступен (на организацию молча не переходит); «Повторить» перечитывает', async () => {
    const { page, role, errors, close } = await open({
      extra: '&accounts=1',
      init: () => { window.__fakeErrors = { user_roles: { code: 'XX000', message: 'сбой чтения учёток' } } },
    })
    try {
      await role.selectOption('contractor')
      await page.locator('.perm-preview .fdrop-trigger').first().click()
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'ООО Подрядчик Два' }).click()
      const alert = page.locator('.perm-accounts-error')
      await alert.waitFor()
      assert.match(await alert.innerText(), /Не удалось прочитать учётки организации — просмотр недоступен/)
      const go = page.getByRole('button', { name: 'Посмотреть как подрядчик' })
      assert.equal(await go.isDisabled(), true, 'без учёток просмотр не начать')
      assert.equal(await page.locator('.perm-preview-field', { hasText: 'Учётка организации' }).count(), 0)
      assert.equal(await page.evaluate(() => window.__rolePreview || null), null)

      // Сбой прошёл — «Повторить»: учётки появились, первая выбрана, просмотр доступен.
      await page.evaluate(() => { delete window.__fakeErrors.user_roles })
      await alert.getByRole('button', { name: 'Повторить' }).click()
      const field = page.locator('.perm-preview-field', { hasText: 'Учётка организации' })
      await field.waitFor()
      assert.equal(await page.locator('.perm-accounts-error').count(), 0)
      assert.equal(await go.isDisabled(), false)
      await go.click()
      await page.waitForFunction(() => window.__rolePreview)
      assert.deepEqual(await page.evaluate(() => window.__rolePreview), {
        role: 'contractor', objectIds: [], counterparty: { id: 'cp-2', name: 'ООО Подрядчик Два' }, accountId: 'acc-2-dept',
      })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('«Подрядчик»: учётка не выбирается, пока читаются учётки организации; смена организации сбрасывает выбор', async () => {
    const { page, role, errors, close } = await open({
      extra: '&accounts=1',
      // Чтение учёток задержано — кнопка просмотра до его конца недоступна (иначе просмотр пошёл бы по организации, а не по учётке).
      init: () => {
        let release
        window.__releaseAccounts = () => release?.()
        window.__fakeHold = ({ table }) => (table === 'user_roles' ? { wait: new Promise((resolve) => { release = resolve }) } : {})
      },
    })
    try {
      await role.selectOption('contractor')
      await page.locator('.perm-preview .fdrop-trigger').first().click()
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'ООО Подрядчик Два' }).click()
      const go = page.getByRole('button', { name: 'Посмотреть как подрядчик' })
      await page.waitForFunction(() => document.querySelector('.perm-preview .btn-primary')?.disabled === true)
      assert.equal(await go.isDisabled(), true, 'пока учётки читаются, просмотр не начать')
      await page.evaluate(() => window.__releaseAccounts())
      await page.locator('.perm-preview-field', { hasText: 'Учётка организации' }).waitFor()
      assert.equal(await go.isDisabled(), false)

      // Другая организация (без учёток): поле учётки уходит, выбор не тянется за новой организацией.
      await page.evaluate(() => { window.__fakeHold = null })
      await page.locator('.perm-preview .fdrop-trigger').first().click()
      await page.locator('.fdrop-panel .fdrop-option', { hasText: 'ООО Подрядчик Один' }).click()
      await page.locator('.perm-preview-note', { hasText: 'нет одобренных учёток' }).waitFor()
      assert.equal(await page.locator('.perm-preview-field', { hasText: 'Учётка организации' }).count(), 0)
      await go.click()
      await page.waitForFunction(() => window.__rolePreview)
      assert.deepEqual(await page.evaluate(() => window.__rolePreview), {
        role: 'contractor', objectIds: [], counterparty: { id: 'cp-1', name: 'ООО Подрядчик Один' },
      })
      assert.deepEqual(errors, [])
    } finally { await close() }
  })

  it('просмотр от имени сотрудника: кнопка рядом с ролью, объекты — по желанию; у администратора галочек нет', async () => {
    const { page, role, errors, close } = await open()
    try {
      assert.equal(await page.locator('.perm-preview').count(), 0, 'панель открывается по кнопке')
      await page.getByRole('button', { name: 'Посмотреть от имени роли' }).click()
      assert.match(await page.locator('.perm-preview-note').innerText(), /под вашей учётной записью/)
      await page.getByRole('button', { name: 'Посмотреть как «Инженер ОСП»' }).click()
      await page.waitForFunction(() => window.__rolePreview)
      assert.deepEqual(await page.evaluate(() => window.__rolePreview), { role: 'engineer', objectIds: [], counterparty: null })

      await page.goto(`${stand.url}?route=/stand/access-rights&latency=0`)
      await role.waitFor()
      await role.selectOption('admin')
      assert.equal(await page.locator('.permissions-list-table').count(), 0)
      assert.match(await page.locator('.perm-admin-notice').innerText(), /полный доступ/)
      assert.deepEqual(errors, [])
    } finally { await close() }
  })
})

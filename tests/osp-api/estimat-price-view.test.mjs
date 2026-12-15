// Э5d: только явная серверная проекция текущей ВОР. Политика доступа проверяется отдельно на PG.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { projectEstimatPriceView } from '../../server/osp-api/src/lib/estimatPriceView.js'
import { validateVorContent } from '../../server/osp-api/src/lib/estimatVorContract.js'
import { SECTIONS, VIEW_ONLY_SECTIONS, hasSectionPermission } from '../../src/contexts/roleConstants.js'

const read = path => fs.readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
const sample = name => validateVorContent(JSON.parse(read('integration/osp-tender/samples/content-200-' + name + '.json')).response.body)
const name = '20270322_estimat_price_access'
const sql = read('migration/yandex/' + name + '.sql')
const check = read('migration/yandex/' + name + '.check.sql')
const rollback = read('migration/rollback/' + name + '_rollback.sql')
const code = s => s.replace(/--.*$/gm, '')

describe('Э5d: сметные цены EstiMat', () => {
  it('точные строки и цены из реальных образцов контракта, включая материалы', () => {
    for (const name of ['regular', 'removed', 'archived', 'deletion-marked']) {
      const data = sample(name)
      const prices = projectEstimatPriceView(data)
      assert.deepEqual(prices, {
        works: data.rows.map(r => ({ itemId: r.id, unitPrice: r.unitPrice, total: r.total })),
        materials: data.rows.flatMap(r => r.materials.map(m => ({ itemId: r.id, materialId: m.id, unitPrice: m.unitPrice, total: m.total }))),
      })
    }
  })
  it('ни токена, ни прочих полей даже из неожиданной структуры; материал по instance id, не справочник', () => {
    const data = sample('regular')
    const row = data.rows[0]
    row.extra = { token: 'секрет' }
    row.total = 12.34567
    row.unitPrice = 0
    row.id = row.id.toUpperCase()
    const mat = row.materials[0]
    mat.materialId = null
    mat.total = -3.45678
    mat.unitPrice = 1.23456
    const prices = projectEstimatPriceView(data)
    assert.deepEqual(prices.works[0], { itemId: row.id, unitPrice: 0, total: 12.34567 })
    assert.deepEqual(prices.materials[0], { itemId: row.id, materialId: mat.id, unitPrice: 1.23456, total: -3.45678 })
    const serialized = JSON.stringify(prices)
    assert.doesNotMatch(serialized, /priceToken|contentToken|секрет|extra|description|quantity|rowHash/)
    assert.deepEqual(projectEstimatPriceView({ rows: [] }), { works: [], materials: [] })
  })
  it('некорректная идентичность, повтор или тип цены — безопасная ошибка без тела', () => {
    for (const change of [
      d => { d.rows[0].id = 'секрет' },
      d => { d.rows[0].materials[0].itemId = 'секрет' },
      d => { d.rows.push(d.rows[0]) },
      d => { d.rows[0].materials.push(d.rows[0].materials[0]) },
      d => { d.rows[0].total = NaN },
      d => { d.rows[0].unitPrice = 'секрет' },
      d => { d.rows[0].materials[0].unitPrice = Infinity },
      d => { d.rows[0].materials[0].id += '\n' },
      d => { d.rows[0].materials = null },
    ]) {
      const data = sample('regular')
      change(data)
      assert.throws(() => projectEstimatPriceView(data), { message: 'Некорректные данные сметных цен EstiMat' })
    }
  })
  it('фактический helper RoleContext: просмотр выдаётся явно, редактирования цены нет даже у администратора', () => {
    const ctx = (role, over = {}) => ({ role, permissions: {}, isSuperAdmin: false, previewActive: false, ...over })
    const grant = { estimat_prices: { can_view: true, can_edit: true } }
    const price = (context, kind = 'view') => hasSectionPermission(context, 'estimat_prices', kind)
    assert.equal(price(ctx('admin')), true)
    assert.equal(price(ctx('admin'), 'edit'), false)
    assert.equal(price(ctx('engineer')), false)
    assert.equal(price(ctx('engineer', { permissions: { tenders: { can_view: true, can_edit: true } } })), false)
    assert.equal(price(ctx('engineer', { permissions: grant })), true)
    assert.equal(price(ctx('engineer', { permissions: grant }), 'edit'), false)
    for (const role of ['contractor', null]) assert.equal(price(ctx(role, { permissions: grant })), false)
    for (const role of ['admin', 'engineer', 'contractor']) {
      assert.equal(price(ctx(role, { permissions: grant, previewActive: true })), false)
      assert.equal(price(ctx(role, { permissions: grant, previewActive: true }), 'edit'), false)
    }
    // Не меняем обычные права, в том числе просмотр от имени роли.
    assert.equal(hasSectionPermission(ctx('admin'), 'tenders', 'edit'), true)
    assert.equal(hasSectionPermission(ctx('engineer', { previewActive: true, permissions: { tenders: { can_view: true, can_edit: false } } }), 'tenders', 'view'), true)
    assert.equal(hasSectionPermission(ctx('engineer', { isSuperAdmin: true }), 'admin', 'edit'), true)
  })
  it('право только просмотра, миграция без выдач и без расширения шлюза, откат сохраняет выдачи', () => {
    assert.equal(SECTIONS.estimat_prices, 'Сметные цены EstiMat')
    assert.ok(VIEW_ONLY_SECTIONS.has('estimat_prices'))
    assert.equal(fs.existsSync(new URL('../../supabase/migrations/' + name + '.sql', import.meta.url)), false)
    assert.equal(check, read('migration/backup/checks/' + name + '.sql'))
    assert.doesNotMatch(code(sql), /^\s*(begin|commit|rollback)\s*;|^\s*\\/im)
    assert.doesNotMatch(sql, /^--\s*osp:allow\b/m)
    assert.doesNotMatch(code(sql), /^\s*(INSERT INTO|UPDATE|DELETE FROM|GRANT)\b/im)
    assert.match(sql, /REFERENCES public\.roles\(key\) ON UPDATE NO ACTION ON DELETE CASCADE/)
    assert.match(sql, /SECURITY DEFINER\s+SET search_path = pg_catalog, pg_temp/)
    assert.match(sql, /REVOKE ALL ON FUNCTION osp_private\.estimat_price_view_allowed\(uuid\) FROM PUBLIC/)
    assert.doesNotMatch(code(rollback), /\b(DELETE|UPDATE|TRUNCATE|CASCADE)\b/i)
    assert.match(rollback, /IF EXISTS \(SELECT 1 FROM public.role_permissions WHERE section = 'estimat_prices' AND \(can_view OR can_edit\)\)/)
    for (const file of ['allow.json', 'db-sections.json', 'allow-contractor.json', 'allow-self-contractor.json']) {
      assert.doesNotMatch(read('server/osp-api/src/data/' + file), /estimat_price_view_allowed|estimat_prices/)
    }
  })
})

// Просмотр от имени роли (contexts/rolePreview.js) и видимость раздела «Договоры» кабинета подрядчика
// (utils/contractorContractsAccess.js). Без браузера: стенды подменяют RoleContext целиком, поэтому правило проверяется здесь.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildPreviewState, isPreviewActive, mayPreviewRoles } from '../../src/contexts/rolePreview.js'
import { ROLES } from '../../src/contexts/roleConstants.js'
import { CONTRACTS_BETA, contractsVisible } from '../../src/utils/contractorContractsAccess.js'

const PLANTED = { role: ROLES.CONTRACTOR, counterparty: { id: 'cp', name: 'ООО Пример' } }

describe('Кому доступен просмотр от имени роли', () => {
  it('подрядчик с подложенным ключом просмотра его не получает', () => {
    assert.equal(isPreviewActive(PLANTED, { role: ROLES.CONTRACTOR, isSuperadmin: false }), false)
  })
  it('сотрудник не администратор и вошедший без роли — тоже нет', () => {
    for (const role of ['engineer', 'construction_manager', null, undefined]) {
      assert.equal(isPreviewActive(PLANTED, { role, isSuperadmin: false }), false, String(role))
    }
    assert.equal(mayPreviewRoles({ role: 'engineer' }), false)
  })
  it('администратор и суперадминистратор (роль любая) — да; без включённого просмотра — нет', () => {
    assert.equal(isPreviewActive(PLANTED, { role: ROLES.ADMIN, isSuperadmin: false }), true)
    assert.equal(isPreviewActive(PLANTED, { role: 'engineer', isSuperadmin: true }), true)
    assert.equal(isPreviewActive(null, { role: ROLES.ADMIN, isSuperadmin: true }), false)
  })
})

describe('Состояние просмотра', () => {
  const build = (role, options) => {
    const { startedAt, ...state } = buildPreviewState(role, {}, options)
    assert.match(startedAt, /^\d{4}-\d{2}-\d{2}T/)
    return state
  }
  const counterparty = { id: 'cp', name: 'ООО Пример' }

  it('учётка с регистрации на сайте: признак сохраняется', () => {
    assert.deepEqual(build(ROLES.CONTRACTOR, { counterparty, accountId: 'acc', selfRegistered: true }),
      { role: ROLES.CONTRACTOR, permissions: {}, objectIds: [], counterparty, accountId: 'acc', selfRegistered: true })
  })
  it('обычная учётка: ключа признака нет совсем', () => {
    for (const selfRegistered of [undefined, false]) {
      assert.deepEqual(build(ROLES.CONTRACTOR, { counterparty, accountId: 7, selfRegistered }),
        { role: ROLES.CONTRACTOR, permissions: {}, objectIds: [], counterparty, accountId: '7' })
    }
  })
  it('у остальных ролей ни учётки, ни признака — объект прежний', () => {
    for (const role of ['engineer', ROLES.ADMIN]) {
      assert.deepEqual(build(role, { objectIds: ['o1'], accountId: 'acc', selfRegistered: true }),
        { role, permissions: {}, objectIds: ['o1'], counterparty: null, accountId: null })
    }
  })
})

describe('Раздел «Договоры»: кто видит', () => {
  it('только администратор в просмотре и не учётка с регистрации', () => {
    assert.equal(CONTRACTS_BETA, true)
    assert.equal(contractsVisible({ previewActive: true, selfRegistered: false }), true)
    assert.equal(contractsVisible({ previewActive: true }), true)
    assert.equal(contractsVisible({ previewActive: false, selfRegistered: false }), false, 'настоящий подрядчик')
    assert.equal(contractsVisible({ previewActive: true, selfRegistered: true }), false, 'учётка с регистрации в просмотре')
    assert.equal(contractsVisible({ previewActive: false, selfRegistered: true }), false)
    assert.equal(contractsVisible({}), false)
  })
  it('выключатель: раздела нет ни у кого', () => {
    assert.equal(contractsVisible({ previewActive: true, selfRegistered: false }, false), false)
  })
})

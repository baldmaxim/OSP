// 20270433_doc_check_main_contract (основной договор заявки на ДС для «ИИ-анализа», только база Яндекса) на настоящем PostgreSQL.
// Стенд — tests/osp-api/lib/doc-check-ai-db.mjs. Проверяем:
//   • файлы: проверка только читает и совпадает с копией; шлюзу таблица и функции не открыты; дата свободна;
//   • накат: до — только FAIL, после — только OK, повтор безопасен, порча краснеет по своему пункту, откат и повторный накат;
//   • правило поиска договора — то же, что у записи реестра из заявки (doc_check_registry_doc_create, 20270430): оба кода на одних заявках.
// Маршруты и выгрузка — tests/osp-api/doc-check-main-contract.test.mjs. Нужны зависимости сервера и PostgreSQL (PG_BIN или Docker:
// PG_TEST_MODE=docker). Без них тесты пропускаются — это не прохождение.
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { MAIN_MIGRATION as NAME, ROOT, docCheckAiDbSkip, migrationFn, startDocCheckAiDb } from '../osp-api/lib/doc-check-ai-db.mjs'

const file = (...p) => path.join(ROOT, ...p)
const read = (p) => fs.readFileSync(p, 'utf8')
const stripComments = (text) => text.replace(/--.*$/gm, '')
const F = {
  migration: file('migration', 'yandex', `${NAME}.sql`),
  check: file('migration', 'yandex', `${NAME}.check.sql`),
  backup: file('migration', 'backup', 'checks', `${NAME}.sql`),
  rollback: file('migration', 'rollback', `${NAME}_rollback.sql`),
}
const TABLE = 'osp_private.doc_check_main_contracts'
const ITEMS = 4

describe('Основной договор: файлы миграции', () => {
  it('только Яндекс, без выдач прав и ролей Supabase; дата свободна во всех линиях', () => {
    const code = stripComments(read(F.migration))
    assert.doesNotMatch(code, /^\s*(begin|commit|rollback)\s*;/im)
    assert.doesNotMatch(code, /\b(anon|authenticated|service_role)\b/i)
    assert.doesNotMatch(code, /\bGRANT\b/i)
    assert.doesNotMatch(code, /DROP[^;]*\bCASCADE\b|\bTRUNCATE\b|INSERT INTO public\.|UPDATE public\./i)
    const same = [file('migration', 'yandex'), file('supabase', 'migrations'), file('migration', 'rollback'), file('migration', 'backup', 'checks')]
      .flatMap((dir) => fs.readdirSync(dir)).filter((f) => f.startsWith(NAME.slice(0, 8)))
    assert.deepEqual(same.sort(), [`${NAME}.check.sql`, `${NAME}.sql`, `${NAME}.sql`, `${NAME}_rollback.sql`].sort())
  })

  it('проверка совпадает с проверкой для копий и только читает; шлюзу ничего не открыто', () => {
    assert.equal(read(F.check), read(F.backup))
    const check = stripComments(read(F.check)).replace(/'(?:[^']|'')*'/g, "''").toLowerCase()
    assert.doesNotMatch(check, /\b(insert|update|delete|create|alter|drop|truncate|grant|revoke|lock|set)\b/)
    for (const name of ['allow.json', 'db-sections.json', 'allow-contractor.json', 'allow-self-contractor.json']) {
      assert.doesNotMatch(read(file('server', 'osp-api', 'src', 'data', name)), /doc_check_main_contract/, name)
    }
  })
})

describe('Основной договор: миграция и правило на настоящей базе', { skip: docCheckAiDbSkip, timeout: 600000 }, () => {
  let db
  let seen
  const oks = (lines) => lines.filter((l) => l.startsWith('OK ')).length

  before(async () => {
    db = await startDocCheckAiDb({ mainContract: false })
    seen = db.checkMain()
    db.applyMain()
  })
  after(async () => { await db?.stop() })

  it('до миграции — FAIL, а не ошибка; после — OK; повтор, порча, откат и повторный накат', () => {
    assert.equal(seen.length, ITEMS, seen.join('\n'))
    assert.equal(oks(seen), 0, seen.join('\n'))
    db.applyMain()
    assert.equal(oks(db.checkMain()), ITEMS, db.checkMain().join('\n'))
    assert.ok(db.checkAi().every((l) => l.startsWith('OK ')), 'проверка 20270422 не краснеет')
    for (const [mutation, item] of [
      [`ALTER TABLE ${TABLE} ADD COLUMN extra text`, 1],
      [`ALTER TABLE ${TABLE} DROP CONSTRAINT doc_check_main_contracts_contract_id_fkey`, 2],
      [`GRANT SELECT ON ${TABLE} TO PUBLIC`, 3],
      ['GRANT EXECUTE ON FUNCTION osp_private.doc_check_main_contract_set(uuid, text, uuid) TO PUBLIC', 4],
    ]) {
      const out = db.sql(`BEGIN;\n${mutation};\n${read(F.check)}\nROLLBACK;`).split('\n').filter((l) => /^(OK|FAIL) /.test(l))
      assert.deepEqual(out.map((l, i) => (l.startsWith('FAIL') ? i + 1 : 0)).filter(Boolean), [item], mutation)
    }
    db.rollbackMain()
    assert.equal(oks(db.checkMain()), 0)
    db.rollbackMain()
    db.applyMain()
    assert.equal(oks(db.checkMain()), ITEMS)
  })

  it('правило — то же, что у записи реестра из заявки: оба кода выбирают один договор или не выбирают никакой', () => {
    // Настоящий код записи реестра; его помощники, к выбору договора не относящиеся, — заглушки.
    db.sql(`
      CREATE FUNCTION public.osp_first_lawyer(p uuid[]) RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
      CREATE FUNCTION public.osp_user_display_name(p uuid) RETURNS text LANGUAGE sql AS $$ SELECT NULL::text $$;
      CREATE TABLE public.test_notes (request_id uuid, note text);
      ${migrationFn('20270430_doc_check_doc_types', 'public.doc_check_type_title')}
      CREATE FUNCTION public.doc_check_registry_note(p_request uuid, p_event text, p_new jsonb, p_text text) RETURNS void LANGUAGE sql
        AS $$ INSERT INTO public.test_notes VALUES (p_request, p_text) $$;
      ALTER TABLE public.contracts ADD COLUMN IF NOT EXISTS responsible_user_id uuid;
      ${migrationFn('20270432_contract_number_server', 'public.doc_check_registry_doc_create')}`)
    const { seed } = db
    const rule = (request) => JSON.parse(db.sql(`SELECT row_to_json(x) FROM osp_private.doc_check_main_contract_rule('${request}') x`))
    // [что, договоры [{ number, как связан контрагент, удалён }], номер ДС, состояние, какой по счёту договор].
    const cases = [
      ['единственный договор', [{ number: 'СУ2-14/26' }], 'б/н', 'auto', 0],
      ['номер договора в номере ДС', [{ number: 'СУ2-14/26' }, { number: 'СУ2-15/26' }], 'ДС №1 к договору СУ2-15/26', 'auto', 1],
      ['латиница вместо кириллицы и другие пробелы', [{ number: 'СУ2-14/26' }, { number: 'СУ2 - 15/26' }], 'дс 1 cy2 - 15/26', null, null],
      ['из двух совпавших — самый длинный', [{ number: '15/26' }, { number: '15/26 А' }], 'ДС 2 к 15/26 А', 'auto', 1],
      ['часть чужого номера не считается', [{ number: '5/26' }, { number: '7/26' }], 'ДС 1 к 15/26', 'several', null],
      ['номера нет, договоров два', [{ number: '14/26' }, { number: '15/26' }], 'ДС 1', 'several', null],
      ['договор без номера среди двух', [{ number: null }, { number: '15/26' }], null, 'several', null],
      ['контрагент — вторая сторона договора', [{ number: '14/26', party: true }], 'ДС 1', 'auto', 0],
      ['удалённый не в счёт', [{ number: '14/26', deleted: true }, { number: '15/26' }], 'ДС 1', 'auto', 1],
      ['только удалённый', [{ number: '14/26', deleted: true }], 'ДС 1', 'none', null],
      ['договоров нет', [], 'ДС 1', 'none', null],
    ]
    for (const [what, contracts, docNumber, state, index] of cases) {
      const object = seed.object({ name: `Тест: ${what}` })
      const cp = seed.counterparty({ name: `ООО ${what}` })
      const lead = seed.counterparty({ name: `ООО Первая сторона ${what}` })
      const ids = contracts.map((c) => seed.contract({ type: 'dp', number: c.number, object, counterparties: c.party ? [lead, cp] : [cp],
        ...(c.deleted ? { deletedAt: '2026-12-01T00:00:00Z' } : {}) }))
      const request = seed.request({ type: 'check_ds', status: 'new', object, counterparty: cp, docNumber })
      const found = rule(request)
      if (state) assert.equal(found.o_state, state, `${what}: ${JSON.stringify(found)}`)
      if (index !== null) assert.equal(found.o_auto, ids[index], what)
      assert.deepEqual([...found.o_ids].sort(), ids.filter((_, i) => !contracts[i].deleted).sort(), `${what}: подходящие`)
      const record = db.sql(`SELECT public.doc_check_registry_doc_create('${request}', 'тест')`)
      const parent = record ? db.sql(`SELECT parent_contract_id FROM public.contracts WHERE id = '${record}'`) : null
      assert.equal(found.o_auto, parent, `${what}: запись реестра выбрала ${parent}, правило — ${found.o_auto}`)
      if (!record) continue
      const own = rule(request)
      assert.deepEqual([own.o_state, own.o_auto, own.o_ids], ['registry', parent, []], `${what}: своя запись важнее`)
    }
    const object = seed.object({ name: 'Тест: без контрагента' })
    assert.equal(rule(seed.request({ type: 'ds', object })).o_state, 'no_object')
    assert.equal(rule(seed.request({ type: 'check_contract', object, counterparty: seed.counterparty({ name: 'ООО ДП' }) })).o_state, 'skip')
  })
})

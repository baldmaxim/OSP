// Тестовая база «ИИ-анализа» заявки ДП/ДС: стенд «.md» (doc-check-md-db.mjs: заявки, реестр, файлы, ключи API, очередь уборки,
// настоящее правило чтения строк файлов сотрудником) и сами миграции 20270422_doc_check_ai_analysis и 20270433_doc_check_main_contract
// (то, от чего зависит вторая, — настоящими текстами функций; правило чтения договоров сотрудником — как после 20270120).
//
//   const db = await startDocCheckAiDb()            // { ai: false } — без миграции 20270422 (старая база);
//                                                   // { mainContract: false } — без 20270433
//   db.applyAi() / db.checkAi() / db.rollbackAi(); db.applyMain() / db.checkMain() / db.rollbackMain()
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, startDocCheckMdDb } from './doc-check-md-db.mjs'

export { docCheckMdDbSkip as docCheckAiDbSkip, uuid, OWNER, ROOT, SERVER } from './doc-check-md-db.mjs'

export const AI_MIGRATION = '20270422_doc_check_ai_analysis'
export const MAIN_MIGRATION = '20270433_doc_check_main_contract'
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
const yandex = (name) => read('migration', 'yandex', name)

// Текст функции из файла миграции Яндекса.
export function migrationFn(name, fn) {
  const text = yandex(`${name}.sql`)
  const start = text.indexOf(`CREATE OR REPLACE FUNCTION ${fn}(`)
  const end = text.indexOf('\n$$;', start)
  if (start < 0 || end < 0) throw new Error(`doc-check-ai-db: в ${name} нет функции ${fn}`)
  return text.slice(start, end + 5)
}
const BYPASS = '(SELECT osp_private.bypass())'
const CONTRACT_READ = `${BYPASS} OR ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.osp_is_employee())
  AND ((SELECT public.osp_object_scope()) IS NULL OR object_id = ANY ((SELECT public.osp_object_scope())::uuid[])))`
const mainBase = () => [
  ...['clean', 'spaced', 'key', 'contains'].map((name) => migrationFn('20270228_doc_check_registry_docs', `public.doc_check_number_${name}`)),
  migrationFn('20270430_doc_check_doc_types', 'public.doc_check_type_base'),
  `DROP POLICY IF EXISTS portal_employee_all ON public.contracts;
CREATE POLICY portal_employee_all ON public.contracts FOR SELECT TO PUBLIC USING (${CONTRACT_READ});`,
].join('\n')

export async function startDocCheckAiDb({ ai = true, md = true, mainContract = ai } = {}) {
  const db = await startDocCheckMdDb({ md })
  try {
    db.applyAi = () => db.sql(yandex(`${AI_MIGRATION}.sql`))
    // Строки «OK …» / «FAIL …» проверки миграции.
    db.checkAi = () => db.sql(yandex(`${AI_MIGRATION}.check.sql`)).split('\n').filter((l) => /^(OK|FAIL) /.test(l))
    db.rollbackAi = () => db.sql(read('migration', 'rollback', `${AI_MIGRATION}_rollback.sql`))
    db.applyMain = () => db.sql(yandex(`${MAIN_MIGRATION}.sql`))
    db.checkMain = () => db.sql(yandex(`${MAIN_MIGRATION}.check.sql`)).split('\n').filter((l) => /^(OK|FAIL) /.test(l))
    db.rollbackMain = () => db.sql(read('migration', 'rollback', `${MAIN_MIGRATION}_rollback.sql`))
    db.sql(mainBase())
    if (ai) db.applyAi()
    if (mainContract) db.applyMain()
  } catch (err) {
    await db.stop()
    throw err
  }
  return db
}

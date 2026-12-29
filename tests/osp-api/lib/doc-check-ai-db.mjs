// Тестовая база «ИИ-анализа» заявки ДП/ДС: стенд «.md» (doc-check-md-db.mjs: заявки, реестр, файлы, ключи API, очередь уборки,
// настоящее правило чтения строк файлов сотрудником) и сама миграция 20270422_doc_check_ai_analysis.
//
//   const db = await startDocCheckAiDb()            // { ai: false } — без миграции 20270422 (старая база)
//   db.applyAi() / db.checkAi() / db.rollbackAi()
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, startDocCheckMdDb } from './doc-check-md-db.mjs'

export { docCheckMdDbSkip as docCheckAiDbSkip, uuid, OWNER, ROOT, SERVER } from './doc-check-md-db.mjs'

export const AI_MIGRATION = '20270422_doc_check_ai_analysis'
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
const yandex = (name) => read('migration', 'yandex', name)

export async function startDocCheckAiDb({ ai = true, md = true } = {}) {
  const db = await startDocCheckMdDb({ md })
  try {
    db.applyAi = () => db.sql(yandex(`${AI_MIGRATION}.sql`))
    // Строки «OK …» / «FAIL …» проверки миграции.
    db.checkAi = () => db.sql(yandex(`${AI_MIGRATION}.check.sql`)).split('\n').filter((l) => /^(OK|FAIL) /.test(l))
    db.rollbackAi = () => db.sql(read('migration', 'rollback', `${AI_MIGRATION}_rollback.sql`))
    if (ai) db.applyAi()
  } catch (err) {
    await db.stop()
    throw err
  }
  return db
}

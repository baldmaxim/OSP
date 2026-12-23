// Тестовая база «.md» к PDF заявки ДП/ДС: стенд выгрузки (doc-review-db.mjs) плюс то, от чего зависит «.md», — настоящими
// файлами репозитория: ключи API (20261111, 20270320, 20270327, 20270328), очередь уборки загрузок и правило чтения строк файлов
// сотрудником (разделы 4 и 3 миграции 20270120) и сама миграция 20270411_doc_check_file_md.
//
// Правило portal_employee_all на s3_documents в стенде выгрузки отсутствует: здесь оно заводится так, как выглядит после загрузки
// в базу Яндекса (служебный пропуск либо вошедший сотрудник), а раздел 3 миграции 20270120 дописывает к нему «видит владельца».
// Функция задач и таблица заявок прежнего раздела /dp-requests, на которые ссылается это правило, — заглушки.
//
//   const db = await startDocCheckMdDb()            // { md: false } — без миграции 20270411 (старая база)
//   db.applyMd() / db.checkMd() / db.rollbackMd()
import fs from 'node:fs'
import path from 'node:path'
import { OWNER, ROOT, SERVER, startDocReviewDb } from './doc-review-db.mjs'

export { docReviewDbSkip as docCheckMdDbSkip, uuid } from './doc-review-db.mjs'
export { OWNER, ROOT, SERVER }

export const MD_MIGRATION = '20270411_doc_check_file_md'
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
const yandex = (name) => read('migration', 'yandex', name)

function between(text, from, to) {
  const start = text.indexOf(from)
  const end = text.indexOf(to, start + from.length)
  if (start < 0 || end < 0) throw new Error(`doc-check-md-db: нет раздела «${from}» … «${to}»`)
  return text.slice(start, end)
}

const bypass = '(SELECT osp_private.bypass())'
const employee = `CASE WHEN ${bypass} THEN true ELSE ((SELECT osp_private.role_in('authenticated')) AND (SELECT public.osp_is_employee())) END`

function extrasText() {
  const scope = yandex('20270120_object_scope_files.sql')
  return `
${yandex('20261111_api_keys.sql')}
${yandex('20270320_estimat_api_key_scope.sql')}
${yandex('20270327_api_keys_doc_review.sql')}
${yandex('20270328_api_keys_tenders.sql')}
${between(scope, 'CREATE TABLE IF NOT EXISTS osp_private.s3_upload_intents', '-- ── 5. Настройки разделов')}
CREATE TABLE public.dp_requests (id uuid PRIMARY KEY);
CREATE FUNCTION public.can_see_task(p_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE TABLE osp_private.policy_backup_20270120 (table_name text, policy_name text, qual text, with_check text);
ALTER TABLE osp_private.policy_backup_20270120 ENABLE ROW LEVEL SECURITY;
ALTER TABLE osp_private.policy_backup_20270120 FORCE ROW LEVEL SECURITY;
CREATE POLICY osp_internal ON osp_private.policy_backup_20270120 FOR ALL TO PUBLIC USING (${bypass}) WITH CHECK (${bypass});
INSERT INTO osp_meta.policy_roles VALUES ('public', 's3_documents', 'portal_employee_all', ARRAY['authenticated']);
CREATE POLICY portal_employee_all ON public.s3_documents FOR ALL TO PUBLIC USING (${employee}) WITH CHECK (${employee});
${between(scope, 'DO $s3_read$', '-- Строка файла: менять можно только имя и описание')}
`
}

export async function startDocCheckMdDb({ md = true } = {}) {
  const db = await startDocReviewDb()
  try {
    db.sql(extrasText())
    db.applyMd = () => db.sql(yandex(`${MD_MIGRATION}.sql`))
    // Строки «OK …» / «FAIL …» проверки миграции.
    db.checkMd = () => db.sql(yandex(`${MD_MIGRATION}.check.sql`)).split('\n').filter((l) => /^(OK|FAIL) /.test(l))
    db.rollbackMd = () => db.sql(read('migration', 'rollback', `${MD_MIGRATION}_rollback.sql`))
    if (md) db.applyMd()
  } catch (err) {
    await db.stop()
    throw err
  }
  return db
}

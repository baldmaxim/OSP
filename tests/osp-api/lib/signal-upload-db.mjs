// База для тестов загрузки файла заявки в SIGNAL (миграция migration/yandex/20270308_signal_upload.sql) поверх заготовки сверки
// (tests/osp-api/lib/signal-db.mjs): заявки на проверку, файлы, обсуждение и охват заявок — подмножество колонок прода
// (migration/schema/prod-schema.sql, 20261113_doc_check_board, 20270216_doc_check_chat_history, 20270225), затем 20270301 и 20270308.
//
//   const db = await startSignalDb()
//   const up = installSignalUpload(db)                 // заглушки + 20270301_signal_document_targets + 20270308_signal_upload
//   const executor = up.executor({ objectIds: [obj] })  // просмотр «Заявок на проверку», без «Договоров»
//   const r = up.request({ objectId: obj, assignees: [executor] })
//   const c = up.contractOf(r, { number: 'АЛИЯ-ДП-26-001', objectId: obj })
//   const f = up.document(r, { name: 'Акт.pdf', etag, size })       // строка s3_documents в каталоге заявки
//
// Только синтетика. Правила по строкам заглушек — пропуск служебных функций и «вошедший сотрудник» (видимость файла в проде строже:
// это проверяет шлюз, здесь достаточно, что маршрут читает строку от имени вошедшего).
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { ROOT } from './signal-db.mjs'

export const UPLOAD_MIGRATION = path.join(ROOT, 'migration', 'yandex', '20270308_signal_upload.sql')
export const UPLOAD_CHECK = path.join(ROOT, 'migration', 'yandex', '20270308_signal_upload.check.sql')
export const UPLOAD_BACKUP_CHECK = path.join(ROOT, 'migration', 'backup', 'checks', '20270308_signal_upload.sql')
export const UPLOAD_ROLLBACK = path.join(ROOT, 'migration', 'rollback', '20270308_signal_upload_rollback.sql')
export const TARGETS_MIGRATION = path.join(ROOT, 'migration', 'yandex', '20270301_signal_document_targets.sql')
// Привязка к договору по отметке (20270312): итог без привязки.
export const LINK_MIGRATION = path.join(ROOT, 'migration', 'yandex', '20270312_signal_upload_link_choice.sql')
export const LINK_CHECK = path.join(ROOT, 'migration', 'yandex', '20270312_signal_upload_link_choice.check.sql')
export const LINK_BACKUP_CHECK = path.join(ROOT, 'migration', 'backup', 'checks', '20270312_signal_upload_link_choice.sql')
export const LINK_ROLLBACK = path.join(ROOT, 'migration', 'rollback', '20270312_signal_upload_link_choice_rollback.sql')

// Порядок «как в Signal» и файлы папки для окна загрузки (20270403): ключ имени, шесть выдач, signal_upload_files.
export const ORDER_MIGRATION = path.join(ROOT, 'migration', 'yandex', '20270403_signal_upload_files_order.sql')
export const ORDER_CHECK = path.join(ROOT, 'migration', 'yandex', '20270403_signal_upload_files_order.check.sql')
export const ORDER_BACKUP_CHECK = path.join(ROOT, 'migration', 'backup', 'checks', '20270403_signal_upload_files_order.sql')
export const ORDER_ROLLBACK = path.join(ROOT, 'migration', 'rollback', '20270403_signal_upload_files_order_rollback.sql')

const lit = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`)
const arr = (a, type) => `array[${(a || []).map(lit).join(',')}]::${type}[]`
const userPolicy = (table) => `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY; ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
CREATE POLICY osp_internal ON ${table} FOR ALL TO PUBLIC USING ((SELECT osp_private.bypass())) WITH CHECK ((SELECT osp_private.bypass()));
CREATE POLICY test_signed_in ON ${table} FOR SELECT TO PUBLIC USING (auth.uid() IS NOT NULL);`

export function uploadPrelude() {
  return `
CREATE TABLE IF NOT EXISTS public.doc_check_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), object_id uuid, counterparty_id uuid, doc_type text NOT NULL DEFAULT 'dp', doc_number text,
  status text NOT NULL DEFAULT 'new', assignee_ids uuid[] NOT NULL DEFAULT '{}', deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
${userPolicy('public.doc_check_requests')}
CREATE TABLE IF NOT EXISTS public.s3_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_type text NOT NULL, owner_id uuid NOT NULL, s3_key text NOT NULL, file_name text NOT NULL,
  mime_type text, size_bytes bigint, doc_category text NOT NULL DEFAULT 'general', content_etag text, uploaded_by uuid, created_at timestamptz NOT NULL DEFAULT now());
${userPolicy('public.s3_documents')}
CREATE TABLE IF NOT EXISTS public.doc_check_request_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), request_id uuid NOT NULL, body text NOT NULL DEFAULT '', attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now());
${userPolicy('public.doc_check_request_comments')}
-- 20270120_object_scope_files.sql: охват заявок — охват объектов.
CREATE OR REPLACE FUNCTION public.doc_check_scope() RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$ SELECT public.osp_object_scope() $$;
`
}

// order: true — поверх ещё 20270403 (файлы папки и порядок «как в Signal»); по умолчанию — база без неё («старая база»: файлов нет, порядок
// по строке). SIGNAL_UPLOAD_ORDER=1 включает его для всех, кто не задал order явно: так прежний набор проверяется и на новой базе.
export function installSignalUpload(db, { migrate = true, targets = true, linkChoice = true, order = process.env.SIGNAL_UPLOAD_ORDER === '1' } = {}) {
  db.sql(uploadPrelude())
  if (targets) db.sql(fs.readFileSync(TARGETS_MIGRATION, 'utf8'))
  if (migrate) db.sql(fs.readFileSync(UPLOAD_MIGRATION, 'utf8'))
  if (migrate && linkChoice) db.sql(fs.readFileSync(LINK_MIGRATION, 'utf8'))
  if (migrate && order) db.sql(fs.readFileSync(ORDER_MIGRATION, 'utf8'))
  let n = 0
  const nextId = (p) => `${p}-0000-4000-8000-${String(++n).padStart(12, '0')}`
  const up = {
    // Право раздела «Заявки на проверку» роли (как роль сотрудника ОСП): view | edit | null.
    grantDocCheck(role, level = 'view') {
      db.sql(`DELETE FROM public.role_permissions WHERE role = ${lit(role)} AND section = 'doc_check_requests';
        ${level ? `INSERT INTO public.role_permissions (role, section, can_view, can_edit) VALUES (${lit(role)}, 'doc_check_requests', true, ${level === 'edit'});` : ''}`)
    },
    // Сотрудник без «Договоров» с просмотром «Заявок на проверку»; охват — objectIds (пусто — все).
    executor({ objectIds = [], docCheck = 'view', contracts = null } = {}) {
      const role = `sig_exec_${++n}`
      const id = db.seed.user({ role, contracts, objectIds, objectScoped: objectIds.length > 0 })
      up.grantDocCheck(role, docCheck)
      return id
    },
    roleOf: (userId) => db.sql(`SELECT role FROM public.user_roles WHERE user_id = ${lit(userId)}`).split('\n')[0],
    request({ id = nextId('dc000001'), objectId, assignees = [], status = 'in_progress', deleted = false } = {}) {
      db.sql(`INSERT INTO public.doc_check_requests (id, object_id, assignee_ids, status, deleted_at)
        VALUES (${lit(id)}, ${lit(objectId)}, ${arr(assignees, 'uuid')}, ${lit(status)}, ${deleted ? 'now()' : 'null'})`)
      return id
    },
    contractOf(requestId, opts = {}) {
      const id = db.seed.contract(opts)
      db.sql(`UPDATE public.contracts SET doc_check_request_id = ${lit(requestId)} WHERE id = ${lit(id)}`)
      return id
    },
    // Файл заявки: ключ в каталоге владельца (doc-check-requests/<заявка>/…), если не задан другой.
    document(requestId, { id = nextId('d0c00001'), name = 'Акт.pdf', key = null, etag = null, size = 100, mime = 'application/pdf', category = 'general' } = {}) {
      db.sql(`INSERT INTO public.s3_documents (id, owner_type, owner_id, s3_key, file_name, mime_type, size_bytes, doc_category, content_etag)
        VALUES (${lit(id)}, 'doc_check_request', ${lit(requestId)}, ${lit(key ?? `doc-check-requests/${requestId}/${id}.pdf`)}, ${lit(name)}, ${lit(mime)},
                ${size}, ${lit(category)}, ${lit(etag)})`)
      return { id, key: key ?? `doc-check-requests/${requestId}/${id}.pdf` }
    },
    // Сообщение обсуждения с вложением (файл «отправлен»).
    post(requestId, documentId) {
      db.sql(`INSERT INTO public.doc_check_request_comments (request_id, body, attachments)
        VALUES (${lit(requestId)}, '', ${lit(JSON.stringify([{ id: documentId }]))}::jsonb)`)
    },
    row: (sqlText) => db.sql(sqlText).split('\n')[0],
    json: (sqlText) => JSON.parse(db.sql(sqlText).split('\n')[0] || 'null'),
  }
  return up
}

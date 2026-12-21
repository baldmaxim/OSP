// Загрузка файла заявки в SIGNAL с привязкой к договору — маршруты от заявки (К-3), одни для редактора договоров, администратора и
// исполнителя заявки. Регистрирует routes/signal.js (registerSignal) — общие помощники маршрутов передаются оттуда.
//
//   GET  /api/signal/requests/:requestId/upload           — контекст окна: {contract:{id, displayId, recordType}, current:{path}|null,
//                                                            signalLink, dataAt, linkChoice, filesList}; значок «Экспортировать в
//                                                            Signal» — только после него;
//   GET  /api/signal/requests/:requestId/upload/folders   — папки объекта договора (?parentId, ?after): {items:[{nodeId, name, path,
//                                                            hasChildren}], next}; только папки, ни файлов, ни их числа (Р-5); порядок —
//                                                            «по имени, числа как числа» (20270403); курсор прежнего вида — 400 invalid;
//   GET  /api/signal/requests/:requestId/upload/files     — файлы одной папки (?parent, обязательно): {items:[{name, ext}], more};
//                                                            только имя и расширение (ни пути, ни nodeId), до 500, more — есть ещё; нет
//                                                            функции в базе (20270403) — 503 files_unavailable;
//   POST /api/signal/requests/:requestId/upload           — загрузка: {documentId, parentNodeId, newPath[≤5], fileName, idempotencyKey,
//                                                            expectedSignalLink, link?} → итог или отказ с шагом (check | folders | upload |
//                                                            link). link: false — без привязки к договору (20270312; иначе 503).
//                                                            Контекст несёт linkChoice — умеет ли база загрузку без привязки.
//
// Права решает база: osp_private.signal_upload_allowed (editor | executor) — в чтении папок и файлов, begin и finish. Маршрут: config.access
// (сотрудник или суперадминистратор; подрядчик — 403), zod, лимит signalUpload, Cache-Control: private, no-store. Недоступна загрузка
// (выключатель, настройки, ключ чтения, хранилище — решает app.js; шаблон адреса файла, нет функций в базе или выбора документов) —
// 503 upload_unavailable, причина — только в журнале службы. status, signal_targets и contracts/:id/* не меняются.
import { z } from 'zod'
import { READONLY_CODE, READONLY_TEXT } from '../lib/writeBarrier.js'
import { buildSignalUrl, contractFingerprint, evaluateNode, prepareNode } from '../lib/signalMatch.js'
import { rowOf } from '../lib/signalSync.js'
import { uploadFingerprint, uploadName, UPLOAD_TEXT } from '../lib/signalUpload.js'
import { keyInOwnerFolder } from './s3Presign.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const uuid = z.string().regex(UUID_RE).transform((v) => v.toLowerCase())
const PARAMS = z.object({ requestId: uuid })
const FOLDERS_QUERY = z.object({ parentId: uuid.optional(), after: z.string().max(8100).optional() })
const FILES_QUERY = z.object({ parent: uuid })
const FILES_MAX = 500
const UPLOAD_BODY = z.object({
  documentId: uuid,
  parentNodeId: uuid,
  newPath: z.array(z.string().max(1000)).max(5),
  fileName: z.string().max(1000),
  idempotencyKey: uuid,
  expectedSignalLink: z.string().max(2000).nullable(),
  // Привязать файл к договору (заменить ссылку Signal). Нет поля — как прежде, с привязкой.
  link: z.boolean().optional(),
})

export const UPLOAD_ROUTE_TEXT = Object.freeze({
  unavailable: 'Загрузка в Signal недоступна',
  notFound: 'Не найдено',
  fileNotFound: 'Файл не найден в заявке',
  stale: 'Данные изменились — откройте окно заново',
  inProgress: 'Загрузка ещё идёт — нажмите «Проверить» позже',
  mismatch: UPLOAD_TEXT.idempotency_mismatch,
  forbidden: 'Недостаточно прав',
  nodeUnavailable: UPLOAD_TEXT.node_unavailable,
  linkChoiceUnavailable: 'Загрузка без привязки к договору появится после обновления базы портала',
  filesUnavailable: 'Список файлов недоступен',
})

// Отказы функций загрузки в базе (MESSAGE — машинный код) → ответ.
const SQL_UPLOAD = {
  stale: [409, 'stale', UPLOAD_ROUTE_TEXT.stale],
  upload_in_progress: [409, 'upload_in_progress', UPLOAD_ROUTE_TEXT.inProgress],
  idempotency_mismatch: [409, 'idempotency_mismatch', UPLOAD_ROUTE_TEXT.mismatch],
  node_unavailable: [422, 'node_unavailable', UPLOAD_ROUTE_TEXT.nodeUnavailable],
  not_found: [404, 'not_found', UPLOAD_ROUTE_TEXT.notFound],
  forbidden: [403, 'forbidden', UPLOAD_ROUTE_TEXT.forbidden],
}
const sqlCode = (err) => (/^SG(403|404|409|422)$/.test(String(err?.code || '')) ? String(err.message) : null)

// Причины противоречия — общие с подсказкой значка (routes/signal.js, CONFLICT_TEXT).
export function registerSignalUpload(app, h) {
  const { db, isReadOnly, signal, route, access, EMPLOYEE, withRate, on, off, bad, problem, whoOf, fn, a, conflictText } = h
  const cfg = signal?.config || {}
  const jobs = signal?.jobs
  const capability = signal?.capability
  const upload = signal?.upload || null
  const PROBE = '00000000-0000-4000-8000-000000000001'
  const fileUrlOk = () => Boolean(cfg.uiFileUrl) && Boolean(buildSignalUrl(cfg.uiFileUrl, { projectId: PROBE, nodeId: PROBE, kind: 'item', folderId: PROBE }))
  const ACCESS = access.user(withRate(EMPLOYEE, 'signalUpload'))

  // Почему загрузка недоступна (null — доступна). Причина — в журнал службы, наружу — только 503.
  function unavailable() {
    if (!upload?.uploader) return upload?.reason || 'not_enabled'
    if (!capability?.upload?.()) return 'no_schema'
    if (!capability?.documentTargets?.()) return 'no_document_targets'
    if (!fileUrlOk()) return 'no_file_url'
    return null
  }
  let lastReason = null
  const refuse503 = (reply) => {
    const why = unavailable()
    if (why !== lastReason) { lastReason = why; app.log.warn({ reason: why }, 'signal upload: загрузка недоступна') }
    return reply.code(503).send({ error: UPLOAD_ROUTE_TEXT.unavailable, code: 'upload_unavailable' })
  }
  const sqlReply = (reply, err) => {
    const entry = SQL_UPLOAD[sqlCode(err)]
    return entry ? problem(reply, entry[0], entry[1], entry[2]) : null
  }
  const readFn = (who, name, args) => db.read(who, async (tx) => (await fn(name, args, tx)).rows[0].r)
  const writeFn = (who, name, args) => db.write(who, async (tx) => (await fn(name, args, tx)).rows[0].r)
  const folders = (who, requestId, parentId, after, limit) => readFn(who, 'signal_upload_folders', [
    a(requestId, 'uuid'), a(parentId ?? null, 'uuid'), a(after ?? null, 'text'), a(limit, 'int'),
  ])
  const files = (who, requestId, parent) => readFn(who, 'signal_upload_files', [a(requestId, 'uuid'), a(parent, 'uuid')])
  const guard = async (reply, work) => {
    try {
      return await work()
    } catch (err) {
      const sent = sqlReply(reply, err)
      if (sent) return sent
      throw err
    }
  }

  // ── 1. Контекст окна ──────────────────────────────────────────────────────────────────────────────────────────────
  route({
    method: 'GET', url: '/api/signal/requests/:requestId/upload', access: ACCESS,
    handler: async (request, reply) => {
      if (!on()) return off(reply)
      if (unavailable()) return refuse503(reply)
      const p = PARAMS.safeParse(request.params)
      if (!p.success) return bad(reply)
      return guard(reply, async () => {
        const r = await folders(whoOf(request), p.data.requestId, null, null, 1)
        const meta = await capability.meta()
        return {
          contract: { id: r.contract.id, displayId: r.contract.displayId ?? null, recordType: r.contract.recordType ?? null },
          current: r.current ? { path: r.current.path ?? null } : null,
          signalLink: r.signalLink ?? null,
          dataAt: meta.dataAt ?? meta.publishedAt ?? null,
          // Отметка «Привязать к договору» в окне: база умеет итог без привязки (20270312). Нет — все загрузки привязываются.
          linkChoice: Boolean(capability.uploadLinkChoice?.()),
          // Список файлов папки: база умеет signal_upload_files (20270403). Нет — окно показывает только папки.
          filesList: Boolean(capability.uploadFiles?.()),
        }
      })
    },
  })

  // ── 2. Папки ───────────────────────────────────────────────────────────────────────────────────────────────────────
  route({
    method: 'GET', url: '/api/signal/requests/:requestId/upload/folders', access: ACCESS,
    handler: async (request, reply) => {
      if (!on()) return off(reply)
      if (unavailable()) return refuse503(reply)
      const p = PARAMS.safeParse(request.params)
      const q = FOLDERS_QUERY.safeParse(request.query || {})
      if (!p.success || !q.success) return bad(reply)
      return guard(reply, async () => {
        let r
        try {
          r = await folders(whoOf(request), p.data.requestId, q.data.parentId, q.data.after, 100)
        } catch (err) {
          // Единственное, что база здесь считает неверным, — курсор (прежнего вида после 20270403): клиент читает список с начала.
          if (sqlCode(err) === 'invalid') return bad(reply)
          throw err
        }
        return {
          items: (r.items || []).map((f) => ({ nodeId: f.nodeId, name: f.name, path: f.path, hasChildren: Boolean(f.hasChildren) })),
          next: r.next ?? null,
        }
      })
    },
  })

  // ── 2а. Файлы папки ────────────────────────────────────────────────────────────────────────────────────────────────
  // Те же права и граница, что у списка папок (решает база). Строка — только имя и расширение: ни пути, ни nodeId наружу не уходят.
  route({
    method: 'GET', url: '/api/signal/requests/:requestId/upload/files', access: ACCESS,
    handler: async (request, reply) => {
      if (!on()) return off(reply)
      if (unavailable()) return refuse503(reply)
      const p = PARAMS.safeParse(request.params)
      const q = FILES_QUERY.safeParse(request.query || {})
      if (!p.success || !q.success) return bad(reply)
      if (!capability.uploadFiles?.()) return problem(reply, 503, 'files_unavailable', UPLOAD_ROUTE_TEXT.filesUnavailable)
      return guard(reply, async () => {
        let r
        try {
          r = await files(whoOf(request), p.data.requestId, q.data.parent)
        } catch (err) {
          // Функцию успели убрать (откат 20270403) раньше, чем проба возможности это заметила.
          if (String(err?.code || err?.cause?.code || '') === '42883') return problem(reply, 503, 'files_unavailable', UPLOAD_ROUTE_TEXT.filesUnavailable)
          throw err
        }
        const items = (r.items || []).slice(0, FILES_MAX).map((f) => ({ name: String(f.name ?? ''), ext: String(f.ext ?? '') }))
        return { items, more: Boolean(r.more) || (r.items || []).length > FILES_MAX }
      })
    },
  })

  // Звенья цепочки для журнала: имя, id, «создана», «создание начато» (ответ мог не дойти).
  const chainOut = (chain) => chain.map(({ name, nodeId, created, attempted }) => ({ name, nodeId: nodeId ?? null, created: Boolean(created),
    ...(attempted ? { attempted: true } : {}) }))
  // Итог загрузки для окна (новый или сохранённый в журнале).
  const shapeResult = (r, ctx) => ({
    status: r.status, itemId: r.itemId ?? null, url: r.url ?? null, repeated: Boolean(r.repeated),
    contract: { id: r.contract?.id ?? ctx.contract.id, displayId: r.contract?.displayId ?? ctx.contract.displayId ?? null },
    conflict: r.conflict ? { reason: r.conflict, text: conflictText(r.conflict) } : null,
  })

  // Узлы снимка по id (служебное чтение) → Map(nodeId → узел).
  async function snapshotNodes(ids) {
    const want = [...new Set(ids.filter(Boolean))]
    if (!want.length) return new Map()
    const { nodes } = await jobs.store.nodes({ nodeIds: want }, want.length + 10)
    return new Map((nodes || []).map((n) => [String(n.nodeId).toLowerCase(), n]))
  }

  // Виртуальные узлы цепочки и файла для сопоставителя (Р-9: противоречие не блокирует, его итог — в finish).
  function virtualNodes({ parentRow, chain, fileName, codes, known, objectId }) {
    const out = []
    let prev = parentRow
    let n = 0
    const virtualId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
    const make = (kind, name, nodeId) => {
      const prepared = prepareNode({ name, path: `${prev.path} / ${name}`, codes }) || {}
      return {
        nodeId, projectId: prev.projectId, sourceId: prev.sourceId, kind, parentId: prev.nodeId, name,
        path: `${prev.path} / ${name}`, objectPath: `${prev.objectPath ?? prev.name} / ${name}`, pathIds: [...(prev.pathIds || []), prev.nodeId],
        depth: Number(prev.depth || 0) + 1, objectId, numberKeys: prepared.numberKeys ?? [], nameNorm: prepared.nameNorm ?? '', features: prepared.features ?? {},
        observed: true, absentNights: 0, deleted: false, sourceEnabled: true, sourceReady: true,
        itemType: kind === 'item' ? 'File' : null, versionNumber: kind === 'item' ? 1 : null, modifiedAt: null, problem: null,
      }
    }
    for (const link of chain) {
      const existing = link.nodeId ? known.get(String(link.nodeId).toLowerCase()) : null
      const node = existing && existing.objectId === objectId ? existing : make('folder', link.name, link.nodeId || virtualId())
      if (node !== existing) out.push(node)
      prev = node
    }
    const file = make('item', fileName, virtualId())
    out.push(file)
    return { nodes: out, fileId: file.nodeId }
  }

  // ── 3. Загрузка ────────────────────────────────────────────────────────────────────────────────────────────────────
  route({
    method: 'POST', url: '/api/signal/requests/:requestId/upload', access: ACCESS, body: UPLOAD_BODY,
    handler: async (request, reply) => {
      if (!on()) return off(reply)
      if (unavailable()) return refuse503(reply)
      if (isReadOnly()) return reply.code(503).send({ error: READONLY_TEXT, code: READONLY_CODE })
      const p = PARAMS.safeParse(request.params)
      if (!p.success) return bad(reply)
      // Без привязки — только если база это умеет: прежняя функция привязала бы файл молча.
      if (request.body.link === false && !capability.uploadLinkChoice?.()) {
        return problem(reply, 503, 'link_choice_unavailable', UPLOAD_ROUTE_TEXT.linkChoiceUnavailable)
      }
      const who = whoOf(request)
      const { requestId } = p.data
      const b = request.body
      return guard(reply, async () => {
        // Права и договор заявки (база).
        const ctx = await folders(who, requestId, null, null, 1)
        const rq = {
          requestId, documentId: b.documentId, parentNodeId: b.parentNodeId, newPath: b.newPath, fileName: b.fileName,
          expectedSignalLink: b.expectedSignalLink ?? null, link: b.link !== false,
        }
        const fingerprint = uploadFingerprint(rq)
        const beginArgs = (peek, extra = {}) => [
          a(b.idempotencyKey, 'text'), a(requestId, 'uuid'), a(b.documentId, 'uuid'), a(b.parentNodeId, 'uuid'),
          a(uploadName(b.fileName) ?? String(b.fileName).trim().slice(0, 255), 'text'), a(JSON.stringify(extra.chain ?? []), 'jsonb'),
          a(fingerprint, 'text'), a(rq.expectedSignalLink, 'text'), a(peek, 'boolean'),
        ]
        const peekRow = () => readFn(who, 'signal_upload_begin', beginArgs(true))
        // «Проверить» после завершённой загрузки — сохранённый итог тем же ключом, до свежих проверок папки, файла и договора: они могли
        // измениться, а итог — нет.
        const early = await peekRow()
        if (early?.status === 'done' && early.result) return shapeResult({ ...early.result, repeated: true }, ctx)
        if (early?.status === 'mismatch') return problem(reply, 409, 'idempotency_mismatch', UPLOAD_ROUTE_TEXT.mismatch)
        // Родитель — папка объекта договора, видимая в последнем обходе.
        try {
          await folders(who, requestId, b.parentNodeId, null, 1)
        } catch (err) {
          if (sqlCode(err) === 'not_found') return problem(reply, 422, 'node_unavailable', UPLOAD_ROUTE_TEXT.nodeUnavailable)
          throw err
        }
        const contractId = ctx.contract.id

        // Файл (К-1): строка видна вошедшему, этой заявки, ключ — в каталоге владельца (общая со скачиванием проверка), файл из
        // обсуждения — отправлен в сообщении той же заявки. Размер, ETag и тип проверяет оркестратор (HeadObject, IfMatch).
        const doc = await db.read(who, async (tx) => (await tx.query(
          `select d.id, d.owner_type, d.owner_id, d.s3_key, d.file_name, d.mime_type, d.size_bytes, d.content_etag, d.doc_category,
                  (d.doc_category is distinct from 'doc_check_chat' or exists (
                     select 1 from public.doc_check_request_comments c
                      where c.request_id = d.owner_id and c.attachments @> jsonb_build_array(jsonb_build_object('id', d.id)))) as posted
             from public.s3_documents d where d.id = $1`, [b.documentId])).rows[0] ?? null)
        if (!doc || doc.owner_type !== 'doc_check_request' || String(doc.owner_id).toLowerCase() !== requestId || !keyInOwnerFolder(doc) || !doc.posted) {
          return problem(reply, 404, 'file_not_found', UPLOAD_ROUTE_TEXT.fileNotFound)
        }

        // Договор и снимок (служебное чтение): строка родителя, коды объектов для prepareNode, вход сопоставителя.
        const loaded = await jobs.store.load([contractId])
        const contract = (loaded?.contracts || [])[0]
        if (!contract) return problem(reply, 404, 'not_found', UPLOAD_ROUTE_TEXT.notFound)
        const objects = loaded.objects || []
        const codes = [...new Set(objects.map((o) => String(o?.code ?? '').trim()).filter(Boolean))].sort()
        const known = await snapshotNodes([b.parentNodeId])
        const parentRow = known.get(b.parentNodeId)
        if (!parentRow) return problem(reply, 422, 'node_unavailable', UPLOAD_ROUTE_TEXT.nodeUnavailable)
        const parent = {
          nodeId: parentRow.nodeId, projectId: parentRow.projectId, rootNodeId: (parentRow.pathIds || [])[0] ?? parentRow.nodeId,
          objectId: parentRow.objectId, depth: Number(parentRow.depth || 0), kind: parentRow.kind,
          enabled: Boolean(parentRow.sourceEnabled && parentRow.sourceReady && parentRow.observed && !parentRow.deleted),
        }

        const call = (outcome, payload) => writeFn(who, 'signal_upload_finish', [a(b.idempotencyKey, 'text'), a(outcome, 'text'), a(JSON.stringify(payload), 'jsonb')])
        const journal = {
          async peek() {
            const r = await peekRow()
            if (r.status === 'none') return null
            if (r.status === 'mismatch') return { mine: false, fingerprint: '', status: 'open' }
            return { mine: true, fingerprint, status: r.status, startedAt: r.startedAt, itemId: r.itemId ?? null, versionId: r.versionId ?? null,
              error: r.error ?? null, chain: r.chain || [], result: r.result }
          },
          begin: ({ chain }) => writeFn(who, 'signal_upload_begin', beginArgs(false, { chain: chainOut(chain) })),
          release: ({ step, error, chain, itemId, versionId }) => call('released', {
            step, error, itemId, versionId, ...(chain ? { chain: chainOut(chain) } : {}),
          }),
          async finish({ itemId, versionId, folderId, chain, fileName, url, verdict, link }) {
            // Строки снимка (как у обхода — rowOf с prepareNode): папки цепочки сверху вниз и файл. Путь, предков, глубину и объект
            // база считает от родителя; уже опубликованные узлы она пропускает.
            const source = { projectId: parentRow.projectId, id: parentRow.sourceId }
            const rows = []
            let prev = parentRow
            const add = (kind, nodeId, name) => {
              const row = rowOf({ nodeId, kind, parentId: prev.nodeId, name, path: `${prev.path} / ${name}`, pathIds: [...(prev.pathIds || []), prev.nodeId],
                depth: Number(prev.depth || 0) + 1, modifiedAt: null, itemType: kind === 'item' ? 'File' : null, versionNumber: kind === 'item' ? 1 : null, deleted: false },
              { source, codes, listed: false }, prepareNode)
              rows.push({ nodeId: row.nodeId, parentId: row.parentId, kind: row.kind, name: row.name, numberKeys: row.numberKeys, nameNorm: row.nameNorm, features: row.features })
              prev = { ...row, objectPath: null }
            }
            for (const link of chain) add('folder', link.nodeId, link.name)
            add('item', itemId, fileName)
            return call(link === false ? 'uploaded' : 'done', {
              itemId, versionId, folderId, url, fingerprint: contractFingerprint({ ...contract, signalLink: url }),
              chain: chainOut(chain),
              verdict: verdict ? { state: verdict.state, reason: verdict.reason ?? null } : null, nodes: rows,
            })
          },
        }

        const evaluate = async ({ chain, fileName }) => {
          const known2 = await snapshotNodes(chain.map((l) => l.nodeId))
          const virt = virtualNodes({ parentRow, chain, fileName, codes, known: known2, objectId: contract.objectId })
          const base = await jobs.store.nodes({ nodeIds: [parentRow.nodeId, ...(parentRow.pathIds || []), ...known2.keys()] }, 200)
          const v = evaluateNode({ ...contract, nodes: [...(base.nodes || []), ...virt.nodes], objects }, virt.fileId,
            { generation: Number(base.generation), documentTargets: true })
          return v.state === 'conflict' ? { state: 'conflict', reason: v.reason } : { state: v.state, reason: v.reason ?? null }
        }
        const snapshotObjects = async (ids) => {
          const m = await snapshotNodes(ids)
          return new Map([...m.values()].map((n) => [String(n.nodeId).toLowerCase(), n.objectId ?? null]))
        }

        const out = await upload.uploader.run({
          key: b.idempotencyKey, request: rq, contract: { id: contractId, objectId: contract.objectId },
          file: { id: doc.id, s3Key: doc.s3_key, sizeBytes: Number(doc.size_bytes), contentEtag: doc.content_etag ?? null, mimeType: doc.mime_type },
          parent, snapshotObjects, evaluate, journal,
        })
        if (!out.ok) {
          const pr = out.problem
          return reply.code(pr.status).send({
            error: pr.message, code: pr.code, step: pr.step ?? null,
            ...(pr.suggestedName ? { suggestedName: pr.suggestedName } : {}), ...(pr.index !== undefined ? { index: pr.index } : {}),
          })
        }
        return shapeResult(out.result || {}, ctx)
      })
    },
  })
}

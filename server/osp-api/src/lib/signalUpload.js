// Загрузка файла заявки в SIGNAL с привязкой к договору — оркестратор одной попытки (план .local/signal-upload-plan-2026-12-01.md,
// решения К-1–К-20). Всё внешнее внедряется: чтение SIGNAL (ключ чтения), запись SIGNAL (ключ записи, signalWriteApi.js), хранилище
// файлов, журнал загрузок в базе, барьер записи. Права и строки базы (заявка, договор, файл, узел снимка) готовит маршрут
// (routes/signalUpload.js); функции базы ещё раз проверяют права в begin и finish.
//
//   const uploader = createSignalUpload({ readApi, writeApi, s3, isReadOnly, log, options: { uploadHosts, fileUrlTemplate, maxBytes } })
//   const r = await uploader.run({ key, request, contract, file, parent, snapshotObjects, evaluate, journal })
//
// Порядок попытки (К-17):
//   0. журнал: тот же ключ уже завершён — сохранённый итог; чужой автор или другой запрос с тем же ключом — 409 idempotency_mismatch;
//   1. проверки до первой записи (К-6): имена, цепочка, глубина, шаблон адреса файла, граница родителя, файл (К-1, HeadObject),
//      живое дерево (родитель жив и под тем же корнем; существующие папки цепочки — по имени, К-7), свободное имя в целевой папке,
//      если она уже есть (занято — 409 name_taken и suggestedName, Р-2); противоречие по виртуальным узлам (Р-9) — не блокирует;
//   2. journal.begin — права и захват договора (stale, upload_in_progress, idempotency_mismatch решает база);
//   3. папки цепочки сверху вниз (созданные и взятые существующие различаются в журнале);
//   4. повторная живая проверка имени, если целевая папка была и до попытки;
//   5. PUT /objects → PUT по signedUrl (поток из хранилища с IfMatch) → commit → POST /versions → PUT /items/file;
//   6. journal.finish — связь, «История», снимок; без привязки (request.link === false, 20270312) — только снимок и журнал.
// Конец попытки без finish (ошибка SIGNAL, file_changed, предел 170 с) снимает захват: journal.release (исход released) — кроме барьера
// записи (К-20): тогда в базу не пишется ничего, захват истекает сам. Повтор тем же ключом проходит сценарий заново: папки — по
// имени в живом дереве; свой файл — по id элемента или версии из журнала, по topVersionId версии этой попытки (потерянный ответ), а по
// имени и added ≥ started_at — только после падения процесса без записи в журнал (снятый захват без версии: элемент не создавался).
// В SIGNAL портал ничего не удаляет: пустые папки и брошенные объекты после сбоя остаются (допущение 6 выжимки).
import { createHash } from 'node:crypto'
import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3'
import { SignalError } from './signalClient.js'
import { readFolderItems } from './signalApi.js'
import { putSignedObject, signedUploadUrl } from './signalWriteApi.js'
import { buildSignalUrl } from './signalMatch.js'
import { READONLY_CODE, READONLY_TEXT } from './writeBarrier.js'

export const SIGNAL_UPLOAD_DEFAULTS = Object.freeze({
  timeoutMs: 170_000,
  minBytes: 10,
  maxBytes: 100 * 1024 * 1024,
  maxChain: 5,
  maxDepth: 30,
  nameChars: 255,
  // Допуск часов SIGNAL и портала при поиске своего файла по added ≥ started_at (после падения процесса).
  ownSkewMs: 120_000,
  maxConcurrent: 2,
  idleMs: 30_000,
  pageEnd: 'empty',
})
export const SIGNAL_UPLOAD_STEPS = Object.freeze(['check', 'folders', 'upload', 'link'])

export const UPLOAD_TEXT = Object.freeze({
  name_invalid: 'Имя — от 1 до 255 знаков, без управляющих знаков, «/» и «\\»',
  chain_too_long: 'Новых папок — не больше пяти',
  too_deep: 'Слишком глубокая вложенность папок Signal',
  name_taken: 'В папке Signal уже есть файл с таким именем — выберите другое',
  folder_unusable: 'Папка с таким именем уже есть, но взять её нельзя — выберите другое имя',
  node_unavailable: 'Папка недоступна в Signal — откройте окно заново',
  file_unverified: 'У файла нет отпечатка содержимого — загрузите его в заявку заново',
  file_too_small: 'Файл меньше 10 байт — Signal такой не примет',
  file_too_large: 'Файл больше предела загрузки в Signal',
  file_changed: 'Файл в хранилище изменён после загрузки — загрузить его нельзя. Сообщите администратору.',
  file_missing: 'Файла нет в хранилище — сообщите администратору',
  storage_unavailable: 'Хранилище файлов недоступно — повторите позже',
  signal_unstable: 'Signal отдаёт список файлов папки нестабильно — повторите позже',
  signal_unavailable: 'Signal временно недоступен — повторите позже',
  signal_rejected: 'Signal не принял запрос — проверьте имя и папку',
  signal_forbidden: 'Signal отказал в доступе — сообщите администратору',
  signal_not_found: 'Папка не найдена в Signal — откройте окно заново',
  upload_host: 'Адрес передачи файла Signal не из списка сервера — сообщите администратору',
  upload_timeout: 'Загрузка не уложилась во время — нажмите «Повторить»',
  upload_busy: 'Сейчас идут другие загрузки — повторите через минуту',
  idempotency_mismatch: 'Ключ повтора уже использован для другой загрузки — откройте окно заново',
  not_configured: 'Загрузка в Signal не настроена на сервере',
})

// Отказ попытки: HTTP-статус, машинный код, шаг (check | folders | upload | link) и текст без имён и путей SIGNAL.
export class UploadProblem extends Error {
  constructor(status, code, extra = {}) {
    super(extra.text || UPLOAD_TEXT[code] || code)
    this.name = 'UploadProblem'
    this.status = status
    this.code = code
    if (extra.step) this.step = extra.step
    if (extra.suggestedName) this.suggestedName = extra.suggestedName
    if (extra.index !== undefined) this.index = extra.index
  }
}

// ── Имена ───────────────────────────────────────────────────────────────────────────────────────────────────────────
// Имя папки или файла: после trim 1–255 знаков, без управляющих, «/» и «\», не «.» и «..». Запрещённых знаков SIGNAL спецификация
// не описывает (допущение 3) — правило портала строже длины.
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/
export function uploadName(raw, max = SIGNAL_UPLOAD_DEFAULTS.nameChars) {
  if (typeof raw !== 'string') return null
  const name = raw.trim()
  const n = [...name].length
  if (n < 1 || n > max || CONTROL_RE.test(name) || /[/\\]/.test(name) || name === '.' || name === '..') return null
  if (name !== name.toWellFormed()) return null
  return name
}
// Сравнение имён — NFC, trim, без регистра (допущение 2: как SIGNAL считает имя занятым, не описано; правило портала осторожнее).
export const nameKey = (s) => String(s ?? '').normalize('NFC').trim().toLowerCase()

// «Акт.pdf» → «Акт (2).pdf», «Акт (3).pdf»… — первое свободное в папке.
export function suggestName(fileName, takenNames, max = SIGNAL_UPLOAD_DEFAULTS.nameChars) {
  const taken = new Set([...takenNames].map(nameKey))
  const m = /^(.*?)(\.[^.\s]{1,10})?$/u.exec(fileName) || [fileName, fileName, '']
  const base = m[1] || fileName
  const ext = m[2] || ''
  for (let n = 2; n < 1000; n++) {
    const tail = ` (${n})${ext}`
    let head = [...base]
    if (head.length + [...tail].length > max) head = head.slice(0, Math.max(1, max - [...tail].length))
    const candidate = `${head.join('').trimEnd()}${tail}`
    if (!taken.has(nameKey(candidate))) return candidate
  }
  return null
}

// Отпечаток запроса: тот же ключ с другим телом — idempotency_mismatch. link: false (без привязки к договору) входит в отпечаток;
// link: true — прежний вид отпечатка (строки журнала до 20270312 повторяются тем же ключом).
export function uploadFingerprint({ requestId, documentId, parentNodeId, newPath = [], fileName, expectedSignalLink = null, link = true }) {
  const parts = [requestId, documentId, parentNodeId, newPath.map((n) => String(n).trim()), String(fileName).trim(), expectedSignalLink ?? null]
  if (link === false) parts.push('no-link')
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

// Тип файла для SIGNAL: из строки файла (вид type/subtype, до 100 знаков) или application/octet-stream.
export const uploadMime = (v) => (typeof v === 'string' && v.length <= 100 && /^[\w.+-]+\/[\w.+-]+$/.test(v) ? v.toLowerCase() : 'application/octet-stream')

// Ответ SIGNAL потерян (операция могла выполниться): предел времени, обрыв связи, 5xx.
const lostResponse = (err) => err instanceof SignalError && (err.code === 'timeout' || (err.code === 'http' && (err.status === undefined || err.status >= 500)))

// ── Хранилище файлов ────────────────────────────────────────────────────────────────────────────────────────────────
// head(key) → { size, etag } | null (нет объекта); get(key, { etag }) → поток Body, IfMatch; ETag не тот — { code: 'precondition' }.
export function createUploadStorage({ s3, bucket }) {
  if (!s3 || !bucket) throw new Error('signalUpload: нужно хранилище')
  const status = (e) => e?.$metadata?.httpStatusCode
  return {
    async head(key, { signal } = {}) {
      try {
        const r = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: signal })
        return { size: Number(r.ContentLength), etag: r.ETag ?? null }
      } catch (e) {
        if (e?.name === 'NotFound' || status(e) === 404) return null
        throw e
      }
    },
    async get(key, { etag, signal } = {}) {
      try {
        const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key, IfMatch: etag }), { abortSignal: signal })
        return r.Body
      } catch (e) {
        if (e?.name === 'PreconditionFailed' || status(e) === 412) { const err = new Error('precondition'); err.code = 'precondition'; throw err }
        if (e?.name === 'NoSuchKey' || status(e) === 404) { const err = new Error('missing'); err.code = 'missing'; throw err }
        throw e
      }
    },
  }
}

const silent = { info() {}, warn() {} }
const destroy = (body) => {
  try {
    if (typeof body?.destroy === 'function') body.destroy()
    else if (typeof body?.cancel === 'function') body.cancel().catch(() => {})
  } catch { /* уже закрыт */ }
}

export function createSignalUpload({
  readApi, writeApi, s3, isReadOnly = () => false, log = silent, putSigned = putSignedObject, options = {},
}) {
  if (!readApi || !writeApi || !s3) throw new Error('signalUpload: нужны чтение, запись SIGNAL и хранилище')
  const o = { ...SIGNAL_UPLOAD_DEFAULTS, ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) }
  const hosts = (o.uploadHosts || []).map((h) => String(h).trim().toLowerCase()).filter(Boolean)
  let active = 0

  const PROBE = '00000000-0000-4000-8000-000000000001'
  const fileUrlOk = () => Boolean(o.fileUrlTemplate) && Boolean(buildSignalUrl(o.fileUrlTemplate, { projectId: PROBE, nodeId: PROBE, kind: 'item', folderId: PROBE }))

  // Ошибка шага → отказ попытки. Отказы базы (SGxxx) и прочее непредвиденное уходят наверх как есть — и после 170 с тоже: предел
  // времени не превращает «данные изменились» или «загрузка ещё идёт» в «повторите».
  function problemOf(err, step, timedOut) {
    if (err instanceof UploadProblem) {
      if (!err.step) err.step = step
      return err
    }
    if (/^SG\d{3}$/.test(String(err?.code || ''))) return err
    if (err?.code === 'precondition') return new UploadProblem(409, 'file_changed', { step })
    if (err?.code === 'missing') return new UploadProblem(409, 'file_missing', { step })
    if (err instanceof SignalError) {
      if (err.code === 'aborted' || timedOut) return new UploadProblem(503, 'upload_timeout', { step })
      if (err.code === 'not_configured' || err.code === 'auth') return new UploadProblem(503, 'not_configured', { step })
      if (err.code === 'scope') return new UploadProblem(503, 'signal_forbidden', { step })
      if (err.code === 'http' && err.status === 400) return new UploadProblem(422, 'signal_rejected', { step })
      if (err.code === 'http' && err.status === 404) return new UploadProblem(422, 'signal_not_found', { step })
      return new UploadProblem(503, 'signal_unavailable', { step })
    }
    if (err?.name === 'AbortError' || (timedOut && (err?.$metadata || err?.name === 'S3ServiceException'))) return new UploadProblem(503, 'upload_timeout', { step })
    if (err?.$metadata || err?.name === 'S3ServiceException') return new UploadProblem(503, 'storage_unavailable', { step })
    return err
  }

  async function attempt(input, signal, state) {
    const { key, request: rq, contract, file, parent, journal } = input
    const fingerprint = uploadFingerprint(rq)
    const guardWrite = () => {
      if (isReadOnly()) {
        state.readOnly = true
        throw new UploadProblem(503, READONLY_CODE, { text: READONLY_TEXT })
      }
    }

    // 0. Итог прежней попытки с тем же ключом.
    state.step = 'check'
    const prev = await journal.peek(key)
    if (prev) {
      if (!prev.mine || prev.fingerprint !== fingerprint) throw new UploadProblem(409, 'idempotency_mismatch')
      if (prev.status === 'done') return { ...prev.result, repeated: true }
    }
    const prevChain = Array.isArray(prev?.chain) ? prev.chain : []
    const prevCreated = new Set(prevChain.filter((l) => l?.created && l.nodeId).map((l) => l.nodeId))

    // 1. Проверки до первой записи.
    const newPath = Array.isArray(rq.newPath) ? rq.newPath : []
    if (newPath.length > o.maxChain) throw new UploadProblem(422, 'chain_too_long')
    const names = newPath.map((n) => uploadName(n, o.nameChars))
    const badIndex = names.findIndex((n) => n === null)
    if (badIndex >= 0) throw new UploadProblem(422, 'name_invalid', { index: badIndex })
    const fileName = uploadName(rq.fileName, o.nameChars)
    if (!fileName) throw new UploadProblem(422, 'name_invalid', { index: names.length })
    if (!fileUrlOk() || !hosts.length) throw new UploadProblem(503, 'not_configured')
    if (!parent || !parent.enabled || parent.kind !== 'folder' || !contract?.objectId || parent.objectId !== contract.objectId) {
      throw new UploadProblem(422, 'node_unavailable')
    }
    if (!file?.contentEtag) throw new UploadProblem(422, 'file_unverified')
    const size = Number(file.sizeBytes)
    if (!Number.isSafeInteger(size) || size < o.minBytes) throw new UploadProblem(422, 'file_too_small')
    if (size > o.maxBytes) throw new UploadProblem(413, 'file_too_large')
    const mimeType = uploadMime(file.mimeType)
    const head = await s3.head(file.s3Key, { signal })
    if (!head) throw new UploadProblem(409, 'file_missing')
    if (head.size !== size || head.etag !== file.contentEtag) throw new UploadProblem(409, 'file_changed')

    const tree = await readApi.getFolderTree(parent.projectId, { signal, detail: true })
    const byId = new Map(tree.map((n) => [n.nodeId, n]))
    const live = byId.get(parent.nodeId)
    const root = byId.get(parent.rootNodeId)
    if (!live || !root || (live !== root && !live.pathIds.includes(root.nodeId))) throw new UploadProblem(422, 'node_unavailable')
    if (live.depth - root.depth + names.length + 1 > o.maxDepth - 1) throw new UploadProblem(422, 'too_deep')
    const children = new Map()
    for (const n of tree) {
      if (!n.parentId) continue
      if (!children.has(n.parentId)) children.set(n.parentId, [])
      children.get(n.parentId).push(n)
    }
    // Цепочка по живому дереву (К-7): папка с тем же именем берётся, если она Regular и в снимке (если она там есть) относится к
    // объекту договора; одноимённые, но негодные — отказ до записи.
    const plan = []
    let cur = live
    let missing = false
    for (let i = 0; i < names.length; i++) {
      const name = names[i]
      if (missing) { plan.push({ name, nodeId: null, created: false }); continue }
      const same = (children.get(cur.nodeId) || []).filter((c) => nameKey(c.name) === nameKey(name))
      if (!same.length) { missing = true; plan.push({ name, nodeId: null, created: false }); continue }
      const objects = await input.snapshotObjects(same.map((c) => c.nodeId))
      const fit = same.filter((c) => c.folderType === 'Regular' && (!objects.has(c.nodeId) || objects.get(c.nodeId) === contract.objectId))
      if (!fit.length) throw new UploadProblem(409, 'folder_unusable', { index: i })
      const pick = fit.find((c) => prevCreated.has(c.nodeId)) || fit[0]
      // Создание этого звена прежняя попытка начинала, а ответ не дошёл (attempted без id): папка с тем же именем — её, «создана».
      const before = prevChain[i]
      const lost = Boolean(before?.attempted && !before.nodeId && nameKey(before.name) === nameKey(name))
      plan.push({ name, nodeId: pick.nodeId, created: prevCreated.has(pick.nodeId) || lost })
      cur = pick
    }
    const targetExisted = !missing
    // Свой файл прежней попытки того же ключа (j — строка журнала): по id элемента из журнала; по версии из журнала (topVersionId);
    // по имени и added ≥ started_at — только если попытка оборвалась без записи в журнал (падение процесса). Снятый захват с кодом ошибки
    // без версии значит, что элемент не создавался: тогда файл с тем же именем — чужой (имя занято).
    const ownOf = (j) => {
      if (!j) return null
      if (j.itemId) return { strong: true, test: (it) => it.nodeId === j.itemId }
      if (j.versionId) return { strong: true, test: (it) => it.topVersionId === j.versionId }
      if (j.error || !j.startedAt) return null
      return { strong: false, test: (it) => it.itemType === 'File' && Boolean(it.addedAt) && Date.parse(it.addedAt) >= Date.parse(j.startedAt) - o.ownSkewMs }
    }
    // Свободное имя в целевой папке, если она есть. Занято своим файлом прежней попытки (тот же ключ) — не отказ.
    const nameCheck = async (folderId, j) => {
      const listed = await readFolderItems(readApi, folderId, { signal, detail: true, pageEnd: o.pageEnd })
      if (listed.unstable) throw new UploadProblem(503, 'signal_unstable')
      const hits = listed.items.filter((it) => !it.deleted && nameKey(it.name) === nameKey(fileName))
      if (!hits.length) return null
      const own = ownOf(j)
      const mine = own ? hits.find(own.test) : null
      if (mine && (own.strong || hits.length === 1)) return mine
      throw new UploadProblem(409, 'name_taken', { suggestedName: suggestName(fileName, listed.items.filter((it) => !it.deleted).map((it) => it.name)) })
    }
    if (targetExisted) await nameCheck(cur.nodeId, prev?.status === 'open' ? prev : null)
    // Противоречие с договором по виртуальным узлам (Р-9): не блокирует, итог уходит в finish. Без привязки — не считается.
    const link = rq.link !== false
    const verdict = link && input.evaluate ? await input.evaluate({ parent: live, chain: plan, fileName }) : null

    // 2. Журнал: права, захват договора, сверка ссылки (stale).
    guardWrite()
    const begun = await journal.begin({ key, fingerprint, fileName, chain: plan })
    if (begun.status === 'done') return { ...begun.result, repeated: true }
    state.claimed = true
    // Возобновлённая попытка: что журнал знает о прежней (до снятия её кода ошибки в begin).
    const resumed = begun.status === 'resumed'
      ? { startedAt: begun.startedAt ?? prev?.startedAt ?? null, itemId: begun.itemId ?? prev?.itemId ?? null,
          versionId: begun.versionId ?? prev?.versionId ?? null, error: begun.error ?? null }
      : null

    // 3. Папки цепочки сверху вниз.
    state.step = 'folders'
    state.chain = plan
    let parentId = live.nodeId
    for (const link of plan) {
      if (!link.nodeId) {
        guardWrite()
        link.attempted = true // ответ может не дойти: повтор найдёт папку по имени и отметит её «создана»
        link.nodeId = await writeApi.createFolder({ parentId, name: link.name }, { signal })
        link.created = true
      }
      parentId = link.nodeId
    }
    const targetId = parentId

    // 4. Повторная живая проверка имени: папка была до попытки — имя мог занять другой; свой файл прежней попытки — взять его.
    state.step = 'check'
    let ownItem = targetExisted ? await nameCheck(targetId, resumed) : null

    // 5. Файл: объект → байты по signedUrl → фиксация → версия → элемент.
    state.step = 'upload'
    let itemId = ownItem?.nodeId ?? null
    let versionId = ownItem?.topVersionId ?? null
    if (!itemId) {
      guardWrite()
      const obj = await writeApi.createObject({ projectId: parent.projectId, mimeType, size }, { signal })
      let target
      try { target = signedUploadUrl(obj.signedUrl, hosts, { allowLoopback: o.allowLoopback === true }) } catch { throw new UploadProblem(503, 'upload_host') }
      guardWrite()
      const body = await s3.get(file.s3Key, { etag: file.contentEtag, signal })
      try {
        await putSigned({ url: target, hosts, body, size, contentType: mimeType, signal, allowLoopback: o.allowLoopback === true, idleMs: o.idleMs })
      } finally { destroy(body) }
      guardWrite()
      await writeApi.commitObject(obj.objectId, { signal })
      guardWrite()
      versionId = await writeApi.createVersion({ objectId: obj.objectId, projectId: parent.projectId, name: fileName }, { signal })
      state.versionId = versionId
      guardWrite()
      try {
        itemId = await writeApi.createFileItem({ folderId: targetId, name: fileName, versionId }, { signal })
      } catch (err) {
        if (!lostResponse(err) || signal.aborted) throw err
        // Ответ потерян: элемент мог быть создан — ищем свой по topVersionId созданной версии.
        const listed = await readFolderItems(readApi, targetId, { signal, detail: true, pageEnd: o.pageEnd })
        ownItem = listed.unstable ? null : listed.items.find((it) => !it.deleted && it.topVersionId === versionId)
        if (!ownItem) throw err
        itemId = ownItem.nodeId
      }
    }
    state.itemId = itemId

    // 6. Связь с договором, «История», снимок.
    state.step = 'link'
    guardWrite()
    const url = buildSignalUrl(o.fileUrlTemplate, { projectId: parent.projectId, nodeId: itemId, kind: 'item', folderId: targetId })
    const result = await journal.finish({ key, itemId, versionId, folderId: targetId, chain: plan, fileName, url, verdict, live, link })
    state.claimed = false
    return result
  }

  return {
    options: Object.freeze({ ...o, uploadHosts: hosts }),
    active: () => active,
    // Одна попытка: { ok: true, result } | { ok: false, problem: UploadProblem }. Отказы базы (SGxxx) бросаются как есть.
    async run(input) {
      if (active >= o.maxConcurrent) return { ok: false, problem: new UploadProblem(429, 'upload_busy', { step: 'check' }) }
      active += 1
      const controller = new AbortController()
      let timedOut = false
      const timer = setTimeout(() => { timedOut = true; controller.abort(new Error('upload_timeout')) }, o.timeoutMs)
      timer.unref?.()
      const state = { step: 'check', claimed: false, readOnly: false, chain: null, itemId: null, versionId: null }
      try {
        const result = await attempt(input, controller.signal, state)
        return { ok: true, result }
      } catch (err) {
        const p = problemOf(err, state.step, timedOut)
        // Конец попытки без finish снимает захват (К-16, К-19) — кроме барьера записи (К-20): в базу тогда не пишется ничего.
        if (state.claimed && !state.readOnly && !isReadOnly()) {
          try {
            await input.journal.release({
              key: input.key, step: state.step, error: p instanceof UploadProblem ? p.code : 'internal',
              chain: state.chain, itemId: state.itemId, versionId: state.versionId,
            })
          } catch (e) {
            log.warn({ code: e?.code, step: state.step }, 'signal upload: захват не снят — истечёт по claimed_until')
          }
        }
        if (p instanceof UploadProblem) {
          log.warn({ code: p.code, step: p.step, status: p.status }, 'signal upload: попытка не завершена')
          return { ok: false, problem: p }
        }
        throw p
      } finally {
        clearTimeout(timer)
        active -= 1
      }
    },
  }
}

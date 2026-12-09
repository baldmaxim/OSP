// Семь функций ГПР (миграция 20270313) на поддельной базе стенда: простая, но последовательная эмуляция — не замена tests/db/object-gpr-db.test.mjs
// (там настоящие правила и права). Здесь ровно то, что нужно экрану: первая редакция, «Изменений нет» при том же наборе, основание ДС,
// новая редакция с p_map, правка дат, договор с этапами и row_version, удаление, состояния договоров в реестре, отказы с кодами GP403 / GP404 /
// GP409 / GP422 (ключ — в message, подробность — в hint). window.__gprFail = '<ключ>' — следующий вызов записи отвечает этим отказом.
// Вызовы записи считаются в window.__gprWrites (имя функции) — по ним тесты видят, сколько раз ушёл запрос.
const CODES = {
  forbidden: 'GP403', contracts_forbidden: 'GP403', admin_only: 'GP403', not_found: 'GP404', stale_revision: 'GP409', stale_export: 'GP409',
  stages_changed: 'GP409', basis_required: 'GP409', stale_contract: 'GP409', contract_taken: 'GP409', no_graph: 'GP409',
  invalid: 'GP422', foreign_id: 'GP422', basis_not_ds: 'GP422', basis_incomplete: 'GP422', contract_not_dp: 'GP422', contract_deleted: 'GP422',
}
const fail = (key, hint = null) => ({ data: null, error: { code: CODES[key] || 'GP422', message: key, details: key, hint } })
const ok = (data) => ({ data, error: null })

// 64 шестнадцатеричных знака по тексту (не sha256: набору строк нужен только отпечаток для сравнения).
function hash64(text) {
  let out = ''
  for (let seed = 0; seed < 8; seed += 1) {
    let h = (0x811c9dc5 ^ (seed * 0x9e3779b1)) >>> 0
    for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0
    out += h.toString(16).padStart(8, '0')
  }
  return out
}

const kindOf = (s, e) => (s && e ? (e < s ? 'conflict' : 'period') : (!s && !e ? 'undated' : 'milestone'))
const now = () => new Date().toISOString()
const ruDate = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`

// Отпечаток набора строк: порядок, № п/п, код, вид работ, наименование, даты и позиция родителя (как у базы — без id, листов и текста MD).
// Строки — разбора файла (source_id, start) или базы (row_key, start_date).
export function fingerprintOf(rows) {
  const pos = new Map(rows.map((r, i) => [r.source_id ?? r.row_key, i + 1]))
  return hash64(JSON.stringify(rows.map((r, i) => [i + 1, r.pos_no ?? '', r.code ?? '', r.work_type ?? '', r.name ?? '', r.start ?? r.start_date ?? null, r.end ?? r.end_date ?? null,
    pos.get(r.parent_source_id ?? r.parent_key) ?? 0])))
}

export function installGprRpc({ object, isAdmin }) {
  const db = () => window.__fakeDb
  const track = (name) => { (window.__gprWrites ||= []).push(name) }
  const guard = (name, p_object) => {
    track(name)
    if (window.__gprFail) {
      const key = window.__gprFail
      window.__gprFail = null
      return fail(key, key === 'forbidden' ? 'objects_edit' : null)
    }
    if (p_object && p_object !== object) return fail('not_found', 'object')
    return null
  }
  const active = () => db().gpr_revisions.find((r) => r.status === 'active') || null
  const touch = () => { for (const t of ['gpr_revisions', 'gpr_rows', 'gpr_revision_sheets', 'gpr_contracts', 'gpr_stages']) window.__fakeTouch?.(t) }
  // Основание ДС: документ ДС этого объекта или приложение к нему; у ДС должны быть номер и дата.
  function basisDoc(p_basis) {
    const id = typeof p_basis === 'string' ? p_basis : (p_basis?.document_id || p_basis?.id)
    if (!id) return { error: fail('basis_required') }
    const docs = db().object_documents
    let d = docs.find((x) => x.id === id && x.object_id === object)
    if (!d) return { error: fail('foreign_id', 'basis_document') }
    for (let i = 0; i < 3 && d.document_type === 'attachment' && d.parent_document_id; i += 1) d = docs.find((x) => x.id === d.parent_document_id) || d
    if (d.document_type !== 'additional_agreement') return { error: fail('basis_not_ds', 'basis_document') }
    if (!String(d.document_number || '').trim() || !d.document_date) return { error: fail('basis_incomplete', 'basis_document') }
    return { id: d.id, number: d.document_number, date: d.document_date, label: `ДС № ${d.document_number} от ${ruDate(d.document_date)}` }
  }
  const fileOf = (id) => db().s3_documents.find((f) => f.id === id)
  const docLabel = (d) => [d.name, d.document_number ? `№ ${d.document_number}` : '', d.document_date ? `от ${ruDate(d.document_date)}` : ''].filter(Boolean).join(' ')

  function checkSource(src) {
    if (src.source_document_id && !db().object_documents.some((d) => d.id === src.source_document_id && d.object_id === object)) return fail('foreign_id', 'source_document')
    for (const s of src.sheets || []) {
      const f = fileOf(s.s3_document_id)
      if (!f || f.owner_type !== 'object' || f.owner_id !== object) return fail('foreign_id', 'sheet_file')
    }
    if (src.sheet_mode === 'offset' && !src.first_page) return fail('invalid', 'first_page (для offset нужна первая страница)')
    return null
  }
  function writeSheets(revisionId, sheets) {
    db().gpr_revision_sheets = db().gpr_revision_sheets.filter((s) => s.revision_id !== revisionId)
    for (const s of sheets || []) {
      db().gpr_revision_sheets.push({ id: crypto.randomUUID(), object_id: object, revision_id: revisionId, page: s.page, s3_document_id: s.s3_document_id, file_name: fileOf(s.s3_document_id)?.file_name || null })
    }
  }
  const sourceFields = (src, doc) => ({
    source_document_id: src.source_document_id || null,
    source_label: doc ? docLabel(doc) : null,
    source_number: doc?.document_number || null,
    source_date: doc?.document_date || null,
    sheet_mode: src.sheet_mode === 'offset' ? 'offset' : 'document',
    first_page: src.sheet_mode === 'offset' ? src.first_page : null,
  })

  function gprImport(a) {
    const g = guard('gpr_import', a.p_object)
    if (g) return g
    const cur = active()
    const src = a.p_source || {}
    // Порядок отказов — как в базе: паспорт Excel (объект, затем «выгрузка устарела»), потом ожидаемая редакция.
    if (src.passport) {
      if (src.passport.object_id !== object) return fail('invalid', 'passport_object (паспорт другого объекта)')
      if (cur && src.passport.revision_id !== cur.id) return fail('stale_export')
    }
    if ((cur?.id ?? null) !== (a.p_expected_revision ?? null)) return fail('stale_revision')
    const rows = a.p_rows
    if (!Array.isArray(rows) || !rows.length || rows.length > 5000) return fail('invalid', 'rows_count (нужно от 1 до 5000 строк)')
    if (new Set(rows.map((r) => r.source_id)).size !== rows.length) return fail('invalid', 'source_id_duplicate')
    const bad = checkSource(src)
    if (bad) return bad
    const fp = fingerprintOf(rows)
    if (cur && (fp === cur.fingerprint || fp === cur.source_fingerprint)) {
      return ok({ created: false, revision_id: cur.id, revision_no: cur.revision_no, rows: cur.row_count, matched: cur.row_count, added: 0, removed: 0, changed: 0, missing_stages: [] })
    }
    let basis = null
    if (cur) {
      basis = basisDoc(a.p_basis)
      if (basis.error) return basis.error
      const stages = db().gpr_stages
      const seenAt = db().gpr_contracts.reduce((m, c) => (c.updated_at > m ? c.updated_at : m), '')
      const seen = a.p_stages_seen
      if (!seen && db().gpr_contracts.length) return fail('invalid', 'stages_seen (нужны число этапов и время изменения)')
      if (seen && (seen.count !== stages.length || (seen.changed_at || '') !== seenAt)) return fail('stages_changed')
      const map = a.p_map || {}
      const prevKeys = new Set(db().gpr_rows.filter((r) => r.revision_id === cur.id).map((r) => r.row_key))
      const used = new Set()
      for (const [sid, key] of Object.entries(map)) {
        if (!rows.some((r) => r.source_id === sid)) return fail('invalid', 'map_source (такой строки нет в файле)')
        if (!prevKeys.has(key)) return fail('invalid', 'map_key (ключа нет в действующей редакции)')
        if (used.has(key)) return fail('invalid', 'map_duplicate')
        used.add(key)
      }
    } else if (rows.some((r) => /^r\d+-/.test(r.source_id))) {
      return fail('invalid', 'reserved_key (идентификатор вида r<число>-… занят порталом)')
    }
    const doc = src.source_document_id ? db().object_documents.find((d) => d.id === src.source_document_id) : null
    const no = Math.max(0, ...db().gpr_revisions.map((r) => r.revision_no)) + 1
    const id = `gr-${crypto.randomUUID().slice(0, 8)}`
    const map = cur ? (a.p_map || {}) : {}
    const prevRows = cur ? db().gpr_rows.filter((r) => r.revision_id === cur.id) : []
    const prevByKey = new Map(prevRows.map((r) => [r.row_key, r]))
    const keyOf = new Map(rows.map((r, i) => [r.source_id, cur ? (map[r.source_id] || `r${no}-${i + 1}`) : r.source_id]))
    const newRows = rows.map((r, i) => {
      const key = keyOf.get(r.source_id)
      const prev = cur ? prevByKey.get(key) : null
      const carry = prev && src.format === 'xlsx'
      return {
        id: `${id}-r${i + 1}`, object_id: object, revision_id: id, row_key: key, source_id: r.source_id, parent_key: r.parent_source_id ? keyOf.get(r.parent_source_id) || null : null, sort_no: i + 1,
        pos_no: r.pos_no, code: r.code, work_type: r.work_type, name: prev?.name_clarified && src.format !== 'xlsx' ? prev.name : r.name,
        start_date: r.start, end_date: r.end, kind: kindOf(r.start, r.end),
        sheet: carry ? prev.sheet : r.sheet, md_line: carry ? prev.md_line : r.md_line, md_text: carry ? prev.md_text : r.md_text,
        name_clarified: Boolean(prev?.name_clarified || r.name_clarified),
        sheet_revision_id: carry ? prev.sheet_revision_id : (r.sheet ? id : null), changed_revision_id: null,
      }
    })
    const changes = []
    let matched = 0
    if (cur) {
      for (const n of newRows) {
        const o = prevByKey.get(n.row_key)
        if (!o) { changes.push({ kind: 'added', row_key: n.row_key, pos_no: n.pos_no, code: n.code, name: n.name, now: { start: n.start_date, end: n.end_date } }); continue }
        matched += 1
        if (o.start_date !== n.start_date || o.end_date !== n.end_date) {
          n.changed_revision_id = id
          changes.push({ kind: 'dates', row_key: n.row_key, pos_no: n.pos_no, code: n.code, name: n.name, was: { start: o.start_date, end: o.end_date }, now: { start: n.start_date, end: n.end_date } })
        }
      }
      for (const o of prevRows) if (!newRows.some((n) => n.row_key === o.row_key)) changes.push({ kind: 'removed', row_key: o.row_key, pos_no: o.pos_no, code: o.code, name: o.name, was: { start: o.start_date, end: o.end_date } })
      cur.status = 'archived'
    }
    db().gpr_revisions.push({
      id, object_id: object, revision_no: no, status: 'active', title: src.title || '', contract_no: src.contract_no || null, contract_date: src.contract_date || null,
      basis_label: cur ? basis.label : (src.basis_label || 'Первоначальное подписание'), basis_document_id: basis?.id || null, basis_number: basis?.number || null, basis_date: basis?.date || null,
      format: src.format, ...sourceFields(src, doc), fingerprint: fp, source_fingerprint: fp, row_count: newRows.length,
      milestones: src.milestones?.length || !cur ? (src.milestones || []) : cur.milestones, source_lines: Object.keys(src.source_lines || {}).length || !cur ? (src.source_lines || {}) : cur.source_lines,
      changes, replaced_revision_id: cur?.id || null, created_by: 'user-1', created_by_name: 'Тест', created_at: now(),
    })
    db().gpr_rows.push(...newRows)
    writeSheets(id, src.sheets)
    const keys = new Set(newRows.map((r) => r.row_key))
    const missing = db().gpr_stages.filter((s) => !keys.has(s.row_key)).map((s) => {
      const c = db().gpr_contracts.find((x) => x.id === s.gpr_contract_id)
      const o = prevByKey.get(s.row_key)
      return { gpr_contract_id: s.gpr_contract_id, contract_number: c?.contract_number, stage_id: s.id, stage_name: s.name, row_key: s.row_key, prev: o ? { pos_no: o.pos_no, code: o.code, name: o.name } : null }
    })
    touch()
    return ok({ created: true, revision_id: id, revision_no: no, rows: newRows.length, matched, added: newRows.length - matched, removed: cur ? prevRows.length - matched : 0, changed: changes.filter((c) => c.kind === 'dates').length, missing_stages: missing })
  }

  function gprRevise(a) {
    const g = guard('gpr_revise', a.p_object)
    if (g) return g
    const cur = active()
    if (!cur) return fail('no_graph')
    if (a.p_expected_revision !== cur.id) return fail('stale_revision')
    const basis = basisDoc(a.p_basis)
    if (basis.error) return basis.error
    const prevRows = db().gpr_rows.filter((r) => r.revision_id === cur.id)
    const byKey = new Map(prevRows.map((r) => [r.row_key, r]))
    const changes = []
    for (const c of a.p_changes || []) {
      const o = byKey.get(c.row_key)
      if (!o) return fail('invalid', 'changes_row (строки нет в действующей редакции)')
      if (o.start_date !== (c.start || null) || o.end_date !== (c.end || null)) changes.push(c)
    }
    if (!changes.length) return fail('invalid', 'no_changes (сроки не меняются)')
    const no = cur.revision_no + 1
    const id = `gr-${crypto.randomUUID().slice(0, 8)}`
    const edit = new Map(changes.map((c) => [c.row_key, c]))
    const log = []
    const newRows = prevRows.map((o) => {
      const c = edit.get(o.row_key)
      if (!c) return { ...o, id: `${id}-r${o.sort_no}`, revision_id: id }
      log.push({ kind: 'dates', row_key: o.row_key, pos_no: o.pos_no, code: o.code, name: o.name, was: { start: o.start_date, end: o.end_date }, now: { start: c.start || null, end: c.end || null } })
      return { ...o, id: `${id}-r${o.sort_no}`, revision_id: id, start_date: c.start || null, end_date: c.end || null, kind: kindOf(c.start || null, c.end || null), changed_revision_id: id }
    })
    cur.status = 'archived'
    db().gpr_revisions.push({
      ...cur, id, revision_no: no, status: 'active', basis_label: basis.label, basis_document_id: basis.id, basis_number: basis.number, basis_date: basis.date,
      fingerprint: fingerprintOf(newRows), source_fingerprint: fingerprintOf(newRows), changes: log, replaced_revision_id: cur.id, created_at: now(), created_by_name: 'Тест',
    })
    db().gpr_rows.push(...newRows)
    touch()
    return ok({ created: true, revision_id: id, revision_no: no, rows: newRows.length, changed: log.length })
  }

  function gprSourceSet(a) {
    const g = guard('gpr_source_set', a.p_object)
    if (g) return g
    const cur = active()
    if (!cur) return fail('no_graph')
    if (a.p_expected_revision !== cur.id) return fail('stale_revision')
    const src = a.p_source || {}
    const bad = checkSource(src)
    if (bad) return bad
    const target = src.target_revision_id ? db().gpr_revisions.find((r) => r.id === src.target_revision_id && r.object_id === object) : cur
    if (!target) return fail('foreign_id', 'target_revision')
    const doc = src.source_document_id ? db().object_documents.find((d) => d.id === src.source_document_id) : null
    const was = { source_document_id: target.source_document_id, sheet_mode: target.sheet_mode, first_page: target.first_page }
    const fields = sourceFields(src, doc)
    const changed = JSON.stringify(was) !== JSON.stringify({ source_document_id: fields.source_document_id, sheet_mode: fields.sheet_mode, first_page: fields.first_page }) || 'sheets' in src
    Object.assign(target, fields)
    if ('sheets' in src) writeSheets(target.id, src.sheets)
    if (changed) cur.changes = [...(cur.changes || []), { kind: 'source', was, now: fields, by: 'Тест', at: now() }]
    touch()
    return ok({ revision_id: target.id, revision_no: target.revision_no, rows_affected: db().gpr_rows.filter((r) => r.revision_id === cur.id && r.sheet_revision_id === target.id).length, changed })
  }

  // ———— Договоры ————
  const registry = (id) => db().contracts.find((c) => c.id === id)
  const cpName = (c) => db().counterparties.find((x) => x.id === c.counterparty_id)?.name || null
  function contractState(g) {
    const k = g.contract_id ? registry(g.contract_id) : null
    if (!k) return 'missing'
    if (k.object_id !== g.object_id) return 'moved'
    if (k.deleted_at) return 'deleted'
    return 'active'
  }
  function gprContractSave(a) {
    const g = guard('gpr_contract_save', a.p_object)
    if (g) return g
    const cur = active()
    if (!cur) return fail('no_graph')
    const c = a.p_contract || {}
    let rec = a.p_id ? db().gpr_contracts.find((x) => x.id === a.p_id) : null
    if (a.p_id && !rec) return fail('not_found', 'gpr_contract')
    if (rec && rec.row_version !== a.p_expected_version) return fail('stale_contract')
    if (!rec && !c.contract_id) return fail('invalid', 'contract_id (договор обязателен)')
    if ('contract_id' in c && c.contract_id && (!rec || rec.contract_id !== c.contract_id)) {
      if (window.__gprNoContractsRight) return fail('contracts_forbidden')
      const k = registry(c.contract_id)
      if (!k || k.object_id !== object) return fail('foreign_id', 'contract')
      if (k.record_type !== 'dp') return fail('contract_not_dp')
      if (k.deleted_at) return fail('contract_deleted')
      if (db().gpr_contracts.some((x) => x.contract_id === k.id && x.id !== rec?.id)) return fail('contract_taken')
    }
    const rows = new Map(db().gpr_rows.filter((r) => r.revision_id === cur.id).map((r) => [r.row_key, r]))
    const stages = a.p_stages
    if (!Array.isArray(stages)) return fail('invalid', 'stages (нужны наименование, начало, окончание и строка ДГП)')
    const oldStages = rec ? db().gpr_stages.filter((s) => s.gpr_contract_id === rec.id) : []
    for (const s of stages) {
      if (!s.name || !s.start || !s.end || !s.row_key) return fail('invalid', 'stages (нужны наименование, начало, окончание и строка ДГП)')
      if (s.end < s.start) return fail('invalid', 'stages_dates (окончание раньше начала)')
      const old = s.id ? oldStages.find((x) => x.id === s.id) : null
      const row = rows.get(s.row_key)
      // Как в базе: неизменённый этап (строка, наименование, сроки) сохраняется и без строки в действующей редакции; новый или изменённый — только на строку редакции, не на веху.
      const unchanged = old && old.row_key === s.row_key && old.name === s.name && old.start_date === s.start && old.end_date === s.end
      if (!unchanged) {
        if (!row) return fail('invalid', 'stage_row (строки нет в действующей редакции)')
        if (row.kind === 'milestone') return fail('invalid', 'stage_milestone (веху привязать нельзя)')
      }
    }
    const basisDocId = 'basis_document_id' in c ? c.basis_document_id || null : rec?.basis_document_id || null
    const basisFileId = 'basis_s3_document_id' in c ? c.basis_s3_document_id || null : rec?.basis_s3_document_id || null
    if (basisDocId && basisFileId) return fail('invalid', 'basis (документ или файл, не оба)')
    let basisLabel = rec?.basis_label || null
    if ('basis_document_id' in c || 'basis_s3_document_id' in c) {
      basisLabel = null
      if (basisDocId) {
        const d = db().object_documents.find((x) => x.id === basisDocId && x.object_id === object)
        if (!d) return fail('foreign_id', 'basis_document')
        basisLabel = docLabel(d)
      }
      if (basisFileId) {
        const f = fileOf(basisFileId)
        const contractId = c.contract_id || rec?.contract_id
        if (!f || !((f.owner_type === 'object' && f.owner_id === object) || (f.owner_type === 'contract' && f.owner_id === contractId))) return fail('foreign_id', 'basis_file')
        // Как в базе: имя файла договора в графике не хранится (его читают только с правом «Договоры»), у файла объекта подпись — имя файла.
        basisLabel = f.owner_type === 'contract' ? 'Файл договора' : f.file_name
      }
    }
    const k = registry(c.contract_id || rec?.contract_id)
    const stamp = now()
    if (!rec) {
      rec = { id: `gc-${crypto.randomUUID().slice(0, 8)}`, object_id: object, created_by_name: 'Тест', created_at: stamp, row_version: 0 }
      db().gpr_contracts.push(rec)
    }
    if (k && c.contract_id) Object.assign(rec, { contract_id: k.id, counterparty_id: k.counterparty_id, contract_number: k.contract_number, contract_date: k.contract_date, counterparty_name: cpName(k) })
    Object.assign(rec, {
      basis_document_id: basisDocId, basis_s3_document_id: basisFileId, basis_label: basisLabel,
      basis_note: 'basis_note' in c ? (c.basis_note || null) : rec.basis_note ?? null, row_version: rec.row_version + 1, updated_by_name: 'Тест', updated_at: stamp,
    })
    db().gpr_stages = db().gpr_stages.filter((s) => s.gpr_contract_id !== rec.id)
    const saved = stages.map((s, i) => ({ id: s.id || `gs-${crypto.randomUUID().slice(0, 8)}`, object_id: object, gpr_contract_id: rec.id, name: s.name, start_date: s.start, end_date: s.end, row_key: s.row_key, sort_no: s.sort ?? i + 1 }))
    db().gpr_stages.push(...saved)
    touch()
    return ok({ id: rec.id, row_version: rec.row_version, updated_at: rec.updated_at, contract_id: rec.contract_id, stages: saved.map((s) => ({ id: s.id, row_key: s.row_key, sort: s.sort_no })) })
  }
  function gprContractDelete(a) {
    const g = guard('gpr_contract_delete', null)
    if (g) return g
    const rec = db().gpr_contracts.find((x) => x.id === a.p_id)
    if (!rec) return fail('not_found', 'gpr_contract')
    if (rec.row_version !== a.p_expected_version) return fail('stale_contract')
    const n = db().gpr_stages.filter((s) => s.gpr_contract_id === rec.id).length
    db().gpr_stages = db().gpr_stages.filter((s) => s.gpr_contract_id !== rec.id)
    db().gpr_contracts = db().gpr_contracts.filter((x) => x.id !== rec.id)
    touch()
    return ok({ deleted: true, id: rec.id, stages: n })
  }
  function gprDelete(a) {
    const g = guard('gpr_delete', a.p_object)
    if (g) return g
    const cur = active()
    if (!cur) return fail('not_found', 'graph')
    if (a.p_expected_revision !== cur.id) return fail('stale_revision')
    if ((db().gpr_revisions.length > 1 || db().gpr_contracts.length > 0) && !isAdmin()) return fail('admin_only')
    const out = { deleted: true, revisions: db().gpr_revisions.length, rows: db().gpr_rows.length, contracts: db().gpr_contracts.length, stages: db().gpr_stages.length }
    for (const t of ['gpr_revisions', 'gpr_revision_sheets', 'gpr_rows', 'gpr_contracts', 'gpr_stages']) db()[t] = []
    touch()
    return ok(out)
  }
  function gprContractStates(a) {
    if (a.p_object !== object) return ok([])
    return ok(db().gpr_contracts.map((g) => {
      const state = contractState(g)
      const fresh = state === 'active' ? registry(g.contract_id) : null
      return { gpr_contract_id: g.id, number: fresh ? fresh.contract_number : g.contract_number, date: fresh ? fresh.contract_date : g.contract_date, counterparty: fresh ? cpName(fresh) : g.counterparty_name, state }
    }))
  }

  // window.__gprGatewayTimeout = true — запись выполнена, а ответ — 504 шлюза (результат клиенту неизвестен); 'unwritten' — ответ 504, а записи не было
  // (запрос не дошёл). Срабатывает один раз.
  const lost = (fn) => (a) => {
    const mode = window.__gprGatewayTimeout
    const timeout = { data: null, error: { code: '', message: 'Gateway Timeout' }, status: 504 }
    if (mode === 'unwritten') {
      window.__gprGatewayTimeout = false
      return timeout
    }
    const res = fn(a)
    if (mode && !res.error) {
      window.__gprGatewayTimeout = false
      return timeout
    }
    return res
  }
  window.__fakeRpc = {
    ...(window.__fakeRpc || {}),
    gpr_import: lost(gprImport), gpr_revise: lost(gprRevise), gpr_source_set: lost(gprSourceSet), gpr_contract_save: lost(gprContractSave),
    gpr_contract_delete: lost(gprContractDelete), gpr_delete: lost(gprDelete), gpr_contract_states: gprContractStates,
  }
}

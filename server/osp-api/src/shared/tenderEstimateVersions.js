// КОПИЯ src/utils/tenderEstimateVersions.js — не править здесь: правка в оригинале, затем node scripts/sync-osp-api-shared.mjs
// Версии вкладки «ВОР» тендера (миграция 20270317_tender_estimate_versions) — без обращения к серверу.
//
// Строка ВОР (tender_estimate_items) принадлежит версии (version_id). Текущая строка — superseded_at пусто; прежняя версия остаётся,
// если её заменили, а на неё есть КП. До миграции столбцов нет — все строки считаются текущими.
// Состав ВОР меняет только функция базы tender_estimate_replace: p_expected_version — текущая версия, которую видел пользователь
// (у ВОР, которого ещё нет, — null). Другая — отказ 40001 с подсказкой expected_version.

// Строки без ВОР интерфейс показывает как «Основная смета»; так же их считает база (версия legacy).
export const ESTIMATE_DEFAULT_NAME = 'Основная смета'

export const estimateDocName = (row) => row?.estimate_name || ESTIMATE_DEFAULT_NAME

export const isCurrentEstimateRow = (row) => row?.superseded_at == null

// Текущая версия ВОР по загруженным строкам: version_id первой текущей строки этого ВОР; ВОР нет или миграции нет — null.
export function currentEstimateVersionId(rows, estimateName) {
  const row = (rows || []).find((r) => isCurrentEstimateRow(r) && estimateDocName(r) === estimateName && r.version_id)
  return row ? row.version_id : null
}

// Текущие ВОР тендера: [{ name, versionId }] в порядке первого появления.
export function currentEstimateDocs(rows) {
  const seen = new Map()
  for (const r of rows || []) {
    if (!isCurrentEstimateRow(r)) continue
    const name = estimateDocName(r)
    if (!seen.has(name)) seen.set(name, r.version_id || null)
  }
  return [...seen].map(([name, versionId]) => ({ name, versionId }))
}

// Сотрудник читает метаданные до и после согласованного чтения строк.
// Проверяем полный набор текущих редакций, в том числе пустые маркеры.
export function editorEstimateBasis(rows, before, after) {
  const key = v => JSON.stringify([v.id,v.estimate_name,v.seq,v.superseded_at,v.rows_count,v.created_at])
  const a = new Set(before.map(key)), b = new Set(after.map(key))
  if (a.size !== before.length || b.size !== after.length || a.size !== b.size || [...a].some(k=>!b.has(k))) return null
  const versions = new Map(), counts = new Map(), names = new Set()
  for (const v of after) {
    if (!v.id || !v.estimate_name || !Number.isSafeInteger(v.rows_count) || v.rows_count<0 || versions.has(v.id)) return null
    versions.set(v.id,v)
    if (v.superseded_at==null) {
      if (names.has(v.estimate_name)) return null
      names.add(v.estimate_name)
    }
  }
  for (const r of rows) {
    const v=versions.get(r.version_id)
    if (!v || v.estimate_name!==estimateDocName(r) || (v.superseded_at==null)!==isCurrentEstimateRow(r)) return null
    counts.set(v.id,(counts.get(v.id)||0)+1)
  }
  if (after.some(v=>(counts.get(v.id)||0)!==v.rows_count)) return null
  return after.filter(v=>v.superseded_at==null).map(v=>({name:v.estimate_name,versionId:v.id,seq:v.seq,rowsCount:v.rows_count}))
}

// Группа прежней версии: только её строки, даже если текущий ВОР уже удалён.
// Метаданные читаются из таблицы версий (не считаем номер по числу оставшихся ВОР).
export function historicalEstimateVersions(rows, versions) {
  const byId = new Map((versions || []).map(v => [v.id, v]))
  const groups = new Map()
  for (const row of rows || []) {
    if (isCurrentEstimateRow(row) || !row.version_id) continue
    if (!groups.has(row.version_id)) {
      groups.set(row.version_id, {
        id: row.version_id, estimate_name: estimateDocName(row), superseded_at: row.superseded_at,
        ...byId.get(row.version_id), rows: [],
      })
    }
    groups.get(row.version_id).rows.push(row)
  }
  return [...groups.values()].sort((a, b) => a.estimate_name.localeCompare(b.estimate_name, 'ru')
    || (b.seq || 0) - (a.seq || 0) || String(b.superseded_at).localeCompare(String(a.superseded_at)))
}

// Одна историческая версия или текущий состав выбранных ВОР. Никогда не складываем
// объёмы разных редакций одного ВОР. Секции остаются у текущей вкладки ВОР, а не в КП.
export function comparisonEstimateItems(rows, docName = 'all', historicalVersionId = null) {
  return (rows || []).filter(r => !r.is_section && (historicalVersionId
    ? !isCurrentEstimateRow(r) && r.version_id === historicalVersionId
    : isCurrentEstimateRow(r) && (docName === 'all' || estimateDocName(r) === docName)))
}

export function estimateVersionLabel(version, { accusative = false } = {}) {
  const seq = version?.seq
  if (seq == null) return accusative ? 'прежнюю версию' : 'прежняя версия'
  const date = version.created_at && new Date(version.created_at)
  const day = date && !isNaN(date.getTime()) ? date.toLocaleDateString('ru-RU') : ''
  return `${accusative ? 'версию' : 'версия'} ${seq}${day ? ' от ' + day : ''}`
}

// Поля строки, которые принимает функция замены (остальные она не читает: тендер, ВОР и версию ставит сама).
export const ESTIMATE_ROW_FIELDS = ['row_number', 'code', 'cost_type', 'cost_name', 'calculation_note', 'unit', 'work_volume',
  'material_consumption', 'is_section', 'original_row_number', 'outline_level']

export function estimateReplaceRows(items) {
  return (items || []).map((it) => Object.fromEntries(ESTIMATE_ROW_FIELDS.map((f) => [f, it[f] === undefined ? null : it[f]])))
}

// Ошибка записи ВОР → { kind, message }.
// kind: missing — функции нет (миграция не применена: пишем по-старому); conflict — ВОР уже изменили (обновить страницу);
// locked — база запрещает прямую запись строк (старая вкладка браузера); forbidden — нет права правки «Тендеров»;
// invalid — база отвергла состав (текст от неё); auth — сессия истекла; error — прочее.
export function classifyEstimateError(err) {
  if (!err) return null
  const code = String(err.code || '')
  const msg = String(err.message || '')
  if (['42883', 'PGRST202'].includes(code) || (err.status === 404 && /tender_estimate_replace/.test(msg))) {
    return { kind: 'missing', message: 'Функция замены ВОР ещё не установлена на сервере.' }
  }
  if (code === '40001' && (err.hint === 'expected_version' || /tender_estimate_stale/.test(msg))) {
    return { kind: 'conflict', message: 'ВОР уже изменили, пока вы готовили загрузку: обновите страницу и повторите.' }
  }
  if (err.hint === 'tender_estimate_replace' || /tender_estimate_locked/.test(msg)) {
    return { kind: 'locked', message: 'ВОР меняется только целиком — обновите страницу (Ctrl+F5) и повторите.' }
  }
  if (err.status === 401 || code === 'PGRST301' || /jwt|not authenticated/i.test(msg)) {
    return { kind: 'auth', message: 'Сессия истекла. Обновите страницу (F5) и войдите заново — ВОР не сохранён.' }
  }
  if (code === '42501' || err.status === 403 || /row-level security|permission denied/i.test(msg)) {
    return { kind: 'forbidden', message: 'Нет права менять ВОР: нужна правка раздела «Тендеры».' }
  }
  if (['22023', '22001', '22003', '22P02', '23502', '23505', '23514'].includes(code)) {
    return { kind: 'invalid', message: stripCode(msg) || 'Строки ВОР не приняты' }
  }
  return { kind: 'error', message: stripCode(msg) || 'Не удалось сохранить ВОР' }
}

// «tender_estimate_rows: номера строк ВОР повторяются» → «номера строк ВОР повторяются».
function stripCode(msg) {
  return msg.replace(/^tender_estimate_[a-z_]+:\s*/, '')
}

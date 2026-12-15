// ГПР объекта — загрузка из Excel (только администратор и только в пустой ГПР; база проверяет то же — object_gsr_import).
// Файл → лист → столбцы «№ п/п / Вид работ / Шифр / Наименование / Начало / Окончание» (угадываются по заголовкам — и у
// графика договора: «N по расчету» — шифр; можно поправить; строка нумерации «1 2 3…» под шапкой пропускается) →
// предпросмотр (позиций, групп, вех, предупреждения; ошибки запрещают загрузку) → одна запись всем списком.
// Библиотека xlsx грузится только здесь и при «Выгрузить в Excel». Даты — сырыми числами Excel (без cellDates: Date в местном времени съезжает на день).
import { useMemo, useState } from 'react'
import { dayOf, fmtDay, guessGsrColumns, importPayload, parseGsrRows, plural } from '../../utils/objectGsr'
import { importGsr } from '../../services/objectGsr'
import { IconUpload } from '../icons/ActionIcons'
import { GsrModal, gsrErrorText } from './ObjectGsrDialogs'

const FIELDS = [
  { key: 'pos_no', label: '№ п/п', optional: true },
  { key: 'work_type', label: 'Вид работ', optional: true },
  { key: 'code', label: 'Шифр', optional: true },
  { key: 'name', label: 'Наименование' },
  { key: 'start', label: 'Начало', optional: true },
  { key: 'end', label: 'Окончание', optional: true },
]
const LIST_MAX = 30
const PREVIEW_MAX = 80

function colLetter(c) {
  let s = ''
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

function sheetRows(XLSX, wb, name) {
  const ws = wb.Sheets[name]
  if (!ws) return []
  return XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: true })
}

export default function ObjectGsrImportDialog({ objectId, onClose, onDone }) {
  const [file, setFile] = useState(null) // { name, wb, XLSX }
  const [sheet, setSheet] = useState('')
  const [rows, setRows] = useState([])
  const [cols, setCols] = useState(null)
  const [reading, setReading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const pickSheet = (f, name) => {
    const r = sheetRows(f.XLSX, f.wb, name)
    setSheet(name)
    setRows(r)
    setCols(guessGsrColumns(r) || { headerRow: 0, pos_no: null, work_type: null, code: null, name: null, start: null, end: null })
  }

  const onFile = async (e) => {
    const picked = e.target.files?.[0]
    e.target.value = ''
    if (!picked) return
    setReading(true)
    setError('')
    try {
      const XLSX = await import('xlsx')
      const wb = XLSX.read(await picked.arrayBuffer(), { type: 'array' })
      const f = { name: picked.name, wb, XLSX }
      setFile(f)
      // Первый лист, где нашлись заголовки, иначе первый.
      const good = wb.SheetNames.find((n) => guessGsrColumns(sheetRows(XLSX, wb, n)))
      pickSheet(f, good || wb.SheetNames[0])
    } catch (err) {
      setError(`Файл не прочитался: ${err?.message || err}`)
      setFile(null)
    } finally {
      setReading(false)
    }
  }

  const width = useMemo(() => rows.slice(0, 40).reduce((m, r) => Math.max(m, (r || []).length), 0), [rows])
  const headerRow = cols?.headerRow ?? 0
  const colOptions = useMemo(() => {
    const headerCells = rows[headerRow] || []
    return Array.from({ length: width }, (_, c) => {
      const h = String(headerCells[c] ?? '').replace(/\s+/g, ' ').trim()
      return { value: c, label: h ? `${colLetter(c)} — ${h.length > 40 ? `${h.slice(0, 38)}…` : h}` : colLetter(c) }
    })
  }, [width, rows, headerRow])

  const parsed = useMemo(() => (cols && cols.name !== null ? parseGsrRows(rows, cols) : null), [rows, cols])
  const levels = useMemo(() => {
    const m = new Map()
    for (const it of parsed?.items || []) m.set(it.key, it.parent_key ? (m.get(it.parent_key) ?? 0) + 1 : 0)
    return m
  }, [parsed])
  const parents = useMemo(() => new Set((parsed?.items || []).map((i) => i.parent_key).filter(Boolean)), [parsed])

  const setCol = (key, v) => setCols((c) => ({ ...c, [key]: v === '' ? null : Number(v) }))
  const canImport = parsed && parsed.items.length > 0 && parsed.errors.length === 0 && !busy

  const go = async () => {
    if (!canImport) return
    setBusy(true)
    setError('')
    try {
      const n = await importGsr(objectId, importPayload(parsed.items), file?.name || null)
      await onDone(Number(n) || parsed.items.length)
    } catch (err) {
      setError(gsrErrorText(err))
      setBusy(false)
    }
  }

  const st = parsed?.stats
  return (
    <GsrModal
      title="Загрузка ГПР из Excel"
      crumbs={<div className="gsr-crumbs">ГПР · только в пустой ГПР</div>}
      size="wide"
      onClose={onClose}
      footer={(
        <>
          <span className="gsr-sp" />
          <button type="button" className="gsr-btn" onClick={onClose}>Отмена</button>
          <button type="button" className="gsr-btn is-primary" disabled={!canImport} onClick={go}>
            {busy ? 'Загружаем…' : parsed?.items.length ? `Загрузить ${parsed.items.length} ${plural(parsed.items.length, 'позицию', 'позиции', 'позиций')}` : 'Загрузить'}
          </button>
        </>
      )}
    >
      <div className="gsr-sec gsr-form">
        <div className="gsr-form-row">
          <span>Файл</span>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <label className="gsr-btn keep-tx" style={{ cursor: reading ? 'wait' : 'pointer' }}>
              <IconUpload size={16} /><span className="gsr-tx">{file ? 'Другой файл' : 'Выбрать файл'}</span>
              <input type="file" accept=".xlsx,.xls,.xlsm" hidden disabled={reading || busy} onChange={onFile} />
            </label>
            <span className="gsr-hint" style={{ margin: 0 }}>{reading ? 'Читаем файл…' : file ? file.name : 'Excel: № п/п, шифр, наименование, начало и окончание работ'}</span>
          </div>
        </div>
        {file && file.wb.SheetNames.length > 1 && (
          <label className="gsr-form-row">
            <span>Лист</span>
            <select className="gsr-input" value={sheet} onChange={(e) => pickSheet(file, e.target.value)}>
              {file.wb.SheetNames.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        )}
        {file && cols && (
          <div className="gsr-imp-cols">
            <label className="gsr-form-row">
              <span>Строка заголовков</span>
              <input
                type="number" min={1} max={Math.max(1, rows.length)} className="gsr-input" value={(cols.headerRow ?? 0) + 1}
                onChange={(e) => setCols((c) => ({ ...c, headerRow: Math.max(0, (Number(e.target.value) || 1) - 1) }))}
              />
            </label>
            {FIELDS.map((f) => (
              <label key={f.key} className="gsr-form-row">
                <span>{f.label}</span>
                <select className="gsr-input" value={cols[f.key] ?? ''} onChange={(e) => setCol(f.key, e.target.value)}>
                  <option value="">{f.optional ? '— нет —' : '— выберите —'}</option>
                  {colOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </label>
            ))}
          </div>
        )}
        {file && cols && cols.name === null && <p className="gsr-err">Выберите столбец «Наименование».</p>}
        {error && <p className="gsr-err">{error}</p>}
      </div>

      {parsed && (
        <div className="gsr-sec">
          <div className="gsr-sec-h">Предпросмотр</div>
          <div className="gsr-imp-stats gsr-num">
            <span>Позиций: <b>{st.items}</b></span>
            <span>групп: <b>{st.groups}</b></span>
            <span>вех: <b>{st.milestones}</b></span>
            <span>без сроков: <b>{st.noDates}</b></span>
            <span>верхнего уровня: <b>{st.topLevel}</b></span>
          </div>
          <p className="gsr-hint">Группа — ближайшая строка выше с шифром-предком («06.02-14» → «06.02» → «06»). Одна дата — веха. Сроки станут исходным графиком.</p>
          {parsed.errors.length > 0 && (
            <>
              <p className="gsr-err">Загрузка невозможна — исправьте файл:</p>
              <ul className="gsr-imp-list is-error">
                {parsed.errors.slice(0, LIST_MAX).map((t, i) => <li key={i}>{t}</li>)}
                {parsed.errors.length > LIST_MAX && <li>…и ещё {parsed.errors.length - LIST_MAX}</li>}
              </ul>
            </>
          )}
          {parsed.warnings.length > 0 && (
            <>
              <p className="gsr-hint">Предупреждения (загрузке не мешают):</p>
              <ul className="gsr-imp-list">
                {parsed.warnings.slice(0, LIST_MAX).map((t, i) => <li key={i}>{t}</li>)}
                {parsed.warnings.length > LIST_MAX && <li>…и ещё {parsed.warnings.length - LIST_MAX}</li>}
              </ul>
            </>
          )}
          {parsed.items.length > 0 && (
            <div className="gsr-imp-prev">
              <table>
                <thead><tr><th>Стр.</th><th>№</th><th>Шифр</th><th>Наименование</th><th>Начало</th><th>Окончание</th></tr></thead>
                <tbody>
                  {parsed.items.slice(0, PREVIEW_MAX).map((it) => (
                    <tr key={it.key} className={parents.has(it.key) ? 'is-group' : ''}>
                      <td className="gsr-num">{it.row}</td>
                      <td className="gsr-num">{it.pos_no || ''}</td>
                      <td className="gsr-num">{it.code || ''}</td>
                      <td style={{ paddingLeft: 8 + (levels.get(it.key) || 0) * 14 }}>{it.name}</td>
                      <td className="is-d">{it.start ? fmtDay(dayOf(it.start)) : ''}</td>
                      <td className="is-d">{it.end ? fmtDay(dayOf(it.end)) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {parsed.items.length > PREVIEW_MAX && <p className="gsr-hint" style={{ padding: '0 8px 8px' }}>Показаны первые {PREVIEW_MAX} из {parsed.items.length}.</p>}
            </div>
          )}
        </div>
      )}
    </GsrModal>
  )
}

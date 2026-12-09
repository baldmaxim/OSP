// Загрузка документа сметы КП / ПЗ: один файл «КП до перекидок + план затрат» (13.11.2026) или, как раньше, файл КП и
// файл сметы ПЗ отдельно (можно оба сразу, бросить в окно). 27.11.2026 — пара выгрузки «X - КП до перекидок» + «X — прямые
// затраты» (позиции с ресурсами: состав позиции в окне строки) и сводная «Смета и освоение» («Лот 33»). До загрузки —
// сводка: строки, разделы, сверка формул и итогов, «Базовая стоимость» КП против прямых затрат, коэффициенты; при замене
// действующей версии — сколько отметок и распределений перейдёт на новую. 09.12.2026 — «забрано» по тендерам из файла КП
// («Событие_6_2_КП_ДГП_ДС 02.12»: «Забрано», «№ тендера», «Примечание») после загрузки становится распределениями; этапы
// договора (ДГП, ДС) в смету не идут («ДГП не нужен»).
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ESTIMATE_READ_OPTIONS, buildEstimateRows, detectEstimateWorkbook, masteringToAllocations, parseKpWorkbook, parsePzWorkbook,
  takenToAllocations,
} from '../../utils/kpEstimateImport'
import { fmtMoney } from '../../utils/kpEstimate'
import { NO_AMOUNT, allocAmountReady, insertAllocations, loadAllocations, loadPickers, loadRows, uploadEstimate } from '../../services/kpEstimate'

const isExcel = (f) => /\.(xlsx|xlsm|xls)$/i.test(f?.name || '')
const NESTING_TEXT = {
  subtotal: ', вложенность — по формулам SUBTOTAL',
  codes: ', формул SUBTOTAL нет — вложенность по кодам',
  outline: ', вложенность — по группировке строк файла',
  headings: ', вложенности в файле нет (ни SUBTOTAL, ни группировки, ни кодов) — разделы по строкам-заголовкам; разделы и подразделы есть в «едином» файле с ресурсами',
  groups: ', группы — блок, корпус / участок, система',
}
const n = (v) => Number(v || 0).toLocaleString('ru-RU')
const labelKey = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim()

// «Забрано» файла → распределения новой версии. Прежние распределения уже перенесены (kp_estimate_activate): тот же тендер у
// позиции второй раз не пишется (повторная загрузка того же файла ничего не удваивает). Ошибка здесь не отменяет загрузку —
// версия уже действующая; она возвращается в отчёт.
async function applyTaken({ estimateId, objectId, built, idByNo }) {
  const [pickers, existing] = await Promise.all([
    loadPickers(objectId).catch(() => ({ tenders: [], counterparties: [], winners: [] })),
    loadAllocations(estimateId),
  ])
  const have = new Map()
  for (const a of existing) {
    if (!have.has(a.row_id)) have.set(a.row_id, new Set())
    const set = have.get(a.row_id)
    if (a.tender_id) set.add(`t:${a.tender_id}`)
    if (a.tender_label) set.add(`l:${labelKey(a.tender_label)}`)
  }
  const plan = (amounts) => {
    const res = takenToAllocations(built.taken, built.rows, pickers, { amounts })
    let dup = 0
    const items = []
    for (const { row_no: rowNo, ...a } of res.allocations) {
      const rowId = idByNo.get(rowNo)
      if (!rowId) continue
      const set = have.get(rowId)
      if (set && ((a.tender_id && set.has(`t:${a.tender_id}`)) || set.has(`l:${labelKey(a.tender_label)}`))) { dup++; continue }
      items.push({ ...a, row_id: rowId })
    }
    return { res, items, dup }
  }
  let p = plan(allocAmountReady())
  let inserted
  try {
    inserted = p.items.length ? (await insertAllocations(estimateId, objectId, p.items)).length : 0
  } catch (e) {
    if (e?.code !== NO_AMOUNT) throw e
    // База без поля суммы (раньше 20270314): только объёмом, суммой — после обновления базы.
    p = plan(false)
    inserted = p.items.length ? (await insertAllocations(estimateId, objectId, p.items)).length : 0
  }
  return { inserted, dup: p.dup, moneySkipped: p.res.stats.moneySkipped, missing: p.res.stats.tendersMissing }
}

async function readWorkbook(file) {
  const mod = await import('xlsx')
  const XLSX = mod.utils ? mod : mod.default
  const buf = await file.arrayBuffer()
  return { XLSX, wb: XLSX.read(buf, { type: 'array', ...ESTIMATE_READ_OPTIONS }) }
}

export default function KpEstimateImportDialog({ objectId, current, currentRows, currentMarks, currentAllocs, currentPrices = null, onClose, onDone }) {
  const [files, setFiles] = useState({ kp: null, pz: null })
  const [parsed, setParsed] = useState({ kp: null, pz: null })
  const [reading, setReading] = useState(false)
  const [problem, setProblem] = useState('')
  const [progress, setProgress] = useState(null)
  const [busy, setBusy] = useState(false)
  const [drag, setDrag] = useState(false)
  const inputRef = useRef(null)

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const addFiles = async (list) => {
    const excel = [...list].filter(isExcel)
    if (!excel.length) { setProblem('Нужен файл Excel (.xlsx): КП до перекидок и план затрат.'); return }
    setReading(true)
    setProblem('')
    try {
      const nextFiles = { ...files }
      const nextParsed = { ...parsed }
      for (const file of excel.slice(0, 2)) {
        const { XLSX, wb } = await readWorkbook(file)
        const kind = detectEstimateWorkbook(XLSX, wb)
        if (!kind) { setProblem(`«${file.name}»: не похоже ни на КП (лист «Комм. затраты» с «Номером раздела», «Наименованием» и суммами КП), ни на план затрат (лист «Прямые затраты» с «Типом элемента» и «Итоговой суммой» или лист «Смета» с «Прямыми затратами»).`); continue }
        if (kind === 'both') {
          // Один файл: КП и план затрат — в одной книге (листом «Смета» или столбцами прямых затрат у строк КП).
          const kp = parseKpWorkbook(XLSX, wb)
          if (kp.error) { setProblem(`«${file.name}»: ${kp.message}`); continue }
          const pz = kp.hasInlinePz ? null : parsePzWorkbook(XLSX, wb)
          nextFiles.kp = file
          nextParsed.kp = kp
          nextFiles.pz = pz && !pz.error ? file : null
          nextParsed.pz = pz && !pz.error ? pz : null
          continue
        }
        const result = kind === 'kp' ? parseKpWorkbook(XLSX, wb) : parsePzWorkbook(XLSX, wb)
        if (result.error) { setProblem(`«${file.name}»: ${result.message}`); continue }
        nextFiles[kind] = file
        nextParsed[kind] = result
      }
      setFiles(nextFiles)
      setParsed(nextParsed)
    } catch (e) {
      setProblem(`Файл не читается: ${e.message || e}`)
    } finally {
      setReading(false)
    }
  }

  const built = useMemo(() => {
    if (!parsed.kp && !parsed.pz) return null
    return buildEstimateRows({ kp: parsed.kp, pz: parsed.pz, kpFileName: files.kp?.name, pzFileName: files.pz?.name })
  }, [parsed, files])

  // Что перейдёт на новую версию: отметки и распределения строк с тем же ключом (как kp_estimate_row_map в базе,
  // второй признак — тот же код и наименование — база проверит сама).
  const transfer = useMemo(() => {
    if (!built?.rows || !current) return null
    const keys = new Set(built.rows.map((r) => r.row_key))
    const byId = new Map((currentRows || []).map((r) => [r.id, r]))
    let marks = 0; let marksLeft = 0; let allocs = 0; let allocsLeft = 0; let prices = 0; let pricesLeft = 0
    for (const m of currentMarks?.values?.() || []) (keys.has(byId.get(m.row_id)?.row_key) ? marks++ : marksLeft++)
    for (const list of currentAllocs?.values?.() || []) for (const a of list) (keys.has(byId.get(a.row_id)?.row_key) ? allocs++ : allocsLeft++)
    // Цены администратора (20270308) переходят так же: своя цена строки — на строку с тем же ключом.
    for (const id of currentPrices?.keys?.() || []) (keys.has(byId.get(id)?.row_key) ? prices++ : pricesLeft++)
    return { marks, marksLeft, allocs, allocsLeft, prices, pricesLeft }
  }, [built, current, currentRows, currentMarks, currentAllocs, currentPrices])

  const upload = async () => {
    if (!built?.rows?.length) return
    setBusy(true)
    setProblem('')
    try {
      const res = await uploadEstimate({ objectId, built, files, onProgress: setProgress })
      // Списания листа «Освоение» — распределениями (объём = сумма / цена позиции).
      let mastered = 0
      let taken = null
      const rows = built.mastering?.length || built.taken?.length ? await loadRows(res.estimate.id, built.rows.length) : []
      const idByNo = new Map(rows.map((r) => [r.row_no, r.id]))
      if (built.mastering?.length) {
        setProgress({ stage: 'mastering' })
        const { allocations } = masteringToAllocations(built.mastering, built.rows)
        const items = allocations.map(({ row_no, ...a }) => ({ ...a, row_id: idByNo.get(row_no) })).filter((a) => a.row_id)
        if (items.length) mastered = (await insertAllocations(res.estimate.id, objectId, items)).length
      }
      if (built.taken?.length) {
        setProgress({ stage: 'taken' })
        try {
          taken = await applyTaken({ estimateId: res.estimate.id, objectId, built, idByNo })
        } catch (e) {
          taken = { error: e.message || String(e) }
        }
      }
      onDone({ ...res, mastered, taken })
    } catch (e) {
      setProblem(e.message || String(e))
      setBusy(false)
      setProgress(null)
    }
  }

  const st = built?.stats
  const meta = built?.meta
  const kinds = useMemo(() => {
    const out = {}
    for (const r of built?.rows || []) out[r.kind] = (out[r.kind] || 0) + 1
    return out
  }, [built])
  const fc = meta?.formula_check
  // «Забрано» файла — сколько станет распределениями (тендеры объекта сопоставятся при загрузке).
  const takenPlan = useMemo(() => {
    if (!built?.taken?.length) return null
    const res = takenToAllocations(built.taken, built.rows, null, { amounts: true })
    return {
      stats: res.stats,
      positions: new Set(built.taken.map((t) => t.row_no)).size,
      sum: built.taken.reduce((s, t) => s + (t.total || 0), 0),
      tenders: new Set(built.taken.map((t) => t.tender).filter(Boolean)).size,
      unsummed: res.skipped.filter((x) => x.reason === 'no_sum').length,
    }
  }, [built])

  return (
    <div className="kpe-modal-overlay" role="presentation">
      <div className="kpe-modal" role="dialog" aria-modal="true" aria-label="Загрузка сметы КП / ПЗ"
        onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); if (!busy) addFiles(e.dataTransfer.files) }}>
        <header className="kpe-modal-head">
          <h3>{current ? 'Новая версия сметы КП / ПЗ' : 'Загрузка сметы КП / ПЗ'}</h3>
          <button type="button" className="kpe-icon-btn" aria-label="Закрыть" disabled={busy} onClick={onClose}>✕</button>
        </header>
        <div className="kpe-modal-body">
          <div className={`kpe-drop${drag ? ' is-drag' : ''}`}>
            <p><b>КП до перекидок</b> и <b>прямые затраты</b> — двумя файлами выгрузки («… - КП до перекидок», «… — прямые затраты») или одной книгой.</p>
            <p className="kpe-muted">Перетащите файлы сюда или выберите (можно оба сразу). Принимаются и прежние варианты: КП + «Смета», лист КП с ресурсами, сводная «Смета и освоение».</p>
            <input ref={inputRef} type="file" accept=".xlsx,.xlsm,.xls" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
            <button type="button" className="kpe-btn" disabled={busy || reading} onClick={() => inputRef.current?.click()}>Выбрать файл</button>
            {(files.kp || files.pz) && (
              <ul className="kpe-file-list">
                {[...new Set([files.kp, files.pz].filter(Boolean))].map((f) => (
                  <li key={f.name} className="is-ok">{f.name}
                    {!busy && <button type="button" className="kpe-text-btn" onClick={() => {
                      setFiles({ kp: files.kp === f ? null : files.kp, pz: files.pz === f ? null : files.pz })
                      setParsed({ kp: files.kp === f ? null : parsed.kp, pz: files.pz === f ? null : parsed.pz })
                    }}>убрать</button>}
                  </li>
                ))}
              </ul>
            )}
            {reading && <p className="kpe-muted">Читаем файл…</p>}
          </div>

          {problem && <div className="kpe-warn" role="alert">{problem}</div>}

          {built && !built.error && (
            <div className="kpe-import-summary">
              <h4>{meta.title}</h4>
              <dl className="kpe-dl">
                <dt>Строк</dt><dd>{built.rows.length.toLocaleString('ru-RU')}: разделов {kinds.section || 0}, групп {kinds.group || 0}, укрупнённых позиций {kinds.aggregate || 0}, позиций {(kinds.position || 0) + (kinds.adjust || 0)}</dd>
                {parsed.kp && <><dt>КП</dt><dd>лист «{parsed.kp.sheetName}», итог {fmtMoney(fc?.totals?.total)} ₽{parsed.kp.fileTotals?.label ? ` — как «${parsed.kp.fileTotals.label}» в файле` : ''}{NESTING_TEXT[parsed.kp.nesting] || ''}</dd></>}
                {parsed.pz?.layout === 'resources' ? (
                  <>
                    <dt>Прямые затраты</dt>
                    <dd>лист «{parsed.pz.sheetName}»: позиций {n(parsed.pz.positions.length)}, связано со строками КП {n(st.linked)}{st.pzCheck?.unlinked ? <span className="kpe-over">, без строки КП — {n(st.pzCheck.unlinked)}</span> : null};
                      {' '}итог {fmtMoney(fc?.totals?.direct)} ₽{Math.abs((fc?.totals?.direct || 0) - (parsed.pz.fileTotal || 0)) <= 0.05 ? ' — как в файле' : <span className="kpe-over"> — в файле {fmtMoney(parsed.pz.fileTotal)} ₽</span>}</dd>
                    <dt>Состав позиций</dt>
                    <dd>ресурсов {n(parsed.pz.resources.count)}{parsed.pz.resources.unpriced ? `, без цены — ${n(parsed.pz.resources.unpriced)}` : ''} — откроются по нажатию на позицию</dd>
                    {st.pzCheck?.base_mismatch > 0 && <><dt>Базовая стоимость</dt><dd className="kpe-over">у {n(st.pzCheck.base_mismatch)} поз. «Базовая стоимость» КП не равна прямым затратам: {st.pzCheck.base_examples.slice(0, 3).map((e) => `${e.code} ${fmtMoney(e.base)} ≠ ${fmtMoney(e.direct)}`).join('; ')}</dd></>}
                  </>
                ) : (parsed.pz || parsed.kp?.hasInlinePz) && <><dt>План затрат</dt><dd>{parsed.pz ? `лист «${parsed.pz.sheetName}», ` : parsed.kp.resources ? `ресурсами под строками КП (${parsed.kp.resources.count.toLocaleString('ru-RU')}${parsed.kp.resources.unpriced ? `, без цены — ${parsed.kp.resources.unpriced.toLocaleString('ru-RU')}` : ''}; состав — по нажатию на позицию), ` : 'столбцами строк КП, '}позиций с прямыми затратами {st.linked.toLocaleString('ru-RU')}{st.pzOnly ? `, только в ПЗ — ${st.pzOnly}` : ''}{meta.pz_file?.totals ? `; прямые ${fmtMoney(meta.pz_file.totals.direct)} ₽` : ''}{fc?.totals?.direct !== undefined ? `; прямые затраты ${fmtMoney(fc.totals.direct)} ₽` : ''}</dd></>}
                {parsed.kp && !parsed.pz && !parsed.kp.hasInlinePz && <><dt>План затрат</dt><dd className="kpe-muted">в файле нет — добавьте файл «… — прямые затраты» той же выгрузки (можно сразу вторым файлом), иначе прямые затраты и состав позиций будут пустыми</dd></>}
                {!parsed.kp && parsed.pz?.layout === 'resources' && <><dt>КП</dt><dd className="kpe-over">нужен файл «… - КП до перекидок» той же выгрузки</dd></>}
                <dt>Формулы</dt><dd>{fc?.issue_count ? <span className="kpe-over">расхождений: {fc.issue_count} — список в «Паспорте» после загрузки</span> : 'сверены: кол-во × цена, суммы групп и итог совпадают'}</dd>
                {meta.vat && <><dt>НДС</dt><dd>{meta.vat}</dd></>}
                {takenPlan && <><dt>Забрано по тендерам</dt><dd>{n(takenPlan.positions)} поз. на {fmtMoney(takenPlan.sum)} ₽ — станут распределениями: целиком забранные — всем объёмом ({n(takenPlan.stats.volume)}), частично или двумя тендерами — суммой без объёма ({n(takenPlan.stats.money)}); тендеров {n(takenPlan.tenders)}, подрядчик — победитель тендера объекта{takenPlan.unsummed ? `; без суммы в файле — ${n(takenPlan.unsummed)} (не распределяются)` : ''}</dd></>}
                {parsed.kp?.qtyByCustomer > 0 && <><dt>Объём</dt><dd>у {parsed.kp.qtyByCustomer} позиций «Кол-во ГП» пусто, сумма в файле посчитана от кол-ва заказчика — объём взят тот же</dd></>}
                {meta.coefficients?.length > 0 && <><dt>Коэффициенты</dt><dd>{parsed.kp?.layout === 'tree' ? 'таблица из контрольных расчётов файла сохранена' : `лист «Коэффициенты» сохранён (${meta.coefficients.length} строк)`}</dd></>}
                {built.mastering?.length > 0 && <><dt>Освоение</dt><dd>{built.mastering.length} списаний станут распределениями</dd></>}
              </dl>
              {current && transfer && (
                <div className="kpe-note-box">
                  Действующая версия «{current.title}» станет прежней (её можно открыть). На новую перейдут отметки: {transfer.marks}, распределения: {transfer.allocs}
                  {transfer.prices || transfer.pricesLeft ? <>, изменённые цены: {transfer.prices} (новая цена строки останется в силе — при необходимости верните цену файла в режиме «Цены»)</> : null}
                  {(transfer.marksLeft || transfer.allocsLeft || transfer.pricesLeft) ? <> — не найдётся строк для {transfer.marksLeft} отметок{transfer.pricesLeft ? `, ${transfer.allocsLeft} распределений и ${transfer.pricesLeft} цен` : ` и ${transfer.allocsLeft} распределений`}, они останутся у прежней версии</> : null}.
                </div>
              )}
            </div>
          )}
          {built?.error && <div className="kpe-warn">{built.message}</div>}

          {progress && (
            <div className="kpe-progress" role="status">
              {progress.stage === 'rows' && <>Загружаем строки: {progress.done.toLocaleString('ru-RU')} из {progress.total.toLocaleString('ru-RU')}<progress max={progress.total} value={progress.done} /></>}
              {progress.stage === 'file' && <>Сохраняем исходный файл…</>}
              {progress.stage === 'activate' && <>Делаем версию действующей{current ? ' и переносим отметки' : ''}…</>}
              {progress.stage === 'mastering' && <>Переносим списания листа «Освоение»…</>}
              {progress.stage === 'taken' && <>Записываем «забрано» по тендерам…</>}
            </div>
          )}
        </div>
        <footer className="kpe-modal-foot">
          <button type="button" className="kpe-btn" disabled={busy} onClick={onClose}>Отмена</button>
          <button type="button" className="kpe-btn kpe-btn--primary" disabled={busy || reading || !built?.rows?.length} onClick={upload}>
            {busy ? 'Загружаем…' : current ? 'Загрузить новую версию' : 'Загрузить'}
          </button>
        </footer>
      </div>
    </div>
  )
}

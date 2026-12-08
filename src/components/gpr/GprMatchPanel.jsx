// Вкладка «ГПР», окно загрузки новой редакции: сопоставление строк файла со строками действующей редакции (matchRevision, gprModel.js).
// Показывает счётчики по ступеням, новые и пропавшие строки; пары ступени 2, к строке которых привязаны этапы, — «было → станет» с флажком
// подтверждения; несопоставленные прежние строки с этапами — выбор пары из новых строк файла или «Строка пропала». Загрузка идёт, только если
// buildPMap(...).ready (решает окно). decisions: { confirmed: [row_key], manual: { [прежний row_key]: source_id | null } }.
import { useMemo } from 'react'

const GONE = '__gone'
const stageText = (s) => `${s.contract_number || 'договор'} · ${s.counterparty || ''}: ${s.name}`.replace(/ ·\s*:/, ':')
const rowText = (r) => [r.pos_no ? `№ ${r.pos_no}` : '', r.code, r.name].filter(Boolean).join(' ')

export default function GprMatchPanel({ match, decisions, setDecisions, pmap, disabled = false }) {
  const { counts } = match
  const addedOptions = useMemo(() => match.added.slice(0, 300), [match.added])

  const toggleConfirm = (key) => setDecisions((d) => {
    const set = new Set(d.confirmed)
    if (set.has(key)) set.delete(key)
    else set.add(key)
    return { ...d, confirmed: [...set] }
  })
  const choose = (key, value) => setDecisions((d) => {
    const manual = { ...d.manual }
    if (value === '') delete manual[key]
    else manual[key] = value === GONE ? null : value
    return { ...d, manual }
  })

  return (
    <div className="gpr-match" data-match-ready={pmap.ready ? '1' : '0'}>
      <p className="gpr-match-counts" role="status">
        Сопоставлено строк: <b>{counts.matched}</b> из {counts.prevTotal} прежних
        (по ID строки — {counts.step0}, по коду и наименованию — {counts.step1}, по коду и похожему наименованию — {counts.step2});
        новых строк: <b>{counts.added}</b>; пропавших: <b>{counts.removed}</b>.
      </p>
      {match.passportStatus === 'mismatch' && (
        <p className="gpr-note gpr-note--warn">Паспорт выгрузки не совпал ({match.passportProblems.join(', ')}): ID строк из файла не используются, сопоставление идёт по коду и наименованию.</p>
      )}
      {match.step2Skipped > 0 && <p className="gpr-muted">Строк, которые не сопоставлялись по похожим наименованиям из-за объёма: {match.step2Skipped}; они в «новых» и «пропавших».</p>}

      {match.confirm.length > 0 && (
        <section aria-label="Пары, требующие подтверждения">
          <h4 className="gpr-info-title">Подтвердите пары: к прежней строке привязаны этапы подрядчиков</h4>
          <ul className="gpr-match-list">
            {match.confirm.map((p) => (
              <li key={p.row_key} data-pair={p.row_key}>
                <label className="gpr-radio">
                  <input type="checkbox" disabled={disabled} checked={decisions.confirmed.includes(p.row_key)} onChange={() => toggleConfirm(p.row_key)} />
                  <span>
                    {p.prevCode ? `${p.prevCode}: ` : ''}было «{p.prevName}» → станет «{p.keepsPrevName ? p.prevName : p.newName}»
                    {p.keepsPrevName ? <> <span className="gpr-chip">наименование останется уточнённым</span> (в файле: «{p.newName}»)</> : null}
                    <span className="gpr-muted"> · похожесть {Math.round(p.similarity * 100)} %</span>
                  </span>
                </label>
                <div className="gpr-muted">Этапы: {p.stages.map(stageText).join('; ')}</div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {match.orphans.length > 0 && (
        <section aria-label="Строки с этапами без пары">
          <h4 className="gpr-info-title">Строки, у которых этапы остались без пары</h4>
          <ul className="gpr-match-list">
            {match.orphans.map((o) => {
              const value = o.row_key in decisions.manual ? (decisions.manual[o.row_key] == null ? GONE : decisions.manual[o.row_key]) : ''
              return (
                <li key={o.row_key} data-orphan={o.row_key}>
                  <div><b>{rowText(o)}</b> <span className="gpr-muted">· этапов: {o.stages.length} ({o.stages.map(stageText).join('; ')})</span></div>
                  <select className="gpr-field" aria-label={`Пара для строки ${rowText(o)}`} disabled={disabled} value={value} onChange={(e) => choose(o.row_key, e.target.value)}>
                    <option value="">Выберите…</option>
                    <option value={GONE}>Строка пропала (этапы останутся без строки)</option>
                    {o.suggestions.length > 0 && (
                      <optgroup label="Новые строки с тем же кодом">
                        {o.suggestions.map((n) => <option key={n.source_id} value={n.source_id}>{rowText(n)}</option>)}
                      </optgroup>
                    )}
                    <optgroup label="Другие новые строки">
                      {addedOptions.filter((n) => !o.suggestions.some((s) => s.source_id === n.source_id)).map((n) => <option key={n.source_id} value={n.source_id}>{rowText(n)}</option>)}
                    </optgroup>
                  </select>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {pmap.errors.map((t) => <p key={t} className="gpr-error" role="alert">{t}</p>)}
      {!pmap.ready && !pmap.errors.length && (
        <p className="gpr-muted" role="status">Загрузка станет доступна, когда решены все пары: подтверждено {decisions.confirmed.length} из {match.confirm.length}, выбрано {match.orphans.length - pmap.pending.orphans.length} из {match.orphans.length}.</p>
      )}
    </div>
  )
}

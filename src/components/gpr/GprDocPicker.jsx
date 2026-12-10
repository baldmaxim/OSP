// Вкладка «ГПР», окна правки: выбор документа карточки или новый файл. kind: 'sheets' — документ с листами графика (+ нумерация листов),
// 'basis' — ДС-основание. Новый файл становится документом карточки при отправке окна (gprEdit.createCardDocument: тот же путь, что во вкладке
// «Документы»): приложение к ДГП (а если ДГП нет — ДГП) либо ДС. Перед этим считается sha256 и ищется такой же файл среди файлов объекта: повтор
// подписанного файла документа карточки — копию не создаём, предлагаем выбрать этот документ; повтор в другом месте — сообщение и можно загрузить копию.
// Состояние (value) хранит окно; set(patch | fn(value) → patch) обновляет его. Причины, мешающие продолжить, — pickerProblem (gprEditModel.js).
import { useRef, useState } from 'react'
import { basisDocChoices, defaultFirstPage, newDocTarget, sheetDocChoices } from './gprEditModel'
import { findDuplicates } from './gprFiles'

export const initialSheetChoice = (hasSheets, sheetNumbers = []) => ({
  mode: hasSheets ? 'files' : 'none', docId: '', numbering: 'document', firstPage: String(defaultFirstPage(sheetNumbers)),
  file: null, name: '', number: '', date: '', dup: null,
})
export const initialBasisChoice = (hasDocs) => ({ mode: hasDocs ? 'existing' : 'new', docId: '', file: null, name: '', number: '', date: '', dup: null })

function Duplicates({ dup, onPick }) {
  if (!dup || dup.state === 'idle') return null
  if (dup.state === 'checking') return <p className="gpr-muted" role="status">Проверяем, нет ли такого файла в карточке…</p>
  if (dup.state === 'error') return <p className="gpr-muted" role="status">Повторы не проверены: {dup.text}</p>
  // Несколько файлов в одном месте («листах ГПР») — одно сообщение.
  const seen = new Set()
  const items = dup.items.filter((item) => {
    const key = `${item.kind}:${item.doc?.id || item.where}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return items.map((item) => (
    <p key={`${item.kind}:${item.doc?.id || item.where}`} className={`gpr-note${item.kind === 'doc' ? ' gpr-note--warn' : ''}`} data-dup={item.kind}>
      Такой файл уже есть в {item.where}.{' '}
      {item.kind === 'doc'
        ? <button type="button" className="gpr-link" onClick={() => onPick(item.doc)}>Выбрать этот документ</button>
        : 'Можно загрузить копию.'}
    </p>
  ))
}

// filesSlot — свой выбор «листы файлами» (окно смены документа листов); без него вариант «Листы из файла графика» показывается при hasSheets.
export default function GprDocPicker({ kind, docs, value, set, objectId, contractIds = [], contractLabels, hasSheets = false, filesSlot = null, disabled = false }) {
  const sheets = kind === 'sheets'
  const choices = sheets ? sheetDocChoices(docs) : basisDocChoices(docs)
  const docMode = sheets ? 'doc' : 'existing'
  const seq = useRef(0)

  // Новый файл выбран — ищем повторы; ответ принимается, только если файл не успели сменить.
  const pickFile = async (file) => {
    const id = ++seq.current
    set({ file, dup: file ? { state: 'checking' } : null })
    if (!file) return
    try {
      const res = await findDuplicates({ objectId, file, docs, kind, contractIds, contractLabels })
      if (id === seq.current) set({ dup: { state: 'done', items: res.items } })
    } catch (e) {
      if (id === seq.current) set({ dup: { state: 'error', text: e.message || 'не удалось' } })
    }
  }
  const useExisting = (doc) => { seq.current += 1; set({ mode: docMode, docId: doc.id, file: null, dup: null }) }

  const numbering = (
    <fieldset className="gpr-fieldset" disabled={disabled}>
      <legend>Нумерация листов</legend>
      <label className="gpr-radio"><input type="radio" name={`num-${kind}`} checked={value.numbering !== 'offset'} onChange={() => set({ numbering: 'document' })} /> Полный ДГП — страницы как в документе</label>
      <label className="gpr-radio"><input type="radio" name={`num-${kind}`} checked={value.numbering === 'offset'} onChange={() => set({ numbering: 'offset' })} /> Отдельный файл приложения — первая страница = N</label>
      {value.numbering === 'offset' && (
        <label className="gpr-field-label">N (лист, с которого начинается файл)
          <input className="gpr-field gpr-field--short" type="number" min="1" value={value.firstPage} onChange={(e) => set({ firstPage: e.target.value })} />
        </label>
      )}
    </fieldset>
  )

  const newFields = (
    <div className="gpr-form-grid">
      <label className="gpr-field-label">{sheets ? 'Файл приложения (PDF)' : 'Файл ДС'}
        <input className="gpr-field" type="file" accept=".pdf,application/pdf" onChange={(e) => pickFile(e.target.files?.[0] || null)} />
      </label>
      <label className="gpr-field-label">Наименование{sheets && !(docs || []).some((d) => d.document_type === 'general_contract') ? ' *' : ''}
        <input className="gpr-field" type="text" value={value.name} placeholder={sheets ? 'График строительных работ' : 'ДС № …'} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <label className="gpr-field-label">{sheets ? '№ приложения' : '№ ДС *'}
        <input className="gpr-field" type="text" value={value.number} onChange={(e) => set({ number: e.target.value })} />
      </label>
      {(!sheets || !(docs || []).some((d) => d.document_type === 'general_contract')) && (
        <label className="gpr-field-label">{sheets ? 'Дата' : 'Дата ДС *'}
          <input className="gpr-field" type="date" value={value.date} onChange={(e) => set({ date: e.target.value })} />
        </label>
      )}
    </div>
  )

  return (
    <fieldset className="gpr-fieldset gpr-picker" disabled={disabled} data-picker={kind}>
      <legend>{sheets ? 'Документ с листами графика' : 'Основание: дополнительное соглашение'}</legend>
      <label className="gpr-radio">
        <input type="radio" name={`mode-${kind}`} checked={value.mode === docMode} onChange={() => set({ mode: docMode })} /> Документ карточки
      </label>
      {value.mode === docMode && (
        <select className="gpr-field" aria-label={sheets ? 'Документ карточки с листами' : 'ДС из документов карточки'} value={value.docId} onChange={(e) => set({ docId: e.target.value })}>
          <option value="">{choices.length ? 'Выберите документ…' : 'В карточке нет подходящих документов'}</option>
          {choices.map((c) => <option key={c.doc.id} value={c.doc.id} disabled={Boolean(c.problem)}>{c.label}{c.problem ? ` — ${c.problem}` : ''}</option>)}
        </select>
      )}
      <label className="gpr-radio">
        <input type="radio" name={`mode-${kind}`} checked={value.mode === 'new'} onChange={() => set({ mode: 'new' })} /> Приложить новый файл{' '}
        <span className="gpr-muted">(в «Документах» появится: {newDocTarget(kind, docs)})</span>
      </label>
      {value.mode === 'new' && <>{newFields}<Duplicates dup={value.dup} onPick={useExisting} /></>}
      {sheets && (hasSheets || filesSlot) && (
        <label className="gpr-radio">
          <input type="radio" name={`mode-${kind}`} checked={value.mode === 'files'} onChange={() => set({ mode: 'files' })} /> {filesSlot ? 'Листы файлами' : 'Листы из файла графика'}{' '}
          <span className="gpr-muted">(загрузятся файлами объекта, в «Документах» не появятся)</span>
        </label>
      )}
      {sheets && filesSlot && value.mode === 'files' && filesSlot}
      {sheets && (
        <label className="gpr-radio">
          <input type="radio" name={`mode-${kind}`} checked={value.mode === 'none'} onChange={() => set({ mode: 'none' })} /> Без листов
        </label>
      )}
      {sheets && (value.mode === 'doc' || value.mode === 'new') && numbering}
    </fieldset>
  )
}

// Состояние выбора в окне: [value, set]; set принимает часть полей или функцию (value → часть полей) — ответы проверки повторов не затирают ввод.
export function useChoice(initial) {
  const [value, setValue] = useState(initial)
  const set = (patch) => setValue((v) => ({ ...v, ...(typeof patch === 'function' ? patch(v) : patch) }))
  return [value, set]
}

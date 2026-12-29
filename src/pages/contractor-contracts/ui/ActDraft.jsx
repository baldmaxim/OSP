// Черновик акта — устройство «Отправки КП»: шаги показывают состояние, действие текущего шага — в строке сводки, ниже
// инструменты и таблица. Изменение объёмов или периода сбрасывает сформированные КС-2 и КС-3 (это делает хранилище).
import { useDeferredValue, useMemo, useRef, useState } from 'react'
import { IconFileDown, IconTrash, IconUpload } from '../../../components/icons/ActionIcons'
import VorSearch from '../../../components/vor-table/VorSearch'
import { FieldList } from '../../../shared/ui/field-list'
import { IconAction } from '../../../shared/ui/icon-action'
import { currencySymbol } from '../../../utils/estimateImport'
import { pluralRu } from '../../../utils/tenderScreenModel'
import { actTitle, checkAct, formName, periodsFor, scanMarks, signedChange } from '../model/contracts'
import { money, parseQty, periodLabel } from '../model/format'
import {
  MAX_FILE_MB, addActFiles, deleteAct, formAct, presentAct, removeActFile, setActInput, setActPeriod, setActQty,
} from '../model/store'
import { saveKs2, saveKs2Template, saveKs3 } from '../model/xlsx'
import ActImportDialog from './ActImportDialog'
import { vatSums } from './ActView'
import { contractLink, useGo } from './links'
import {
  Block, Chip, ConfirmDialog, DocHead, FilePicker, Files, FilterChip, Saved, StepAction, Steps, SummaryBand, ToolButton, Tools, asFileRow,
  gapShort, moneyTitle, saveFileRow, totalsHint, useExport, useFolds, withNow,
} from './parts'
import QtyTable from './QtyTable'
import { searchRows, treeRows } from './rows'

const SCANS = '.pdf,.jpg,.jpeg,.png'
// Цвета столбцов сводки: без НДС, НДС, всего.
const SUM_CLASS = { net: 'material', vat: 'work', gross: 'total' }
const OPEN = { isOpen: () => true }
const positions = (n) => `${n} ${pluralRu(n, 'позиция', 'позиции', 'позиций')}`

export default function ActDraft({ contract, derived, act, organization }) {
  const go = useGo()
  const folds = useFolds(() => true)
  const [query, setQuery] = useState('')
  const [only, setOnly] = useState('')
  const [dialog, setDialog] = useState('')
  const [refused, setRefused] = useState([])
  const [run, exportError] = useExport()
  const search = useDeferredValue(query)
  const pinned = useRef(new Set()) // строки отбора не пропадают, пока в них вводят
  const id = contract.id
  const n = act.number

  const check = useMemo(() => checkAct(derived, act), [derived, act])
  const wrong = check.over.length + check.bad.length
  let hint = check.count ? '' : 'Введите объёмы за период'
  if (check.bad.length) hint = 'Исправьте объёмы: в поле не число'
  if (check.over.length) hint = 'Исправьте объёмы больше ПДЦ'
  const scans = act.files.length
  const marks = useMemo(() => scanMarks(act), [act]) // чем черновик отличается от подписанного каждым сканом
  const change = signedChange(marks, true)
  const steps = withNow([
    {
      key: 'qty', title: 'Внести объёмы', done: !hint, warn: wrong > 0,
      note: [check.over.length && `больше ПДЦ: ${check.over.length}`, check.bad.length && `не число: ${check.bad.length}`].filter(Boolean).join(', ') || positions(check.count),
    },
    { key: 'forms', title: 'Сформировать КС-2 и КС-3', done: act.formed, note: act.formed ? 'файлы готовы' : 'кнопкой в строке акта' },
    // Правка сбрасывает формы, но приложенное остаётся приложенным: шаг с отметкой выполнен и предупреждает.
    {
      key: 'scans', title: 'Приложить подписанные сканы', done: scans > 0 && (act.formed || !!change), warn: !!change,
      note: change || (scans ? `файлов: ${scans}` : 'PDF или фото'),
    },
    { key: 'send', title: 'Предъявить', done: false, note: 'акт станет доступен СУ-10' },
  ])
  const pickScans = (label, className) => (
    <FilePicker accept={SCANS} multiple label="Подписанные сканы КС-2 и КС-3" className={className} onFiles={(files) => setRefused(addActFiles(id, n, files))}>
      <IconUpload size={14} />{label}
    </FilePicker>
  )
  let action = <StepAction onClick={() => setDialog('send')}>Предъявить</StepAction>
  if (!act.formed || hint) action = <StepAction hint={hint} onClick={() => formAct(id, n)}>Сформировать КС-2 и КС-3</StepAction>
  else if (!scans) action = <span className="kp-confirm">{pickScans('Приложить сканы')}</span>

  // Строки отбора. Без отбора список не зависит от введённого: на большой ПДЦ он не строится заново на каждую клавишу.
  const marked = only === 'wrong' ? check : null
  const typed = only === 'filled' ? act.input : null
  const unfolded = !!only || !!search.trim()
  const tree = useMemo(() => {
    let found = []
    if (marked) found = [...marked.over, ...marked.bad]
    if (typed) found = Object.keys(typed).filter((rowId) => parseQty(typed[rowId]) > 0)
    const extra = new Set(found)
    return treeRows(derived.parts, {
      folds: unfolded ? OPEN : folds, keep: only ? (r) => pinned.current.has(r.id) || extra.has(r.id) : undefined,
    })
  }, [derived.parts, folds, unfolded, only, marked, typed])
  const rows = useMemo(() => searchRows(tree, search, ({ r }) => `${r.code} ${r.name}`), [tree, search])
  const pick = (key) => (on) => {
    const filled = () => Object.keys(act.input).filter((rowId) => parseQty(act.input[rowId]) > 0)
    pinned.current = new Set(on ? (key === 'filled' ? filled() : [...check.over, ...check.bad]) : [])
    setOnly(on ? key : '')
  }

  const unit = currencySymbol(contract.currency)
  const sums = vatSums(check.total)
  const files = [
    ...(act.formed ? [
      { id: 'ks2', file_name: formName('КС-2', act), save: () => saveKs2(contract, derived, act, organization) },
      { id: 'ks3', file_name: formName('КС-3', act), save: () => saveKs3(contract, derived, act, organization) },
    ] : []),
    ...act.files.map((item, i) => asFileRow(item, () => removeActFile(id, n, item.id), marks[i])),
  ]

  return (
    <div className="bid-ws">
      <DocHead back={contractLink(id, { view: 'acts' })} backLabel="Акты КС" title={actTitle(act)} chip={<Chip label="Черновик" cls="is-wait" />}>
        <Saved text={`Черновик сохранён · ${act.savedAt.slice(11)}`} />
        <IconAction label={`Удалить черновик акта № ${n}`} title="Удалить черновик" tone="danger" icon={<IconTrash size={16} />} onClick={() => setDialog('delete')} />
      </DocHead>
      {contract.gaps.length > 0 && <p className="ctp-note is-warn ccn-act-note" role="note">{gapShort(contract)}</p>}
      <Steps label="Как предъявить акт" steps={steps} action={action} />
      <SummaryBand
        label="Сводка акта" actionWidth="13.5rem" action={action}
        title={(
          <label className="ccn-period">Акт за
            <select value={act.periodFrom.slice(0, 7)} aria-label="Отчётный период" onChange={(e) => setActPeriod(id, n, e.target.value)}>
              {periodsFor(contract, derived, act).map((p) => <option key={p} value={p}>{periodLabel(p)}</option>)}
            </select>
          </label>
        )}
        sums={[
          { key: 'count', label: 'позиций', value: check.count },
          ...sums.map(({ key, name }) => ({ key: SUM_CLASS[key], label: moneyTitle(name, null, contract.currency), value: money(check.total[key]), title: totalsHint(check.total) })),
        ]}
      />
      {refused.length > 0 && <p className="ctp-note is-warn ccn-act-note" role="alert">Не приложены — больше {MAX_FILE_MB} МБ: {refused.join(', ')}.</p>}
      {exportError}
      {files.length > 0 && (
        <Block id="act-files" title="Документы акта" count={String(files.length)}>
          <Files label="Документы акта" files={files} onDownload={(file) => (file.save ? run(file.save) : saveFileRow(file))} />
          {scans > 0 && <div className="ccn-more">{pickScans('Добавить скан', 'ctp-dl')}</div>}
        </Block>
      )}
      <Tools>
        <VorSearch value={query} onChange={setQuery} label="Работа, №" />
        <FilterChip on={only === 'filled'} onChange={pick('filled')} count={check.count}>С объёмом</FilterChip>
        {(wrong > 0 || only === 'wrong') && (
          <FilterChip tone="is-missing" on={only === 'wrong'} onChange={pick('wrong')} count={wrong}>{check.bad.length ? 'С ошибкой' : 'Больше ПДЦ'}</FilterChip>
        )}
        <span className="ccn-tools-end">
          <ToolButton onClick={() => setDialog('clear')} disabled={!Object.values(act.input).some(Boolean)}>Очистить объёмы</ToolButton>
          <ToolButton icon={<IconFileDown size={14} />} onClick={() => run(() => saveKs2Template(contract, derived, act))} title="Пустая КС-2 с позициями и остатками ПДЦ">Шаблон КС-2</ToolButton>
          <ToolButton icon={<IconUpload size={14} />} onClick={() => setDialog('import')} title="Загрузить КС-2 в Excel: строки встанут к позициям ПДЦ">Загрузить КС-2</ToolButton>
        </span>
      </Tools>
      <QtyTable derived={derived} doc={act} kind="act" rows={rows} onToggle={folds.toggle} onChange={(rowId, text) => setActQty(id, n, rowId, text)} />

      {dialog === 'import' && (
        <ActImportDialog contract={contract} derived={derived} act={act} onClose={() => setDialog('')} onApply={(input) => { setActInput(id, n, input); setDialog('') }} />
      )}
      {dialog === 'clear' && (
        <ConfirmDialog title="Очистить объёмы за период?" confirm="Очистить" danger onClose={() => setDialog('')} onConfirm={() => { setActInput(id, n, {}); setDialog('') }}>
          <p>Введённые количества по всем позициям акта № {n} будут стёрты.</p>
        </ConfirmDialog>
      )}
      {dialog === 'delete' && (
        <ConfirmDialog title={`Удалить черновик акта № ${n}?`} confirm="Удалить" danger onClose={() => setDialog('')}
          onConfirm={() => { deleteAct(id, n); go({ contract: id, view: 'acts' }, true) }}>
          <p>Объёмы и приложенные сканы черновика будут удалены.</p>
        </ConfirmDialog>
      )}
      {dialog === 'send' && (
        <ConfirmDialog title={`Предъявить акт № ${n}?`} confirm="Предъявить" onClose={() => setDialog('')}
          onConfirm={() => { presentAct(id, n, derived.actLines(act)); setDialog('') }}>
          <FieldList fields={[
            { label: 'Период', value: periodLabel(act.periodFrom) },
            { label: 'Позиций', value: check.count },
            ...sums.map(({ key, name }) => ({ label: name, value: `${money(check.total[key])} ${unit}` })),
            { label: 'Подписанные сканы', value: act.files.map((item) => item.name).join(', '), multiline: true },
          ]} />
          {change && (
            <div className="ctp-note is-warn ccn-stale-note" role="note">
              {act.files.map((item, i) => {
                const text = signedChange([marks[i]])
                return text && <div key={item.id}>{item.name} — {text}.</div>
              })}
            </div>
          )}
          <p className="cab-muted">После предъявления изменить объёмы нельзя.</p>
        </ConfirmDialog>
      )}
    </div>
  )
}

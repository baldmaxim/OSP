// Черновик заявки. Короткое — сверху (способ, поставка), длинная таблица материалов — внизу; действие — в строке сводки и в
// панели шагов на телефоне. «Отправить» делает снимок строк, дальше заявка не меняется.
import { useDeferredValue, useMemo, useState } from 'react'
import { IconTrash, IconUpload } from '../../../components/icons/ActionIcons'
import VorSearch from '../../../components/vor-table/VorSearch'
import { FieldList } from '../../../shared/ui/field-list'
import { IconAction } from '../../../shared/ui/icon-action'
import { currencySymbol } from '../../../utils/estimateImport'
import { pluralRu } from '../../../utils/tenderScreenModel'
import { WAYS, checkRequest, requestMissing, requestTitle } from '../model/contracts'
import { money, parseQty } from '../model/format'
import { MAX_FILE_MB, addRequestFiles, deleteRequest, removeRequestFile, sendRequest, setRequestField, setRequestQty, setRequestWay } from '../model/store'
import { contractLink, useGo } from './links'
import { Chip, ConfirmDialog, DocHead, FilePicker, Files, FilterChip, Saved, StepAction, Steps, SummaryBand, Tools, asFileRow, moneyTitle, saveFileRow, totalsHint, useFolds, vatWords, withNow } from './parts'
import QtyTable from './QtyTable'
import { searchRows, treeRows } from './rows'

// Суммы заявок — в режиме цен договора; части с разными режимами НДС складываются только без НДС.
export const requestSums = ({ pdc }) => (pdc.mode === 'mixed'
  ? { mode: 'without', of: (totals) => totals.net }
  : { mode: pdc.mode, of: (totals) => totals.own })

export default function RequestDraft({ contract, derived, request }) {
  const go = useGo()
  const folds = useFolds(() => true)
  const [query, setQuery] = useState('')
  // Отбор «В заявке» и «Больше ПДЦ» держит строки, выбранные при включении: иначе строка пропадала бы из-под курсора на правке.
  const [filter, setFilter] = useState(null) // { key, ids }
  const [dialog, setDialog] = useState('')
  const [refused, setRefused] = useState([])
  const search = useDeferredValue(query)
  const { id, currency } = contract
  const { number, way, fields, input, files } = request

  const check = checkRequest(derived, request)
  const wrong = check.over.length + check.bad.length
  const missing = requestMissing(request)
  const rp = way === 'rp'
  const count = `${check.count} ${pluralRu(check.count, 'материал', 'материала', 'материалов')}`
  const hint = !way ? 'Выберите способ'
    : missing.length ? `Заполните: ${missing.join(', ')}`
      : check.bad.length ? 'Исправьте количество: нужно число'
        : check.over.length ? 'Исправьте количество больше ПДЦ'
          : check.count ? '' : 'Укажите количество материалов'
  const steps = withNow([
    { key: 'way', title: 'Выбрать способ', done: !!way, note: way ? WAYS[way].short : 'по РП или силами СУ-10' },
    { key: 'supply', title: way === 'su10' || !way ? 'Указать поставку' : 'Указать счёт поставщика', done: !!way && !missing.length, note: !way ? 'после выбора способа' : missing.length ? `осталось: ${missing.length}` : 'заполнено' },
    { key: 'qty', title: 'Указать количество', done: check.count > 0 && !wrong, warn: wrong > 0, note: wrong ? [check.over.length && `больше ПДЦ: ${check.over.length}`, check.bad.length && `не число: ${check.bad.length}`].filter(Boolean).join(', ') : count },
    { key: 'send', title: 'Отправить', done: false, note: 'кнопкой в строке заявки' },
  ])
  const action = <StepAction hint={hint} onClick={() => setDialog('send')}>Отправить заявку</StepAction>

  const sums = requestSums(derived)
  const total = sums.of(check.total)
  const priceTitle = moneyTitle('По ценам ПДЦ', sums.mode, currency)

  const field = (key, label, { type = 'text', required, wide, options, decimal } = {}) => {
    const value = fields[key] || ''
    const common = {
      value, onChange: (e) => setRequestField(id, number, key, e.target.value), 'aria-required': required || undefined,
      'aria-invalid': (decimal && value && !(parseQty(value) > 0)) || undefined,
    }
    return (
      <label className={wide ? 'is-wide' : undefined}>
        <span>{label}{required && <i aria-hidden="true"> *</i>}</span>
        {options
          ? <select {...common}><option value="">Не указаны</option>{options.map((o) => <option key={o}>{o}</option>)}</select>
          : <input type={type} inputMode={decimal ? 'decimal' : undefined} {...common} />}
      </label>
    )
  }

  const materials = useMemo(() => derived.parts.flatMap((part) => part.rows).filter((r) => r.hasMaterial), [derived.parts])
  const who = filter?.key || ''
  const pick = (key) => (on) => {
    const ids = key === 'filled' ? Object.keys(input).filter((rowId) => input[rowId]) : key === 'wrong' ? [...check.over, ...check.bad] : null
    setFilter(on ? { key, ids: ids && new Set(ids) } : null)
  }
  const searching = !!search.trim() || !!filter
  const tree = useMemo(() => treeRows(derived.parts, {
    folds: searching ? { isOpen: () => true } : folds,
    keep: (r) => r.hasMaterial && (!filter || (filter.ids ? filter.ids.has(r.id) : (filter.key === 'dm') === r.dm)),
  }), [derived.parts, searching, folds, filter])
  const rows = useMemo(() => searchRows(tree, search, ({ r }) => `${r.code} ${r.material} ${r.name}`), [tree, search])

  const attach = (list) => setRefused(addRequestFiles(id, number, list))
  const remove = () => {
    deleteRequest(id, number)
    go({ contract: id, view: 'requests' }, true)
  }
  const send = () => {
    sendRequest(id, number, derived.requestLines(request))
    setDialog('')
  }

  return (
    <div className="bid-ws">
      <DocHead back={contractLink(id, { view: 'requests' })} backLabel="Заявки" title={requestTitle(request)} chip={<Chip label="Черновик" cls="is-wait" />}>
        <Saved text={`Черновик сохранён · ${request.savedAt.slice(11)}`} />
        <IconAction label={`Удалить черновик заявки № ${number}`} title="Удалить черновик" tone="danger" icon={<IconTrash size={16} />} onClick={() => setDialog('delete')} />
      </DocHead>
      <Steps label="Как отправить заявку" steps={steps} action={action} />
      <SummaryBand title="Заявка на материалы" label="Сводка заявки" actionWidth="10.5rem" action={action}
        sums={[
          { key: 'count', label: 'материалов', value: check.count },
          { key: 'total', label: priceTitle, value: money(total), title: totalsHint(check.total) },
        ]} />
      <div className="ccn-ways" role="radiogroup" aria-label="Способ">
        {Object.entries(WAYS).map(([key, item]) => (
          <label key={key} className={way === key ? 'is-on' : undefined}>
            <input type="radio" name="way" checked={way === key} onChange={() => setRequestWay(id, number, key)} />
            <span><b>{item.title}</b><small>{item.text}</small></span>
          </label>
        ))}
      </div>
      {way && (
        <section className="ccn-form" aria-label={rp ? 'Поставщик и счёт' : 'Поставка'}>
          {rp ? (
            <>
              {field('supplier', 'Поставщик', { required: true })}{field('inn', 'ИНН поставщика')}{field('invoice', '№ счёта', { required: true })}{field('invoiceDate', 'Дата счёта', { type: 'date' })}
              {field('invoiceSum', `Сумма счёта с НДС, ${currencySymbol(currency)}`, { required: true, decimal: true })}{field('payTo', 'Оплатить до', { type: 'date' })}
              {field('shipping', 'Условия отгрузки', { options: ['Доставка поставщиком', 'Самовывоз'] })}{field('place', 'Место поставки')}
              <div className="ccn-form-files">
                {files.length > 0 && <Files label="Счёт поставщика" files={files.map((f) => asFileRow(f, () => removeRequestFile(id, number, f.id)))} onDownload={saveFileRow} />}
                <FilePicker accept=".pdf,.jpg,.jpeg,.png" multiple label="Счёт поставщика" className="ctp-dl" onFiles={attach}>
                  <IconUpload size={14} />{files.length ? 'Добавить файл' : 'Приложить счёт *'}
                </FilePicker>
                {refused.length > 0 && <p className="ctp-note is-warn" role="alert">Не приложено — файл больше {MAX_FILE_MB} МБ: {refused.join(', ')}.</p>}
              </div>
            </>
          ) : <>{field('due', 'Поставка к', { type: 'date', required: true })}{field('place', 'Место поставки', { required: true })}{field('note', 'Комментарий', { wide: true })}</>}
        </section>
      )}
      <Tools>
        <VorSearch value={query} onChange={setQuery} label="Материал, №" />
        <FilterChip on={who === 'own'} onChange={pick('own')} count={materials.filter((r) => !r.dm).length}>Подрядчика</FilterChip>
        <FilterChip on={who === 'dm'} onChange={pick('dm')} count={materials.filter((r) => r.dm).length}>Давальческие</FilterChip>
        <FilterChip on={who === 'filled'} onChange={pick('filled')} count={check.count}>В заявке</FilterChip>
        {(wrong > 0 || who === 'wrong') && <FilterChip tone="is-missing" on={who === 'wrong'} onChange={pick('wrong')} count={wrong} title="Больше, чем по ПДЦ, или не число">Больше ПДЦ</FilterChip>}
      </Tools>
      <QtyTable derived={derived} doc={request} kind="request" rows={rows} onToggle={folds.toggle} onChange={(rowId, text) => setRequestQty(id, number, rowId, text)} />
      {dialog === 'delete' && (
        <ConfirmDialog title={`Удалить черновик заявки № ${number}?`} confirm="Удалить" danger onClose={() => setDialog('')} onConfirm={remove}>
          <p>Количества, сведения о поставке и файлы черновика будут удалены.</p>
        </ConfirmDialog>
      )}
      {dialog === 'send' && (
        <ConfirmDialog title={`Отправить заявку № ${number}?`} confirm="Отправить" onClose={() => setDialog('')} onConfirm={send}>
          <FieldList fields={[
            { label: 'Способ', value: WAYS[way].title },
            { label: 'Материалов', value: check.count },
            { label: 'По ценам ПДЦ', value: `${money(total)} ${currencySymbol(currency)} ${vatWords(sums.mode)}` },
            rp ? { label: 'Счёт', value: `№ ${fields.invoice}, ${fields.supplier}` } : { label: 'Место поставки', value: fields.place },
          ]} />
          <p className="cab-muted">После отправки изменить заявку нельзя.</p>
        </ConfirmDialog>
      )}
    </div>
  )
}

// Таблица живой ВОР на общей основе (components/vor-table): колонки, сметные цены по праву, поиск и свёртывание. «Изменения» —
// всегда последняя колонка. Сметные поля появляются, только когда карточка передала prices (право и свежий подтверждённый состав).
import { useMemo, useState } from 'react'
import VorTable, { VOR_PHONE_QUERY } from '../../vor-table/VorTable'
import VorSearch from '../../vor-table/VorSearch'
import { filterVorRows, nameMatches, searchWords } from '../../vor-table/vorRows'
import { useMediaQuery } from '../../../hooks/useMediaQuery'
import { buildLiveVorRows, foldLiveVorRows, isLiveChange } from '../../../utils/liveVorView'
import { ChangeValues, num, plural, stateLabels } from './liveVorText'

const HEAD = [
  { key: 'num', title: '№ п/п', width: 4.5, pin: 'left', mobile: 'num' },
  { key: 'code', title: 'КОД', width: 4.4 },
  { key: 'type', title: 'Тип', width: 5.2 },
  { key: 'name', title: 'Наименование затрат', pin: 'left', offset: 4.5, align: 'left', mobile: 'name' },
  { key: 'comment', title: 'Комментарий контрагента', width: 8.4 },
  { key: 'unit', title: 'Ед. изм.', width: 4.2, mobile: 'sub' },
  { key: 'volume', title: 'Объём по виду работ / материалов', width: 7.6, align: 'num', mobile: 'sub' },
  { key: 'ratio', title: 'Коэф. расхода по материалу', width: 6, align: 'num' },
  { key: 'rd', title: 'Шифр РД', width: 5.6 },
]
const PRICES = [
  { key: 'unitPrice', title: 'Сметная цена за ед.', width: 7.4, align: 'num' },
  { key: 'total', title: 'Сметная сумма', width: 8.4, align: 'num' },
]
const TAIL = [
  { key: 'note', title: 'Примечание', width: 8.4, align: 'left' },
  { key: 'mark', title: 'Отметка об изменении', phoneOnly: true, mobile: 'sub' },
  { key: 'location', title: 'Место', phoneOnly: true },
  { key: 'composition', title: 'Состав', phoneOnly: true },
  { key: 'files', title: 'Файлы', phoneOnly: true },
  { key: 'change', title: 'Изменения', width: 11, align: 'left' },
]
const COLUMNS = [...HEAD, ...TAIL]
const PRICED_COLUMNS = [...HEAD, ...PRICES, ...TAIL]
const NOTHING_COLLAPSED = new Set()
const lower = (value) => String(value ?? '').toLowerCase()

function changeMark({ excluded, reason, diff }) {
  if (excluded) return <b>{reason}</b>
  if (!diff) return null
  return <><b>{stateLabels[diff.state] || 'Изменение'}</b>{diff.reordered && diff.state !== 'reordered' && ' · порядок'}</>
}

export default function LiveVorTable({ content, diff, onlyChanges, prices, isBasis = false, isStale = false }) {
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState(NOTHING_COLLAPSED)
  const phone = useMediaQuery(VOR_PHONE_QUERY)
  const all = useMemo(() => buildLiveVorRows(content, diff), [content, diff])
  const words = searchWords(query)
  const filtered = onlyChanges || words.length > 0
  const rows = useMemo(() => {
    if (!filtered) return foldLiveVorRows(all, collapsed)
    const asked = searchWords(query)
    return filterVorRows(all, (row) => (!onlyChanges || isLiveChange(row)) && (!asked.length || nameMatches(row.row.description, asked)))
  }, [all, collapsed, filtered, onlyChanges, query])
  const priceMap = useMemo(() => prices ? {
    works: new Map((prices.works || []).map((p) => [lower(p.itemId), p])),
    materials: new Map((prices.materials || []).map((p) => [`${lower(p.itemId)}:${lower(p.materialId)}`, p])),
  } : null, [prices])
  const sectionKeys = useMemo(() => all.filter((row) => row.kind === 'section' && row.foldKey != null).map((row) => row.foldKey), [all])
  const workCount = content?.rows?.length || 0
  const materialCount = useMemo(() => (content?.rows || []).reduce((n, row) => n + (row.materials?.length || 0), 0), [content])

  const toggle = (key) => setCollapsed((prev) => {
    const next = new Set(prev)
    if (!next.delete(key)) next.add(key)
    return next
  })
  const priceOf = (entry) => (!priceMap || entry.excluded ? null : entry.kind === 'work'
    ? priceMap.works.get(lower(entry.itemId))
    : priceMap.materials.get(`${lower(entry.itemId)}:${lower(entry.row.id)}`))

  const cell = (entry, column) => {
    const { row, kind } = entry
    const work = kind === 'work'
    const printed = (work && row.printed) || {}
    switch (column.key) {
      case 'num': return entry.number ?? '—'
      case 'code': return work ? 'Работа' : 'Мат'
      case 'type': return printed.typeName || '—'
      case 'name': return (
        <>
          {row.description || <span className="vor-empty-label">(пустая строка)</span>}
          {/* Исключённые идут общим списком, без разделов места — оно под названием. */}
          {entry.excluded && printed.locationLabel && <span className="vor-sub">{printed.locationLabel}</span>}
          {!phone && printed.files?.length > 0 && <span className="vor-sub">Файлы: {printed.files.join('; ')}</span>}
          {!phone && printed.composition && <span className="vor-sub">{printed.composition}</span>}
        </>
      )
      case 'unit': return row.unit || '—'
      case 'volume': return num(row.quantity)
      case 'ratio': return work ? '—' : num(row.qtyRatio)
      case 'rd': return work && row.rdCiphers?.length
        ? row.rdCiphers.map((c, i) => <div key={`${c.code}:${i}`}>{c.code}{c.latestDate && <span className="vor-sub">{c.latestDate}</span>}</div>)
        : '—'
      case 'unitPrice': return num(priceOf(entry)?.unitPrice)
      case 'total': return num(priceOf(entry)?.total)
      case 'note': return printed.notes || '—'
      case 'mark': return changeMark(entry)
      case 'location': return (!entry.excluded && printed.locationLabel) || null
      case 'composition': return printed.composition || null
      case 'files': return printed.files?.length ? printed.files.join('; ') : null
      case 'change': return changeMark(entry)
        ? <>{changeMark(entry)}{!entry.excluded && <ChangeValues changes={entry.diff.changes} />}</>
        : '—'
      default: return '—' // комментария контрагента в составе ВОР нет
    }
  }

  const anyCollapsed = sectionKeys.some((key) => collapsed.has(key))
  return <>
    <div className="lv-note">{isBasis ? 'В сохранённом базисе' : isStale ? 'В последнем успешном снимке' : 'В текущем составе'}: <b>{workCount}</b> {plural(workCount, ['работа', 'работы', 'работ'])} · <b>{materialCount}</b> {plural(materialCount, ['материал', 'материала', 'материалов'])}. Разные единицы измерения не складываются.</div>
    {all.length > 0 && <div className="lv-tools">
      <VorSearch value={query} onChange={setQuery} />
      {!filtered && sectionKeys.length > 0 && <button type="button" className="btn-secondary btn-sm"
        onClick={() => setCollapsed(anyCollapsed ? NOTHING_COLLAPSED : new Set(sectionKeys))}>
        {anyCollapsed ? 'Развернуть разделы' : 'Свернуть разделы'}
      </button>}
    </div>}
    {!rows.length
      ? <div className="vor-void">{words.length ? 'Нет позиций по запросу' : onlyChanges ? 'Изменений строк нет.' : 'Текущий состав пуст.'}</div>
      : <VorTable label="Живая ВОР" columns={priceMap ? PRICED_COLUMNS : COLUMNS} rows={rows} cell={cell} group={(row) => row.name} onToggle={toggle} />}
  </>
}

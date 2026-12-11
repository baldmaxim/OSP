import { memo, useMemo, useRef } from 'react'
import { isWorkItem } from '../../../utils/vorMaterials'
import {
  VIRTUALIZE_FROM, fmtNum, fmtMoney, sectionKey, docDividerKey, makeLevelOf,
} from '../../../utils/tenderEstimateView'
import VirtualTableBody from '../../VirtualTableBody'
import { IconFileDown } from '../../icons/ActionIcons'
import DocTree from '../../DocTree'
import { mergeLiveVorTree, liveTreeKey, displayLinkOf } from '../../../utils/estimatLiveUiModel'
import { LiveBadge } from './LiveVorCard'

// Таблица и дерево документов ВОР экрана тендера сотрудника (подвкладка «ВОР»): вынесены из TenderDetailPage — страница держит
// данные и обработчики, разметку отдаёт разделу TenderPackageSection. Поведение прежнее; новое — значок xlsx у каждого ВОР.

// task 348/351: дерево документов ВОР — «Объединённый» + дочерние ВОРы (общий вид DocTree: строка «Объединённого» на всю ширину,
// ВОРы столбиком под ней). У «Объединённого» и у каждого ВОР вплотную справа — значок xlsx.
export const DocTabsTree = memo(function DocTabsTree({ docNames, estimateItems, selected, onSelect, onExport,
  liveSlots = [], selectedSlotId, onSelectSlot, loadedVersions, intervalSec, now }) {
  const rows = useMemo(() => mergeLiveVorTree(docNames, estimateItems, liveSlots), [docNames, estimateItems, liveSlots])
  if (!rows.length) return null
  const xlsx = (doc, label) => onExport && (
    <button type="button" className="doc-tree-addon tsc-xlsx" title={`Скачать ВОР «${label}» (xlsx)`}
      aria-label={`Скачать ВОР «${label}», xlsx`} onClick={() => onExport(doc)}>
      <IconFileDown size={16} />
    </button>
  )
  const selectedKey = selectedSlotId ? liveTreeKey(selectedSlotId) : selected
  return <DocTree label="Документы ВОР" selected={selectedKey} onSelect={key => {
    const row = rows.find(r => r.key === key)
    if (row?.slot) onSelectSlot?.(row.slot.slotId, row.docName)
    else onSelect(key)
  }} parent={{
    label: 'Объединённый ВОР', count: estimateItems.length,
    hint: `состоит из ${docNames.length} ${docNames.length === 1 ? 'документа' : 'документов'}`,
    title: liveSlots.length ? 'Только загруженный текущий состав, без живого источника' : 'Объединённый ВОР — все документы вместе',
    addon: estimateItems.length > 0 ? xlsx('all', 'Объединённый ВОР') : null,
  }} items={rows.map(row => {
    const link = displayLinkOf(row.slot)
    const name = row.slot ? (row.slot.links?.every(l=>l.state==='ended') ? `${row.slot.name} · история связи` : row.slot.name) : row.docName
    return {
      key: row.key, label: name, count: row.count, title: `Открыть ВОР «${name}»`,
      addon: row.docName ? xlsx(row.docName, row.docName) : null,
      meta: row.slot ? <span className="lv-tree-meta"><span>{row.slot.links?.some(l=>l.state!=='ended')?'Живая ВОР':'История связи'}</span>{loadedVersions?.has(row.slot.estimateName) && <span>Вкладка ВОР v{loadedVersions.get(row.slot.estimateName)}</span>}<LiveBadge link={link} intervalSec={intervalSec} now={now}/>{link?.current && link.priceChanged && <span className="lv-badge lv-warn">Сметные цены изменились</span>}</span> : null,
      below: row.slot && link ? <div className="lv-tree-below">EstiMat №{link.sourceVorNo} · {link.source?.name || link.sourceName}
        {link.source?.checkedAt && ` · проверено ${new Date(link.source.checkedAt).toLocaleString('ru-RU')}`}</div> : null,
    }
  })} />
})

// task 260/262: смета с многоуровневой группировкой/сворачиванием (как в Excel)
export const EstimateTable = memo(function EstimateTable({ items, collapsedSections, onToggleSection, onSwitchToDoc, supplyCosts, showSupply = false, hideWorkVolume = false }) {
  const scrollRef = useRef(null)
  const sc = supplyCosts || { leaf: [], unitPrice: [], sectionTotals: new Map(), docTotals: new Map(), grand: 0 }
  // colSpan «средних» колонок (КОД…Объём материалов) для строк-разделов/разделителей.
  const midSpan = hideWorkVolume ? 4 : 5
  const lvlOf = makeLevelOf(items)
  const collapseStack = [] // активные свёрнутые заголовки: их уровни
  // Фабрики строк, а не готовые <tr>: при виртуализации элементы создаются только
  // для окна вокруг вьюпорта (на больших ВОР — десятки строк вместо тысяч).
  const rendered = []
  // task 347: иерархическая нумерация — работы 1, 2, 3…; материалы под ними
  // 1.1, 1.2, 1.3… Разделы/подразделы не считаются. Счётчики инкрементятся
  // в порядке обхода (для всех элементов, видимых или скрытых под свёрнутой
  // секцией) — чтобы нумерация была стабильна при сворачивании.
  let workCount = 0
  let matCount = 0
  // task 350: видимость разделителя документа (если он свёрнут — все items
  // ВОРа до следующего разделителя пропускаются при рендере).
  let docHidden = false
  let docHiddenKey = null
  for (let idx = 0; idx < items.length; idx++) {
    const it = items[idx]

    // task 350: разделитель документа — особая строка, не участвует в section-логике.
    if (it._isDocDivider) {
      // Сброс счётчиков для каждого документа — в исходном виде нумерация
      // должна начинаться с 1 в каждом ВОРе.
      workCount = 0
      matCount = 0
      const dkey = docDividerKey(it._docName)
      docHidden = collapsedSections.has(dkey)
      docHiddenKey = it._docName
      const isDocHidden = docHidden
      rendered.push(() => (
        <tr key={`doc:${it._docName}`} className={`estimate-doc-divider-row${isDocHidden ? ' is-collapsed' : ''}`}>
          <td className="estimate-num">
            <button
              type="button"
              className="estimate-group-toggle estimate-doc-toggle"
              onClick={() => onToggleSection(dkey)}
              title={isDocHidden ? 'Развернуть документ' : 'Свернуть документ'}
              aria-expanded={!isDocHidden}
            >
              {isDocHidden ? '▶' : '▼'}
            </button>
          </td>
          <td colSpan={midSpan}>
            <div className="estimate-doc-divider-content">
              <span className="estimate-doc-divider-eyebrow">ВОР</span>
              <span className="estimate-doc-divider-name">{it._docName}</span>
              <span className="estimate-doc-divider-count">{it._docCount} позиций</span>
              {onSwitchToDoc && (
                <button
                  type="button"
                  className="estimate-doc-divider-link"
                  onClick={() => onSwitchToDoc(it._docName)}
                  title={`Открыть «${it._docName}» отдельно`}
                >Открыть отдельно →</button>
              )}
            </div>
          </td>
          {showSupply && (
            <>
              <td className="estimate-num-cell estimate-supply-total" />
              <td className="estimate-num-cell estimate-supply-total">
                {sc.docTotals.get(it._docName) > 0 ? fmtMoney(sc.docTotals.get(it._docName)) : ''}
              </td>
            </>
          )}
        </tr>
      ))
      // Любые активные section-collapse сбрасываем на границе документа.
      collapseStack.length = 0
      continue
    }

    // Если активный документ свёрнут — пропускаем его items.
    if (docHidden) continue

    const L = lvlOf(it)
    while (collapseStack.length && L <= collapseStack[collapseStack.length - 1]) collapseStack.pop()
    const hidden = collapseStack.length > 0
    const next = items[idx + 1]
    // Игнорируем доку-разделитель при поиске следующего «уровня».
    const isHeader = !!next && !next._isDocDivider && lvlOf(next) > L
    const key = sectionKey(it, idx)
    const collapsed = collapsedSections.has(key)
    // task 428: «пустая» строка ВОР (без наименования) — всегда обычная строка,
    // никогда не секция/заголовок (иначе следующий более глубокий item сделал бы её
    // сворачиваемым заголовком с пустым названием).
    const isEmptyItem = !it.is_section && !String(it.cost_name || '').trim()
    const isSectionLike = !isEmptyItem && (it.is_section || isHeader)

    // Считаем номер заранее — даже для скрытых, чтобы порядок не «прыгал».
    let displayNum = ''
    if (!isSectionLike) {
      if (isWorkItem(it)) {
        workCount++
        matCount = 0
        displayNum = String(workCount)
      } else {
        matCount++
        displayNum = workCount > 0 ? `${workCount}.${matCount}` : String(matCount)
      }
    }

    if (!hidden) {
      const indent = { paddingLeft: `${0.625 + L * 1.1}rem` }
      if (isSectionLike) {
        rendered.push(() => (
          <tr key={it.id || idx} className="estimate-section-row">
            <td className="estimate-num">
              {isHeader && (
                <button
                  type="button"
                  className="estimate-group-toggle"
                  onClick={() => onToggleSection(key)}
                  title={collapsed ? 'Развернуть' : 'Свернуть'}
                  aria-expanded={!collapsed}
                >
                  {collapsed ? '+' : '−'}
                </button>
              )}
            </td>
            <td colSpan={midSpan} style={indent}>{it.cost_name}</td>
            {showSupply && (
              <>
                <td className="estimate-num-cell estimate-supply-total" />
                <td className="estimate-num-cell estimate-supply-total">
                  {sc.sectionTotals.get(key) > 0 ? fmtMoney(sc.sectionTotals.get(key)) : ''}
                </td>
              </>
            )}
          </tr>
        ))
      } else {
        // task 408/409: материал без ЦЕНЫ ЗА ЕД. от снабжения = нерасценён → жёлтая подсветка.
        // Опираемся на unitPrice (а не на итог): итог может быть null из-за отсутствия
        // объёма ВОР, хотя цена снабжения есть — это не «нерасценено».
        const supplyMissing = showSupply && !isWorkItem(it) && sc.unitPrice[idx] == null
        // task 428: строка без наименования — сохранённая «пустая» строка ВОР.
        const isEmptyRow = isEmptyItem
        const rowClass = isEmptyRow ? 'estimate-empty-row' : (supplyMissing ? 'supply-row-missing' : undefined)
        rendered.push(() => (
          <tr key={it.id || idx} className={rowClass}>
            <td className="estimate-num">{displayNum}</td>
            <td>{it.code || '—'}</td>
            <td style={indent}>
              {isEmptyRow ? <span className="estimate-empty-label">(пустая строка)</span> : it.cost_name}
            </td>
            <td>{it.unit || '—'}</td>
            {!hideWorkVolume && <td className="estimate-num-cell">{fmtNum(it.work_volume)}</td>}
            <td className="estimate-num-cell">{fmtNum(it.material_consumption)}</td>
            {showSupply && (
              <>
                <td className={`estimate-num-cell estimate-supply-cell${supplyMissing && !isEmptyRow ? ' supply-price-missing' : ''}`}>
                  {fmtMoney(sc.unitPrice[idx])}
                </td>
                <td className={`estimate-num-cell estimate-supply-cell estimate-supply-total-cell${supplyMissing && !isEmptyRow ? ' supply-price-missing' : ''}`}>
                  {fmtMoney(sc.leaf[idx])}
                </td>
              </>
            )}
          </tr>
        ))
      }
    }
    if (isHeader && collapsed && !hidden) collapseStack.push(L)
  }
  // suppress unused warning
  void docHiddenKey
  // task 410: при большом числе видимых строк виртуализируем <tbody> (в DOM — окно,
  // а не тысячи <tr>). Логика построения строк выше не меняется — окном управляет
  // только VirtualTableBody. Число колонок нужно для colSpan строк-спейсеров.
  const totalCols = 5 + (hideWorkVolume ? 0 : 1) + (showSupply ? 2 : 0)
  const virtualize = rendered.length > VIRTUALIZE_FROM
  return (
    <div ref={scrollRef} className={`table-container${virtualize ? ' table-virtual' : ''}`}>
      <table className="data-table estimate-table">
        <thead>
          <tr>
            <th style={{ width: '64px' }}>№</th>
            <th style={{ width: '110px' }}>КОД</th>
            <th>Наименование затрат</th>
            <th style={{ width: '90px' }}>Ед. изм.</th>
            {!hideWorkVolume && <th style={{ width: '130px' }}>Объём работ</th>}
            <th style={{ width: '130px' }}>Объём материалов</th>
            {showSupply && <th style={{ width: '150px' }}>Цена за ед. от снабжения</th>}
            {showSupply && <th style={{ width: '150px' }}>Итого от снабжения</th>}
          </tr>
        </thead>
        {virtualize
          ? <VirtualTableBody rowCount={rendered.length} renderRow={(i) => rendered[i]()} colSpan={totalCols} scrollRef={scrollRef} rowHeight={48} />
          : <tbody>{rendered.map((row) => row())}</tbody>}
        {showSupply && sc.grand > 0 && (
          <tfoot>
            <tr className="estimate-total-row">
              <td colSpan={hideWorkVolume ? 5 : 6}>Итого от снабжения</td>
              <td className="estimate-num-cell estimate-supply-total" />
              <td className="estimate-num-cell estimate-supply-total">{fmtMoney(sc.grand)}</td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
})

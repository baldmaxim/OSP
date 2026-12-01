import { memo, startTransition, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { IconCheck } from '../icons/ActionIcons'
import { IconClose, IconSearch } from '../icons/ToolbarIcons'
import { formatAmount } from '../../utils/money'
import { AUTO_MIN, LIST_MIN, MATCH_CANDIDATES, itemCandidates, lineRejects, offerPrice, searchGroups, sharedMatchIndex } from '../../utils/supplyDocMatch'
import Name from './SupplyNameDiff'

// Сразу видно подсказок у строки; остальные (до MATCH_CANDIDATES) — «ещё».
const SUGGEST_LIMIT = 6
const FIND_LIMIT = 8
// Строк окна — порциями: следующая дорисовывается, когда прокрутили к концу (на тендере в сотни строк окно открывалось почти секунду —
// всё рисовалось разом).
export const ROWS_STEP = 40
// Цвет похожести. Кандидаты делят рабочий диапазон (LIST_MIN…AUTO_MIN): от AUTO_MIN — зелёный, от середины — жёлтый, ниже — красный.
const MID_MIN = (LIST_MIN + AUTO_MIN) / 2
const scoreTone = (score) => (score >= AUTO_MIN ? 'is-high' : score >= MID_MIN ? 'is-mid' : 'is-low')
// После ближайшей отрисовки (кадр, затем задача).
const afterPaint = (fn) => requestAnimationFrame(() => setTimeout(fn, 0))
const textOf = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е')
// Вид изделия — начало первого слова («Кабель …» → «кабе»): найденное по словам добавляется к кандидатам, только если оно того же вида,
// иначе к кабелю добавлялись бы трубы с тем же числом в наименовании. Кандидатов нет совсем — по словам без этого условия.
const kindOf = (name) => (textOf(name).match(/[a-zа-я]{3,}/)?.[0] || '').slice(0, 4)
const fmtNum = (v) => String(Math.round(Number(v) * 1000) / 1000).replace('.', ',')
const unitOf = (g) => g.unit || (g.units || []).join(', ')

function Score({ score }) {
  return score != null
    ? <span className={`sp-un-score ${scoreTone(score)}`}>похоже на {Math.round(score * 100)} %</span>
    : <span className="sp-un-score is-words">похоже по словам</span>
}

// Похожие позиции ВОР для строки счёта — одной кнопкой, остальные — поиском (вид одного документа в окне «Счета и КП»). Кандидаты
// сопоставления — из общей памяти указателя (тот же предел, что у таблицы окна, — иначе строка искалась бы заново); их меньше
// SUGGEST_LIMIT — добавляются найденные по словам наименования (wordsOn — после первого кадра). onPick(group).
export const GroupSuggest = memo(function GroupSuggest({ line, groups, busy, wordsOn, onPick }) {
  const [query, setQuery] = useState('')
  const typed = useDeferredValue(query).trim()
  const [all, setAll] = useState(false)
  const candidates = useMemo(() => itemCandidates(line, groups, sharedMatchIndex(groups), MATCH_CANDIDATES, { packs: true })
    .map((c) => ({ group: c.group, score: c.score, unitOk: c.unitOk })), [line, groups])
  const needWords = wordsOn && candidates.length < SUGGEST_LIMIT
  const pool = useMemo(() => {
    if (!needWords) return candidates
    const have = new Set(candidates.map((c) => c.group.key))
    const kind = candidates.length ? kindOf(line.name) : ''
    const words = searchGroups(line.name, groups, MATCH_CANDIDATES)
      .filter((g) => !have.has(g.key) && (!kind || textOf(g.name).includes(kind)))
      .map((group) => ({ group, score: null, unitOk: null }))
    return [...candidates, ...words].slice(0, MATCH_CANDIDATES)
  }, [needWords, candidates, line, groups])
  const suggest = all ? pool : pool.slice(0, SUGGEST_LIMIT)
  const found = useMemo(() => (typed ? searchGroups(typed, groups, FIND_LIMIT) : []), [typed, groups])
  return (
    <>
      {suggest.length > 0 && (
        <ul className="sp-un-suggest" aria-label={`Похожие позиции ВОР для «${line.name}»`}>
          {suggest.map((s) => (
            <li key={s.group.key}>
              <button type="button" className="sp-td-opt sp-un-opt" disabled={busy} onClick={() => onPick(s.group)}>
                <Name text={s.group.name} other={line.name} />
                <span className="sp-un-opt-meta">
                  <span className="sp-td-meta">{unitOf(s.group)}</span>
                  <Score score={s.score} />
                  {s.unitOk === false && <span className="sp-td-meta is-warn">ед. изм. другая</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {pool.length > SUGGEST_LIMIT && (
        <button type="button" className="sp-link-btn sp-un-all" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'свернуть' : `ещё ${pool.length - SUGGEST_LIMIT} похожих`}
        </button>
      )}
      {!suggest.length && !wordsOn && <span className="sp-td-meta sp-un-wait">ищем похожие по словам…</span>}
      <label className="ui-search sp-td-find">
        <IconSearch size={14} />
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Найти позицию ВОР" disabled={busy}
          aria-label={`Найти позицию ВОР для «${line.name}»`}
          onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') } }} />
      </label>
      {found.length > 0 && (
        <ul className="sp-td-picker-list sp-un-found">
          {found.map((g) => (
            <li key={g.key}>
              <button type="button" className="sp-td-opt" disabled={busy} onClick={() => { onPick(g); setQuery('') }}>
                <Name text={g.name} other={line.name} />{g.unit ? <span className="sp-td-meta">{g.unit}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
      {typed && typed === query.trim() && !found.length && <span className="sp-td-meta">Ничего не нашли</span>}
    </>
  )
})

// Строки счетов по словам: every — все слова запроса (поиск человеком, как «другая строка»), иначе — чем больше слов, тем выше.
function searchLines(query, lines, limit, every) {
  const words = textOf(query).split(/[^a-zа-я0-9.,]+/).filter((w) => w.length > 1 || /[0-9]/.test(w))
  if (!words.length) return []
  const out = []
  for (const x of lines) {
    const hits = words.filter((w) => x.text.includes(w)).length
    if (every ? hits === words.length : hits > 0) out.push({ x, hits })
  }
  return out.sort((a, b) => b.hits - a.hits).slice(0, limit).map((h) => h.x)
}

// Позиции ВОР без цены из счетов — окно поверх «Счетов и КП тендера» (01.12.2026, просьба пользователя: раньше здесь были строки
// счетов без позиции ВОР; нужны наоборот — позиции, которым цену из счёта ещё не поставили, utils/supplyAutoPick.unpricedGroups).
// Позиция слева (объём, что стоит сейчас), справа — похожие строки счетов одной кнопкой: строки, для которых эта позиция среди
// кандидатов сопоставления (itemCandidates — то же сопоставление, что у таблицы окна, даже ниже порога и в другой ед. изм.; и строки,
// чья цена уже стоит у другой позиции — с пометкой), их мало — найденные по словам; и поиск по всем строкам. Выбор — как «другая
// строка» в таблице окна: при файле, позиция встаёт в таблицу окна отмеченной, цена пишется по «Применить цены»; каждый выбор — запись
// журнала ручных сопоставлений (scripts/supply-match-review.mjs). Выбранное остаётся в окне отметкой «взята строка» с «отменить»:
// список не прыгает. Окно не тормозит: строки порциями, подсказки — после первого кадра, выбор отмечается сразу, пересчёт — следом.
// items — [{ group, empty, prices }]; lines — [{ doc, line }] строки счетов окна; used — Set строк, чья цена уже у какой-то позиции;
// groups — позиции ВОР; busy — идёт запись. onPick(group, doc, line), onUndo(group, doc, line) — снять выбор (строка — «не эта
// позиция»), onClose. Escape и щелчок мимо закрывают только это окно (Escape ловит окно «Счета и КП»).
export default function SupplyUnplacedDialog({ items, lines, used, groups, busy, onPick, onUndo, onClose }) {
  const closeRef = useRef(null)
  const bodyRef = useRef(null)
  const moreRef = useRef(null)
  const [query, setQuery] = useState('')
  const q = useDeferredValue(query).trim().toLowerCase()
  // Выбранное в этом окне: ключ позиции → { item, doc, line }; line null — выбор отменён. Позиция с выбором уже не «без цены», но из
  // окна не пропадает.
  const [done, setDone] = useState(() => new Map())
  const [shown, setShown] = useState(ROWS_STEP)
  // Кандидаты по всем строкам и поиск по словам — после первого кадра, в фоне: окно открывается сразу.
  const [warm, setWarm] = useState(false)
  const ready = useDeferredValue(warm)
  useEffect(() => {
    closeRef.current?.focus()
    setWarm(true)
  }, [])

  // Строки счетов с наименованием для поиска и кандидаты наоборот: позиция → строки, у которых она среди похожих.
  const pool = useMemo(() => lines.map((x) => ({ ...x, text: textOf(x.line.name) })), [lines])
  const byGroup = useMemo(() => {
    const out = new Map()
    if (!ready) return out
    const index = sharedMatchIndex(groups)
    for (const x of pool) {
      for (const c of itemCandidates(x.line, groups, index, MATCH_CANDIDATES, { packs: true })) {
        if (lineRejects(x.line, c.group)) continue
        const o = { ...x, score: c.score ?? 1, unitOk: c.unitOk, pack: c.pack ?? null }
        const list = out.get(c.group.key)
        if (list) list.push(o)
        else out.set(c.group.key, [o])
      }
    }
    for (const list of out.values()) list.sort((a, b) => b.score - a.score)
    return out
  }, [ready, pool, groups])

  const byKey = useMemo(() => new Map(items.map((x) => [x.group.key, x])), [items])
  // Порядок — как при открытии, новые (отменили выбор в таблице) — в конце.
  const order = useRef({ list: [], seen: new Set() })
  for (const key of byKey.keys()) {
    if (!order.current.seen.has(key)) {
      order.current.seen.add(key)
      order.current.list.push(key)
    }
  }
  // Строка — тот же объект, пока не изменилась: перерисовывается только та, что изменилась (memo у UnpricedRow).
  const rowCache = useRef(new Map())
  const allRows = useMemo(() => {
    const next = new Map()
    const out = []
    for (const key of order.current.list) {
      const mine = done.get(key)
      // Пока страница не пересчитала после выбора, позиция берётся из выбора: не пропадает и не мигает.
      const item = byKey.get(key) || mine?.item
      if (!item) continue
      const picked = mine?.line ? mine : null
      const was = rowCache.current.get(key)
      const row = was && was.item.group === item.group && was.item.empty === item.empty && String(was.item.prices) === String(item.prices) && was.picked === picked
        ? was : { key, item, picked }
      next.set(key, row)
      out.push(row)
    }
    rowCache.current = next
    return out
  }, [byKey, done])
  const rows = useMemo(() => (q ? allRows.filter((r) => q.split(/\s+/).every((w) => textOf(r.item.group.name).includes(w))) : allRows), [allRows, q])
  const visible = rows.length > shown ? rows.slice(0, shown) : rows
  const left = items.length
  const matched = [...done].filter(([k, d]) => d.line && !byKey.has(k)).length

  // Выбор — отметка в окне сразу; запись и пересчёт страницы — после того, как отметка нарисована, переходом.
  const latest = useRef(null)
  latest.current = { onPick, onUndo }
  const pick = useCallback((row, x) => {
    setDone((prev) => new Map(prev).set(row.key, { item: row.item, doc: x.doc, line: x.line }))
    afterPaint(() => startTransition(() => latest.current.onPick(row.item.group, x.doc, x.line)))
  }, [])
  const undo = useCallback((row) => {
    const { doc, line } = row.picked
    setDone((prev) => new Map(prev).set(row.key, { item: row.item, doc, line: null }))
    afterPaint(() => startTransition(() => latest.current.onUndo(row.item.group, doc, line)))
  }, [])

  // Дошли до конца показанных строк — следующая порция (заранее, за пол-экрана до конца).
  const more = rows.length - visible.length
  useEffect(() => {
    const el = moreRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return undefined
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) startTransition(() => setShown((n) => n + ROWS_STEP))
    }, { root: bodyRef.current, rootMargin: '0px 0px 600px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [more, shown])

  return (
    <div className="sp-modal-backdrop sp-tf-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="sp-modal sp-tf sp-un" role="dialog" aria-modal="true" aria-labelledby="sp-un-title">
        <div className="sp-tf-head">
          <h3 id="sp-un-title">Позиции ВОР без цены из счетов</h3>
          <span className="sp-td-meta ui-num" role="status">
            {left ? `осталось: ${left}` : 'у всех позиций цена из счетов'}{matched ? ` · взято сейчас: ${matched}` : ''}
          </span>
          <label className="ui-search sp-td-find sp-un-filter">
            <IconSearch size={14} />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Найти позицию ВОР"
              aria-label="Найти позицию ВОР среди позиций без цены"
              onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') } }} />
          </label>
          <button ref={closeRef} type="button" className="sp-icon-btn sp-tf-close" onClick={onClose} aria-label="Закрыть окно позиций без цены" title="Закрыть"><IconClose size={16} /></button>
        </div>
        <div ref={bodyRef} className="sp-modal-body sp-tf-body">
          <p className="sp-un-hint sp-muted">
            Похожие строки счетов — одной кнопкой, остальные — поиском. Жёлтым — слова и числа, которых нет в позиции ВОР; цвет процента — насколько
            похоже. Строку, чья цена уже стоит у другой позиции, тоже можно взять. Выбранная позиция встаёт в таблицу окна отмеченной; цена пишется,
            когда нажмёте «Применить цены».
          </p>
          {rows.length > 0 ? (
            <table className="data-table sp-tf-table sp-un-table">
              <colgroup><col className="sp-un-c-line" /><col className="sp-un-c-pos" /></colgroup>
              <thead><tr><th>Позиция ВОР</th><th>Строка счёта</th></tr></thead>
              <tbody>
                {visible.map((r) => (
                  <UnpricedRow key={r.key} row={r} pool={pool} offers={byGroup.get(r.key)} used={used} busy={busy} ready={ready} onPick={pick} onUndo={undo} />
                ))}
                {more > 0 && (
                  <tr className="sp-un-more">
                    <td colSpan={2}>
                      <button ref={moreRef} type="button" className="sp-link-btn" onClick={() => setShown((n) => n + ROWS_STEP)}>
                        Показать ещё {Math.min(more, ROWS_STEP)} из {more}
                      </button>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          ) : <p className="sp-td-empty">{q ? 'Ничего не нашли.' : 'Позиций без цены из счетов нет.'}</p>}
        </div>
      </div>
    </div>
  )
}

// Строка окна: позиция ВОР и какую строку счёта ей взять. offers — строки, у которых она среди кандидатов (лучшие первыми); их меньше
// SUGGEST_LIMIT — добавляются найденные по словам наименования позиции того же вида.
const UnpricedRow = memo(function UnpricedRow({ row, pool, offers, used, busy, ready, onPick, onUndo }) {
  const { item: { group, empty, prices }, picked } = row
  const [query, setQuery] = useState('')
  const typed = useDeferredValue(query).trim()
  const [all, setAll] = useState(false)
  const suggestPool = useMemo(() => {
    const own = offers || []
    if (!ready || own.length >= SUGGEST_LIMIT) return own
    const have = new Set(own.map((o) => o.line))
    const kind = own.length ? kindOf(group.name) : ''
    const words = searchLines(group.name, pool, MATCH_CANDIDATES, false)
      .filter((x) => !have.has(x.line) && !lineRejects(x.line, group) && (!kind || x.text.includes(kind)))
      .map((x) => ({ ...x, score: null, unitOk: null, pack: null }))
    return [...own, ...words].slice(0, MATCH_CANDIDATES)
  }, [offers, ready, group, pool])
  const suggest = all ? suggestPool : suggestPool.slice(0, SUGGEST_LIMIT)
  const found = useMemo(() => (typed ? searchLines(typed, pool, FIND_LIMIT, true) : []), [typed, pool])
  const volume = group.units ? null : group.targets.reduce((s, t) => s + (Number(t.position.volume) || 0), 0)
  const opt = (x, wide) => (
    <button type="button" className={`sp-td-opt${wide ? ' sp-un-opt' : ''}`} disabled={busy} onClick={() => { onPick(row, x); setQuery('') }}>
      <Name text={x.line.name} other={group.name} />
      <span className="sp-un-opt-meta">
        <span className="sp-td-meta ui-num">{formatAmount(x.line.price)} ₽{x.line.unit ? ` за ${x.line.unit}` : ''}{x.pack ? ` · ${formatAmount(offerPrice(x))} ₽ за ${group.unit}` : ''} · {x.doc.file_name}</span>
        {wide && <Score score={x.score} />}
        {x.unitOk === false && <span className="sp-td-meta is-warn">ед. изм. другая</span>}
        {used?.has(x.line) && <span className="sp-td-meta">цена уже стоит у другой позиции</span>}
      </span>
    </button>
  )
  return (
    <tr className={picked ? 'is-done' : undefined}>
      <td className="sp-un-line">
        <span className="sp-td-name">{group.name}</span>
        <span className="sp-td-meta ui-num">
          {volume ? `${fmtNum(volume)} ${group.unit || ''}` : unitOf(group)}
          {group.targets.length > 1 ? ` · ${group.targets.length} ВОР` : ''}
          {' · '}
          {empty && !prices.length ? 'нет цены' : `сейчас ${prices.slice(0, 2).map((p) => formatAmount(p)).join(', ')} ₽ — не из счёта${empty ? ', есть без цены' : ''}`}
        </span>
      </td>
      <td className="sp-un-pos">
        {picked ? (
          <span className="sp-un-done">
            <IconCheck size={14} />
            <span>Взята строка: <b>{picked.line.name}</b><span className="sp-td-meta"> · {picked.doc.file_name}</span></span>
            <button type="button" className="sp-link-btn" disabled={busy} onClick={() => onUndo(row)}>отменить</button>
          </span>
        ) : (
          <>
            {suggest.length > 0 && (
              <ul className="sp-un-suggest" aria-label={`Похожие строки счетов для «${group.name}»`}>
                {suggest.map((x) => <li key={`${x.doc.id}:${x.line.name}:${x.line.price}`}>{opt(x, true)}</li>)}
              </ul>
            )}
            {suggestPool.length > SUGGEST_LIMIT && (
              <button type="button" className="sp-link-btn sp-un-all" aria-expanded={all} onClick={() => setAll(!all)}>
                {all ? 'свернуть' : `ещё ${suggestPool.length - SUGGEST_LIMIT} похожих`}
              </button>
            )}
            {!suggest.length && <span className="sp-td-meta sp-un-wait">{ready ? 'похожих строк в счетах нет' : 'ищем похожие строки…'}</span>}
            <label className="ui-search sp-td-find">
              <IconSearch size={14} />
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Найти в счетах" disabled={busy}
                aria-label={`Найти строку счёта для «${group.name}»`}
                onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') } }} />
            </label>
            {found.length > 0 && (
              <ul className="sp-td-picker-list sp-un-found">
                {found.map((x) => <li key={`${x.doc.id}:${x.line.name}:${x.line.price}`}>{opt(x, false)}</li>)}
              </ul>
            )}
            {typed && typed === query.trim() && !found.length && <span className="sp-td-meta">Ничего не нашли</span>}
          </>
        )}
      </td>
    </tr>
  )
})

import { useId, useState } from 'react'
import DocTree from '../DocTree'
import { formatAmount } from '../../utils/money'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import { ActionButton } from '../../shared/ui/action-button'
import { IconChevronDown, IconFileCheck, IconFileDown, IconLetter } from '../icons/ActionIcons'

// Сводка расценки по ведомостям ВОР — общим деревом документов (решения владельца 25.12.2026): «Объединённый ВОР» и ведомости под ним,
// справа столбцами «с ценой», материалы, работы, итого и колонка КП. Одна ведомость — одной строкой без ветки.
// Значок сразу после названия — исходный ВОР отдела (у «Объединённого» — все одним ZIP; решение владельца 28.12.2026: на том же месте, что
// у ведомостей). Колонка КП: «Подтвердить» — справа в строке
// «Объединённый ВОР» (недоступна, пока не всё расценено и не заполнена анкета); после подтверждения там же «файл ✓» (заполненное КП) и
// «Написать», у ведомостей — свои «файл ✓». Расценка закрыта — значки и «КП не подтверждено» либо «устарело», кнопок нет. Прежний портал
// (без подтверждения) — значки «файл ✓» видны всегда.
// Плашка выбирает ведомость для таблицы позиций ниже. Отдел обновил ВОР — «что изменилось» под плашкой; новая версия, которую отдел
// ещё не подтвердил, в итог не входит.

const dateOf = (v) => {
  if (!v) return ''
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('ru-RU')
}

const allOf = (s) => ({ items: s.material.items + s.work.items, priced: s.material.priced + s.work.priced })

// Столбцы строки: s = { material, work, total, computed, incomplete }; sums вида работ — { items, priced, total, computed, unknown }.
function Sums({ s, totalLabel, vatNote }) {
  const { items, priced } = allOf(s)
  const col = (key, label, value, title, mark = '') => (
    <span className={`bid-sum is-${key}${mark ? ` ${mark}` : ''}`} title={title}><i>{label}</i> <b>{value}</b></span>
  )
  const kind = (key, label, k) => col(key, label, k.items && k.computed ? formatAmount(k.total) : '—',
    !k.items ? `${label}: позиций нет`
      : k.priced < k.items || k.unknown > 0 ? `${label}: без цены ${k.items - k.priced} из ${k.items} поз.${k.unknown ? `, без объёма ${k.unknown}` : ''} — сумма неполная`
        : `${label}: расценены все ${k.items} поз.`,
    // Не все позиции вида с ценой — сумма красной плашкой, как ячейка без цены в таблице «КП» (решение владельца 28.12.2026).
    k.priced < k.items ? 'is-missing' : '')
  return (
    <span className="bid-sums">
      {col('count', 'с ценой', `${priced} из ${items}`, undefined, priced < items ? 'is-incomplete' : '')}
      {kind('material', 'Материалы, ₽', s.material)}
      {kind('work', 'Работы, ₽', s.work)}
      {col('total', `${totalLabel}, ₽`, s.computed ? formatAmount(s.total) : '—', [s.incomplete && `Без цены ${items - priced} из ${items} поз. — итог неполный`, vatNote].filter(Boolean).join('. ') || undefined)}
    </span>
  )
}

const progressText = (busy) => (busy?.total ? `Собираем архив ВОР: ${busy.done} из ${busy.total}…` : 'Готовим архив ВОР…')

export const confirmedAtText = (value) => {
  const d = value ? new Date(value) : null
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''
}

const PRICED_ONE = 'Скачать расценённый ВОР — файл отдела с вашими ценами, посчитанными итогами и анкетой'
const PRICED_ALL = 'Скачать все расценённые ВОР — каждый в оформлении отдела с вашими ценами, итогами и анкетой, одним ZIP-архивом'

function PricedButton({ label, title, busy, disabled, onClick }) {
  return (
    <button type="button" className="bid-dl is-priced is-icon" aria-label={label} aria-busy={busy || undefined}
      title={title} disabled={disabled} onClick={onClick}>
      <IconFileCheck size={16} />
    </button>
  )
}

// vat: null (поля НДС в анкете нет) | { missing: true } | { label, value } — «в т. ч. НДС» — в подсказке итога.
// kp: { mode: null (состояние ещё читается) | legacy | error | confirm | stale | confirmed | closed | closed-stale
//   (bidKpReady.kpView), confirmedAt, ready, hint (чего не хватает: подсказка кнопки и текст для диктора; ссылка в анкету — в шагах),
//   busy (идёт подтверждение), onConfirm, mailHref, onMail }.
export default function BidVorSummary({
  rows, total, selected, onSelect, changes, held, files, vatText = '', vat = null,
  onDownload, onDownloadPriced, onDownloadAll, onDownloadAllPriced, busy = null, pricedReady = false, pricedHint = '',
  kp = { mode: 'legacy' }, children,
}) {
  const phone = useMediaQuery('(max-width: 768px)')
  const [open, setOpen] = useState(false)
  const hintId = useId()
  const fileById = new Map(files.map((f) => [f.id, f]))
  const totalLabel = vatText && !vat?.missing ? `Итого ${vatText}` : 'Итого'
  const vatNote = vat && !vat.missing ? `НДС ${vat.label}: ${vat.value}` : undefined
  const anyBusy = !!busy
  const busyOne = busy?.kind === 'one' ? fileById.get(busy.id) : null
  const legacy = kp.mode === 'legacy'
  const filled = kp.mode === 'confirmed' || kp.mode === 'closed' || kp.mode === 'closed-stale'
  const one = rows.length === 1

  const onePriced = (f) => (
    <PricedButton label={`Расценённый ВОР «${f.file_name}»`} busy={busy?.kind === 'one' && busy.id === f.id}
      title={pricedReady ? PRICED_ONE : pricedHint} disabled={anyBusy || !pricedReady} onClick={() => onDownloadPriced(f)} />
  )
  const allPriced = (label) => (
    <PricedButton label={label} busy={busy?.kind === 'priced'} title={pricedReady ? PRICED_ALL : pricedHint}
      disabled={anyBusy || !pricedReady} onClick={onDownloadAllPriced} />
  )
  // Имена кнопок не входят одно в другое: поиск по имени (и экранный диктор) их не путает.
  const source = (f) => (
    <button type="button" className="tsc-xlsx doc-tree-addon" aria-label={`Исходный ВОР «${f.file_name}»`}
      title="Скачать исходный ВОР — файл отдела, как загружен на сайт, без ваших цен" onClick={() => onDownload(f)}>
      <IconFileDown size={16} />
    </button>
  )
  const sourceAll = (
    <button type="button" className="tsc-xlsx doc-tree-addon" aria-label="Скачать все исходные ВОР" aria-busy={busy?.kind === 'all' || undefined}
      disabled={anyBusy || !files.length} onClick={onDownloadAll}
      title="Скачать все исходные ВОР — файлы отдела без ваших цен, одним ZIP-архивом (каждая ведомость — своим файлом)">
      <IconFileDown size={16} />
    </button>
  )

  const totalAction = () => {
    if (legacy) return allPriced('Скачать все расценённые ВОР')
    if (kp.mode === 'confirmed') {
      return (
        <>
          {allPriced('Скачать заполненное КП')}
          <ActionButton href={kp.mailHref} onClick={kp.onMail} title={`КП подтверждено ${confirmedAtText(kp.confirmedAt)}`}><IconLetter size={14} />Написать</ActionButton>
        </>
      )
    }
    if (filled) {
      return (
        <>
          {allPriced('Скачать заполненное КП')}
          <small className="kp-state">{kp.mode === 'closed' ? 'КП не подтверждено' : `подтверждено ${confirmedAtText(kp.confirmedAt)} · устарело`}</small>
        </>
      )
    }
    if (kp.mode === 'error') return <small className="kp-state is-warn">Не загрузилось</small>
    if (kp.mode !== 'confirm' && kp.mode !== 'stale') return <span className="kp-state" />
    return (
      <>
        <span className="kp-confirm" title={kp.hint || undefined}>
          <ActionButton data-kp-confirm onClick={kp.onConfirm} disabled={!kp.ready || kp.busy} aria-busy={kp.busy || undefined}
            aria-describedby={kp.hint ? hintId : undefined}>
            {kp.busy ? 'Подтверждаем…' : 'Подтвердить'}
          </ActionButton>
        </span>
        {kp.hint && <small className="kp-left" id={hintId}>{kp.hint}</small>}
      </>
    )
  }

  const below = (r) => {
    const heldBy = held.get(r.id)
    if (heldBy) {
      return <span className="bid-vs-badge is-wait">Похоже на новую версию «{heldBy}» — ждёт подтверждения отдела, пока не расценивается</span>
    }
    const ch = changes.get(r.id)
    if (!ch || ch.counts.added + ch.counts.removed + ch.counts.volume + ch.counts.unit + (ch.counts.unmatched || 0) === 0) return null
    return (
      <span className="bid-vs-badge is-changed">
        Отдел обновил ВОР{dateOf(ch.at) ? ` ${dateOf(ch.at)}` : ''}:
        {ch.counts.added > 0 && ` новых ${ch.counts.added}`}
        {ch.counts.removed > 0 && ` · убрано ${ch.counts.removed}`}
        {!!ch.counts.unmatched && ' · Состав по единицам не сопоставлен'}
        {ch.counts.volume + ch.counts.unit > 0 && ` · изменено ${ch.counts.volume + ch.counts.unit}`}
      </span>
    )
  }
  const oneFile = one ? fileById.get(rows[0].id) : null
  return (
    <section className={`bid-vs-wrap${phone && !one && !open ? ' is-folded' : ''}`} aria-label="Ведомости ВОР">
      <DocTree
        dense
        arrowKeys
        single={one}
        label="Ведомости ВОР"
        selected={selected || 'all'}
        onSelect={(key) => onSelect(key === 'all' ? '' : key)}
        parent={{
          label: one ? rows[0].title : 'Объединённый ВОР', count: one ? null : rows.length, title: one ? undefined : 'Показать позиции всех ведомостей',
          hint: one && held.has(rows[0].id) ? 'не входит в итог' : <Sums s={total} totalLabel={totalLabel} vatNote={vatNote} />,
          addon: oneFile ? source(oneFile) : sourceAll, addonNear: true, action: totalAction(), below: one ? below(rows[0]) : null,
        }}
        items={rows.map((r) => {
          const f = fileById.get(r.id)
          const isHeld = held.has(r.id)
          return {
            key: r.id, label: r.title, title: r.title, addon: f ? source(f) : null, below: below(r),
            meta: isHeld ? <small className="bid-vs-held-note">не входит в итог</small> : <Sums s={r} totalLabel={totalLabel} />,
            action: f && !isHeld && (legacy || filled) ? onePriced(f) : null,
          }
        })}
      />
      {phone && !one && (
        <button type="button" className="bid-vs-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Свернуть ведомости' : `Выбрать ведомость: ${rows.length}`} <IconChevronDown size={14} />
        </button>
      )}
      {anyBusy && (
        <div className="bid-vs-status" role="status">
          {busyOne ? `Готовим расценённый ВОР «${busyOne.file_name}»…` : progressText(busy)}
        </div>
      )}
      {children}
    </section>
  )
}

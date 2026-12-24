import { useId } from 'react'
import { Link } from 'react-router-dom'
import { formatAmount } from '../../utils/money'
import { ActionButton } from '../../shared/ui/action-button'
import { IconFileCheck, IconFileDown } from '../icons/ActionIcons'

// Сводка расценки по ведомостям ВОР (решение пользователя 24.11.2026: расценка по каждому ВОР видна сразу, как только у подрядчика
// есть доступ к тендеру).
// 27.11.2026 (просьба пользователя: «слишком много информации, подрядчик теряется — сделать такой же простой вид, как в „Сравнении
// КП“»): вместо плиток — одна таблица, как сводная матрица «Сравнения КП»: строка на ведомость (материалы, работы, итого), внизу —
// ИТОГО по всем ВОР и ставка НДС. Неполная сумма — мягким тёплым тоном (сколько расценено — в подсказке ячейки: «без цены N» уже есть
// у вкладок и над таблицей позиций). Скачать — значками без текста: слева «файл ↓» — исходный ВОР отдела; в строке ИТОГО тот же
// значок скачивает все ВОР одним ZIP. На телефоне строка — карточкой: значки и название, под ними суммы с подписями (data-label) —
// «Итого» видно без прокрутки вбок.
// 24.12.2026 (решения владельца): заполненное КП — справа, колонкой «КП», и только после подтверждения: пока не подтверждено, в
// ИТОГО стоит «Подтвердить» (недоступна, пока не всё расценено и не заполнена анкета; часть подсказки про анкету — ссылка в
// «Мою компанию»). Расценка закрыта, а КП не подтверждено или отметка устарела — значки есть, кнопки нет. Прежний портал (без подтверждения) — как было: бирюзовый «файл ✓» слева. Блок про письмо — под таблицей
// (children).
// Строка выбирает ведомость для таблицы позиций ниже. Отдел обновил ВОР — «что изменилось» под названием; новая версия, которую отдел
// ещё не подтвердил, — серой строкой, в итог не входит.

const dateOf = (v) => {
  if (!v) return ''
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('ru-RU')
}

// Сумма вида работ ведомости (или всех): s = { items, priced, total }.
function KindCell({ s, label }) {
  if (!s.items) return <td className="num bid-vs-num is-empty" data-label={label} title={`${label}: позиций нет`}>—</td>
  const incomplete = s.priced < s.items || s.unknown > 0
  return (
    <td className={`num bid-vs-num${incomplete ? ' is-incomplete' : ''}`} data-label={label}
      title={incomplete ? `${label}: без цены ${s.items - s.priced} из ${s.items} поз.${s.unknown ? `, без объёма ${s.unknown}` : ''} — сумма неполная` : `${label}: расценены все ${s.items} поз.`}>
      {s.computed ? formatAmount(s.total) : '—'}
    </td>
  )
}

function TotalCell({ s, label }) {
  const items = s.material.items + s.work.items
  const priced = s.material.priced + s.work.priced
  return (
    <td className={`num bid-vs-num bid-vs-sum${s.incomplete ? ' is-incomplete' : ''}`} data-label={label}
      title={s.incomplete ? `Без цены ${items - priced} из ${items} поз. — итог неполный` : undefined}>
      {s.computed ? formatAmount(s.total) : '—'}
    </td>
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

// vat: null (поля НДС в анкете нет) | { missing: true } | { label, value } — ставка и «в т. ч.» для строки под итогом.
// kp: { mode: null (состояние ещё читается) | legacy | error | confirm | stale | confirmed | closed | closed-stale
//   (bidKpReady.kpView), confirmedAt, ready, hint (чего не хватает), anketa: { before, text, to } — часть подсказки ссылкой,
//   busy (идёт подтверждение), onConfirm }.
export default function BidVorSummary({
  rows, total, selected, onSelect, changes, held, files, vatText = '', vat = null, onPickVat,
  onDownload, onDownloadPriced, onDownloadAll, onDownloadAllPriced, busy = null, pricedReady = false, pricedHint = '',
  kp = { mode: 'legacy' }, children,
}) {
  const fileById = new Map(files.map((f) => [f.id, f]))
  const totalLabel = vatText && !vat?.missing ? `Итого ${vatText}` : 'Итого'
  const anyBusy = !!busy
  const busyOne = busy?.kind === 'one' ? fileById.get(busy.id) : null
  const hintId = useId()
  const legacy = kp.mode === 'legacy'
  const filled = kp.mode === 'confirmed' || kp.mode === 'closed' || kp.mode === 'closed-stale'
  const onePriced = (f) => (
    <PricedButton label={`Расценённый ВОР «${f.file_name}»`} busy={busy?.kind === 'one' && busy.id === f.id}
      title={pricedReady ? PRICED_ONE : pricedHint} disabled={anyBusy || !pricedReady} onClick={() => onDownloadPriced(f)} />
  )
  const allPriced = (label) => (
    <PricedButton label={label} busy={busy?.kind === 'priced'} title={pricedReady ? PRICED_ALL : pricedHint}
      disabled={anyBusy || !pricedReady} onClick={onDownloadAllPriced} />
  )
  const totalCell = () => {
    if (filled) {
      const at = kp.mode === 'closed' ? '' : confirmedAtText(kp.confirmedAt)
      return (
        <td className="bid-vs-kp">
          <span className="kp-confirmed">
            {allPriced('Скачать заполненное КП')}
            <small>{kp.mode === 'closed' ? 'КП не подтверждено'
              : <>КП подтверждено <span className="kp-nowrap">{at}</span>{kp.mode === 'closed-stale' && ' · устарело'}</>}</small>
          </span>
        </td>
      )
    }
    if (kp.mode === 'error') return <td className="bid-vs-kp"><small className="kp-failed">Не загрузилось</small></td>
    if (kp.mode !== 'confirm' && kp.mode !== 'stale') return <td className="bid-vs-kp is-empty" />
    return (
      <td className="bid-vs-kp">
        <span className="kp-confirm" title={kp.hint || undefined}>
          <ActionButton onClick={kp.onConfirm} disabled={!kp.ready || kp.busy} aria-busy={kp.busy || undefined}
            aria-describedby={kp.hint ? hintId : undefined}>
            {kp.busy ? 'Подтверждаем…' : 'Подтвердить'}
          </ActionButton>
        </span>
        {kp.hint && (
          <small className={`kp-left${kp.anketa ? ' has-link' : ''}`} id={hintId}>
            {kp.anketa
              ? <><span className="kp-left-text">{kp.anketa.before}</span><Link to={kp.anketa.to}>{kp.anketa.text}</Link></>
              : kp.hint}
          </small>
        )}
      </td>
    )
  }
  return (
    <section className="bid-vs-wrap" aria-label="Ведомости ВОР">
      <div className="bid-vs-scroll">
        <table className={`bid-vs-table${legacy ? '' : ' has-kp'}`}>
          <colgroup>
            <col className="bid-vs-w-dl" /><col /><col className="bid-vs-w-money" /><col className="bid-vs-w-money" /><col className="bid-vs-w-money" />
            {!legacy && <col className="bid-vs-w-kp" />}
          </colgroup>
          <thead>
            <tr>
              <th className="bid-vs-dl"><span className="bid-sr-only">Скачать</span></th>
              <th>ВОР</th>
              <th className="num">Материалы, ₽</th>
              <th className="num">Работы, ₽</th>
              <th className="num">{totalLabel}, ₽</th>
              {!legacy && <th className="bid-vs-kp">КП</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const ch = changes.get(r.id)
              const heldBy = held.get(r.id)
              const isSel = selected === r.id
              const f = fileById.get(r.id)
              const changed = ch && ch.counts.added + ch.counts.removed + ch.counts.volume + ch.counts.unit + (ch.counts.unmatched || 0) > 0
              return (
                <tr key={r.id} className={`bid-vs-row${isSel ? ' is-selected' : ''}${heldBy ? ' is-held' : ''}`}>
                  <td className="bid-vs-dl">
                    {f && (
                      <span className="bid-vs-dl-btns">
                        {/* Имена кнопок не входят одно в другое: поиск по имени (и экранный диктор) их не путает. */}
                        <button type="button" className="bid-dl is-source is-icon" aria-label={`Исходный ВОР «${f.file_name}»`}
                          title="Скачать исходный ВОР — файл отдела, как загружен на сайт, без ваших цен" onClick={() => onDownload(f)}>
                          <IconFileDown size={16} />
                        </button>
                        {legacy && !heldBy && onePriced(f)}
                      </span>
                    )}
                  </td>
                  <td className="bid-vs-name">
                    <button type="button" className="bid-vs-pick" aria-pressed={isSel} onClick={() => onSelect(isSel ? '' : r.id)}
                      title={isSel ? 'Показать позиции всех ведомостей' : 'Показать позиции только этой ведомости'}>
                      {r.title}
                    </button>
                    {heldBy && (
                      <span className="bid-vs-badge is-wait">
                        Похоже на новую версию «{heldBy}» — ждёт подтверждения отдела, пока не расценивается
                      </span>
                    )}
                    {changed && (
                      <span className="bid-vs-badge is-changed">
                        Отдел обновил ВОР{dateOf(ch.at) ? ` ${dateOf(ch.at)}` : ''}:
                        {ch.counts.added > 0 && ` новых ${ch.counts.added}`}
                        {ch.counts.removed > 0 && ` · убрано ${ch.counts.removed}`}
                        {!!ch.counts.unmatched && ' · Состав по единицам не сопоставлен'}
                        {ch.counts.volume + ch.counts.unit > 0 && ` · изменено ${ch.counts.volume + ch.counts.unit}`}
                      </span>
                    )}
                  </td>
                  {heldBy ? (
                    <td colSpan={3} className="bid-vs-held-note">не входит в итог</td>
                  ) : (
                    <>
                      <KindCell s={r.material} label="Материалы" />
                      <KindCell s={r.work} label="Работы" />
                      <TotalCell s={r} label={totalLabel} />
                    </>
                  )}
                  {!legacy && (filled && f && !heldBy
                    ? <td className="bid-vs-kp is-row" data-label="Заполненное КП">{onePriced(f)}</td>
                    : <td className="bid-vs-kp is-row is-empty" />)}
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr className="bid-vs-total">
              <td className="bid-vs-dl">
                <span className="bid-vs-dl-btns">
                  <button type="button" className="bid-dl is-source is-icon" aria-label="Скачать все исходные ВОР"
                    aria-busy={busy?.kind === 'all' || undefined} disabled={anyBusy || !files.length} onClick={onDownloadAll}
                    title="Скачать все исходные ВОР — файлы отдела без ваших цен, одним ZIP-архивом (каждая ведомость — своим файлом)">
                    <IconFileDown size={16} />
                  </button>
                  {legacy && allPriced('Скачать все расценённые ВОР')}
                </span>
              </td>
              <td className="bid-vs-total-name">
                {selected
                  ? <button type="button" className="bid-vs-pick" onClick={() => onSelect('')} title="Показать позиции всех ведомостей">ИТОГО по всем ВОР</button>
                  : 'ИТОГО по всем ВОР'}
              </td>
              <KindCell s={total.material} label="Материалы" />
              <KindCell s={total.work} label="Работы" />
              <TotalCell s={total} label={totalLabel} />
              {!legacy && totalCell()}
            </tr>
            {vat && (
              <tr className={`bid-vs-vat${vat.missing ? ' is-missing' : ''}`}>
                <td />
                <td colSpan={3}>
                  {vat.missing
                    ? <button type="button" className="bid-vs-vat-pick" onClick={onPickVat}>Ставка НДС не указана — выбрать в анкете</button>
                    : `НДС: ${vat.label}`}
                </td>
                <td className="num">{vat.missing ? '' : vat.value}</td>
                {!legacy && <td className="bid-vs-kp is-empty" />}
              </tr>
            )}
          </tfoot>
        </table>
      </div>

      {anyBusy && (
        <div className="bid-vs-status" role="status">
          {busyOne ? `Готовим расценённый ВОР «${busyOne.file_name}»…` : progressText(busy)}
        </div>
      )}
      {children}
    </section>
  )
}

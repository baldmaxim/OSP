// Ручной цвет шапки компании в сводной матрице «Сводных КП» (решение владельца 2026-12-24, № 11): чтение и запись
// отметок, шапка-кнопка и окошко выбора «зелёный / жёлтый / красный / без цвета». Стили — TenderProposalsCompare.css.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useRole } from '../contexts/RoleContext'
import { loadMarks, setMark } from '../services/tenderProposalMarks'

const COLORS = [
  { key: 'green', label: 'Зелёный', tip: 'зелёный', sr: 'отмечено зелёным' },
  { key: 'yellow', label: 'Жёлтый', tip: 'жёлтый', sr: 'отмечено жёлтым' },
  { key: 'red', label: 'Красный', tip: 'красный', sr: 'отмечено красным' },
  { key: '', label: 'Без цвета' },
]
const colorOf = (key) => COLORS.find((c) => c.key && c.key === key)
// Что сказать диктору после выбора.
export const markAnnouncement = (name, key) => `${name}: ${colorOf(key)?.sr || 'цвет снят'}`
const DAY_FMT = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Moscow' })

// Отметки тендера. supported: null — ещё не прочитаны, false — таблицы нет или чтение не удалось (выбора нет).
// pick(cpId, color | '') применяется сразу; записи одной компании идут по очереди (стрелки меняют цвет быстрее ответа),
// при отказе последней шапка возвращается к тому, что лежит в базе.
export function useProposalMarks(tenderId) {
  const { user, userProfile } = useRole()
  const userName = userProfile?.full_name || user?.email || null
  const [state, setState] = useState({ tenderId: null, supported: null, marks: new Map() })
  const [error, setError] = useState('')
  const saved = useRef(new Map()) // то, что точно лежит в базе
  const writes = useRef(new Map()) // cpId → { tail, last }

  useEffect(() => {
    let alive = true
    saved.current = new Map()
    writes.current = new Map()
    setError('')
    if (!tenderId) return undefined
    loadMarks(tenderId).then((res) => {
      if (!alive) return
      saved.current = new Map(res.marks)
      setState({ tenderId, supported: res.supported, marks: res.marks })
    }).catch((err) => {
      if (!alive) return
      console.warn('Цвета шапок КП не загрузились:', err.message)
      setState({ tenderId, supported: false, marks: new Map() })
      setError(`Не удалось загрузить цвета шапок: ${err.message}`)
    })
    return () => { alive = false }
  }, [tenderId])

  const show = useCallback((cpId, mark) => setState((prev) => {
    const marks = new Map(prev.marks)
    if (mark) marks.set(cpId, mark)
    else marks.delete(cpId)
    return { ...prev, marks }
  }), [])

  const pick = useCallback((cpId, color) => {
    const mark = color ? { color, updated_at: new Date().toISOString(), updated_by_name: userName } : null
    const known = saved.current
    const queue = writes.current
    const entry = queue.get(cpId) || { tail: Promise.resolve(), last: 0 }
    const seq = entry.last + 1
    show(cpId, mark)
    setError('')
    const write = async () => {
      try {
        const res = await setMark(tenderId, cpId, color || null, userName)
        if (!res.supported) throw new Error('таблицы отметок нет в базе')
        if (mark) known.set(cpId, mark)
        else known.delete(cpId)
      } catch (err) {
        // Пока шла запись, выбрали другой цвет или открыли другой тендер — отвечает следующая запись.
        if (writes.current !== queue || queue.get(cpId)?.last !== seq) return
        show(cpId, known.get(cpId) || null)
        setError(`Не удалось сохранить цвет: ${err.message}`)
      }
    }
    queue.set(cpId, { tail: entry.tail.then(write), last: seq })
  }, [tenderId, userName, show])

  const current = state.tenderId === tenderId
  return { supported: current ? state.supported : null, marks: current ? state.marks : new Map(), pick, error }
}

// Содержимое шапки компании: с правом — кнопка во всю шапку, без права — только текст. У отмеченной шапки подсказка —
// «Отмечено: зелёный · <имя>, 24.12», для диктора — «отмечено зелёным».
export function ProposalCpHead({ cpId, name, date, uploaded, basisLabel, mark, pickable, open, onToggle }) {
  const color = mark && colorOf(mark.color)
  const tip = color
    ? `Отмечено: ${color.tip}${mark.updated_by_name ? ` · ${mark.updated_by_name},` : ','} ${DAY_FMT.format(new Date(mark.updated_at))}`
    : undefined
  const body = (
    <>
      <span className="psmt-th-cp-name" title={color ? undefined : name}>{name}</span>
      {date && <span className="psmt-th-cp-date">КП от {date}</span>}
      {uploaded && (
        <span className="psmt-th-cp-uploaded" title={color ? undefined : 'Когда КП загрузили на сайт'}>загружено {uploaded}</span>
      )}
      {basisLabel && <span className="psmt-th-cp-date">{basisLabel}</span>}
      {color && <span className="ui-sr-only">, {color.sr}</span>}
    </>
  )
  if (!pickable) return <div className="psmt-mark is-static" title={tip}>{body}</div>
  return (
    <button
      type="button"
      className="psmt-mark"
      aria-haspopup="dialog"
      aria-expanded={open}
      title={tip}
      onClick={(e) => onToggle(cpId, e.currentTarget)}
    >
      {body}
    </button>
  )
}

// Окошко выбора цвета под шапкой. position: fixed — прокрутка матрицы его не обрезает. Мышь и касание применяют цвет и
// закрывают окошко; стрелки только переключают (и сразу применяют); Enter и пробел выбирают и закрывают; Esc, Tab и
// щелчок мимо закрывают. onClose(returnFocus) — вернуть ли фокус на шапку.
export function ProposalColorPicker({ name, value, anchor, onPick, onClose }) {
  const ref = useRef(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  // Под шапкой по центру видимой части (в прокрученной матрице она бывает обрезана), не помещается — над ней.
  const place = useCallback(() => {
    const el = ref.current
    const th = anchor.closest('th')
    const wrap = anchor.closest('.proposals-summary-matrix-wrap')
    if (!el || !th || !wrap) return
    const r = th.getBoundingClientRect()
    const box = wrap.getBoundingClientRect()
    const left = Math.max(r.left, box.left)
    const right = Math.min(r.right, box.right)
    if (right - left < 8) {
      closeRef.current(false)
      return
    }
    const width = el.offsetWidth
    const height = el.offsetHeight
    const below = r.bottom + 4
    const above = r.top - height - 4
    el.style.left = `${Math.max(8, Math.min((left + right) / 2 - width / 2, document.documentElement.clientWidth - width - 8))}px`
    el.style.top = `${below + height > window.innerHeight - 8 && above > 8 ? above : below}px`
  }, [anchor])

  useLayoutEffect(() => {
    place()
    ref.current?.querySelector('input:checked')?.focus({ preventScroll: true })
  }, [place])

  useEffect(() => {
    const outside = (e) => {
      if (ref.current?.contains(e.target) || anchor.closest('th')?.contains(e.target)) return
      closeRef.current(false)
    }
    const escape = (e) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      closeRef.current(true)
    }
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [anchor, place])

  const onKeyDown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onPick(e.target.value)
      onClose(true)
    } else if (e.key === 'Tab') {
      onClose(true) // дальше Tab идёт от шапки
    }
  }
  const onClick = (e, key) => {
    if (e.detail === 0) return // стрелки тоже дают click — окошко не закрываем
    e.preventDefault()
    onPick(key)
    onClose(true)
  }

  return (
    <div
      ref={ref}
      className="psmt-pop"
      role="dialog"
      aria-label={`Цвет шапки: ${name}`}
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        const to = e.relatedTarget
        if (to && !e.currentTarget.contains(to) && to !== anchor) onClose(false)
      }}
    >
      <fieldset>
        <legend>
          <span className="psmt-pop-title">Цвет шапки</span>
          <span className="psmt-pop-cp">{name}</span>
        </legend>
        {COLORS.map((c) => (
          <label key={c.key || 'none'} className="psmt-opt" onClick={(e) => onClick(e, c.key)}>
            <input type="radio" name="psmt-color" value={c.key} checked={value === c.key} onChange={() => onPick(c.key)} />
            <span className={`psmt-swatch is-${c.key || 'none'}`} aria-hidden="true" />
            <span>{c.label}</span>
          </label>
        ))}
      </fieldset>
    </div>
  )
}

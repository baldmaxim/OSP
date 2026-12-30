// Блоки «Меню действий», «Переключатель» и «Вкладки» стенда /__shared-ui (tests/tender/shared-ui-controls.test.mjs).
// Всё внутри StrictMode. Что произошло, пишется в window.__controlsLog. Кнопки data-menu-tick и data-menu-drop тест нажимает
// программно: щелчок мышью мимо меню его бы закрыл. Класс рабочего слоя экранов (ui-work) блокам переключателя и вкладок добавляет
// сам тест: в разметке стенда его нет — это проверяет shared-ui.test.mjs.
import { StrictMode, useEffect, useRef, useState } from 'react'
import { IconPencil, IconRestore, IconTrash } from '../../../src/components/icons/ActionIcons'
import { ActionMenu } from '../../../src/shared/ui/action-menu'
import { Dialog } from '../../../src/shared/ui/dialog'
import { Segmented } from '../../../src/shared/ui/segmented'
import { Tabs, tabPanelProps } from '../../../src/shared/ui/tabs'

const log = (entry) => { (window.__controlsLog ||= []).push(entry) }
// Кто в фокусе в момент выбора пункта: имя кнопки меню или тег.
const focused = () => document.activeElement?.dataset.menuOpen ?? document.activeElement?.tagName

// Ширина блоков — по окну: колонка сетки стенда шире телефона, а contain не даёт содержимому растянуть её.
const WIDE = { width: 'calc(100vw - 3rem)', maxWidth: '60rem', minWidth: 0, contain: 'inline-size' }
const ROW = { display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }

function menuSets({ tick, dropTrigger, addField }) {
  const item = (key, label, extra) => ({ key, label, onSelect: () => log(`select:${key}:focus=${focused()}`), ...extra })
  return {
    card: {
      label: 'Действия с записью',
      groups: [
        { key: 'open', items: [item('open', 'Открыть запись'), false] },
        {
          key: 'move',
          caption: 'Переместить в колонку',
          note: tick % 2 ? 'Перенос сейчас недоступен: список перечитывается' : undefined,
          items: [
            item('new', 'Новые', { mark: '#2563eb' }),
            item('work', 'В работе', { mark: '#d97706', current: true, disabled: true }),
            item('done', 'Готово', { mark: 'var(--dcs)', className: 'stand-mark-violet' }),
            null,
          ],
        },
        false,
        { key: 'empty', caption: 'Пустая группа', note: 'Её не видно', items: [false] },
        {
          key: 'rest',
          items: [
            item('edit', 'Изменить', { icon: <IconPencil size={14} /> }),
            item('restore', 'Вернуть из архива', { icon: <IconRestore size={14} />, disabled: true }),
            item('delete', 'Удалить', { icon: <IconTrash size={14} />, tone: 'danger' }),
          ],
        },
      ],
    },
    move: {
      label: 'Перенести: смета.xlsx',
      width: 'sm',
      groups: [{ key: 'move', caption: 'Перенести в…', items: [item('tz', 'Техническое задание'), item('calc', 'Расчёт'), item('misc', 'Прочее')] }],
    },
    long: {
      label: 'Длинный список',
      groups: [{ key: 'long', items: Array.from({ length: 40 }, (_, i) => item(`n${i + 1}`, `Пункт ${i + 1}`, { disabled: i === 0 || i === 39 })) }],
    },
    off: {
      label: 'Всё недоступно',
      groups: [{ key: 'off', note: 'Нет прав', items: [item('a', 'Первое', { disabled: true }), item('b', 'Второе', { disabled: true })] }],
    },
    focus: {
      label: 'Переводит фокус',
      groups: [{
        key: 'focus',
        items: [
          // Фокус уходит прямо из onSelect или сразу после отрисовки (autoFocus нового поля).
          { key: 'field', label: 'В готовое поле', onSelect: () => { log('select:field'); document.querySelector('[data-outside-field]').focus() } },
          { key: 'fresh', label: 'С новым полем', onSelect: () => { log('select:fresh'); addField() } },
          // Фокус на кнопку меню пункт не возвращает.
          item('stay', 'Без возврата на кнопку', { returnFocus: false }),
        ],
      }],
    },
    drop: {
      label: 'Убирает кнопку',
      groups: [{ key: 'drop', items: [{ key: 'drop', label: 'Убрать кнопку', onSelect: () => { dropTrigger('drop'); log(`select:drop:focus=${focused()}`) } }] }],
    },
  }
}

// Чужое окно под меню: свои обработчики Escape на document и window и закрытие щелчком, которое смотрит на метку списка.
function PlainWindow({ children }) {
  useEffect(() => {
    const on = (name) => (event) => { if (event.key === 'Escape') log(`escape:${name}`) }
    const handlers = [[document, on('document'), false], [document, on('document-capture'), true], [window, on('window'), false]]
    for (const [target, handler, capture] of handlers) target.addEventListener('keydown', handler, capture)
    return () => { for (const [target, handler, capture] of handlers) target.removeEventListener('keydown', handler, capture) }
  }, [])
  return (
    <div data-plain-window onMouseDown={() => log(`under:popup=${!!document.querySelector('[data-popup]')}`)}
      style={{ ...ROW, padding: '0.5rem', border: '1px solid var(--border-color)' }}>
      {children}
      <span data-plain-outside>Свободное место окна</span>
    </div>
  )
}

// Окно, открывшееся поверх меню само (как оповещение или вход после истёкшей сессии): фокус — в его поле, Escape — ему.
function AlertWindow({ onClose }) {
  const input = useRef(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    input.current.focus()
    input.current.setSelectionRange(input.current.value.length, input.current.value.length)
    const onKey = (event) => { if (event.key === 'Escape') { log('escape:alert'); closeRef.current() } }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  return (
    <div role="dialog" aria-modal="true" aria-label="Окно поверх меню"
      style={{ position: 'fixed', inset: 0, zIndex: 3000, display: 'grid', placeContent: 'center', gap: '0.5rem', background: 'rgba(15, 23, 42, 0.5)' }}>
      <input ref={input} type="text" aria-label="Поле окна" defaultValue="Текст поля" />
      <button type="button" onClick={onClose}>Понятно</button>
    </div>
  )
}

function MenuDemo() {
  const [open, setOpen] = useState(null) // { id, set, anchor }
  const [tick, setTick] = useState(0)
  const [dropped, setDropped] = useState([])
  const [dialog, setDialog] = useState(false)
  const [plain, setPlain] = useState(false)
  const [fixed, setFixed] = useState(false)
  const [alert, setAlert] = useState(false)
  const [field, setField] = useState(false)
  const dropTrigger = (id) => setDropped((list) => [...list, id])
  const sets = menuSets({ tick, dropTrigger, addField: () => setField(true) })

  const trigger = (id, set, style) => !dropped.includes(id) && (
    <button
      key={id} type="button" data-menu-open={id} aria-haspopup="menu" aria-expanded={open?.id === id} style={style}
      onClick={(event) => {
        const anchor = event.currentTarget
        setOpen(open?.id === id ? null : { id, set, anchor })
      }}
    >⋮ {id}</button>
  )
  // Меню рисуется там же, где его кнопки. onClose — новая функция на каждой отрисовке.
  const menu = open && (
    <ActionMenu
      anchor={open.anchor} label={sets[open.set].label} groups={sets[open.set].groups} width={sets[open.set].width}
      onClose={() => { log('close'); setOpen(null) }}
    />
  )
  const inDialog = open?.id === 'in-dialog'

  return (
    <section data-case="menu" data-tick={tick} style={{ ...WIDE, display: 'grid', gap: '0.75rem' }}>
      <style>{'.stand-mark-violet { --dcs: #7c3aed; }'}</style>
      <div style={ROW}>
        {trigger('middle', 'card')}
        {trigger('sm', 'move')}
        {trigger('long', 'long')}
        {trigger('off', 'off')}
        {trigger('drop', 'drop')}
        {trigger('focus', 'focus')}
        <input type="text" data-outside-field aria-label="Поле рядом с меню" style={{ width: '8rem' }} />
        {field && <input type="text" data-fresh-field aria-label="Новое поле" autoFocus onBlur={() => setField(false)} style={{ width: '8rem' }} />}
        <button type="button" data-menu-alert onClick={() => setAlert(true)}>Окно поверх меню</button>
        <button type="button" data-menu-tick onClick={() => setTick((n) => n + 1)}>Перерисовать</button>
        <button type="button" data-menu-drop onClick={() => open && dropTrigger(open.id)}>Убрать кнопку меню</button>
        <button type="button" data-menu-reset onClick={() => { setDropped([]); setTick(0) }}>Вернуть кнопки</button>
        <button type="button" data-fixed-toggle onClick={() => setFixed((v) => !v)}>Кнопки у краёв</button>
        <button type="button" data-menu-dialog onClick={() => setDialog(true)}>Окно под меню</button>
        <button type="button" data-plain-open onClick={() => setPlain((v) => !v)}>Чужое окно под меню</button>
      </div>
      <div data-scroll-box style={{ height: '6rem', overflow: 'auto', border: '1px solid var(--border-color)' }}>
        <div style={{ height: '20rem', padding: '0.5rem' }}>{trigger('boxed', 'card', { marginLeft: '8rem' })}</div>
      </div>
      {fixed && (
        <>
          {trigger('fixed-right', 'card', { position: 'fixed', right: 0, top: '30%', zIndex: 10 })}
          {trigger('fixed-bottom', 'card', { position: 'fixed', left: '50%', bottom: 0, zIndex: 10 })}
          {trigger('fixed-corner', 'move', { position: 'fixed', right: 0, bottom: 0, zIndex: 10 })}
        </>
      )}
      {alert && <AlertWindow onClose={() => setAlert(false)} />}
      {plain && <PlainWindow>{trigger('in-plain', 'card')}</PlainWindow>}
      {dialog && (
        <Dialog title="Окно под меню" onClose={() => setDialog(false)}>
          {trigger('in-dialog', 'card')}
          {inDialog && menu}
        </Dialog>
      )}
      {!inDialog && menu}
    </section>
  )
}

const VIEWS = [{ value: 'board', label: 'Доска' }, { value: 'list', label: 'Реестр', title: 'Все записи таблицей' }]
const PARTS = [{ value: 'stage', label: 'Этап' }, { value: 'sto', label: 'СТО' }, { value: 'oks', label: 'ОКС' }]

function SegmentedDemo() {
  const [view, setView] = useState('board')
  const [part, setPart] = useState('stage')
  const pick = (name, set) => (value) => { log(`segmented:${name}:${value}`); set(value) }
  return (
    <section data-case="segmented" style={{ ...WIDE, display: 'grid', gap: '0.75rem', justifyItems: 'start' }}>
      <div data-segmented="md"><Segmented options={VIEWS} value={view} onChange={pick('view', setView)} label="Вид" /></div>
      <div data-segmented="sm" style={{ ...ROW, '--ui-control-h': '1.875rem' }}>
        <span id="controls-by">Колонки:</span>
        <Segmented options={PARTS} value={part} onChange={pick('part', setPart)} labelledBy="controls-by" size="sm" className="stand-outer" />
      </div>
      <div data-segmented="stretch" style={{ width: '20rem', '--ui-control-h': '2.375rem' }}>
        <Segmented options={PARTS} value={part} onChange={pick('part', setPart)} label="Колонки во всю ширину" size="sm" stretch />
      </div>
    </section>
  )
}

const PAIR = [{ key: 'general', label: 'Общая', mounted: true }, { key: 'history', label: 'История' }]
const MANY = ['Общая', 'Документы', 'Обсуждение', 'Согласование', 'Расчёты', 'Замечания', 'История']
  .map((label, i) => ({ key: `t${i + 1}`, label }))

function TabsCase({ name, tabs, aside, style }) {
  const [value, setValue] = useState(tabs[0].key)
  const change = (key) => { log(`tabs:${name}:${key}`); setValue(key) }
  return (
    <div data-tabs={name} style={{ minWidth: 0, ...style }}>
      <Tabs tabs={tabs} value={value} onChange={change} label={`Разделы ${name}`} idPrefix={`stand-${name}`} aside={aside} className="stand-bar" />
      {tabs.map((tab) => (tab.mounted || tab.key === value) && (
        <div key={tab.key} {...tabPanelProps(`stand-${name}`, tab.key)} hidden={tab.key !== value} style={{ padding: '0.5rem 1.25rem' }}>
          Панель «{tab.label}»
        </div>
      ))}
    </div>
  )
}

function TabsDemo() {
  return (
    <section data-case="tabs" style={{ ...WIDE, display: 'grid', gap: '0.75rem' }}>
      <TabsCase name="pair" tabs={PAIR} />
      <TabsCase
        name="aside" tabs={PAIR}
        aside={<button type="button" data-aside style={{ marginBottom: '0.375rem' }}>Действие у края</button>}
      />
      <TabsCase name="narrow" tabs={MANY} style={{ width: '20rem', maxWidth: '100%' }} />
      <TabsCase name="tall" tabs={PAIR} style={{ '--sh-tab-min-h': '2.5rem' }} />
    </section>
  )
}

export default function ControlsDemo() {
  return (
    <StrictMode>
      <div data-stand-block="controls" style={{ display: 'grid', gap: '1.5rem' }}>
        <MenuDemo />
        <SegmentedDemo />
        <TabsDemo />
      </div>
    </StrictMode>
  )
}

// Стенд общих UI-примитивов src/shared/ui (маршрут /__shared-ui; только для тестов, в приложение не входит).
// Компоненты показаны в обёртках фиксированной ширины 20rem, 35.9rem, 36.1rem и 60rem — по порогам контейнера (36rem и
// 24rem у списка и декора, 60rem у баннера; у чипа контакта — 36rem, он внизу страницы, блок data-stand-block="contact-chip"). Страница вне среза хаба: ни .thp, ни CSS страницы — только слой и тема портала.
// Тема — атрибут data-theme на <html> (тест ставит его сам).
import { useRef, useState } from 'react'
import IconTile from '../../../src/components/IconTile'
import { IconDocument, IconPackage, IconCalculator, IconShieldCheck } from '../../../src/components/icons/TenderHubIcons'
import { IconMail } from '../../../src/components/icons/ToolbarIcons'
import { BlueprintDecor } from '../../../src/shared/ui/blueprint-decor'
import { ContactChip } from '../../../src/shared/ui/contact-chip'
import { CountChip } from '../../../src/shared/ui/count-chip'
import { Dialog } from '../../../src/shared/ui/dialog'
import { GuidedTour } from '../../../src/shared/ui/guided-tour'
import { LinkBanner } from '../../../src/shared/ui/link-banner'
import { LinkList, LinkListItem } from '../../../src/shared/ui/link-list'
import { LoadingState } from '../../../src/shared/ui/loading-state'
import ControlsDemo from './shared-ui-controls.jsx'
import RegistryDemo from './shared-ui-registry.jsx'

const WIDTHS = ['20rem', '35.9rem', '36.1rem', '60rem']

const icon = (tone, Icon) => <IconTile tone={tone}><Icon /></IconTile>

function Banner({ variant }) {
  return (
    <LinkBanner
      to="/stand/target"
      title="Реестр"
      meta={<CountChip value={1234} label="в работе" tone="accent" data-counter="banner" />}
      cta="Открыть реестр"
      decor={<BlueprintDecor variant={variant} />}
      linkTitle={`Баннер, декор ${variant}`}
    />
  )
}

// Строки с готовыми значениями: все тона, ноль, четырёхзначные числа, длинное название, строка без чипов.
function ReadyList() {
  return (
    <LinkList label="Готовые значения">
      <LinkListItem
        to="/stand/a" icon={icon('sky', IconDocument)} title="Две пары"
        meta={<>
          <CountChip value={1234} label="в работе" tone="accent" data-counter="a-accent" />
          <CountChip value={1234} label="не начаты" tone="neutral" data-counter="a-neutral" />
        </>}
      />
      <LinkListItem
        to="/stand/b" icon={icon('teal', IconCalculator)} title="Три чипа"
        meta={<>
          <CountChip value={8} label="в работе" tone="accent" />
          <CountChip value={9} label="не начаты" tone="neutral" />
          <CountChip value={1234} label="ожидают КП" tone="warn" data-counter="b-warn" />
        </>}
      />
      <LinkListItem
        to="/stand/c" icon={icon('amber', IconShieldCheck)} title="Предупреждение"
        meta={<CountChip value={162} label="на проверке" tone="warn" />}
      />
      <LinkListItem
        to="/stand/d" icon={icon('violet', IconPackage)} title="Нули"
        meta={<>
          <CountChip value={0} label="в работе" tone="accent" data-counter="d-zero-accent" />
          <CountChip value={0} label="ожидают КП" tone="warn" data-counter="d-zero-warn" />
        </>}
      />
      <LinkListItem
        to="/stand/e" icon={icon('sky', IconDocument)}
        title="Очень длинное название строки, которое переносится на несколько строк при узкой ширине списка"
        meta={<>
          <CountChip value={5} label="в работе" tone="accent" />
          <CountChip value={4} label="не начаты" tone="neutral" />
        </>}
      />
      <LinkListItem to="/stand/f" icon={icon('teal', IconCalculator)} title="Без чипов" />
    </LinkList>
  )
}

// Заглушки загрузки и ошибки отдельного счётчика.
function StatesList({ busy }) {
  return (
    <LinkList label="Состояния" busy={busy}>
      <LinkListItem
        to="/stand/g" icon={icon('sky', IconDocument)} title="Загрузка"
        meta={<>
          <CountChip state="loading" data-counter="g-loading-1" />
          <CountChip state="loading" data-counter="g-loading-2" />
        </>}
      />
      <LinkListItem
        to="/stand/h" icon={icon('amber', IconShieldCheck)} title="Ошибка счётчика"
        meta={<CountChip value={null} state="failed" label="на проверке" tone="warn" data-counter="h-failed" />}
      />
      <LinkListItem
        to="/stand/i" icon={icon('teal', IconCalculator)} title="Смешанное"
        meta={<>
          <CountChip value={7} label="в работе" tone="accent" />
          <CountChip state="failed" label="не начаты" tone="neutral" />
        </>}
      />
    </LinkList>
  )
}

// Чип контакта (волна 18.12.2026): в обёртках 20rem, 35.9rem, 36.1rem и 60rem (порог контейнера — 36rem), с очень длинным адресом,
// без значка и ссылки, и один чип с «копирование не удалось» (свой copy, возвращающий false). Обёртки data-chip-width — вне
// секций data-width, чтобы не пересекаться с проверками баннера и списка.
const CHIP_WIDTHS = ['20rem', '35.9rem', '36.1rem', '60rem']
function ContactChips() {
  return (
    <div data-stand-block="contact-chip" style={{ display: 'grid', gap: '1.5rem', justifyItems: 'start' }}>
      {CHIP_WIDTHS.map((width) => (
        <div key={width} data-chip-width={width} style={{ width }}>
          <ContactChip
            align="end"
            label="Связь с отделом"
            value="desk@example.ru"
            href="mailto:desk@example.ru"
            icon={<IconMail size={16} />}
            copyAriaLabel="Скопировать адрес desk@example.ru"
            data-chip="mail"
          />
        </div>
      ))}
      <div data-chip-width="long" style={{ width: '20rem' }}>
        <ContactChip
          label="Длинный адрес"
          value="very.long.mailbox.name.for.requests@subdomain.example-company-name.ru"
          href="mailto:very.long.mailbox.name.for.requests@subdomain.example-company-name.ru"
          icon={<IconMail size={16} />}
          data-chip="long"
        />
      </div>
      <div data-chip-width="plain" style={{ width: '60rem' }}>
        <ContactChip label="Телефон" value="+7 495 000-00-00" copyLabel="Копировать" copiedLabel="Готово" data-chip="plain" />
      </div>
      <div data-chip-width="failing" style={{ width: '60rem' }}>
        <ContactChip label="Не копируется" value="no-copy@example.ru" href="mailto:no-copy@example.ru" copy={async () => false} data-chip="failing" />
      </div>
    </div>
  )
}

// Окна: обычное, с закрытием щелчком по подложке, такое же во время операции (busy) и панели снизу (sheet) — свободная и занятая.
function DialogDemo() {
  const [open, setOpen] = useState(null)
  return (
    <section data-stand-block="dialog" style={{ display: 'flex', gap: '0.5rem' }}>
      {['plain', 'dismiss', 'busy', 'sheet', 'sheet-busy'].map((kind) => (
        <button key={kind} type="button" data-dialog={kind} onClick={() => setOpen(kind)}>Окно {kind}</button>
      ))}
      {open && (
        <Dialog title={`Окно ${open}`} onClose={() => setOpen(null)} busy={open.endsWith('busy')} sheet={open.startsWith('sheet')}
          dismissOnBackdrop={open !== 'plain'}>
          <p>Текст окна</p>
        </Dialog>
      )}
    </section>
  )
}

// Подсказки по шагам GuidedTour (tests/tender/guided-tour.test.mjs): три места в области data-tour-area и один шаг без места.
// Управление — кнопки data-tour-* вне области: во время показа тест нажимает их программно. Второе место по кнопке переезжает новым
// узлом внутрь соседнего блока, любое место убирается (на его месте — новая кнопка) и возвращается. «page» — показ без scope.
// data-tour-foreign — inert, поставленный самой страницей до показа.
const TOUR_STEPS = [
  { key: 'first', target: '[data-tour-place="first"]', title: 'Первое место', text: 'Кнопка этого места открывает окно.' },
  { key: 'missing', target: '[data-tour-place="missing"]', title: 'Места нет', text: 'Такой шаг пропускается.' },
  { key: 'second', target: '[data-tour-place="second"]', title: 'Второе место', text: 'Это место переезжает в соседний блок.' },
  { key: 'third', target: '[data-tour-place="third"]', title: 'Третье место', text: 'Последний шаг.' },
]

function TourDemo() {
  const [tour, setTour] = useState(null) // null | 'area' | 'page'
  const [moved, setMoved] = useState(false)
  const [hidden, setHidden] = useState(null)
  const [windowOpen, setWindowOpen] = useState(false)
  const [result, setResult] = useState('') // с чем закрыт показ: atLast
  const startRef = useRef(null)
  const start = (kind) => { setMoved(false); setHidden(null); setResult(''); setTour(kind) }
  const place = (key, children) => (hidden === key
    ? <button key="instead" type="button" data-tour-hit="instead">Вместо места</button>
    : <div key={key} data-tour-place={key} style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', padding: '0.5rem', border: '1px solid var(--border-color)' }}>{children}</div>)
  const second = place('second', <button type="button" data-tour-hit="second">Действие второго места</button>)

  return (
    <section data-stand-block="guided-tour" data-tour-result={result} style={{ display: 'grid', gap: '0.75rem', width: '20rem' }}>
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        <button ref={startRef} type="button" data-tour-start="area" onClick={() => start('area')}>Подсказки</button>
        <button type="button" data-tour-start="page" onClick={() => start('page')}>Подсказки без области</button>
        <button type="button" data-tour-move onClick={() => setMoved(true)}>Переставить второе место</button>
        {['first', 'second', 'third'].map((key) => <button key={key} type="button" data-tour-hide={key} onClick={() => setHidden(key)}>Убрать {key}</button>)}
        <button type="button" data-tour-show onClick={() => setHidden(null)}>Вернуть место</button>
        <button type="button" data-tour-window onClick={() => setWindowOpen(true)}>Окно поверх</button>
        <button type="button" data-tour-drop onClick={() => setTour(null)}>Убрать показ со страницы</button>
      </div>
      <div data-tour-area style={{ display: 'grid', gap: '0.75rem' }}>
        {place('first', <>
          <button type="button" data-tour-hit="first" onClick={() => setWindowOpen(true)}>Открыть окно</button>
          <input type="text" aria-label="Поле первого места" />
        </>)}
        <div data-tour-neighbor style={{ display: 'grid', gap: '0.5rem' }}>
          <button type="button" data-tour-hit="neighbor">Соседнее действие</button>
          {moved && second}
        </div>
        {!moved && second}
        {place('third', <button type="button" data-tour-hit="third">Действие третьего места</button>)}
        <p role="status">Строка состояния</p>
        <div data-tour-foreign inert=""><button type="button">Закрыто страницей</button></div>
      </div>
      {windowOpen && <Dialog title="Окно поверх подсказок" onClose={() => setWindowOpen(false)}><p>Текст окна</p></Dialog>}
      {tour && (
        <GuidedTour
          steps={TOUR_STEPS}
          {...(tour === 'area' ? { scope: '[data-tour-area]' } : {})}
          returnFocus={() => startRef.current}
          onClose={(atLast) => { setTour(null); setResult(String(atLast)) }}
        />
      )}
    </section>
  )
}

export default function SharedUiStand() {
  return (
    <div data-stand="shared-ui" style={{ padding: '1rem', display: 'grid', gap: '2rem', justifyItems: 'start' }}>
      {WIDTHS.map((width) => (
        <section key={width} data-width={width} style={{ width, display: 'grid', gap: '1rem' }}>
          <div data-case="banner-grid"><Banner variant="grid" /></div>
          <div data-case="banner-site"><Banner variant="site" /></div>
          <div data-case="list-ready"><ReadyList /></div>
          <div data-case="list-states"><StatesList busy /></div>
        </section>
      ))}
      <ContactChips />
      <section data-stand-block="loading-state">
        <LoadingState label="Загружаем записи…" />
      </section>
      <ControlsDemo />
      <RegistryDemo />
      <DialogDemo />
      <TourDemo />
    </div>
  )
}

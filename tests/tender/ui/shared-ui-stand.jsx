// Стенд общих UI-примитивов src/shared/ui (маршрут /__shared-ui; только для тестов, в приложение не входит).
// Компоненты показаны в обёртках фиксированной ширины 20rem, 35.9rem, 36.1rem и 60rem — по порогам контейнера (36rem и
// 24rem у списка и декора, 60rem у баннера). Страница вне среза хаба: ни .thp, ни CSS страницы — только слой и тема портала.
// Тема — атрибут data-theme на <html> (тест ставит его сам).
import IconTile from '../../../src/components/IconTile'
import { IconDocument, IconPackage, IconCalculator, IconShieldCheck } from '../../../src/components/icons/TenderHubIcons'
import { BlueprintDecor } from '../../../src/shared/ui/blueprint-decor'
import { CountChip } from '../../../src/shared/ui/count-chip'
import { LinkBanner } from '../../../src/shared/ui/link-banner'
import { LinkList, LinkListItem } from '../../../src/shared/ui/link-list'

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
    </div>
  )
}

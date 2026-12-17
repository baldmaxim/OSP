import { BlueprintDecor } from '../../../shared/ui/blueprint-decor'
import { LinkBanner } from '../../../shared/ui/link-banner'
import { bannerInWork, bannerLinkTitle, inWorkBreakdown } from '../model/hubModel.js'

// Баннер «Реестр тендеров»: одна ссылка в реестр (/tenders/construction), под названием — строка «● N в работе»,
// справа — декор «стройплощадка» на CSS. Направления в тексте не называются: гарантийный отдел, совместные и прочие
// выбираются переключателем в шапке реестра (подсказка ссылки). Показывается, только если роли открыто хотя бы одно направление.
//
// Строка «в работе» — простой текст, а не чип (как в макете): точка акцентного цвета, число, подпись. Ноль — приглушённо
// (цвет --text-secondary, не opacity). Ошибка счётчика (или всего вызова) — строка скрыта; загрузка — заглушка.
// Подсказка строки — статус и разбивка по разрешённым направлениям (упавшие — «нет данных»).
// Скрытые запятые (.ui-sr-only) — для диктора: «Реестр тендеров, 2 в работе, Открыть реестр».
export default function TendersRegistryBanner({ allowed, status, counts, failed }) {
  const inWork = status === 'ready' ? bannerInWork(allowed, counts, failed) : null

  let meta = null
  if (status === 'loading') {
    meta = <span className="thp-inwork thp-inwork--loading" aria-hidden="true" />
  } else if (inWork !== null) {
    meta = (
      <span
        className={`thp-inwork${inWork === 0 ? ' thp-inwork--zero' : ''}`}
        data-counter="bannerInWork"
        title={inWorkBreakdown(allowed, counts, failed)}
      >
        <span className="ui-sr-only">, </span>
        <span className="thp-inwork__dot" aria-hidden="true" />
        <span className="thp-inwork__text">
          <span className="thp-inwork__value">{inWork.toLocaleString('ru-RU')}</span> в работе
        </span>
        <span className="ui-sr-only">, </span>
      </span>
    )
  }

  return (
    <LinkBanner
      to="/tenders/construction"
      title="Реестр тендеров"
      linkTitle={bannerLinkTitle(allowed)}
      meta={meta}
      cta="Открыть реестр"
      decor={<BlueprintDecor variant="site" />}
      className="thp-banner"
    />
  )
}

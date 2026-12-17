import siteDrawing from './blueprint.svg?raw'

// Декор «калька» для баннера: рисунок заказчика (su10-blueprint.svg) встроен в разметку, чтобы линии и грани
// следовали теме портала (currentColor и переменные CSS не работают из <img> и background: url()).
//
// variant — 'grid': одна сетка (для баннеров без «стройки»);
//           'site' (по умолчанию): сетка и рисунок стройплощадки — башенный кран и четыре здания.
//
// Слой кладётся внутрь позиционированного родителя (баннера) соседом текста: растягивается на весь родитель, скрыт от
// диктора (aria-hidden) и не принимает указатель. Пороги (≤36rem / ≤24rem) — по ближайшему контейнеру, то есть по
// ширине самого баннера. Рисунок — константа из файла, не пользовательский ввод.
export default function BlueprintDecor({ variant = 'site' }) {
  const site = variant !== 'grid'
  return (
    <span className={`sh-blueprint sh-blueprint--${site ? 'site' : 'grid'}`} aria-hidden="true">
      {site ? <span className="sh-blueprint__scene" dangerouslySetInnerHTML={{ __html: siteDrawing }} /> : null}
    </span>
  )
}

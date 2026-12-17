// Декор «калька» для баннера — только CSS: ни svg, ни img, ни data-URI (решение владельца 2026-12-17).
//
// variant — 'grid': одна сетка (для баннеров без «стройки»);
//           'site' (по умолчанию): сетка и стройплощадка — башенный кран и четыре здания.
//
// Слой кладётся внутрь позиционированного родителя (баннера) соседом текста: растягивается на весь родитель, скрыт от
// диктора (aria-hidden) и не принимает указатель. Пороги (≤36rem / ≤24rem) — по ближайшему контейнеру, то есть по
// ширине самого баннера. Элементов разметки — не больше девяти (у grid — один).
export default function BlueprintDecor({ variant = 'site' }) {
  const site = variant !== 'grid'
  return (
    <span className={`sh-blueprint sh-blueprint--${site ? 'site' : 'grid'}`} aria-hidden="true">
      {site ? (
        <span className="sh-blueprint__scene">
          <span className="sh-blueprint__b sh-blueprint__b--rear" />
          <span className="sh-blueprint__b sh-blueprint__b--right" />
          <span className="sh-blueprint__mast" />
          <span className="sh-blueprint__jib" />
          <span className="sh-blueprint__load" />
          <span className="sh-blueprint__b sh-blueprint__b--front" />
          <span className="sh-blueprint__b sh-blueprint__b--mid" />
        </span>
      ) : null}
    </span>
  )
}

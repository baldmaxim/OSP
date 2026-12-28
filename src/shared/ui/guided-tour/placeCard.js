// Место карточки подсказки у подсвеченного прямоугольника. Чистая геометрия, в координатах окна.
const GAP = 14 // от рамки до карточки (в зазоре — стрелка)
const EDGE = 12 // от карточки до края окна

const clamp = (v, min, max) => Math.max(min, Math.min(v, Math.max(min, max)))

// hole { x, y, w, h }, card { w, h }, view { w, h }, order — стороны по предпочтению.
// → { x, y, side, arrow } — первая сторона, где карточка помещается целиком; иначе — внутри рамки, справа вверху (side: 'inside').
// arrow — смещение стрелки вдоль стороны карточки.
export function placeCard(hole, card, view, order = ['below', 'above', 'left', 'right']) {
  const alongX = clamp(hole.x + Math.min(24, hole.w / 2) - 24, EDGE, view.w - card.w - EDGE)
  const alongY = clamp(hole.y + hole.h / 2 - 34, EDGE, view.h - card.h - EDGE)
  const spots = {
    below: { x: alongX, y: hole.y + hole.h + GAP },
    above: { x: alongX, y: hole.y - GAP - card.h },
    left: { x: hole.x - GAP - card.w, y: alongY },
    right: { x: hole.x + hole.w + GAP, y: alongY },
  }
  const fits = ({ x, y }) => x >= EDGE && y >= EDGE && x + card.w <= view.w - EDGE && y + card.h <= view.h - EDGE
  const side = order.find((s) => fits(spots[s]))
  if (!side) {
    return {
      x: clamp(hole.x + hole.w - card.w - 160, EDGE, view.w - card.w - EDGE),
      y: clamp(hole.y + 60, EDGE, view.h - card.h - EDGE),
      side: 'inside',
      arrow: 0,
    }
  }
  const spot = spots[side]
  const arrow = side === 'left' || side === 'right'
    ? clamp(hole.y + hole.h / 2 - spot.y, 16, card.h - 16)
    : clamp(hole.x + Math.min(30, hole.w / 2) - spot.x, 16, card.w - 16)
  return { ...spot, side, arrow }
}

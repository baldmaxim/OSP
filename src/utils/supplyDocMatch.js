// Строки документа поставщика (счёт, КП, УПД) → позиции ВОР расценки снабжением. Только решения, без запросов.
//
// Позиции всех ВОР тендера складываются в группы одинаковых — то же наименование (ключ normName) и те же ед. изм.:
// одна цена из документа ставится всем позициям группы (как подстановка в одинаковые позиции при вводе руками).
// Строка документа сопоставляется сначала точно (тот же ключ наименования — с артикулом или без), затем по
// похожести. Похожесть документа — своя, только в браузере (каждое сопоставление видит человек), из трёх признаков:
//  • слова и числа — тот же расчёт, что у «похожих цен» в базе (utils/supplySimilarity), поверх раскрытых сокращений
//    («ВГП» — водогазопроводная, «2-лапковая» — двухлапковая, «DN» — Ду);
//  • текст целиком — доля общих сочетаний из трёх букв (как pg_trgm): ловит другой порядок слов, слитное написание
//    («гофротруба»), опечатки и разницу в длине наименования, где отдельные слова не совпали;
//  • артикул — код, который в тендере есть только у одной позиции (91920, 51020R, 221-413, РЗ-ЦХ-10): совпал —
//    почти наверняка та же позиция, даже если поставщик назвал её по-своему («Клемма WAGO 221-413 3-проводная»).
//    Артикул из колонки документа (ЭТМ: «Артикул» рядом с «Кодом товара») надёжнее: он находит и позиции разных ВОР,
//    где тот же артикул записан в разных наименованиях, и обрезанный поставщиком («…-LSZH-U» вместо «…-LSZH-UV»);
//  • количество — спецификацию поставщик считает по объёму ВОР: совпало (с округлением до упаковки) — чуть выше;
//  • вид материала — первое слово позиции: нет его в строке документа — не выбирается сама, если остальное совпало
//    не вполне («Компьютерная розетка … RJ-45, UTP, Cat.5e» — не «Патч-корд …-UTP-RJ45-C5E»).
// Разные числа (размер, сечение, диаметр) у обоих — уже другой материал: такая пара в список попадает, но сама не
// выбирается. Одна группа — одной строке документа: сначала точные, затем самые похожие (другая ед. изм. — чуть ниже).
// Одна строка может закрыть несколько групп: те же артикул или материал под другой записью (also).
// Цена документа — за его единицу: упаковка штук и бухта метров делятся на единицу позиции (docPack).
import { normName } from './supplyRateHelpers.js'
import { roundMoney } from './money.js'
import { canonUnit, nameParts, prepareName, sameWord, scoreParts, unitsCompatible } from './supplySimilarity.js'
import { unitSignature } from './supplyAutoImport.js'

// Сколько кандидатов у строки документа (в окне видно первые несколько, остальные — «ещё»).
export const MATCH_CANDIDATES = 12
// Сопоставляется сама — не ниже этого; в списке выбора — не ниже LIST_MIN.
export const AUTO_MIN = 0.6
export const LIST_MIN = 0.3
// Другая ед. изм. — кандидат чуть ниже: штуки и упаковки поставщики пишут как попало, но при равной похожести
// позиция с той же ед. изм. вернее.
const UNIT_PENALTY = 0.08
// Артикул из колонки документа — сильнее похожести; обрезанным считается начало от 12 знаков, без хвоста до 4 знаков.
const ARTICLE_SCORE = 0.9
const ARTICLE_PREFIX_MIN = 12
const ARTICLE_TAIL_MAX = 4
// Количество как в ВОР: только от 3 единиц («1 шт» совпало бы у всего), поднимает уже похожие.
const QTY_MIN = 3
const QTY_NEAR_FROM = 0.9
const QTY_NEAR_TO = 1.35
const QTY_BONUS = 0.06
const QTY_SCORE_MIN = 0.45
const PACK_QTY_FAR = 3
// Вид материала: совпало меньше KIND_SURE и первого слова позиции нет в строке — сама не выбирается.
const KIND_SURE = 0.75
const KIND_CAP = 0.45
// Материал под другой записью: все слова и числа более короткого наименования есть в другом, слов — не меньше 3.
const SAME_MATERIAL_WORDS = 3

// docViews — [{ name, positions }] (позиции списков ВОР). Ответ — группы { key, k, name, unit, units, parts, targets }.
export function positionGroups(docViews) {
  const map = new Map()
  for (const d of docViews || []) {
    for (const p of d.positions || []) {
      if (!p.k) continue
      const key = `${p.k}|${unitSignature(p)}`
      let g = map.get(key)
      if (!g) {
        g = { key, k: p.k, name: p.name, unit: p.units ? null : (p.unit || null), units: p.units ? p.units.map((u) => u.unit) : null, parts: nameParts(p.name), targets: [] }
        map.set(key, g)
      }
      g.targets.push({ doc: d.name, position: p })
    }
  }
  return [...map.values()]
}

// Ед. изм. строки документа подходит позиции: та же (шт. = штук, м = м.п., упак = уп, тн = т), не указана — подходит.
// Штука и комплект — одно (18.11.2026, тендер № 860: щит ЩФО в ВОР «компл», в КП «шт.» — окно требовало «1 шт = 1 компл»), если
// в наименовании не сказано, сколько штук в комплекте («Комплект крепежа (10 шт)» — пересчёт, docPack).
const PACK_UNITS = new Set(['уп', 'набор'])
const PIECE_UNITS = new Set(['шт', 'компл'])
const ROLL_UNITS = new Set(['шт', 'бухта', 'катушка', 'рулон', 'барабан', 'моток', ...PACK_UNITS])
const sameUnit = (a, b) => unitsCompatible(a, b) || canonUnit(a) === canonUnit(b) || (PACK_UNITS.has(canonUnit(a)) && PACK_UNITS.has(canonUnit(b)))
  || (PIECE_UNITS.has(canonUnit(a)) && PIECE_UNITS.has(canonUnit(b)))
export const groupUnitOk = (unit, g) => (g.units ? g.units.some((u) => sameUnit(unit, u)) : sameUnit(unit, g.unit))
// Подходит только как «штука = комплект», а не та же ед. изм.
const pieceForSet = (unit, g) => !g.units && !!unit && !!g.unit && canonUnit(unit) !== canonUnit(g.unit) && PIECE_UNITS.has(canonUnit(unit)) && PIECE_UNITS.has(canonUnit(g.unit))

// Единицы, которые пересчитываются сами: кабель в км, металл в т и кг, крепёж в тысячах и сотнях.
const UNIT_SCALE = { 'км>м': 1000, 'м>км': 0.001, 'т>кг': 1000, 'кг>т': 0.001, 'тыс шт>шт': 1000 }
function unitScale(from, to) {
  const known = UNIT_SCALE[`${from}>${to}`]
  if (known) return known
  const m = /^([0-9]+) ?(шт|м|кг|л|т)$/.exec(from)
  return m && m[2] === to ? Number(m[1]) : null
}
const lastLength = (name) => {
  const metres = [...name.matchAll(/(^|[^0-9.,xх×*-])([0-9]+(?:[.,][0-9]+)?)\s*(?:м|метр[а-я]*)(?![a-zа-я0-9])/g)]
  if (metres.length) return Number(metres[metres.length - 1][2].replace(',', '.'))
  const mm = /(?:^|[^a-zа-я])l\s*=?\s*([0-9]{3,5})(?![0-9])|(?:^|[^0-9])([0-9]{4,5})\s*мм/.exec(name)
  return mm ? Number(mm[1] || mm[2]) / 1000 : null
}
const countIn = (name) => {
  const m = /([0-9]+)\s*(?:шт|штук)/.exec(name)
  return m ? Number(m[1]) : null
}
// Сколько в упаковке, если единица строки — упаковка, а в наименовании число в скобках в конце: «8x120 клиновой анкер (75)», цена за
// упак. Только в конце и только при упаковке: в других местах скобки — это что угодно («Кабель (2х1,5)», «Труба (20)»).
const bareCountIn = (name) => {
  const m = /\(\s*([0-9]{1,5})\s*\)\s*$/.exec(name)
  return m && Number(m[1]) > 1 ? Number(m[1]) : null
}
const textOf = (name) => String(name || '').toLowerCase().replace(/ё/g, 'е')
// Толщина из наименования, м: «толщ. 50 мм», «толщиной 100мм», «t=2 мм», «δ=20 мм».
const THICKNESS_RE = /(?:толщ\S*\s*|(?:^|[^a-zа-я])[tδ]\s*=\s*)([0-9]+(?:[.,][0-9]+)?)\s*мм/
export const thicknessM = (name) => {
  const m = THICKNESS_RE.exec(textOf(name))
  return m ? Number(m[1].replace(',', '.')) / 1000 : null
}

// Сколько единиц позиции в одной единице строки документа; цена делится на это число. Единицы с постоянным пересчётом
// (км и м, т и кг, тыс. шт) — всегда; остальное — только если написано: упаковка штук («Стяжка 7.6х300 (100 шт.)» или
// колонка «В упаковке», упак → шт), бухта метров («Витая пара … 305м», шт → м), длина изделия («Лоток L3000», шт → м) и
// наоборот, по наименованию позиции (groupName): шт → упак («Стяжка СК-300 (100шт.)»), м → шт («Арматура 10мм, 11,7м»); м3 и
// м2 — через толщину («Утеплитель толщ. 50 мм»: 1 м3 = 20 м2).
// Иначе null: цену делим только на то, что сказал поставщик. Метры — отдельным числом: «ИК-30м» и «2х0,75 м» — не длина.
export function docPack(item, unit, groupName = null) {
  const from = canonUnit(item?.unit)
  const to = canonUnit(unit)
  if (from !== to && PIECE_UNITS.has(from) && PIECE_UNITS.has(to)) {
    const count = countIn(textOf(groupName)) || countIn(textOf(item.name))
    if (!(count > 1)) return null
    return to === 'шт' ? count : 1 / count
  }
  if (!from || !to || sameUnit(from, to)) return null
  const scale = unitScale(from, to)
  if (scale) return scale
  const name = textOf(item.name)
  let n = null
  if (to === 'шт' && PACK_UNITS.has(from)) n = item.packQty || countIn(name) || bareCountIn(name)
  else if (to === 'м' && ROLL_UNITS.has(from)) n = lastLength(name) || (from === 'шт' ? null : item.packQty)
  else if (PACK_UNITS.has(to) && from === 'шт') {
    const count = countIn(textOf(groupName)) || countIn(name)
    n = count ? 1 / count : null
  } else if (to === 'шт' && from === 'м') {
    const length = lastLength(textOf(groupName))
    n = length ? 1 / length : null
  } else if ((to === 'м2' && from === 'м3') || (to === 'м3' && from === 'м2')) {
    const t = thicknessM(groupName) || thicknessM(name)
    if (t) n = to === 'м2' ? 1 / t : t
  }
  return n != null && Number.isFinite(n) && n > 0 && n !== 1 ? n : null
}

// Сколько единиц позиции в единице строки: указал человек (packs: ключ наименования → число) или написано в документе.
const groupKeys = (g) => g.ks || [g.k]
export const lineManualPack = (line, g) => {
  if (!line?.packs) return null
  for (const k of groupKeys(g)) if (line.packs[k] > 0) return line.packs[k]
  return null
}
export const linePack = (line, g) => lineManualPack(line, g) ?? docPack(line, g.unit, g.name)
// Человек сказал, что строка — не эта позиция (no: ключи наименований).
export const lineRejects = (line, g) => !!line?.no?.length && groupKeys(g).some((k) => line.no.includes(k))

// Позиции, выбранные человеком для строки документа (k, also): выбор идёт по ключу наименования, а одно наименование бывает в разных
// ед. изм. («Кран шаровой Ду15» в шт и компл) — достаётся той, что подходит по единице; ни одна не подходит — всем. Выбор — среди записей
// одного наименования: строку, взятую человеком для позиции в другой ед. изм. (окно «без цены из счетов», 01.12.2026), не отнимает
// другое наименование той же строки, подошедшее по единице.
export function pickedGroups(line, index) {
  const out = new Set()
  for (const k of new Set([line.k, ...(line.also || [])].filter(Boolean))) {
    const groups = (index.byKey.get(k) || []).filter((g) => !lineRejects(line, g))
    const fits = groups.filter((g) => (g.units ? null : linePack(line, g)) != null || groupUnitOk(line.unit, g))
    const exact = fits.filter((g) => !pieceForSet(line.unit, g))
    for (const g of exact.length ? exact : fits.length ? fits : groups) out.add(g)
  }
  return [...out]
}

// Объёмы позиции: в каждом ВОР и во всех вместе.
function volumesOf(g) {
  const volumes = []
  for (const t of g.targets || []) {
    for (const u of t.position?.units || [t.position]) if (u?.volume > 0) volumes.push(Number(u.volume))
  }
  if (volumes.length > 1) volumes.push(volumes.reduce((s, v) => s + v, 0))
  return volumes
}
// Количество строки документа (в единицах позиции) близко к объёму позиции в одном из ВОР или во всех вместе:
// поставщик округляет только до упаковки.
function qtyNear(item, g) {
  if (!(item?.qty > 0)) return false
  const total = item.qty * (docPack(item, g.unit, g.name) || 1)
  if (total < QTY_MIN) return false
  return volumesOf(g).some((v) => total / v >= QTY_NEAR_FROM && total / v <= QTY_NEAR_TO)
}
// Цену пересчитали на единицу позиции, а количество после пересчёта совсем не похоже на объём: пересчёт, скорее всего,
// неверен (или неверна ед. изм. в ВОР) — такую цену сама расценка не ставит.
export function packQtyFar(item, g, pack) {
  if (!pack || !(item?.qty > 0)) return false
  const volumes = volumesOf(g)
  if (!volumes.length) return false
  const total = item.qty * pack
  return volumes.every((v) => total / v > PACK_QTY_FAR || v / total > PACK_QTY_FAR)
}

// ── Признаки наименования ───────────────────────────────────────────────────────────────────────────
// Сокращения и другие записи того же — раскрываются до сравнения (только здесь: в базе их нет).
const NUMERAL = { 1: 'одно', 2: 'двух', 3: 'трех', 4: 'четырех', 5: 'пяти' }
const EXPAND = [
  // «2-лапковая», «3-х проводная», «4-жильный» → «двухлапковая», «трехпроводная», «четырехжильный» (только через
  // дефис: «5 штук» — не числительное)
  [/(^|[\s,;(«"])([1-5])-(?:х ?-? ?)?(?=[а-яё]{3})/gi, (_, pre, n) => `${pre}${NUMERAL[n]}`],
  [/(^|[^a-zа-яё])вгп(?![a-zа-яё])/gi, '$1водогазопроводная'],
  [/(^|[^a-zа-яё])оц(?:инк)?\.?(?![a-zа-яё])/gi, '$1оцинкованная'],
  [/(^|[^a-zа-яё])гофротруб/gi, '$1труба гофрированная '],
  [/(^|[^a-zа-яё])гофра(?![a-zа-яё])/gi, '$1труба гофрированная'],
  [/(^|[^a-zа-яё])(?:с )?зонд[а-яё]*/gi, '$1с протяжкой'],
  [/(^|[^a-zа-яё])dn(?= ?[0-9])/gi, '$1ду '],
  [/(^|[^a-zа-яё])стяжк/gi, '$1хомут стяжк'],
  [/(^|[^a-zа-яё])рукав металлическ/gi, '$1металлорукав '],
  [/(^|[^a-zа-яё])витая пара/gi, '$1кабель витая пара'],
  // Трубу квадратного сечения металлобазы пишут сторона × стенка, а смета — обе стороны: «квадрат 20х2» = «20х20х2» (тендер № 902).
  [/(квадрат[а-яё]*[^0-9]{0,12}?)([0-9]+(?:[.,][0-9]+)?) ?[xх×*] ?([0-9]+(?:[.,][0-9]+)?)(?![0-9]|[.,][0-9]| ?[xх×*] ?[0-9])/gi, '$1$2×$2×$3'],
  // Анкер и анкерный болт — один материал, и размер пишут по-разному: «d-8мм, L-120мм» = «8x120».
  [/(^|[^a-zа-яё])d ?[-=]? ?([0-9]+(?:[.,][0-9]+)?) ?(?:мм)?[,; ]+l ?[-=]? ?([0-9]+(?:[.,][0-9]+)?) ?(?:мм)?/gi, '$1$2×$3'],
  [/(^|[^a-zа-яё])анкер(?=[\s,;.)]|$)/gi, '$1анкерный болт'],
  // Металлопрокат (27.11.2026, журнал ручных сопоставлений, тендер № 1157: КП «Металлсервиса» и ВОР ТП — 13 строк сопоставлены руками,
  // похожесть 0,3). Масса метра и квадратного метра в скобках, марка стали, длина проката — не признак позиции (цена за тонну та же), а
  // их числа у каждой стороны свои и давали штраф: «Полоса 80*6 … (м/п=3,768 кг)» и «полоса г/к … Ст3сп2 6x80 дл.6м» — 0,4.
  [/\((?:м\/п|мп|м\.п\.?|м2|м²|1 ?м2?)\s*=\s*[0-9]+(?:[.,][0-9]+)?\s*кг\.?\)/gi, ' '],
  // «еп», «пе», «СтЗ» — так скан читает «сп», «пс», «Ст3».
  [/(^|[^a-zа-яё])ст\s?[0-6зэ](?:пс|сп|кп|гсп|еп|пе)[0-9]?(?:[/-](?:пс|сп|кп|еп|пе)?[0-9]?)*(?![a-zа-яё0-9])/gi, '$1 '],
  // Длина проката — метровая («дл 12м») или от 5000 мм («дл.6000»): «дл 50мм» у шурупа и «дл 2000 мм» у регистра отопления — размер.
  [/(^|[^a-zа-яё])дл\.?\s?(?:([0-9]+(?:[.,][0-9]+)?)\s?м(?![a-zа-яё])|([0-9]{4,5})(?:\s?мм)?)(?![a-zа-яё0-9])/gi,
    (m, pre, meters, mm) => (meters != null || Number(mm) >= 5000 ? `${pre} ` : m)],
  [/(^|[^a-zа-яё])(?:н\/обр|норм\.?\s+точн\.?)(?![a-zа-яё])/gi, '$1 '],
  // «ТУ» перед размером — «по ТУ», а не номер ТУ («сетка сварная ТУ 200х4х2000х6000»): иначе размер ушёл бы вместе со ссылкой на ТУ.
  [/(^|[^a-zа-яё])ту\s+(?=[0-9]+(?:[.,][0-9]+)? ?[xх×*] ?[0-9])/gi, '$1'],
  // Сокращения металлобаз: «угл р/пол» — уголок равнополочный, «н/пол» — неравнополочный.
  [/(^|[^a-zа-яё])угл\.?(?=[\s,]|$)/gi, '$1уголок'],
  [/(^|[^a-zа-яё])р\/пол\.?(?![a-zа-яё])/gi, '$1равнополочный'],
  [/(^|[^a-zа-яё])н\/пол\.?(?![a-zа-яё])/gi, '$1неравнополочный'],
  // Равнополочный уголок металлобазы пишут полка × толщина («угл р/пол 50х5»), смета — обе полки («Уголок 50*50*5»).
  [/^[\s\S]*$/, (s) => (/(^|[^a-zа-яё])уголок/i.test(s) && !/неравнопол/i.test(s)
    ? s.replace(/(^|[^0-9.,×xх*])([0-9]+(?:[.,][0-9]+)?) ?[xх×*] ?([0-9]+(?:[.,][0-9]+)?)(?![0-9]|[.,][0-9]| ?[xх×*] ?[0-9])/gi,
      (m, pre, a, b) => (parseFloat(a.replace(',', '.')) > parseFloat(b.replace(',', '.')) ? `${pre}${a}×${a}×${b}` : m))
    : s)],
  // Сетка сварная металлобазы — ячейка × проволока × ширина × длина карты («сетка … 200х4х2000х6000»), смета — ячейка и проволока
  // («Сетка сварная яч. 200х200х4»): размер ячейки — квадратный, карта — отдельно.
  [/^[\s\S]*$/, (s) => (/(^|[^a-zа-яё])сетк/i.test(s)
    ? s.replace(/(^|[^0-9.,×xх*])([0-9]{2,3}) ?[xх×*] ?([0-9]{1,2}(?:[.,][0-9]+)?) ?[xх×*] ?([0-9]{3,4}) ?[xх×*] ?([0-9]{3,5})(?![0-9])/i,
      (m, pre, cell, wire, w, l) => (Number(cell) > parseFloat(wire.replace(',', '.')) ? `${pre}${cell}×${cell}×${wire} ${w}×${l}` : m))
    : s)],
  // Лист металлобазы — толщина × ширина × длина («лист г/к 5х1500х3000»), смета — толщина («Лист 5 ГОСТ 19903»): толщина — ещё и
  // отдельным числом (первый такой размер в наименовании).
  [/^[\s\S]*$/, (s) => (/(^|[^a-zа-яё])лист/i.test(s)
    ? s.replace(/(^|[^0-9.,×xх*])([0-9]+(?:[.,][0-9]+)?) ?[xх×*] ?([0-9]{3,4}) ?[xх×*] ?([0-9]{3,5})(?![0-9])/i, '$1$2 $2×$3×$4')
    : s)],
]
export const expandName = (name) => EXPAND.reduce((s, [re, to]) => s.replace(re, to), String(name ?? ''))

// Сочетания из трёх букв по словам (как pg_trgm: слово с двумя пробелами впереди и одним сзади). Кириллические
// двойники латиницы — латиницей (СК-712 = CK-712, «Р» = «P»).
const TRI_LATIN = { а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x' }
function trigrams(name) {
  const out = new Set()
  for (const w of prepareName(name).split(/[^a-zа-я0-9]+/)) {
    if (!w) continue
    const p = `  ${w.replace(/[авекмнорстух]/g, (c) => TRI_LATIN[c])} `
    for (let i = 0; i + 3 <= p.length; i++) out.add(p.slice(i, i + 3))
  }
  return out
}
const dice = (shared, a, b) => (a + b ? (2 * shared) / (a + b) : 0)

// Артикулы и коды наименования: от 4 цифр (91920, 2785193, 221-413) или буквы с цифрами от 4 знаков (51020R,
// CMAT11-10-100, SK-712/d-2-1,5, РЗ-ЦХ-10, У-136). Не коды: размеры и диапазоны с единицей (2х2х0,75, d20мм,
// 0,2-4мм2), ГОСТ / ТУ, слова с цифрой («3-проводная» — в коде нет слов длиннее пяти букв). Разделители внутри кода
// не важны: «221-413» = «221413». Всё, что поставщик или смета сами назвали артикулом (после «арт.», колонка «Артикул»
// — marked), — код, даже если похоже на размер: «арт. PR13.0303».
const UNIT_TAIL = '(?:мм2|мм|см|м2|м3|м|mm|кг|г|л|мл|шт|вт|квт|ква|в|а|ч|бар|атм)'
const SIZE_RE = new RegExp(`^(?:[a-zа-я]{1,2}=?)?[0-9]+(?:\\.[0-9]{1,3})?${UNIT_TAIL}?$`)
const UNIT_END_RE = new RegExp(`[0-9]${UNIT_TAIL}$`)
const WORD_IN_CODE_RE = /[a-zа-я]{6,}/
const ART_MARK_RE = /^(?:арт|art|артикул)[.:=]*$/
// Один и тот же код пишут по-разному: кириллицей вместо латиницы (СТR12 = CTR12), Excel съедает ведущие нули (00304 = 304).
const CODE_LATIN = { а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x' }
const sameCodeForm = (t) => t.replace(/[авекмнорстух]/g, (c) => CODE_LATIN[c]).replace(/^0+(?=[0-9]+$)/, '')
function tokensOf(text, marked) {
  const out = new Set()
  const s = String(text || '').toLowerCase().replace(/ё/g, 'е')
    .replace(/(^|[^a-zа-я])(гост|ту|сто|снип|сп|din|iso|en) ?(р ?)?[0-9][0-9.–—/-]*/g, '$1 ')
    .replace(/([0-9]),(?=[0-9])/g, '$1.')
    .replace(/([0-9]) ?[xх×*] ?(?=[0-9])/g, '$1 ')
  let afterMark = false
  for (const piece of s.split(/[\s,;:()«»"'+№#]+/)) {
    if (ART_MARK_RE.test(piece)) { afterMark = true; continue }
    const isCode = marked || afterMark || /^(?:арт|art)[.=]/.test(piece)
    afterMark = false
    const raw = piece.replace(/^[a-zа-я]{1,4}[.=]+/, '').replace(/^[-./=]+|[-./=]+$/g, '')
    if (!/[0-9]/.test(raw) || WORD_IN_CODE_RE.test(raw)) continue
    if (!isCode && (SIZE_RE.test(raw) || UNIT_END_RE.test(raw)) && !/^[0-9]{4,}$/.test(raw)) continue
    const t = raw.replace(/[-./=]/g, '')
    const digits = t.replace(/^0+/, '').replace(/[^0-9]/g, '').length
    if (/^[0-9]+$/.test(t) ? digits >= (isCode ? 3 : 4) : t.length >= 4 && /[a-zа-я]/.test(t)) out.add(sameCodeForm(t))
  }
  return out
}
export const codeTokens = (...texts) => tokensOf(texts.filter(Boolean).join(' '), false)
const articleTokens = (code) => tokensOf(code, true)

// Артикул — определитель товара (24.11.2026, просьба пользователя; тендер № 704: счёт «Дюбель для газобетона 5х30 … DKC CM280530»,
// в ВОР «Дюбель металлический универсальный 5х30 мм, арт.СМ280530, ДКС» — похоже на 66 %, и окно строку не показало).
// Артикул позиции ВОР — то, что сметчик сам назвал артикулом («арт.», «артикул»): просто код в наименовании бывает цветом
// (RAL7024 — у десяти позиций 704) или серией (ИП 212-64-R3 — у четырёх разных извещателей). Строка документа, где этот артикул
// стоит в любом месте наименования, — та же позиция, как с артикулом из колонки документа, как бы её ни назвал поставщик
// («Скоба крепежная однолапковая … 53342R» = «Держатель оцинкованный односторонний …, арт.53342R»). Другой артикул — не запрет
// (решение пользователя 24.11.2026: «иногда артикул разный — ничего страшного, товар может быть очень похож»): такую строку
// решает похожесть наименования, как без артикула. Запись — как у кода: кириллица-двойник = латиница (СМ = CM), разделители не
// важны, «FSB 11604» = «FSB11604».
const MARKED_MIN = 5
// Наименование → { marked, pieces }: marked — артикулы после «арт.» / «артикул» (от 5 знаков, с цифрой); pieces — каждое слово
// с цифрой и пары соседних, где цифры только в одном («FSB 11604», «53342 R»; «35 522» — два числа, не артикул 35522), — искать
// среди артикулов позиций.
function articleForms(text) {
  const s = String(text || '').toLowerCase().replace(/ё/g, 'е')
    .replace(/(^|[^a-zа-я])(гост|ту|сто|снип|сп|din|iso|en) ?(р ?)?[0-9][0-9.–—/-]*/g, '$1 ')
    .replace(/([0-9]),(?=[0-9])/g, '$1.')
  const marked = new Set()
  const pieces = new Set()
  let afterMark = false
  let prev = null
  for (const piece of s.split(/[\s,;:()«»"'+№#]+/)) {
    if (!piece) continue
    if (ART_MARK_RE.test(piece)) { afterMark = true; prev = null; continue }
    const isMarked = afterMark || /^(?:арт|art)[.=]/.test(piece)
    afterMark = false
    const t = sameCodeForm(piece.replace(/^(?:арт|art)[.:=]+/, '').replace(/[-./=]/g, ''))
    if (prev != null && /[0-9]/.test(prev) !== /[0-9]/.test(t)) pieces.add(prev + t)
    prev = t
    if (!/[0-9]/.test(t)) continue
    pieces.add(t)
    if (isMarked && t.length >= MARKED_MIN) marked.add(t)
  }
  return { marked, pieces }
}

// Признаки группы считаются один раз (группы снабжения и кабинета подрядчика устроены одинаково, свои поля
// не нужны).
const FEATURES = new WeakMap()
function features(g) {
  let f = FEATURES.get(g)
  if (!f) {
    const name = expandName(g.name)
    f = { parts: nameParts(name), tri: trigrams(name), codes: codeTokens(g.name), kind: kindWord(name), marked: articleForms(g.name).marked, mark: leadingMark(g.name) }
    FEATURES.set(g, f)
  }
  return f
}
// Вид материала — первое слово наименования, в том же виде, что слова nameParts.
function kindWord(name) {
  for (const chunk of prepareName(name).split(/[^a-zа-я0-9.×/]+/)) {
    const w = nameParts(chunk).words[0]
    if (w) return w
  }
  return null
}
function itemFeatures(item) {
  const names = [item.name, item.code ? `${item.name} ${item.code}` : null].filter(Boolean)
  const name = expandName(item.name)
  const articles = articleTokens(item.code)
  return {
    item, names, parts: [nameParts(name), ...(item.code ? [nameParts(`${name} ${item.code}`)] : [])], tri: trigrams(name),
    articles, codes: new Set([...codeTokens(item.name, item.code2), ...articles]), forms: articleForms(item.name), marks: nameMarks(item.name),
  }
}

// Марка из ведомости проёмов и спецификаций (27.11.2026, журнал ручных сопоставлений, тендер № 1157): позиция ВОР начинается с марки
// («Д-1. Двери металлические…», «ВР-1. Ворота…»), а КП пишет её где угодно («… Марк. Д-1», «… 7021 Д-2»). Размеры в КП свои
// (поставщик даёт размер коробки), и строку «Д-1» алгоритм ставил к «Д-2». Марка — 1–3 буквы, дефис по желанию, 1–3 цифры; буквы —
// латиницей для двойников, ведущие нули не важны («ДП-02» = «дп-2»).
const MARK_RE = /(^|[^a-zа-яё0-9])([a-zа-яё]{1,3})-?([0-9]{1,3})(?![0-9]|[.,][0-9]|[a-zа-яё])/gi
const markOf = (letters, num) => `${sameCodeForm(letters.toLowerCase().replace(/ё/g, 'е'))}-${Number(num)}`
function leadingMark(name) {
  // Только с точкой после марки, как в ведомости («Д-1. Двери…»): «М10 Гайка», «В25 Бетон» — не марки.
  const m = /^\s*([a-zа-яё]{1,3})-?([0-9]{1,3})\.\s/i.exec(String(name || ''))
  return m ? markOf(m[1], m[2]) : null
}
function nameMarks(name) {
  const out = new Set()
  for (const m of String(name || '').matchAll(MARK_RE)) out.add(markOf(m[2], m[3]))
  return out
}
// Та же марка — та же позиция (не ниже MARK_SAME), марка с теми же буквами, но другим номером, — другая позиция (не выше KIND_CAP).
const MARK_SAME = 0.7
function markVerdict(a, b) {
  if (!b.mark || !a.marks?.size) return null
  if (a.marks.has(b.mark)) return 'same'
  const letters = b.mark.split('-')[0]
  return [...a.marks].some((m) => m.split('-')[0] === letters) ? 'other' : null
}

// Группы — один материал под разной записью: более короткое наименование целиком (слова и числа) входит в другое
// («Герметик огнестойкий FIREFIX, Техстронг» и «…FIREFIX, 310мл, ТЕХСТРОНГ»; другие числа — другой материал).
export function sameMaterial(g1, g2) {
  const [a, b] = [features(g1).parts, features(g2).parts].sort((x, y) => x.words.length - y.words.length || x.nums.length - y.nums.length)
  return a.words.length >= SAME_MATERIAL_WORDS && a.nums.every((n) => b.nums.includes(n))
    && a.words.every((w) => b.words.some((x) => sameWord(w, x)))
}

// ── Одна и та же позиция в разных ВОР ───────────────────────────────────────────────────────────────
// Расценка показывает одинаковые позиции всех ВОР одной строкой (решение пользователя 05.11.2026: не схлопываются, только если
// уверенности меньше 90 %). Цена строки пишется всем её ВОР, поэтому уверенность — не сама похожесть текста: на копии базы
// (22 тендера с несколькими ВОР) похожесть от 0,9 давала и «неоцинкованных / оцинкованных труб Ø20x2.8», «Патч-корд … 0,3м /
// 5м», «Модуль РМ-4К / РМ-4», «Коллектор на 5 / на 6 отводов». Поэтому похожесть считается, только если нет различий:
//  • своё обозначение с цифрами у каждой стороны (размер, длина, модель) — другой материал;
//  • своё слово у каждой стороны (неоцинкованных / оцинкованных, FRHF / LS) — другой материал, кроме случая, когда у обеих один
//    и тот же артикул: одно и то же изделие поставщики описывают разными словами.
// Позиции одного ВОР не складываются: сметчик сам записал их разными строками. Спорная пара остаётся на виду (sameAs), и человек
// может её разделить. Замер на той же копии: 5 397 групп → 5 338, из 50 пар с разной записью спорная одна («АРМ АСУД и АСКУЭ» —
// «АРМ АСУД»); 144 мс на самом большом тендере.
export const SAME_POSITION_MIN = 0.9
// Артикул — обозначение от 6 знаков с буквами и цифрами (R850X024, SNA-800) или только цифры от 5 (91920). Не артикул: размер
// («М6х10», «М12х1000»: X внутри артикула — между числами от трёх цифр), интерфейс («RS-485» короче), сокращение с точкой («осн.100»).
const ARTICLE_MIN = 6
const ARTICLE_DIGITS_MIN = 5
const ARTICLE_SCORE_MIN = 0.95
const isArticle = (raw, token) => {
  if (/^[a-zа-я]+\.[0-9]+$/.test(raw)) return false
  if (raw.includes('×') && !/^[a-zа-я]+[0-9]{3,}×[0-9]{3,}$/.test(raw)) return false
  if (/^[0-9]+$/.test(token)) return token.length >= ARTICLE_DIGITS_MIN
  return token.length >= ARTICLE_MIN && /[0-9]/.test(token) && /[a-zа-я]/.test(token)
}
// Обозначения с цифрами: кроме ссылок на ГОСТ / ТУ; Ø225 = Ф225 = DN225 = 225, 20мм = 20 мм, 400x300 = 300x400; кириллица-двойник —
// латиницей (СК-712 = CK-712), разделители внутри обозначения не важны. Ответ: { tokens, articles }.
const DESIGNATION_UNIT_RE = new RegExp(`${UNIT_TAIL}$`)
function designations(name) {
  const s = String(name || '').toLowerCase().replace(/ё/g, 'е')
    .replace(/(^|[^a-zа-я])(гост|ту|сто|снип|сп|din|iso|en) ?(р ?)?[0-9][0-9.–—/-]*/g, '$1 ')
    .replace(/([0-9]),(?=[0-9])/g, '$1.')
    .replace(/([0-9]) ?[xх×*] ?(?=[0-9])/g, '$1×')
    .replace(/(^|[\s,;(])(?:ø|⌀|ф|d|dn|ду)\s?=?\s?(?=[0-9])/g, '$1')
  const tokens = new Set()
  const articles = new Set()
  for (const piece of s.split(/[\s,;:()«»"'+№#_]+/)) {
    const raw = piece.replace(/^[-./=]+|[-./=]+$/g, '')
    if (!/[0-9]/.test(raw)) continue
    const number = raw.replace(DESIGNATION_UNIT_RE, '')
    if (/^[0-9.×]+$/.test(number)) {
      tokens.add(number.split('×').map((n) => n.replace(/^0+(?=[0-9])/, '').replace(/(\.[0-9]*?)0+$/, '$1').replace(/\.$/, '')).sort((a, b) => Number(a) - Number(b)).join('×'))
      if (/^[0-9]{5,}$/.test(number)) articles.add(number)
      continue
    }
    const token = sameCodeForm(raw.replace(/[-./=]/g, ''))
    tokens.add(token)
    if (isArticle(raw, token)) articles.add(token)
  }
  return { tokens, articles }
}
const SAME_FEATURES = new WeakMap()
function sameFeatures(g) {
  let f = SAME_FEATURES.get(g)
  if (!f) {
    f = { ...designations(g.name), docs: new Set(g.targets.map((t) => t.doc)), unit: g.units ? null : canonUnit(g.unit) }
    SAME_FEATURES.set(g, f)
  }
  return f
}
const onlyIn = (a, b) => [...a].some((t) => !b.has(t))

// Различие, при котором это другая вещь, как бы ни был похож текст (см. выше). Ответ: { differs, article } — article: общий артикул.
function clearDifference(a, b, wordsA, wordsB) {
  if (onlyIn(a.tokens, b.tokens) && onlyIn(b.tokens, a.tokens)) return { differs: true, article: false }
  const article = [...a.articles].some((t) => b.articles.has(t))
  const hasOwn = (x, y) => x.some((w) => !y.some((v) => sameWord(w, v)))
  return { differs: !article && hasOwn(wordsA, wordsB) && hasOwn(wordsB, wordsA), article }
}

// Насколько мы уверены, что две группы — одна и та же позиция: 0…1. Разные ед. изм., свои обозначения или свои слова у каждой
// стороны — 0: другая вещь или сомнение. Тот же ключ наименования — 1.
export function positionConfidence(g1, g2) {
  const a = sameFeatures(g1)
  const b = sameFeatures(g2)
  if (!a.unit || !b.unit || a.unit !== b.unit) return 0
  if (g1.k === g2.k) return 1
  const { differs, article } = clearDifference(a, b, features(g1).parts.words, features(g2).parts.words)
  if (differs) return 0
  const { score } = pairScore(itemFeatures({ name: g1.name }), g2)
  return article ? Math.max(score, ARTICLE_SCORE_MIN) : score
}

// Строка счёта не отличается от позиции по тем же правилам: высокая похожесть без этого — ещё не «та же позиция» (0,3 м и 5 м).
// Ответ зависит только от наименования строки и группы — помнится у группы (как её признаки, sameFeatures): расценка пересчитывает
// все строки всех документов после каждого выбора человека, и на тендере № 704 этот разбор был половиной пересчёта (27.11.2026).
const LINE_SAME = new WeakMap()
export function lineSameAsGroup(line, g) {
  let byName = LINE_SAME.get(g)
  if (!byName) {
    byName = new Map()
    LINE_SAME.set(g, byName)
  }
  const name = String(line.name ?? '')
  let same = byName.get(name)
  if (same === undefined) {
    const parts = nameParts(expandName(line.name))
    same = !clearDifference(designations(line.name), sameFeatures(g), parts.words, features(g).parts.words).differs
    byName.set(name, same)
  }
  return same
}

// Группы позиций → те же, где одна и та же позиция разных ВОР сложена в одну (см. выше). Сложенная группа: первая по порядку,
// с целями всех сложенных, ks — все ключи наименований, sameAs — другие записи [{ key, name, confidence }], их видит человек.
// split — Set ключей групп, которые человек разделил. Группа войдёт в сложенную, только если уверенность высока со всеми её записями.
export function mergeSamePositions(groups, { min = SAME_POSITION_MIN, split = null } = {}) {
  const docsTotal = new Set(groups.flatMap((g) => g.targets.map((t) => t.doc))).size
  if (docsTotal < 2) return groups
  const byHead = new Map()
  for (const g of groups) {
    for (const w of features(g).parts.words) {
      const h = w.slice(0, 4)
      const list = byHead.get(h)
      if (list) list.push(g)
      else byHead.set(h, [g])
    }
  }
  const clusterOf = new Map()
  const out = []
  for (const g of groups) {
    if (clusterOf.has(g)) continue
    const cluster = { lead: g, members: [g], docs: new Set(sameFeatures(g).docs), confidence: new Map() }
    clusterOf.set(g, cluster)
    out.push(cluster)
    if (split?.has(g.key)) continue
    const tried = new Set([g])
    for (const w of features(g).parts.words) {
      for (const other of byHead.get(w.slice(0, 4)) || []) {
        if (tried.has(other)) continue
        tried.add(other)
        if (clusterOf.has(other) || split?.has(other.key)) continue
        const f = sameFeatures(other)
        if ([...f.docs].some((d) => cluster.docs.has(d))) continue
        const levels = cluster.members.map((m) => positionConfidence(m, other))
        const least = Math.min(...levels)
        if (least < min) continue
        cluster.members.push(other)
        cluster.confidence.set(other, levels[0])
        for (const d of f.docs) cluster.docs.add(d)
        clusterOf.set(other, cluster)
      }
    }
  }
  return out.map(({ lead, members, confidence }) => (members.length === 1 ? lead : {
    ...lead,
    ks: [...new Set(members.map((m) => m.k))],
    targets: members.flatMap((m) => m.targets),
    sameAs: members.slice(1).filter((m) => m.k !== lead.k).map((m) => ({ key: m.key, name: m.name, confidence: confidence.get(m) })),
  }))
}

// Похожесть строки документа и группы: { score, words, text, code, qty, sameNums, apart }. score — 0…1 (1 — только
// точное совпадение наименования, его считает вызывающий); apart — числа у обоих разные (размер, сечение); qty —
// количество как в ВОР. a.code — совпал артикул, a.article — и он из колонки документа.
export function pairScore(a, g, shared = null) {
  const b = features(g)
  let base = null
  for (const p of a.parts) {
    const r = scoreParts(p, b.parts)
    if (!base || r.score > base.score) base = r
  }
  let common = shared
  if (common == null) {
    common = 0
    for (const t of a.tri) if (b.tri.has(t)) common += 1
  }
  const text = dice(common, a.tri.size, b.tri.size)
  const code = a.code ?? false
  let score = Math.max(base.score, 0.5 * base.score + 0.5 * text)
  // Числа есть у обоих, а общих нет (сечение, диаметр), или размеры «AxB» у обоих, а общего нет, — другой
  // материал, как бы ни был похож текст: в список, но не сам.
  const na = a.parts[0].nums
  const nb = b.parts.nums
  const apart = (x, y) => x.length > 0 && y.length > 0 && !x.some((t) => y.includes(t))
  const isSize = (t) => t.includes('×')
  const numsApart = apart(na, nb) || apart(na.filter(isSize), nb.filter(isSize))
  const qty = !code && !numsApart && !!a.item && qtyNear(a.item, g)
  if (a.article) score = Math.max(score, ARTICLE_SCORE + 0.09 * Math.max(base.score, text))
  else if (code) score = Math.max(score, 0.8 + 0.15 * Math.max(base.score, text))
  else if (numsApart) score = Math.min(score, 0.5)
  else if (qty && score >= QTY_SCORE_MIN) score += QTY_BONUS
  // Вид материала: нет первого слова позиции в строке — сама не выбирается, если совпало не вполне; есть — позиция
  // того же вида хотя бы в списке выбора. Поиск цен (a.kindOf — первое слово искомого): в реестре наименование часто
  // начинается с марки («Рубеж Извещатель пожарный…») — тогда вид совпал, если первое слово искомого есть в найденном: такое
  // найденное в списке, а ступень похожести считается по похожести без ограничения (free); сама похожесть — как раньше.
  let free = null
  if (!code && b.kind) {
    if (a.parts[0].words.some((w) => sameWord(w, b.kind))) score = Math.max(score, LIST_MIN)
    else {
      const kindOf = !!a.kindOf && b.parts.words.some((w) => sameWord(w, a.kindOf))
      if (kindOf) free = Math.min(0.99, Math.round(Math.max(score, LIST_MIN) * 1000) / 1000)
      if (score < KIND_SURE) score = Math.min(score, KIND_CAP)
      if (kindOf) score = Math.max(score, LIST_MIN)
    }
  }
  const mark = markVerdict(a, b)
  if (mark === 'same') score = Math.max(score, MARK_SAME)
  else if (mark === 'other' && !code) score = Math.min(score, KIND_CAP)
  return { score: Math.min(0.99, Math.round(score * 1000) / 1000), free, words: base.words, text: Math.round(text * 1000) / 1000, code, qty, sameNums: base.sameNums, apart: !code && numsApart }
}

// Указатели по группам: ключ наименования, первые буквы основ слов, сочетания букв, артикулы (codes — только те, что
// в тендере у одной позиции: «RS485» или «IP55» в наименованиях у нескольких — признак, а не артикул; articles — все,
// для артикула из колонки документа; marked — названные в ВОР артикулом, «арт.», для артикула в наименовании строки).
function indexBuilder() {
  const byKey = new Map()
  const heads = new Map()
  const tri = new Map()
  const codeKeys = new Map()
  const marked = new Map()
  const add = (map, k, g) => { let s = map.get(k); if (!s) { s = []; map.set(k, s) } s.push(g) }
  return {
    add(g) {
      for (const k of g.ks || [g.k]) add(byKey, k, g)
      const f = features(g)
      const seen = new Set()
      for (const w of f.parts.words) { const h = w.slice(0, 4); if (!seen.has(h)) { seen.add(h); add(heads, h, g) } }
      for (const t of f.tri) add(tri, t, g)
      for (const c of f.codes) { let s = codeKeys.get(c); if (!s) { s = new Map(); codeKeys.set(c, s) } add(s, g.k, g) }
      for (const t of f.marked) add(marked, t, g)
    },
    done() {
      const codes = new Map()
      const articles = new Map()
      for (const [c, byK] of codeKeys) {
        articles.set(c, [...byK.values()].flat())
        if (byK.size === 1) codes.set(c, [...byK.values()][0])
      }
      return { byKey, heads, tri, codes, articles, marked }
    },
  }
}
export function matchIndex(groups) {
  const b = indexBuilder()
  for (const g of groups) b.add(g)
  return b.done()
}
// Тот же указатель порциями по sliceMs (между порциями — await pause()): большой реестр — десятки тысяч наименований. alive() —
// false: бросить (ответ null).
export async function matchIndexInSlices(groups, { pause, alive = () => true, sliceMs = 40 }) {
  const b = indexBuilder()
  let at = performance.now()
  for (const g of groups) {
    b.add(g)
    if (performance.now() - at > sliceMs) {
      await pause()
      if (!alive()) return null
      at = performance.now()
    }
  }
  return b.done()
}

// Указатель с памятью кандидатов (memo) — один на набор групп (тот же массив). Расценка снабжения сопоставляет одни и те же строки
// счетов и КП дважды — для таблицы (offerMatches) и для окна «Счета и КП» (offersByGroup), а после смены одного документа — заново
// все: на тендере № 704 (20.11.2026: 21 ВОР, 2 тыс. позиций, 2 тыс. строк документов) это 2,3 с на каждый пересчёт. С памятью
// строка (тот же объект) при тех же группах ищется один раз, после смены документа — только его строки. Строки документа на месте
// не меняются (изменённый документ — новый разбор notes, новые объекты), иначе память отдала бы прежних кандидатов. Только по
// выбору вызывающего: matchIndex — без памяти, как прежде (проверка КП, кабинет подрядчика).
const SHARED_INDEX = new WeakMap()
export function sharedMatchIndex(groups) {
  let ix = SHARED_INDEX.get(groups)
  if (!ix) {
    ix = { ...matchIndex(groups), memo: new WeakMap() }
    SHARED_INDEX.set(groups, ix)
  }
  return ix
}
// Найти кандидатов строки документа заранее — в память указателя sharedMatchIndex, с теми же условиями, что у offerMatches и
// offersByGroup (порциями в фоне, чтобы первый расчёт не останавливал страницу). Строки, выбранные человеком (k), и
// «не сопоставлять» (skip) не ищутся.
export function primeOfferLine(line, groups, index) {
  if (!line.skip && !line.k) itemCandidates(line, groups, index, MATCH_CANDIDATES, { packs: true })
}

// Группы по артикулу из колонки документа: тот же или он же, обрезанный поставщиком (у ЭТМ — до 30 знаков).
function articleGroups(ix, token) {
  const same = ix.articles.get(token)
  if (same) return same
  if (token.length < ARTICLE_PREFIX_MIN) return []
  const out = []
  for (const [t, list] of ix.articles) {
    if (t.length > token.length && t.length - token.length <= ARTICLE_TAIL_MAX && t.startsWith(token)) out.push(...list)
  }
  return out
}

// Штука при позиции в комплектах (и наоборот) подходит, но та же ед. изм. вернее: «Кран шаровой Ду15» бывает в ВОР и в шт, и в компл.
const NEAR_UNIT_PENALTY = 0.01
const rankOf = (c) => (c.exact ? 2 : c.score) - (c.unitOk ? (c.unitNear ? NEAR_UNIT_PENALTY : 0) : UNIT_PENALTY)
const byRank = (a, b) => rankOf(b) - rankOf(a)

// Кандидаты одной строки документа: [{ group, score, exact, unitOk, pack, code, article, qty, sameNums }] — лучшие
// первыми, не ниже LIST_MIN. packs — вызывающий пересчитывает цену на единицу позиции: тогда pack — сколько единиц
// позиции в единице документа (docPack), и такая ед. изм. подходит. Без него (проверка реестра КП, кабинет подрядчика:
// цена берётся как есть) упаковка штук остаётся другой ед. изм. Указатель с памятью (sharedMatchIndex) — строка ищется один раз;
// список — копия: вызывающий может его сортировать. graded — поиск цен (окно цен позиции, проверка по файлу реестра): у каждого
// кандидата ступень похожести grade (gradeNames), порядок — по ступени, затем как обычно; в список идёт и найденное с похожестью ниже
// LIST_MIN, где есть всё наименование искомого (длинная запись конкретной модели), вид материала — и по первому слову искомого.
export function itemCandidates(item, groups, index = null, limit = MATCH_CANDIDATES, { packs = false, graded = false } = {}) {
  const ix = index || matchIndex(groups)
  if (!ix.memo) return findCandidates(item, groups, ix, limit, packs, graded)
  let byOpts = ix.memo.get(item)
  if (!byOpts) {
    byOpts = new Map()
    ix.memo.set(item, byOpts)
  }
  const key = `${limit}|${packs ? 1 : 0}|${graded ? 1 : 0}`
  let list = byOpts.get(key)
  if (!list) {
    list = findCandidates(item, groups, ix, limit, packs, graded)
    byOpts.set(key, list)
  }
  return list.slice()
}

const byGrade = (a, b) => GRADE_RANK[b.grade] - GRADE_RANK[a.grade] || byRank(a, b)
// Сколько наименований на одно начало слова — ещё не «частое» (поиск цен по реестру, graded).
const HEAD_POOL_MAX = 400

function findCandidates(item, groups, ix, limit, packs, graded = false) {
  // Два наименования у строки («по запросу» и «предлагаемое») — ищем по обоим, лучшая оценка на позицию.
  if (item.name2) {
    const best = new Map()
    for (const it of [{ ...item, name2: null }, { ...item, name: item.name2, name2: null }]) {
      for (const c of itemCandidates(it, groups, ix, limit, { packs, graded })) {
        const was = best.get(c.group.key)
        if (!was || (graded ? byGrade(c, was) < 0 : rankOf(c) > rankOf(was))) best.set(c.group.key, c)
      }
    }
    return [...best.values()].sort(graded ? byGrade : byRank).slice(0, limit)
  }
  const a = itemFeatures(item)
  if (graded) a.kindOf = kindWord(expandName(item.name))
  const out = new Map()
  for (const n of a.names) {
    for (const g of ix.byKey.get(normName(n)) || []) out.set(g.key, { group: g, score: 1, exact: true, code: false, sameNums: true })
  }
  // Кандидаты — общие сочетания букв (сразу и их число), начала слов и артикулы.
  const shared = new Map()
  for (const t of a.tri) for (const g of ix.tri.get(t) || []) shared.set(g, (shared.get(g) || 0) + 1)
  const pool = new Set()
  for (const [g, n] of shared) if (dice(n, a.tri.size, features(g).tri.size) >= LIST_MIN) pool.add(g)
  for (const p of a.parts) {
    const lists = p.words.map((w) => ix.heads.get(w.slice(0, 4)) || [])
    // Поиск цен по большому реестру (graded): частое начало слова («dkc», «оцин», «кабе» — тысячи наименований) кандидатов не даёт,
    // кроме самого редкого из слов искомого — уточнения (всё наименование в найденном) так не теряются; похожее по тексту найдено
    // по сочетаниям букв. Без graded — как раньше.
    const rarest = graded ? lists.reduce((m, l) => (l.length && (!m || l.length < m.length) ? l : m), null) : null
    for (const list of lists) {
      if (graded && list !== rarest && list.length > HEAD_POOL_MAX) continue
      for (const g of list) pool.add(g)
    }
  }
  const byCode = new Set()
  const byArticle = new Set()
  for (const c of a.articles) for (const g of articleGroups(ix, c)) { byArticle.add(g); byCode.add(g); pool.add(g) }
  // Артикул позиции («арт.») где угодно в наименовании строки — та же позиция (articleForms).
  for (const t of a.forms.pieces) for (const g of ix.marked?.get(t) || []) { byArticle.add(g); byCode.add(g); pool.add(g) }
  for (const c of a.codes) for (const g of ix.codes.get(c) || []) { byCode.add(g); pool.add(g) }
  for (const g of pool) {
    const known = out.get(g.key)
    if (known) { known.article = byArticle.has(g); continue }
    const article = byArticle.has(g)
    const r = pairScore({ ...a, code: byCode.has(g), article }, g, shared.get(g) || 0)
    if (r.score >= LIST_MIN || (graded && refines(item.name, g.name))) out.set(g.key, { group: g, ...r, exact: false, article })
  }
  const list = [...out.values()].map((c) => {
    const pack = packs && !c.group.units ? linePack(item, c.group) : null
    const unitOk = pack != null || groupUnitOk(item.unit, c.group)
    return { ...c, pack, unitOk, unitNear: unitOk && pack == null && pieceForSet(item.unit, c.group) }
  }).filter((c) => !lineRejects(item, c.group))
  // То же наименование есть и в той же ед. изм. — «штука = комплект» не предлагается: это другая позиция ВОР.
  const exactKeys = new Set(list.filter((c) => c.unitOk && !c.unitNear).map((c) => c.group.k))
  const kept = list.filter((c) => !c.unitNear || !exactKeys.has(c.group.k))
  if (!graded) return kept.sort(byRank).slice(0, limit)
  // По ступеням — лучшие limit, и всегда те же лучшие по похожести, что без ступеней (что закрывается само, не меняется).
  for (const c of kept) c.grade = gradeNames(item.name, c.group.name, c)
  const both = new Set(kept.sort(byRank).slice(0, limit))
  for (const c of [...kept].sort(byGrade).slice(0, limit)) both.add(c)
  return [...both].sort(byGrade)
}

// ── Ступени похожести: только показ (окно цен позиции, проверка по файлу реестра) ────────────────────────
// Похожесть (score) отвечает на вопрос «та же ли это позиция» и решает, что сопоставляется само; она симметрична, поэтому
// короткое общее наименование против конкретной модели получает 0,5–0,65: «Извещатель пожарный дымовой» в тендере № 1158 и «Извещатель
// пожарный дымовой ИП 212-64-R3 W2.03, РУБЕЖ» в реестре — 0,6 при пороге похожих цен 0,75 (жалоба 26.11.2026), и цены не находились.
// Для подбора цены важно другое — есть ли в найденном всё, что сказано в искомом. Ступени, от лучшей:
//  • same — та же позиция: то же наименование, тот же артикул, выбрано человеком, похожесть от 0,9 без явных различий;
//  • close — очень похоже: от 0,75 и слова — от 0,6 (как «похожие цены» базы), размеры не разные, нет спора слов (ниже);
//  • refine — уточнение: всё наименование искомого (слова и числа, от двух слов) есть в найденном — та же вещь с маркой или моделью;
//  • near — похоже: от 0,5 и слова — от 0,5 без спора слов, или найденное — общее наименование (всё оно есть в искомом);
//  • far — отдалённо: другой размер, спор слов, мало общего.
// Спор слов — у каждой стороны своё слово, а общих чисел нет: «Извещатель пожарный дымовой» и «…ручной» — разные вещи (0,71). Общее
// число (размер, мощность) спор снимает: «Решетка декоративная Рсв 700х400» и «Решетка вентиляционная АМН 700х400» — одно и то же.
// score от ступени не зависит: что сопоставляется само (строки счетов, «Применить», проверка КП) — как раньше.
export const GRADES = ['same', 'close', 'refine', 'near', 'far']
export const GRADE_RANK = { same: 4, close: 3, refine: 2, near: 1, far: 0 }
const CLOSE_MIN = 0.75
const CLOSE_WORDS_MIN = 0.6
const NEAR_MIN = 0.5
const NEAR_WORDS_MIN = 0.5
const REFINE_WORDS_MIN = 2
// Признаки наименования для ступени — по тексту (одно наименование сравнивается с десятками найденных).
const GRADE_PARTS = new Map()
const GRADE_PARTS_MAX = 20000
function gradeParts(name) {
  const text = String(name ?? '')
  let p = GRADE_PARTS.get(text)
  if (!p) {
    const parts = nameParts(expandName(text))
    p = { words: parts.words, nums: parts.nums, design: designations(text) }
    if (GRADE_PARTS.size >= GRADE_PARTS_MAX) GRADE_PARTS.clear()
    GRADE_PARTS.set(text, p)
  }
  return p
}
// Все слова и числа a есть в b.
const coveredBy = (a, b) => a.nums.every((n) => b.nums.includes(n)) && a.words.every((w) => b.words.some((x) => sameWord(w, x)))
// Всё наименование искомого (от двух слов) есть в найденном.
export function refines(query, found) {
  const q = gradeParts(query)
  return q.words.length >= REFINE_WORDS_MIN && coveredBy(q, gradeParts(found))
}

const ownWord = (a, b) => a.words.some((w) => !b.words.some((x) => sameWord(w, x)))

// Ступень найденного для искомого: query, found — наименования; c — { score, words, exact, article, picked, apart } (кандидат
// itemCandidates или строка документа для позиции — тогда искомое позиция, найденное строка; words нет — не проверяется).
export function gradeNames(query, found, c) {
  if (c.exact || c.article || c.picked) return 'same'
  const q = gradeParts(query)
  const f = gradeParts(found)
  const score = c.free ?? c.score
  if (score >= SAME_POSITION_MIN && !clearDifference(q.design, f.design, q.words, f.words).differs) return 'same'
  if (c.apart) return 'far'
  const words = c.words ?? 1
  const conflict = ownWord(q, f) && ownWord(f, q) && !q.nums.some((n) => f.nums.includes(n))
  if (score >= CLOSE_MIN && words >= CLOSE_WORDS_MIN && !conflict) return 'close'
  if (q.words.length >= REFINE_WORDS_MIN && coveredBy(q, f)) return 'refine'
  if (score >= NEAR_MIN && words >= NEAR_WORDS_MIN && !conflict) return 'near'
  if (f.words.length >= REFINE_WORDS_MIN && coveredBy(f, q)) return 'near'
  return 'far'
}

// Признаки групп заранее — порциями (указатель большого реестра строится без остановки страницы): matchIndex берёт их из памяти.
export const primeGroupFeatures = (g) => { features(g) }

// Сопоставляется сама: точно или не ниже AUTO_MIN.
export const autoMatch = (c) => !!c && (c.exact || c.score >= AUTO_MIN)

// Какие позиции строка документа закрывает сама (кандидаты itemCandidates, лучшие первыми): лучшая не ниже AUTO_MIN, почти так же
// похожая вторая (до 0,05 ниже) и с подходящей ед. изм. — тот же артикул или тот же материал под другой записью. Общее у цен
// документа в расценке снабжением (offerMatches) и проверки цен по реестру СУ-10 (utils/supplyRegistryCheck); порядок — как в списке.
// Список по ступеням (graded) — сначала в прежний порядок (byMatchRank): что закрывается само, от ступеней не зависит.
const NEAR_RANK = 0.05
export const byMatchRank = (a, b) => byRank(a, b)
export function autoChosen(all) {
  const first = all.find(autoMatch)
  if (!first) return []
  const near = first.exact ? null : all.find((c) => c !== first && autoMatch(c) && rankOf(first) - rankOf(c) <= NEAR_RANK)
  return all.filter((c) => c === first || c === near || (c.unitOk && (c.article || sameMaterial(first.group, c.group))))
}

// Все строки документа: { item, match, also, candidates }. match — выбранная группа (или null), одна группа — одной
// строке; also — ещё группы той же строки: тот же артикул или тот же материал под другой записью, ед. изм. подходит.
// packs — см. itemCandidates; index — готовый указатель, если сопоставляем несколько документов с одними позициями.
export function matchDocItems(items, groups, { packs = false, index: given = null } = {}) {
  const index = given || matchIndex(groups)
  const candidates = items.map((item) => itemCandidates(item, groups, index, MATCH_CANDIDATES, { packs }))
  const pairs = []
  candidates.forEach((list, i) => list.forEach((c) => { if (autoMatch(c)) pairs.push({ i, c }) }))
  pairs.sort((a, b) => byRank(a.c, b.c) || a.i - b.i)
  const chosen = new Array(items.length).fill(null)
  const used = new Set()
  for (const { i, c } of pairs) {
    if (chosen[i] || used.has(c.group.key)) continue
    chosen[i] = c
    used.add(c.group.key)
  }
  const also = items.map(() => [])
  chosen.forEach((main, i) => {
    if (!main) return
    for (const c of candidates[i]) {
      if (c.group === main.group || !c.unitOk || used.has(c.group.key)) continue
      if (!c.article && !sameMaterial(main.group, c.group)) continue
      also[i].push(c)
      used.add(c.group.key)
    }
  })
  return items.map((item, i) => ({ item, match: chosen[i], also: also[i], candidates: candidates[i] }))
}

// Цена строки документа за единицу позиции (упаковка и бухта делятся, docPack).
export const offerPrice = (o) => roundMoney(o.line.price / (o.pack || 1))

// Цены документа как похожие цены позиций (документ, добавленный «в похожие цены»): строке — позиции, выбранные
// в окне (k и also), иначе лучшие кандидаты не ниже AUTO_MIN (до двух, если вторая почти так же похожа) и те же артикул
// или материал под другой записью; «не сопоставлять» в окне (skip) — никуда. Позиции могли смениться (новая версия
// ВОР) — выбранных нет, ищем заново. lines — [{ name, unit, code, k, also, skip, … }]; ответ — Map ключ группы →
// [{ line, group, score, exact, picked, unitOk, pack }].
export function offerMatches(lines, groups, index = null) {
  const ix = index || matchIndex(groups)
  const out = new Map()
  const put = (g, entry) => {
    let list = out.get(g.key)
    if (!list) { list = []; out.set(g.key, list) }
    list.push({ ...entry, group: g })
  }
  for (const line of lines) {
    if (line.skip) continue
    const picked = pickedGroups(line, ix)
    if (picked.length) {
      for (const g of picked) {
        const pack = g.units ? null : linePack(line, g)
        put(g, { line, score: 1, exact: false, picked: true, article: false, pack, unitOk: pack != null || groupUnitOk(line.unit, g) })
      }
      continue
    }
    for (const c of autoChosen(itemCandidates(line, groups, ix, MATCH_CANDIDATES, { packs: true }))) {
      put(c.group, { line, score: c.score, exact: c.exact, picked: false, article: !!c.article, same: c.score >= SAME_POSITION_MIN && lineSameAsGroup(line, c.group), unitOk: c.unitOk, pack: c.pack })
    }
  }
  return out
}

// Поиск позиции вручную (строка не сопоставилась или сопоставилась не с той): сколько слов запроса входят в
// наименование (как поиск в таблице), при равенстве — похожесть; лучшие первыми.
const searchText = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е')
export function searchGroups(query, groups, limit = 20) {
  const q = searchText(query).trim()
  if (!q) return []
  const words = q.split(/\s+/).filter(Boolean)
  const parts = nameParts(q)
  return groups.map((g) => {
    const name = searchText(g.name)
    const hits = words.filter((w) => name.includes(w)).length + (name.includes(q) ? 1 : 0)
    return { group: g, hits, score: scoreParts(parts, g.parts).score }
  }).filter((x) => x.hits > 0 || x.score > 0)
    .sort((a, b) => b.hits - a.hits || b.score - a.score)
    .slice(0, limit).map((x) => x.group)
}

// Доставка в документе (строки «Доставка», «Транспортные услуги»): её доля к цене каждой позиции — пропорционально
// сумме. goodsTotal — сумма всех строк документа, кроме доставки; ответ — множитель цены (1 — доставки нет).
export function deliveryFactor(items, priceOf) {
  let delivery = 0
  let goods = 0
  for (const it of items) {
    const p = priceOf(it)
    if (p == null) continue
    const total = it.qty > 0 ? p * it.qty : p
    if (it.delivery) delivery += total
    else goods += total
  }
  return { delivery, goods, factor: goods > 0 && delivery > 0 ? 1 + delivery / goods : 1 }
}

import { useCallback, useEffect, useState } from 'react'
import { OFFER_TAB, PACKAGE_TAB } from './contractorTenderModel'
import { markTourSeen, tourSeen } from './contractorTour'

// Чужое поверх страницы: модальное окно и меню телефона, открытое кнопкой или свайпом.
const covered = () => !!document.querySelector('[aria-modal="true"], .mobile-nav-backdrop.is-open')
// Подрядчик в поле: показ отнял бы фокус, и записалось бы набранное наполовину.
const inField = () => !!document.activeElement?.matches('input, textarea, select')

// Показ подсказок из двух частей — «Тендерный пакет» и «Отправка КП». Каждая сама открывается один раз на браузер (auto); вкладка КП,
// открытая из первой части, продолжает показ всегда. packageReady / offerReady — содержимое вкладки на экране (offerReady — ещё и КП можно
// править).
// Открывать ли, решается один раз за заход на вкладку, через 400 мс после готовности: пока набирают в поле — нет; сами не открываемся и
// поверх окна или меню (продолжение окна не ждёт: GuidedTour встанет на паузу). Решили «нет» — до следующего захода ни показа, ни смены
// вида, отметки нет. Решили «да» — отметка, у второй части следом priceView: рабочее место открывает вид с ценами и отвечает
// onPriceView, только тогда часть открывается. Готовность нужна только чтобы открыть: открытая часть живёт до закрытия или смены вкладки.
// → { part: null | 'package' | 'offer', priceView, onPriceView, start, close(atLast) }.
export default function useContractorTour({ tab, packageReady, offerReady, auto }) {
  const [part, setPart] = useState(null)
  const [goOn, setGoOn] = useState(false) // из первой части открыли «Отправку КП»: ждём, пока она загрузится
  const [priceView, setPriceView] = useState(false)
  const [declined, setDeclined] = useState(null) // вкладка, на которой в этот заход решено не открывать

  // Смена вкладки закрывает свою часть; из пакета в КП — продолжение. Ушли с вкладки — следующий заход решается заново.
  useEffect(() => {
    if (tab === OFFER_TAB && part === PACKAGE_TAB) { setPart(null); setGoOn(true) }
    if (tab === PACKAGE_TAB && part === OFFER_TAB) setPart(null)
    if (tab === PACKAGE_TAB) { setGoOn(false); setPriceView(false) }
    if (declined && declined !== tab) setDeclined(null)
  }, [tab, part, declined])

  const ready = tab === OFFER_TAB ? offerReady : packageReady
  useEffect(() => {
    if (!ready || part || priceView || declined === tab) return undefined
    if (!((goOn && tab === OFFER_TAB) || (auto && !tourSeen(window.localStorage, tab)))) return undefined
    const timer = setTimeout(() => {
      setGoOn(false)
      if ((!goOn && covered()) || inField()) { setDeclined(tab); return }
      if (!markTourSeen(window.localStorage, tab) && !goOn) return
      if (tab === OFFER_TAB) setPriceView(true)
      else setPart(tab)
    }, 400) // страница успевает встать на место
    return () => clearTimeout(timer)
  }, [ready, auto, tab, part, goOn, priceView, declined])

  const onPriceView = useCallback(() => { setPriceView(false); setPart(OFFER_TAB) }, [])
  const start = useCallback(() => { markTourSeen(window.localStorage, PACKAGE_TAB); setPart(PACKAGE_TAB) }, [])
  // Закрыли раньше последнего шага — отказ от подсказок целиком: вторая часть сама тоже не откроется.
  const close = useCallback((atLast) => {
    if (!atLast) for (const key of [PACKAGE_TAB, OFFER_TAB]) markTourSeen(window.localStorage, key)
    setPart(null)
  }, [])
  return { part: part === tab ? part : null, priceView, onPriceView, start, close }
}

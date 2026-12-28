// Тесты, открывающие экран тендера подрядчика: подсказки по экрану сами открываются при первом входе и закрывают остальную страницу,
// поэтому обе части заранее отмечены показанными. Вызывать до загрузки страницы.
import { tourKey } from '../../../src/pages/contractor-tender/model/contractorTour.js'
import { OFFER_TAB, PACKAGE_TAB } from '../../../src/pages/contractor-tender/model/contractorTenderModel.js'

// Скрипт идёт и во вложенных фреймах, а у data:-фрейма (просмотр счёта) хранилища нет — обращение к нему бросает исключение.
export const markTourSeen = (context) => context.addInitScript((keys) => {
  if (window === window.top) keys.forEach((key) => localStorage.setItem(key, '1'))
}, [PACKAGE_TAB, OFFER_TAB].map(tourKey))

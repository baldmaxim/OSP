// Подсказки экрана тендера: «Тендерный пакет» и продолжение на «Отправке КП» (решения владельца 28.12.2026): шаги, когда показывать самим и отметка «показано» в браузере.
import { canEditOffer, isTenderOpen, OFFER_TAB } from './contractorTenderModel.js'

const BLOCK_HINTS = { vor: 'ВОР — что расценить', rd: 'рабочая документация — чертежи', docs: 'документы — техзадание и шаблон договора' }

const sentence = (parts) => {
  const text = parts.join(', ')
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`
}

// Шаги сверху вниз по экрану. blocks — ключи непустых блоков пакета: о том, чего на экране нет, не рассказываем. Завершённый тендер и
// отказ от участия — те же места, но без обещаний, что КП ещё можно внести.
export function packageTourSteps(tender, { blocks }) {
  const contact = tender?.responsible_name && tender?.responsible_phone ? ' Вопросы по тендеру — ответственному инженеру по телефону.' : ''
  return [
    {
      key: 'facts',
      target: '.ctp-screen .tsc-facts-line :is(dt, dd)',
      title: contact ? 'Срок и контакт' : 'Срок',
      text: `${isTenderOpen(tender) ? 'До этой даты принимаем КП.' : 'Приём КП завершён.'}${contact}`,
    },
    {
      key: 'zip',
      target: '.ctp-screen .ctp-zip',
      title: 'Всё одним архивом',
      text: 'Скачайте пакет целиком. Нужен один файл — кнопка «Скачать» в его строке.',
      sides: ['left', 'below', 'above'],
    },
    {
      key: 'blocks',
      target: '.ctp-screen .ctp-blocks',
      title: 'Что в пакете',
      text: sentence(Object.keys(BLOCK_HINTS).filter((key) => blocks.includes(key)).map((key) => BLOCK_HINTS[key])),
      sides: ['below', 'above'],
    },
    {
      key: 'offer',
      target: `.ctp-screen [data-tab="${OFFER_TAB}"]`,
      ...(canEditOffer(tender)
        ? { title: 'Дальше — «Отправка КП»', text: 'Здесь вносят цены и подтверждают КП. Откройте вкладку — покажем, как это сделать.' }
        : { title: 'Рядом — «Отправка КП»', text: 'Здесь ваша расценка. Сейчас она открыта только для чтения.' }),
    },
  ]
}

// «Отправка КП» — порядком работы: что осталось, где расценивать, цена, файл, подтверждение. phone — вместо строки шагов панель внизу
// (влияет только на текст).
export function offerTourSteps({ phone = false } = {}) {
  return [
    {
      key: 'path',
      // Вместе их не бывает; селектор один на оба вида — телефон могут повернуть посреди показа.
      target: '.ctp-screen :is(.kp-bar-main, .kp-line)',
      title: 'Путь до отправки КП',
      text: phone ? 'Здесь текущий шаг. Нажмите — откроется весь порядок отправки.' : 'Здесь видно, что уже сделано и что осталось.',
    },
    {
      key: 'kinds',
      target: '.ctp-screen [data-seg="bid"]',
      title: 'Материалы и работы',
      text: 'Расценивают их отдельно. Цифры — сколько позиций с ценой. «КП» — всё вместе, как в ВОР.',
    },
    {
      key: 'price',
      // Ячейка цены — по классу столбца: :has() в querySelectorAll понимают не все браузеры.
      target: '.ctp-screen .bid-vor :is(tbody td.bid-col-price, .bid-card-money)',
      first: true,
      raise: true, // на телефоне низ списка закрывает закреплённый итог
      title: 'Цена за единицу',
      text: 'Впишите цену — сумма посчитается сама. Сохранять не нужно: цены записываются сразу.',
    },
    {
      key: 'file',
      target: '.ctp-screen .bid-tool-up',
      title: 'Цены из файла',
      text: 'Загрузите свой прайс или ВОР с ценами — цены встанут к похожим позициям.',
      sides: ['left', 'below', 'above'],
    },
    {
      key: 'confirm',
      target: '.ctp-screen .kp-confirm',
      title: 'Подтвердить КП',
      text: `Кнопка заработает, когда всё расценено и анкета заполнена. Потом отправьте письмо в отдел. Весь порядок — в ${phone ? 'панели внизу экрана' : '«Инструкциях» справа вверху'}.`,
      sides: ['left', 'below', 'above'],
    },
  ]
}

// Сами показываем каждую часть один раз и только тому, кто может подать КП: завершённый тендер, отказ и просмотр сотрудником — по значку.
export const canAutoShowTour = (tender, { previewing = false } = {}) => !previewing && canEditOffer(tender)

// Отметка «показано» — на браузер, своя у каждой вкладки.
export const tourKey = (tab) => `osp:contractor-tour:${tab}`

// Хранилище недоступно — считаем показанным: иначе подсказки открывались бы на каждом тендере.
export function tourSeen(storage, tab) {
  try {
    return storage.getItem(tourKey(tab)) != null
  } catch {
    return true
  }
}

// → удалось ли запомнить.
export function markTourSeen(storage, tab) {
  try {
    storage.setItem(tourKey(tab), '1')
    return true
  } catch {
    return false
  }
}

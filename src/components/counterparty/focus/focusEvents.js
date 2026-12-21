// События среза «Контур.Фокус» внутри одной страницы портала (без сети и хранилищ). Сейчас одно: задание импорта выгрузки
// завершилось с обновлениями — отчёт открытой карточки мог измениться, и вкладка перечитывает его сразу, не ожидая интервала.
// Отправляет диалог импорта; слушает хук useCounterpartyFocus.
const importApplied = new Set()

/** @param {() => void} listener @returns {() => void} Отписка. */
export function subscribeFocusImportApplied(listener) {
  importApplied.add(listener)
  return () => importApplied.delete(listener)
}

/** Импорт применён: вкладки с отчётом отменяют начатую сверку и запускают одну новую. Ошибка слушателя не мешает остальным. */
export function emitFocusImportApplied() {
  for (const listener of [...importApplied]) {
    try {
      listener()
    } catch (error) {
      console.error('Не удалось обновить отчёт Контур.Фокуса после импорта:', error)
    }
  }
}

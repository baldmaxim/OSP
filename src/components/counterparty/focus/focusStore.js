// Память среза «Контур.Фокус»: одно место под отчёт и его version открытой карточки. Вкладка размонтируется при переходе на
// «Документы» и обратно, а отчёт остаётся: вернувшись, человек видит его сразу, и вкладка только сверяется по version.
// Область записи — учётка, карточка и её реквизиты (как у загрузчика): чужую область читать нельзя. Место очищается при
// закрытии карточки или открытии другой (страница), при смене области и при потере отчёта (403, 404, сброс).
let slot = null

/** @returns {{scope: string, status: string, report: object | null, version: string | null} | null} */
export const readFocusStore = (scope) => (slot && slot.scope === scope ? slot : null)

export function writeFocusStore(scope, { status, report, version }) {
  slot = { scope, status, report, version }
}

export function clearFocusStore() {
  slot = null
}

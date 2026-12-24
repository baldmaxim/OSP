// Ставка НДС не указана — подписи цен без неё; переход в анкету «Моей компании» (вернуться — кнопкой там же).
export default function VatMissing({ onPick }) {
  return <button type="button" className="bid-link bid-vat-missing" onClick={onPick}>ставка НДС не указана — анкета</button>
}

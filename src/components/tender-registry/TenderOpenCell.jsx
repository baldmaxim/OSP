import { Link } from 'react-router-dom'

// Ячейка-кнопка «Перейти к тендеру»: контурная кнопка-ссылка во всю ширину столбца, подпись в одну строку.
//
// to        — адрес перехода (react-router);
// ariaLabel — имя ссылки для диктора (номер тендера — в нём, не в видимой подписи);
// children  — подпись кнопки (по умолчанию «Перейти к тендеру»).
export default function TenderOpenCell({ to, ariaLabel, children = 'Перейти к тендеру', className = '' }) {
  return (
    <td className={`rg-open-cell${className ? ` ${className}` : ''}`}>
      <Link to={to} className="rg-open-btn" aria-label={ariaLabel}>{children}</Link>
    </td>
  )
}

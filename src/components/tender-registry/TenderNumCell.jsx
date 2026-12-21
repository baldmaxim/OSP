// Ячейка «№» реестра тендеров: номер тендера по центру столбца, без номера — «—».
//
// label    — подпись ячейки на телефоне (data-label, карточка); null — без подписи;
// children — дополнение справа от номера (отметка перезапуска и т. п.).
export default function TenderNumCell({ number, label = '№', className = '', children = null }) {
  return (
    <td className={`tp-num${className ? ` ${className}` : ''}`} data-label={label ?? undefined}>
      {number ?? '—'}
      {children}
    </td>
  )
}

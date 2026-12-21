// Ячейка «Объект»: название объекта первой строкой, адрес — всегда второй (решение 18.12.2026: кнопки «Показать адрес»
// в реестре подрядчика больше нет). Нет названия — «Объект не указан».
//
// name, address     — название и адрес; без адреса второй строки нет;
// label             — подпись ячейки на телефоне (data-label); null — без подписи;
// nameClassName     — класс названия (кабинет — .rg-object-name; публичная страница — свой);
// addressClassName  — класс адреса (по умолчанию .tp-obj-address, как у реестра сотрудника);
// renderAddress     — свой вид адреса (публичная страница: ссылка на карту со значком); получает адрес, возвращает узел.
export default function TenderObjectCell({
  name, address, label = 'Объект', className = '',
  nameClassName = 'row-link primary rg-object-name', addressClassName = 'tp-obj-address', renderAddress,
}) {
  return (
    <td className={className || undefined} data-label={label ?? undefined}>
      <div className={nameClassName}>{name || 'Объект не указан'}</div>
      {address ? (renderAddress ? renderAddress(address) : <div className={addressClassName}>{address}</div>) : null}
    </td>
  )
}

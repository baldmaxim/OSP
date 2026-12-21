import ClampText from '../ClampText'

// Ячейка «Описание работ»: текст до трёх строк (ClampText), длиннее — «Показать полностью» отдельной кнопкой; полный
// текст всегда в DOM. Общая для реестров подрядчика, публичной страницы и сотрудника (основное строительство).
//
// text      — описание работ;
// lines     — сколько строк показывать (по умолчанию три);
// empty     — что показать, когда описания нет (по умолчанию «—»; у реестра сотрудника — пусто);
// wrap      — обёртка текста ссылкой: получает узел с текстом (как у ClampText); переход и раскрытие остаются разными действиями;
// label     — подпись ячейки на телефоне (data-label); null — без подписи;
// textClassName — класс текста (ClampText), например .rg-desc;
// children  — всё, что идёт под текстом в той же ячейке (путь к папке, отметки хода у реестра сотрудника).
export default function TenderDescCell({
  text, lines = 3, empty = '—', wrap, label = 'Описание работ', className = '', textClassName = '', children = null,
}) {
  return (
    <td className={`tender-desc-cell${className ? ` ${className}` : ''}`} data-label={label ?? undefined}>
      <ClampText text={text} lines={lines} empty={empty} wrap={wrap} className={textClassName} />
      {children}
    </td>
  )
}

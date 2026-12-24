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
// Содержимое ячейки без самого <td> — для реестра на RegistryTable, где ячейку строит основа.
export function TenderDescContent({ text, lines = 3, empty = '—', wrap, textClassName = '', children = null }) {
  return (
    <>
      <ClampText text={text} lines={lines} empty={empty} wrap={wrap} className={textClassName} />
      {children}
    </>
  )
}

export default function TenderDescCell({ label = 'Описание работ', className = '', ...content }) {
  return (
    <td className={`tender-desc-cell${className ? ` ${className}` : ''}`} data-label={label ?? undefined}>
      <TenderDescContent {...content} />
    </td>
  )
}

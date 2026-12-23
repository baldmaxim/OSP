// Общие ячейки реестров тендеров (кабинет подрядчика, /public/tenders, реестр сотрудника): вид и разметка ячеек.
// Действия, сортировка и отбор строк остаются за конкретным реестром. Стили сетки — registryGrid.css.
import './registryGrid.css'

export { default as TenderNumCell } from './TenderNumCell.jsx'
export { default as TenderObjectCell } from './TenderObjectCell.jsx'
export { default as TenderDescCell, TenderDescContent } from './TenderDescCell.jsx'
export { default as TenderDeadlineCell } from './TenderDeadlineCell.jsx'
export { default as ResponsibleCell } from './ResponsibleCell.jsx'
export { default as TenderOpenCell } from './TenderOpenCell.jsx'

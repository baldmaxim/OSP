// Без базового слоя и токенов: у компонента нет текста и цветов, а их подключение отсюда сдвинуло бы порядок CSS на
// экранах, которые берут окно строк (README слоя).
import './VirtualTableBody.css'

export { default as VirtualTableBody } from './VirtualTableBody.jsx'

// Публичный API компонента. Порядок импорта стилей: базовый слой → токены слоя → свой CSS.
import '../../../styles/workUi.css'
import '../tokens.css'
import './ContactChip.css'

export { default as ContactChip } from './ContactChip.jsx'

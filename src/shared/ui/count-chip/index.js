// Публичный API компонента. Порядок импорта стилей: базовый слой → токены слоя → свой CSS.
import '../../../styles/workUi.css'
import '../tokens.css'
import './CountChip.css'

export { default as CountChip } from './CountChip.jsx'

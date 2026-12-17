// Публичный API компонента. Порядок импорта стилей: базовый слой → токены слоя → свой CSS.
import '../../../styles/workUi.css'
import '../tokens.css'
import './LinkBanner.css'

export { default as LinkBanner } from './LinkBanner.jsx'

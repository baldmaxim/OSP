// Публичный API компонента. Порядок импорта стилей: базовый слой → токены слоя → свой CSS.
import '../../../styles/workUi.css'
import '../tokens.css'
import './BlueprintDecor.css'

export { default as BlueprintDecor } from './BlueprintDecor.jsx'

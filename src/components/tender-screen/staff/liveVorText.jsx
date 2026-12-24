// Подписи и форматирование, общие для карточки живой ВОР и её таблицы.
export const num = value => value == null ? '—' : Number(value).toLocaleString('ru-RU', { maximumFractionDigits: 15 })
export const plural = (n, forms) => forms[n % 100 >= 11 && n % 100 <= 14 ? 2 : n % 10 === 1 ? 0 : n % 10 >= 2 && n % 10 <= 4 ? 1 : 2]
export const stateLabels = { added: 'Добавлена', changed: 'Изменена', reordered: 'Изменён порядок', excluded: 'Исключена' }
const fieldLabels = {
  description: 'Наименование', unit: 'Ед. изм.', quantity: 'Объём', costCategoryId: 'Категория', costTypeId: 'Вид работ',
  locations: 'Места', locationTypeName: 'Тип места', locationTagName: 'Метка места', volumeType: 'Тип объёма',
  rdCiphers: 'Шифры РД', 'printed.costCategoryName': 'Категория', 'printed.costTypeName': 'Вид работ',
  'printed.locationLabel': 'Место', 'printed.typeName': 'Тип', 'printed.notes': 'Примечание', 'printed.files': 'Файлы',
  'printed.composition': 'Состав', materialId: 'Материал справочника', qtyRatio: 'Коэффициент',
  'filters.categories':'Категории отбора','filters.types':'Виды работ отбора','filters.zones':'Зоны отбора',
  'filters.floorsText':'Этажи отбора','filters.locationTypes':'Типы мест отбора','filters.locationTags':'Метки мест отбора',
  'filters.volumeType':'Состав отбора','filters.onlyUnreconciled':'Только несверенные','filters.source':'Источник отбора',
  sourceName: 'Имя источника', sourceArchived: 'Архивность', sourceDeletionMarked: 'Пометка удаления', rowHash: 'Хэш содержания',
}
function showValue(value) {
  if (value == null || value === '') return '—'
  if (typeof value === 'boolean') return value ? 'Да' : 'Нет'
  if (typeof value === 'number') return num(value)
  if (Array.isArray(value)) return value.length ? value.map(showValue).join('; ') : '—'
  if (typeof value === 'object') return Object.values(value).map(showValue).join(' · ')
  return String(value)
}
export function ChangeValues({ changes = [] }) {
  return changes.length > 0 && <ul className="lv-changes">{changes.map(c => (
    <li key={c.field}><b>{fieldLabels[c.field] || c.field}:</b> <span className="lv-before">{showValue(c.before)}</span> → <span>{showValue(c.after)}</span></li>
  ))}</ul>
}

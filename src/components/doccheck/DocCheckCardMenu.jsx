import { ActionMenu } from '../../shared/ui/action-menu'
import { IconArchive, IconRestore, IconTrash } from '../icons/ActionIcons'

// Меню карточки на доске («⋮»): открыть, перенести в колонку, архив, удалить (цвета карточек нет с 18.11.2026).
// Само меню — общий ActionMenu (место, клавиши, закрытие); здесь только пункты.
export default function DocCheckCardMenu({ request, anchor, statuses, hasBoardFields, onAction, onClose }) {
  // Пункты фокус на «⋮» не возвращают: окно заявки и подтверждение его себе не берут, и клавиши шли бы по доске под ними.
  const act = (type, value) => ({ returnFocus: false, onSelect: () => onAction(request, type, value) })
  const groups = [
    { key: 'open', items: [{ key: 'open', label: 'Открыть заявку', ...act('open') }] },
    {
      key: 'move',
      caption: 'Переместить в колонку',
      items: statuses.map(s => ({
        key: s.value, label: s.label, mark: 'var(--dcs)', className: s.className,
        current: request.status === s.value, disabled: request.status === s.value,
        ...act('status', s.value),
      })),
    },
    {
      key: 'other',
      items: [
        hasBoardFields && (request.archived_at
          ? { key: 'unarchive', label: 'Вернуть из архива', icon: <IconRestore size={14} />, ...act('unarchive') }
          : { key: 'archive', label: 'В архив', icon: <IconArchive size={14} />, ...act('archive') }),
        { key: 'delete', label: 'Удалить', icon: <IconTrash size={14} />, tone: 'danger', ...act('delete') },
      ],
    },
  ]
  return <ActionMenu anchor={anchor} label="Действия с заявкой" groups={groups} onClose={onClose} />
}

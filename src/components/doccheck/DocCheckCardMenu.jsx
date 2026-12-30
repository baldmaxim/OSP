import { ActionMenu } from '../../shared/ui/action-menu'
import { IconArchive, IconRestore, IconTrash } from '../icons/ActionIcons'

// Меню карточки на доске («⋮»): открыть, перенести в колонку, архив, удалить (цвета карточек нет с 18.11.2026).
// Само меню — общий ActionMenu (место, клавиши, закрытие); здесь только пункты.
export default function DocCheckCardMenu({ request, anchor, statuses, hasBoardFields, onAction, onClose }) {
  // Окно заявки и подтверждение фокус себе не забирают: останься он на «⋮» под окном — пробел открыл бы меню поверх него.
  const act = (type, value) => () => { anchor.blur(); onAction(request, type, value) }
  const groups = [
    { key: 'open', items: [{ key: 'open', label: 'Открыть заявку', onSelect: act('open') }] },
    {
      key: 'move',
      caption: 'Переместить в колонку',
      items: statuses.map(s => ({
        key: s.value, label: s.label, mark: 'var(--dcs)', className: s.className,
        current: request.status === s.value, disabled: request.status === s.value,
        onSelect: act('status', s.value),
      })),
    },
    {
      key: 'other',
      items: [
        hasBoardFields && (request.archived_at
          ? { key: 'unarchive', label: 'Вернуть из архива', icon: <IconRestore size={14} />, onSelect: act('unarchive') }
          : { key: 'archive', label: 'В архив', icon: <IconArchive size={14} />, onSelect: act('archive') }),
        { key: 'delete', label: 'Удалить', icon: <IconTrash size={14} />, tone: 'danger', onSelect: act('delete') },
      ],
    },
  ]
  return <ActionMenu anchor={anchor} label="Действия с заявкой" groups={groups} onClose={onClose} />
}

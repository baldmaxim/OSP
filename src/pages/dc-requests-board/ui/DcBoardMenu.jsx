import { ActionMenu } from '../../../shared/ui/action-menu'
import { IconHistory, IconPencil, IconTrash } from '../../../components/icons/ActionIcons'

// Меню карточки («⋮»): открыть, переместить в колонку, история, изменить, удалить. На телефоне это единственный способ сменить колонку.
// Само меню — общий ActionMenu (место, клавиши, закрытие); здесь только пункты.
export default function DcBoardMenu({ req, anchor, set, canMove, blocked, waiting, canEdit, onAction, onClose }) {
  // Форма правки и подтверждение фокус себе не забирают: останься он на «⋮» под окном — пробел открыл бы меню поверх него.
  const act = (type, value) => () => { anchor.blur(); onAction(req, type, value) }
  const current = set.valueOf(req)
  const groups = [
    { key: 'open', items: [{ key: 'open', label: 'Открыть заявку', onSelect: act('open') }] },
    canMove && {
      key: 'move',
      caption: 'Переместить в колонку',
      note: blocked,
      items: set.columns.map(c => ({
        key: c.value, label: c.label, mark: c.color,
        current: c.value === current, disabled: c.value === current || !!blocked || waiting,
        onSelect: act('move', c.value),
      })),
    },
    {
      key: 'other',
      items: [
        { key: 'history', label: 'История', icon: <IconHistory size={14} />, onSelect: act('history') },
        canEdit && { key: 'edit', label: 'Изменить', icon: <IconPencil size={14} />, onSelect: act('edit') },
        canEdit && { key: 'delete', label: 'Удалить', icon: <IconTrash size={14} />, tone: 'danger', onSelect: act('delete') },
      ],
    },
  ]
  return <ActionMenu anchor={anchor} label="Действия с заявкой" groups={groups} onClose={onClose} />
}

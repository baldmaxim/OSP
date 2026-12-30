import { ActionMenu } from '../../../shared/ui/action-menu'
import { IconHistory, IconPencil, IconTrash } from '../../../components/icons/ActionIcons'

// Меню карточки («⋮»): открыть, переместить в колонку, история, изменить, удалить. На телефоне это единственный способ сменить колонку.
// Само меню — общий ActionMenu (место, клавиши, закрытие); здесь только пункты.
export default function DcBoardMenu({ req, anchor, set, canMove, blocked, waiting, canEdit, onAction, onClose }) {
  // Пункты фокус на «⋮» не возвращают: форма правки и подтверждение его себе не берут, и клавиши шли бы по доске под ними.
  const act = (type, value) => ({ returnFocus: false, onSelect: () => onAction(req, type, value) })
  const current = set.valueOf(req)
  const groups = [
    { key: 'open', items: [{ key: 'open', label: 'Открыть заявку', ...act('open') }] },
    canMove && {
      key: 'move',
      caption: 'Переместить в колонку',
      note: blocked,
      items: set.columns.map(c => ({
        key: c.value, label: c.label, mark: c.color,
        current: c.value === current, disabled: c.value === current || !!blocked || waiting,
        ...act('move', c.value),
      })),
    },
    {
      key: 'other',
      items: [
        { key: 'history', label: 'История', icon: <IconHistory size={14} />, ...act('history') },
        canEdit && { key: 'edit', label: 'Изменить', icon: <IconPencil size={14} />, ...act('edit') },
        canEdit && { key: 'delete', label: 'Удалить', icon: <IconTrash size={14} />, tone: 'danger', ...act('delete') },
      ],
    },
  ]
  return <ActionMenu anchor={anchor} label="Действия с заявкой" groups={groups} onClose={onClose} />
}

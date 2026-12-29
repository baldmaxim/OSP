import { IconComment } from '../icons/ActionIcons'
import { plural } from '../../utils/taskHelpers'

// Сколько сообщений в обсуждении — на карточке доски и в строке реестра. Есть непрочитанные сообщения коллег (11.11.2026) — счётчик залит
// цветом; сколько новых — в подсказке. Сообщений нет — ничего.
export default function DiscussionCounter({ messages = 0, unread = 0 }) {
  if (!(messages > 0)) return null
  const fresh = Math.min(unread || 0, messages)
  const title = `Обсуждение: ${messages} ${plural(messages, 'сообщение', 'сообщения', 'сообщений')}`
  const full = fresh ? `${title}, непрочитанных: ${fresh}` : title
  return (
    <span className={`dc-count dc-count--talk${fresh ? ' is-unread' : ''}`} title={full} aria-label={fresh ? full : undefined}>
      <IconComment size={12} />{messages}
    </span>
  )
}

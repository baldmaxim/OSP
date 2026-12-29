import DiscussionCounter from '../discussion/DiscussionCounter'
import { IconMail } from '../icons/ToolbarIcons'
import { safeHttpUrl } from '../../utils/publicTenders'

// Что внутри заявки — на карточке доски и в строке реестра: сколько сообщений и ссылка на письмо (с 11.11.2026 её не вводят
// при создании, но у прежних заявок она есть). Письмо открывается сразу, в новой вкладке: щелчок не открывает карточку
// заявки, а перетаскивать карточку можно и за ссылку. В href попадает только http(s): значение вводил человек, и
// javascript:… выполнился бы по щелчку.
//
// Счётчик сообщений — общий с «Заявками на ДС» (discussion/DiscussionCounter.jsx).
export default function DocCheckCardCounts({ request }) {
  const mail = safeHttpUrl(request.email_link)
  return (
    <>
      <DiscussionCounter messages={request.commentsCount} unread={request.unreadCount} />
      {mail && (
        <a
          className="dc-chip dc-chip--mail"
          href={mail}
          target="_blank"
          rel="noopener noreferrer"
          draggable={false}
          title={`Открыть письмо: ${request.email_link}`}
          onClick={(e) => e.stopPropagation()}
        ><IconMail size={11} />Письмо</a>
      )}
    </>
  )
}

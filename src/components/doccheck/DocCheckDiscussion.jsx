import Discussion from '../discussion/Discussion'
import { docCheckTalk } from '../../services/docCheckCard'

// Обсуждение заявки на проверку ДП/ДС: общая переписка (components/discussion) с запросами этого раздела.
export default function DocCheckDiscussion(props) {
  return <Discussion service={docCheckTalk} {...props} />
}

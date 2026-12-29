import { DC_CHAT_CATEGORY } from '../utils/dcRequestDocs'
import { createDiscussionService } from './discussion'
import { fetchDocuments, uploadFile } from './s3'

// Обсуждение «Заявок на ДС» (миграция 20270424): общие запросы (services/discussion.js), таблица и функции — свои.
export const dcRequestTalk = createDiscussionService({
  table: 'dc_request_comments',
  stateRpc: 'dc_request_talk_state',
  markRpc: 'dc_request_talk_mark',
  noteColumn: true,
  upload: (requestId, file) => uploadFile({ file, ownerType: 'dc_request', ownerId: requestId, category: DC_CHAT_CATEGORY }),
})

// Таблицы ещё нет (портал новее базы): обсуждения на экране нет, остальное работает как прежде.
export const isMissingTalk = (err) => err?.code === '42P01' || err?.code === 'PGRST205'

// Все файлы обсуждения заявки, вместе с неотправленными, — для удаления заявки насовсем.
export const fetchTalkFiles = (requestId) => fetchDocuments('dc_request', requestId, DC_CHAT_CATEGORY)

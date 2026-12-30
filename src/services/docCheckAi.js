// «ИИ-анализ» заявки ДП/ДС (миграция 20270422, только новый портал): юрист оставляет запрос на анализ, программа на рабочем
// ПК записывает вердикт и файлы. Состояние — одно на все методы (docs/DOC_CHECK_AI.md, разд. 2). Файлы анализа в
// s3_documents не лежат и открываются по ссылке на один раз; файлы самого портала — прежним путём, по s3Key.
import { docCheckAi } from '../api/docCheckAi'

export const COMMENT_MAX = 4000
export const POLL_MS = 20000

export const isActiveJob = (job) => job?.state === 'waiting' || job?.state === 'processing'

export const fetchAnalysis = (requestId) => docCheckAi.get(requestId)
export const requestAnalysis = (requestId, options) => docCheckAi.request(requestId, options)
export const cancelAnalysis = (requestId) => docCheckAi.cancel(requestId)
export const saveAnalysisComment = (requestId, comment) => docCheckAi.saveComment(requestId, comment)
export const fetchAnalysisFileLink = (fileId, options) => docCheckAi.link(fileId, options)

// Источник для окна просмотра (S3DocumentPreview, проп source): у файла анализа нет ключа хранилища, есть только ссылка.
export function analysisFileSource(fileId) {
  return {
    url: async (options) => (await docCheckAi.link(fileId, options)).url,
    bytes: async () => {
      const res = await fetch((await docCheckAi.link(fileId)).url)
      if (!res.ok) throw new Error(res.status === 404 ? 'файла нет в хранилище' : `хранилище ответило ${res.status}`)
      return new Uint8Array(await res.arrayBuffer())
    },
  }
}

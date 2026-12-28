// Набранный и не сохранённый текст примечаний «Заявок на ДС». Живёт не в поле, а рядом со страницей: поле снимается, когда примечание
// свернули, строка ушла под фильтр, на другую вкладку или за край длинного списка. Копия — в sessionStorage вкладки браузера
// (как вид реестра, dcRequestView.js), поэтому переживает другой раздел и F5; чужой черновик (вошёл другой человек) не читается.
//   draft = { text, base }; base — текст примечания, с которого начали правку: по нему mergeNote видит, что коллега успел написать своё.
import { sessionStore } from './dcRequestView'

export const DC_NOTE_DRAFTS_KEY = 'dcRequests:noteDrafts:v1'

const valid = (d) => d && typeof d === 'object' && typeof d.text === 'string' && (d.base === null || typeof d.base === 'string')

export function readNoteDrafts(userId, storage = sessionStore()) {
  try {
    const raw = JSON.parse(storage?.getItem(DC_NOTE_DRAFTS_KEY) || 'null')
    if (!userId || raw?.user !== userId || !raw.drafts) return new Map()
    return new Map(Object.entries(raw.drafts).filter(([, d]) => valid(d)))
  } catch {
    return new Map()
  }
}

export function writeNoteDrafts(userId, drafts, storage = sessionStore()) {
  try {
    if (!userId || drafts.size === 0) storage?.removeItem(DC_NOTE_DRAFTS_KEY)
    else storage?.setItem(DC_NOTE_DRAFTS_KEY, JSON.stringify({ user: userId, drafts: Object.fromEntries(drafts) }))
  } catch { /* хранилище закрыто или переполнено — черновик живёт до ухода со страницы */ }
}

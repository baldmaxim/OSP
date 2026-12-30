// Следующий номер договора подряда: клиент своего сервера (server/osp-api/src/routes/contractNumbers.js). Номер считает сервер — по
// коду объекта, счётчику года и занятым номерам; занят ли номер, он проверяет ещё раз при записи (шлюз данных).
// Ответ — данные или исключение ContractNumbersError { status, code, message }: message — русский текст сервера, status 0 — сети нет.
// Модуль чистый: fetch и токен передаются извне (src/api/contractNumbers.js), как у docCheckMdClient.js.
export class ContractNumbersError extends Error {
  constructor(status, body) {
    super(body?.error || (status ? `Сервер ответил ${status}` : 'Сервер недоступен'))
    this.name = 'ContractNumbersError'
    this.status = status
    this.code = body?.code || null
  }
}

const REASONS = new Set(['no_object', 'no_code', 'exhausted', 'has_contract'])
const readJson = async (res) => { try { return await res.json() } catch { return null } }

export function createContractNumbersClient({ fetchImpl, getToken = async () => null }) {
  return {
    // → { number, code, year } | { number: null, reason: 'no_object' | 'no_code' | 'exhausted' | 'has_contract' }.
    // requestId — заявка, которую правят: документ реестра по ней уже есть и останется — has_contract.
    async next(objectId, { requestId = null } = {}) {
      const query = new URLSearchParams({ object_id: objectId })
      if (requestId) query.set('request_id', requestId)
      let res
      try {
        let token = null
        try { token = (await getToken()) || null } catch { /* без токена — по cookie */ }
        res = await fetchImpl(`/api/contract-numbers/next?${query}`, {
          method: 'GET', credentials: 'same-origin', headers: token ? { authorization: `Bearer ${token}` } : {},
        })
      } catch {
        throw new ContractNumbersError(0)
      }
      const data = await readJson(res)
      if (!res.ok) throw new ContractNumbersError(res.status, data)
      // Страница сайта вместо ответа (прокси, старый сервер) — тоже отказ, а не «номера нет».
      if (typeof data?.number === 'string' && data.number) return { number: data.number, code: data.code ?? null, year: data.year ?? null }
      if (data?.number === null && REASONS.has(data.reason)) return { number: null, reason: data.reason }
      throw new ContractNumbersError(0)
    },
  }
}

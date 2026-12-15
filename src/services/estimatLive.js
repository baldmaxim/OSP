// Пакет уведомлений, один курсор сервера, без обхода тендеров по одному.
export async function loadEstimatNotifications(client, signal) {
  let cursor = null
  const seen = new Set(), items = []
  // Предохранитель от ошибочного повторяющегося курсора. Не отдаём
  // обрезанный список как полный снимок.
  for (let page = 0; page < 200; page++) {
    const result = await client.notifications({ cursor, signal })
    if (!Array.isArray(result?.items)) throw new Error('Не удалось прочитать уведомления EstiMat')
    items.push(...result.items)
    if (result.nextCursor == null) return items
    if (typeof result.nextCursor !== 'string' || !result.nextCursor || seen.has(result.nextCursor)) throw new Error('Не удалось прочитать уведомления EstiMat')
    seen.add(result.nextCursor); cursor = result.nextCursor
  }
  throw new Error('Не удалось прочитать все уведомления EstiMat')
}

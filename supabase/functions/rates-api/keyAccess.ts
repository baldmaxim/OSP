// Только проверка ключей старого реестра расценок. Интеграция EstiMat в Supabase не переносится.
// Тот же зарезервированный формат, что isDedicatedEstimatKey в osp-api: точная длина 51,
// а не совпадение начальных знаков (прежний ключ может случайно начинаться с osp_est_).
export function isDedicatedEstimatKey(key: string): boolean {
  return key.length === 51 && /^osp_est_[A-Za-z0-9_-]{43}$/.test(key)
}

// Сравнение секретов без раннего выхода по содержимому.
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

// У старой Edge Function нет синтаксиса scope в окружении — это прежние полные ключи.
// Отклоняем ошибочно внесённый ключ EstiMat и в настройках, и на проводе.
export function checkLegacyRatesKey(configuredValue: string, req: Request, url: URL): boolean {
  const provided = (req.headers.get('x-api-key') || url.searchParams.get('key') || '').trim()
  if (!provided || isDedicatedEstimatKey(provided)) return false
  const configured = configuredValue.split(',').map((k) => k.trim()).filter((k) => k && !isDedicatedEstimatKey(k))
  return configured.some((k) => safeEqual(k, provided))
}

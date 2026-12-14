// Метка «получено из интернета» (Mark of the Web, ТЗ, п. 5.4; решение владельца 15.12.2026): каждый файл с портала получает
// альтернативный поток NTFS `<файл>:Zone.Identifier` с зоной «Интернет», как при скачивании браузером, и Office открывает его
// в защищённом просмотре. Поток отдельный: содержимое и SHA-256 основного потока не меняются.
//
// Только в Windows (platform === 'win32'). Ошибка записи метки — предупреждение в журнал, приёму файла она не мешает
// (диск не NTFS, антивирус, файл занят): без метки файл остаётся обычным.
import fs from 'node:fs'

export const ZONE_HOST_URL = 'https://tender.su10.ru/'
export const zoneIdentifierText = (hostUrl = ZONE_HOST_URL) => `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${hostUrl}\r\n`

// Возвращает true, если метка записана; false — не Windows, метка выключена или запись не удалась.
export async function markFromInternet(file, { enabled = true, platform = process.platform, fsp = fs.promises, log = null, hostUrl = ZONE_HOST_URL } = {}) {
  if (!enabled || platform !== 'win32') return false
  try {
    await fsp.writeFile(`${file}:Zone.Identifier`, zoneIdentifierText(hostUrl))
    return true
  } catch (err) {
    log?.warn?.('motw_failed', { code: err?.code ?? null })
    return false
  }
}

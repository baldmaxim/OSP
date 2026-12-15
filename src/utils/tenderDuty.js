// «Дежурный по тендерам» (10.12.2026, владелец): на страницах не показывается, задаётся в /admin → «Ответственные»
// строкой «Дежурный по тендерам». Еженедельной ротации и ручной замены на неделю больше нет; пока не задан — Савостенко.
//
// Хранится в app_settings под DUTY_SETTING_KEY как JSON { user_id, name }. Ключ нового вида: запись — только администратору
// (app_settings_key_sections — незнакомый ключ → «admin», миграция не нужна). Прежний ключ tender_responsible_override
// ({ week, name }, истекал в понедельник) больше не читается.

export const DUTY_SETTING_KEY = 'tender_duty'
export const DEFAULT_TENDER_DUTY = 'Савостенко Владислав Андреевич'

// Значение app_settings → { user_id, name } | null (пусто или не JSON — не задан).
export function parseDutySetting(raw) {
  if (!raw) return null
  try {
    const v = JSON.parse(raw)
    const name = String(v?.name || '').replace(/\s+/g, ' ').trim()
    return name ? { user_id: v.user_id || null, name } : null
  } catch {
    return null
  }
}

// → { name, user_id, isDefault }: заданный в /admin или по умолчанию.
export function currentDuty(setting) {
  return setting?.name
    ? { name: setting.name, user_id: setting.user_id || null, isDefault: false }
    : { name: DEFAULT_TENDER_DUTY, user_id: null, isDefault: true }
}

export const dutySettingValue = (user) => JSON.stringify({ user_id: user?.user_id || null, name: user?.name || '' })

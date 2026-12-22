// Включение приёма и воркера импорта «Контур.Фокус» (этап 2): флаг окружения и нижняя граница выпуска.
//
//   const gate = createFocusImportGate({ enabled, readOnlyFile, capabilitiesFile })
//   gate.resolve()   → { ok: true } | { ok: false, reason }   — читает файл границы при КАЖДОМ вызове (файл маленький); флаг (enabled)
//                       задан при создании шлюза, то есть при запуске службы: смена OSP_FOCUS_IMPORT вступает в силу после перезапуска (deploy.sh api-restart)
//
// Приём (POST /imports), постановка в очередь и воркер работают, только если
//   1. флаг OSP_FOCUS_IMPORT=1 (по умолчанию выключено) и
//   2. граница выпуска закрепляет защиту колонок: в файле required-capabilities, лежащем рядом с файлом-переключателем
//      OSP_DB_READONLY_FILE (в контейнере /var/lib/osp-api/required-capabilities, каталог state/ выкладки), есть строка с именем
//      GUARD_CAPABILITY (сейчас counterparty-focus-guard-2; deploy/docker/README.md). Без OSP_DB_READONLY_FILE путь задаёт
//      OSP_FOCUS_CAPABILITIES_FILE (разработка и тесты), иначе импорт выключен.
// Нет файла, он не читается или повреждён, нужной строки нет — «не закреплено»: образ выложен без защиты или владелец её не
// закрепил, и первый импорт отдал бы старому образу данные Фокуса через шлюз. Ошибка чтения никогда не превращается в «закреплено».
// Формат файла — как у deploy.sh: по одному имени возможности на строку, латиница, цифры и дефис, пустые строки допустимы.
import fs from 'node:fs'
import path from 'node:path'
import { GUARD_CAPABILITY } from './dbProtectedColumns.js'

export const CAPABILITIES_FILE_NAME = 'required-capabilities'
export const GATE_REASONS = Object.freeze({
  flag_off: 'флаг OSP_FOCUS_IMPORT не включён',
  no_file_configured: 'не задан путь к файлу границы выпуска (OSP_DB_READONLY_FILE или OSP_FOCUS_CAPABILITIES_FILE)',
  missing: 'файла границы выпуска нет',
  unreadable: 'файл границы выпуска не читается',
  corrupt: 'файл границы выпуска повреждён',
  not_pinned: 'граница выпуска не закрепляет защиту колонок «Контур.Фокус»',
})
const NAME = /^[a-z0-9][a-z0-9-]*$/
const MAX_BYTES = 64 * 1024

export function capabilitiesFilePath({ readOnlyFile = '', capabilitiesFile = '' } = {}) {
  if (readOnlyFile) return path.join(path.dirname(readOnlyFile), CAPABILITIES_FILE_NAME)
  return capabilitiesFile || ''
}

// Читает файл границы → { ok: true } | { ok: false, reason }.
export function readCapabilityFloor(file, capability = GUARD_CAPABILITY, fsImpl = fs) {
  if (!file) return { ok: false, reason: 'no_file_configured' }
  let stat
  try {
    stat = fsImpl.statSync(file)
  } catch (err) {
    return { ok: false, reason: err?.code === 'ENOENT' ? 'missing' : 'unreadable' }
  }
  if (!stat.isFile() || stat.size > MAX_BYTES) return { ok: false, reason: 'unreadable' }
  let text
  try {
    text = fsImpl.readFileSync(file, 'utf8')
  } catch {
    return { ok: false, reason: 'unreadable' }
  }
  const names = []
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (/^\s*$/.test(line)) continue
    if (!NAME.test(line)) return { ok: false, reason: 'corrupt' }
    names.push(line)
  }
  return names.includes(capability) ? { ok: true } : { ok: false, reason: 'not_pinned' }
}

export function createFocusImportGate({ enabled = false, readOnlyFile = '', capabilitiesFile = '', capability = GUARD_CAPABILITY, fsImpl = fs } = {}) {
  const file = capabilitiesFilePath({ readOnlyFile, capabilitiesFile })
  return Object.freeze({
    file,
    enabled: Boolean(enabled),
    resolve() {
      if (!enabled) return { ok: false, reason: 'flag_off' }
      return readCapabilityFloor(file, capability, fsImpl)
    },
  })
}

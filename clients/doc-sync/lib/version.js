// Версия программы — из package.json рядом с lib/. Идёт в User-Agent (ТЗ, п. 3) и в status.json.
import { readFileSync } from 'node:fs'

export const VERSION = String(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
export const USER_AGENT = `osp-doc-sync/${VERSION}`

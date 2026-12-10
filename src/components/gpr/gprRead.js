// Вкладка «ГПР», окно загрузки: файл графика → результат разбора. Источники этого релиза — HTML или JSON прототипа и Excel по шаблону; разбор MD отложен
// решением владельца (2026-12-08): файл .md — отказ с подсказкой. Модуль чистый (проверяется tests/tender/gpr.test.mjs под node).
import { detectGprSource, parseGprExcel, parsePrototypeHtml, parsePrototypeJson } from './gprImport.js'

export const MD_REFUSAL = 'Загрузка из MD появится позже: загрузите HTML прототипа или файл Excel по шаблону (кнопка «Выгрузить в Excel»)'

// Файл → результат разбора или текст отказа.
export async function readGraphFile(file, objectId) {
  const source = detectGprSource(file.name)
  if (source === 'md') return { refusal: MD_REFUSAL }
  if (!source) return { refusal: 'Неизвестный тип файла: нужен HTML или JSON прототипа либо Excel (.xlsx) по шаблону' }
  if (source === 'xlsx') return { parsed: parseGprExcel(new Uint8Array(await file.arrayBuffer()), { objectId }) }
  const text = await file.text()
  return { parsed: source === 'prototype-json' ? parsePrototypeJson(text) : parsePrototypeHtml(text) }
}

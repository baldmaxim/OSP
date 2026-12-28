// Красный «нет цены», ошибок и удаления (решение владельца 28.12.2026 — приглушённый): токены обеих тем из src/index.css.
// Текст --danger-color читается на своей заливке --danger-light и на фоне темы — не ниже 4,5:1. Прежний #dc2626 на #fef2f2 давал 4,41.
// Белый текст на заливке --danger-color в тёмной теме сюда не входит: дефект прежний (решение — отдельно).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const css = fs.readFileSync(path.join(import.meta.dirname, '../../src/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

// Переменные первого блока с этим селектором: { '--danger-color': '#b8474d', … }.
const tokensOf = (selector) => {
  const start = css.indexOf(`${selector} {`)
  assert.ok(start >= 0, `в src/index.css есть блок ${selector}`)
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start))
  return Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]))
}

const luminance = (hex) => {
  assert.match(hex ?? '', /^#[0-9a-f]{6}$/i, `цвет токена — шестнадцатеричный: ${hex}`)
  const [r, g, b] = [1, 3, 5].map((i) => {
    const x = parseInt(hex.slice(i, i + 2), 16) / 255
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const light = tokensOf(':root')
const dark = tokensOf("[data-theme='dark']")

describe('Красный токенами: контраст в обеих темах', () => {
  it('в светлой теме фон карточек и таблиц — белый', () => {
    assert.equal(light['--bg-secondary'], '#ffffff')
  })

  for (const [theme, own] of [['светлая', light], ['тёмная', dark]]) {
    it(`${theme} тема: --danger-color на --danger-light и на фоне темы — не ниже 4,5:1`, () => {
      // Тёмный блок переопределяет :root, остальное наследуется.
      const tokens = { ...light, ...own }
      const low = []
      for (const background of ['--danger-light', '--bg-secondary', '--bg-primary']) {
        const ratio = contrast(tokens['--danger-color'], tokens[background])
        if (ratio < 4.5) low.push(`${tokens['--danger-color']} на ${background} ${tokens[background]}: ${ratio.toFixed(2)}`)
      }
      assert.deepEqual(low, [])
    })
  }
})

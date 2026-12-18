// Узкий потоковый XML-токенайзер для частей OOXML (книга, связи, общие строки, стили, лист).
//
// Что умеет: элементы, атрибуты, текст, CDATA, предопределённые сущности и &#…; — этого хватает частям книги Excel.
// Чего не делает намеренно: DOCTYPE, объявления сущностей, внешние ресурсы, пространства имён (имена приводятся к
// локальной части), проверка по схеме. DOCTYPE и ENTITY — отказ (xml_invalid): через них делают расширение сущностей и
// обращения к внешним файлам. Часть читается кусками: в памяти — только недочитанный токен (с пределом), не весь файл.
import { StringDecoder } from 'node:string_decoder'
import { FocusParseError } from './errors.js'

const MAX_TAG_CHARS = 64 * 1024
const MAX_LONG_TOKEN_CHARS = 4 * 1024 * 1024 // комментарий, CDATA, объявление
const MAX_ENTITY_CHARS = 12
const EMPTY_ATTRS = Object.freeze(Object.create(null))

// Начало тега до закрывающей «>»; значения атрибутов — только в кавычках и без «<».
const OPEN_TAG = /<([^\s/>=<"'!?&]+)((?:\s+[^\s=/>"'<]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y
const CLOSE_TAG = /<\/([^\s/>=<"'&]+)\s*>/y
const ATTRIBUTE = /([^\s=/>"'<]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

const invalid = (detail) => new FocusParseError('xml_invalid', detail)
const limitError = (detail) => new FocusParseError('xml_limit', detail)

// Тег, начатый в позиции from, закрыт (или явно повреждён): дальше «>» вне кавычек либо недопустимое «<».
function tagEnded(s, from) {
  let quote = 0
  for (let i = from + 1; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c === 0x3c) return true
    if (quote) { if (c === quote) quote = 0 } else if (c === 0x22 || c === 0x27) quote = c
    else if (c === 0x3e) return true
  }
  return false
}

const localName = (name) => {
  const i = name.indexOf(':')
  return i < 0 ? name : name.slice(i + 1)
}

function isXmlChar(cp) {
  return cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff)
}

const NAMED = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

export function decodeEntities(text) {
  if (!text.includes('&')) return text
  let out = ''
  let i = 0
  for (;;) {
    const amp = text.indexOf('&', i)
    if (amp < 0) return out + text.slice(i)
    out += text.slice(i, amp)
    const semi = text.indexOf(';', amp)
    if (semi < 0 || semi - amp > MAX_ENTITY_CHARS) throw invalid('недопустимая сущность в тексте')
    const body = text.slice(amp + 1, semi)
    if (body[0] === '#') {
      const hex = body[1] === 'x'
      const digits = hex ? body.slice(2) : body.slice(1)
      if (!(hex ? /^[0-9a-fA-F]{1,6}$/ : /^[0-9]{1,7}$/).test(digits)) throw invalid('недопустимая числовая сущность')
      const cp = parseInt(digits, hex ? 16 : 10)
      if (!isXmlChar(cp)) throw invalid('недопустимый знак в числовой сущности')
      out += String.fromCodePoint(cp)
    } else if (Object.hasOwn(NAMED, body)) {
      out += NAMED[body]
    } else {
      throw invalid('неизвестная сущность')
    }
    i = semi + 1
  }
}

// handler: { open(name, attrs, selfClosing), close(name), text(chunk) } — имена и атрибуты без префиксов пространств имён.
export class XmlTokenizer {
  constructor(handler, limits) {
    this.handler = handler
    this.maxDepth = limits.xmlDepth
    this.maxElements = limits.xmlElements
    this.pending = ''
    this.stack = []
    this.elements = 0
    this.started = false
    this.rootSeen = false
    this.rootClosed = false
    this.finished = false
    this.heldCr = false
  }

  // Концы строк по XML 1.0 (§2.11): «\r\n» и «\r» → «\n». «\r» на конце куска ждёт следующего: пара «\r» + «\n» могла разорваться.
  #lineEndings(chunk) {
    let c = chunk
    if (this.heldCr) { c = `\r${c}`; this.heldCr = false }
    if (c.endsWith('\r') && !this.finished) { c = c.slice(0, -1); this.heldCr = true }
    return c.includes('\r') ? c.replace(/\r\n?/g, '\n') : c
  }

  write(chunk) {
    if (!chunk && !this.heldCr) return
    chunk = this.#lineEndings(chunk)
    if (!chunk) return
    let s = this.pending ? this.pending + chunk : chunk
    this.pending = ''
    if (!this.started) {
      this.started = true
      if (s.charCodeAt(0) === 0xfeff) s = s.slice(1)
    }
    this.#scan(s)
  }

  end() {
    this.finished = true
    if (this.heldCr) { this.heldCr = false; this.pending += '\n' }
    if (this.pending) {
      const s = this.pending
      this.pending = ''
      this.#scan(s)
      if (this.pending) throw invalid('XML оборван')
    }
    if (!this.rootSeen || this.stack.length) throw invalid('XML оборван')
  }

  #text(raw) {
    if (!raw) return
    if (!this.stack.length) {
      if (raw.trim() !== '') throw invalid('текст вне корневого элемента')
      return
    }
    this.handler.text(decodeEntities(raw))
  }

  #wait(s, from, maxChars) {
    // Токен не дочитан: ждём продолжение. После end() ожидать нечего.
    if (this.finished) throw invalid('XML оборван')
    if (s.length - from > maxChars) throw limitError('слишком длинный токен XML')
    this.pending = s.slice(from)
  }

  // Тег не разобран: либо он повреждён (xml_invalid), либо ещё не дочитан — ждём продолжение в пределах длины тега.
  #badTag(s, lt, detail) {
    if (this.finished || tagEnded(s, lt)) throw invalid(detail)
    if (s.length - lt >= MAX_TAG_CHARS) throw limitError('слишком длинный тег XML')
    this.pending = s.slice(lt)
  }

  #open(name, attrsText, selfClosing) {
    if (this.rootClosed) throw invalid('несколько корневых элементов')
    if (++this.elements > this.maxElements) throw limitError('слишком много элементов XML')
    this.rootSeen = true
    let attrs = EMPTY_ATTRS
    if (attrsText) {
      attrs = Object.create(null)
      const seen = new Set()
      ATTRIBUTE.lastIndex = 0
      let m
      while ((m = ATTRIBUTE.exec(attrsText))) {
        if (seen.has(m[1])) throw invalid('повторяющийся атрибут')
        seen.add(m[1])
        if (m[1] === 'xmlns' || m[1].startsWith('xmlns:')) continue
        const key = localName(m[1])
        // Атрибут без префикса важнее одноимённого с префиксом (id и r:id).
        if (key !== m[1] && Object.hasOwn(attrs, key)) continue
        attrs[key] = decodeEntities(m[2] ?? m[3] ?? '')
      }
    }
    if (this.stack.length >= this.maxDepth) throw limitError('слишком глубокая вложенность XML')
    const local = localName(name)
    this.handler.open(local, attrs, selfClosing)
    if (selfClosing) {
      this.handler.close(local)
      if (!this.stack.length) this.rootClosed = true
    } else {
      this.stack.push(name)
    }
  }

  #scan(s) {
    let i = 0
    const n = s.length
    while (i < n) {
      const lt = s.indexOf('<', i)
      if (lt < 0) {
        // Сущность могла оборваться на границе куска: хвост с «&» без «;» держим до следующего куска.
        const amp = s.lastIndexOf('&')
        const cut = !this.finished && amp >= i && s.indexOf(';', amp) < 0 && n - amp <= MAX_ENTITY_CHARS ? amp : n
        this.#text(s.slice(i, cut))
        if (cut < n) this.pending = s.slice(cut)
        return
      }
      if (lt > i) this.#text(s.slice(i, lt))
      if (lt + 1 >= n) { this.#wait(s, lt, MAX_TAG_CHARS); return }
      const c = s.charCodeAt(lt + 1)
      if (c === 0x2f) { // </
        CLOSE_TAG.lastIndex = lt
        const m = CLOSE_TAG.exec(s)
        if (!m) { this.#badTag(s, lt, 'повреждён закрывающий тег'); return }
        const top = this.stack.pop()
        if (top !== m[1]) throw invalid('теги не согласованы')
        this.handler.close(localName(m[1]))
        if (!this.stack.length) this.rootClosed = true
        i = lt + m[0].length
      } else if (c === 0x3f) { // <?
        const end = s.indexOf('?>', lt + 2)
        if (end < 0) { this.#wait(s, lt, MAX_LONG_TOKEN_CHARS); return }
        const decl = /^<\?xml\s([^]*)$/.exec(s.slice(lt, end))
        if (decl) {
          const enc = /encoding\s*=\s*["']([^"']+)["']/.exec(decl[1])
          if (enc && enc[1].toLowerCase() !== 'utf-8') throw invalid('кодировка части не UTF-8')
        }
        i = end + 2
      } else if (c === 0x21) { // <!
        if (s.startsWith('<!--', lt)) {
          const end = s.indexOf('-->', lt + 4)
          if (end < 0) { this.#wait(s, lt, MAX_LONG_TOKEN_CHARS); return }
          i = end + 3
        } else if (s.startsWith('<![CDATA[', lt)) {
          const end = s.indexOf(']]>', lt + 9)
          if (end < 0) { this.#wait(s, lt, MAX_LONG_TOKEN_CHARS); return }
          if (!this.stack.length) throw invalid('CDATA вне корневого элемента')
          this.handler.text(s.slice(lt + 9, end))
          i = end + 3
        } else if ('<!--'.startsWith(s.slice(lt, lt + 4)) || '<![CDATA['.startsWith(s.slice(lt, lt + 9))) {
          // Начало комментария или CDATA оборвано границей куска.
          this.#wait(s, lt, MAX_TAG_CHARS)
          return
        } else {
          throw invalid('DOCTYPE и объявления сущностей запрещены')
        }
      } else {
        OPEN_TAG.lastIndex = lt
        const m = OPEN_TAG.exec(s)
        if (!m) { this.#badTag(s, lt, 'повреждён тег'); return }
        this.#open(m[1], m[2], m[3] === '/')
        i = lt + m[0].length
      }
    }
  }
}

// Прогоняет асинхронный источник байтов (части ZIP) через токенайзер.
export async function scanXml(source, handler, limits) {
  const decoder = new StringDecoder('utf8')
  const tokenizer = new XmlTokenizer(handler, limits)
  if (source[Symbol.asyncIterator] || source[Symbol.iterator]) {
    for await (const chunk of source) tokenizer.write(typeof chunk === 'string' ? chunk : decoder.write(chunk))
  }
  tokenizer.write(decoder.end())
  tokenizer.end()
}

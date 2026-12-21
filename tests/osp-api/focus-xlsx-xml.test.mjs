// Потоковый XML-токенайзер частей OOXML (server/osp-api/src/lib/focus/xml.js): сущности, границы кусков, запреты и пределы.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { XmlTokenizer, decodeEntities, scanXml } from '../../server/osp-api/src/lib/focus/xml.js'
import { FocusParseError } from '../../server/osp-api/src/lib/focus/errors.js'

const LIMITS = { xmlDepth: 64, xmlElements: 10_000 }

function collect(chunks, limits = LIMITS) {
  const events = []
  const t = new XmlTokenizer({
    open: (name, attrs, selfClosing) => events.push(['open', name, { ...attrs }, selfClosing]),
    close: (name) => events.push(['close', name]),
    text: (s) => events.push(['text', s]),
  }, limits)
  for (const c of chunks) t.write(c)
  t.end()
  // Куски текста склеиваем: границы кусков — деталь реализации.
  const merged = []
  for (const e of events) {
    const last = merged[merged.length - 1]
    if (e[0] === 'text' && last?.[0] === 'text') last[1] += e[1]
    else merged.push(e)
  }
  return merged
}
const chars = (s) => [...s]
const codeOf = (fn) => { try { fn(); return null } catch (e) { assert.ok(e instanceof FocusParseError, String(e)); return e.code } }

const DOC = '\ufeff<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<a:root xmlns:a="urn:x" r:id="1" id=\'2\'>'
  + '<c v="a&amp;b&gt;&#1085;&#x44D;"/> т&lt;&#x44D;к&quot;&apos; <![CDATA[<z>&amp;]]><!-- примечание --><d>\n</d></a:root>'

describe('токенайзер XML', () => {
  const want = [
    ['open', 'root', { id: '2' }, false],
    ['open', 'c', { v: 'a&b>нэ' }, true], ['close', 'c'],
    ['text', ' т<эк"\' <z>&amp;'],
    ['open', 'd', {}, false], ['text', '\n'], ['close', 'd'],
    ['close', 'root'],
  ]
  it('элементы, атрибуты, сущности, CDATA, комментарии; префиксы отбрасываются; атрибут без префикса важнее', () => {
    assert.deepEqual(collect([DOC]), want)
  })
  it('те же события при любой нарезке на куски (по одному знаку)', () => {
    assert.deepEqual(collect(chars(DOC)), want)
    for (const size of [2, 3, 5, 7, 11, 64]) {
      const parts = []
      for (let i = 0; i < DOC.length; i += size) parts.push(DOC.slice(i, i + size))
      assert.deepEqual(collect(parts), want, `кусок ${size}`)
    }
  })
  it('значение атрибута может содержать «>»', () => {
    assert.deepEqual(collect(chars('<a x="1>2" y=\'<\'/>'.replace("'<'", "'&lt;'"))), [['open', 'a', { x: '1>2', y: '<' }, true], ['close', 'a']])
  })
  it('scanXml читает байты кусками, многобайтный знак на границе не портится', async () => {
    const bytes = Buffer.from('<r>эюя</r>', 'utf8')
    const text = []
    async function* chunks() { for (let i = 0; i < bytes.length; i++) yield bytes.subarray(i, i + 1) }
    await scanXml(chunks(), { open() {}, close() {}, text: (s) => text.push(s) }, LIMITS)
    assert.equal(text.join(''), 'эюя')
  })
  it('концы строк по XML 1.0: «\\r\\n» и «\\r» → «\\n» при любой нарезке; «&#13;» остаётся знаком возврата каретки', () => {
    const doc = '<r>а\r\nб\rв\n\r\nг&#13;д</r>'
    const want = [['open', 'r', {}, false], ['text', 'а\nб\nв\n\nг\rд'], ['close', 'r']]
    assert.deepEqual(collect([doc]), want)
    assert.deepEqual(collect(chars(doc)), want)
    assert.deepEqual(collect(['<r>а\r', '\nб\r', '\rв</r>']), [['open', 'r', {}, false], ['text', 'а\nб\n\nв'], ['close', 'r']])
  })
  it('DOCTYPE и объявления сущностей — xml_invalid (даже оборванные на границе куска)', () => {
    const doc = '<?xml version="1.0"?><!DOCTYPE r [<!ENTITY e "x">]><r>&e;</r>'
    assert.equal(codeOf(() => collect([doc])), 'xml_invalid')
    assert.equal(codeOf(() => collect(chars(doc))), 'xml_invalid')
    assert.equal(codeOf(() => collect(['<r><!ENTITY e "x"></r>'])), 'xml_invalid')
  })
  it('неизвестные и недопустимые сущности — xml_invalid', () => {
    for (const bad of ['<r>&e;</r>', '<r>&amp</r>', '<r>&#0;</r>', '<r>&#xD800;</r>', '<r>&#1114112;</r>', '<r>&#x;</r>', '<r a="&b;"/>', '<r>a & b</r>']) {
      assert.equal(codeOf(() => collect([bad])), 'xml_invalid', bad)
    }
    assert.equal(decodeEntities('&#x1F600;'), '😀')
  })
  it('повреждённая разметка — xml_invalid', () => {
    const cases = ['<a><b></a></b>', '<a>', '</a>', '<a></a><b/>', 'text', '<a x=1/>', '<a x="1" x="2"/>', '<a', '<a x="1', '<a><!-- не закрыт', '<a><![CDATA[x', '<a><?pi', '', '   ',
      '<?xml version="1.0" encoding="UTF-16"?><a/>', '<a>x</a>tail']
    for (const bad of cases) assert.equal(codeOf(() => collect([bad])), 'xml_invalid', JSON.stringify(bad))
  })
  it('объявление в кодировке UTF-8 в любом регистре — допустимо', () => {
    assert.equal(collect(['<?xml version="1.0" encoding="utf-8"?><a/>']).length, 2)
  })
  it('пределы: глубина и число элементов — xml_limit', () => {
    assert.equal(codeOf(() => collect(['<a><b><c/></b></a>'], { xmlDepth: 2, xmlElements: 100 })), 'xml_limit')
    assert.equal(collect(['<a><b/></a>'], { xmlDepth: 2, xmlElements: 100 }).length, 4)
    assert.equal(codeOf(() => collect(['<a><b/><b/><b/></a>'], { xmlDepth: 10, xmlElements: 3 })), 'xml_limit')
    const deep = '<a>'.repeat(70) + '</a>'.repeat(70)
    assert.equal(codeOf(() => collect([deep])), 'xml_limit')
  })
  it('слишком длинный недочитанный тег — xml_limit, а не накопление памяти', () => {
    const t = new XmlTokenizer({ open() {}, close() {}, text() {} }, LIMITS)
    t.write('<r><a x="')
    assert.equal(codeOf(() => { for (let i = 0; i < 20; i++) t.write('v'.repeat(10_000)) }), 'xml_limit')
  })
  it('длинный текст приходит кусками и не копится в токенайзере', () => {
    let longest = 0
    const t = new XmlTokenizer({ open() {}, close() {}, text: (s) => { longest = Math.max(longest, s.length) } }, LIMITS)
    t.write('<r>')
    for (let i = 0; i < 100; i++) t.write('ф'.repeat(10_000))
    t.write('</r>')
    t.end()
    assert.ok(longest <= 10_000, `самый большой кусок текста: ${longest}`)
  })
})

// Текст Word и Excel для «ИИ-анализа» (clients/doc-sync/lib/office-text.js) и его место в задании (analysis-texts.js).
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeZip } from '../../clients/doc-sync/build/zip.js'
import { textInProcess } from '../../clients/doc-sync/lib/analysis-texts.js'
import { MAX_TEXT, hasOfficeText, officeText } from '../../clients/doc-sync/lib/office-text.js'
import { analysisPrompt } from '../../clients/doc-sync/sidecar/prompt.js'
import { startFakeApi } from './lib/fake-api.mjs'
import { storedFile } from './lib/helpers.mjs'
import { makeAnalysisEnv, seedRequest } from './lib/analysis-env.mjs'

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const zip = (parts) => writeZip(Object.entries(parts).map(([name, data]) => ({ name, data: Buffer.from(data) })))
const rels = (list) => `<Relationships>${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`
const p = (inner, props = '') => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${inner}</w:p>`
const r = (text, props = '') => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`
const num = (id, level) => `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`
const level = (i, text, format = 'decimal', more = '') => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>${more}<w:lvlText w:val="${text}"/></w:lvl>`

const docx = (body, parts = {}) => {
  const types = { 'word/comments.xml': 'comments', 'word/numbering.xml': 'numbering', 'word/styles.xml': 'styles', 'word/footnotes.xml': 'footnotes', 'word/header1.xml': 'header' }
  return zip({
    '_rels/.rels': rels([['r1', 'officeDocument', 'word/document.xml']]),
    'word/document.xml': `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`,
    'word/_rels/document.xml.rels': rels(Object.keys(parts).map((name, i) => [`d${i}`, types[name], name.replace('word/', '')])),
    ...parts,
  })
}
const wordLines = async (...args) => (await officeText('а.docx', await docx(...args))).split('\n').slice(3).filter(Boolean)

describe('Текст Word', () => {
  it('номера пунктов: уровни, перезапуск, буквы, номер из стиля; пустой абзац счёт не сбивает', async () => {
    const numbering = `<w:numbering>
      <w:abstractNum w:abstractNumId="7">${level(0, '%1.')}${level(1, '%1.%2.')}${level(2, '%3)', 'russianLower')}</w:abstractNum>
      <w:abstractNum w:abstractNumId="8">${level(0, 'Статья %1', 'upperRoman', '<w:pStyle w:val="Art"/>')}</w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="7"/></w:num>
      <w:num w:numId="2"><w:abstractNumId w:val="7"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>
      <w:num w:numId="3"><w:abstractNumId w:val="8"/></w:num></w:numbering>`
    const styles = '<w:styles><w:style w:styleId="Art"><w:name w:val="Статья"/><w:pPr><w:numPr><w:numId w:val="3"/></w:numPr></w:pPr></w:style><w:style w:styleId="Art2"><w:name w:val="Статья 2"/><w:basedOn w:val="Art"/></w:style><w:style w:styleId="H1"><w:name w:val="heading 1"/></w:style></w:styles>'
    const lines = await wordLines([
      p(r('Договор'), '<w:pStyle w:val="H1"/>'),
      p(r('Предмет'), num(1, 0)), p(r('Работы'), num(1, 1)), p(r('первое'), num(1, 2)), p(r('второе'), num(1, 2)), p('', num(1, 1)), p(r('Материалы'), num(1, 1)),
      p(r('Цена'), num(1, 0)), p(r('Аванс'), num(1, 1)),
      p(r('Заново'), num(2, 0)), p(r('Дальше'), num(2, 0)),
      p(r('Общее'), '<w:pStyle w:val="Art"/>'), p(r('Особое'), '<w:pStyle w:val="Art2"/>'), p(r('Без номера'), `<w:pStyle w:val="Art"/>${num(0, 0)}`),
    ].join(''), { 'word/numbering.xml': numbering, 'word/styles.xml': styles })
    assert.deepEqual(lines, ['## Договор', '1. Предмет', '1.1. Работы', 'а) первое', 'б) второе', '1.3. Материалы', '2. Цена', '2.1. Аванс',
      '1. Заново', '2. Дальше', 'Статья I Общее', 'Статья II Особое', 'Без номера'])
  })

  it('исправления, скрытый текст и примечания помечены с автором и днём; прежнее оформление и поля в текст не идут', async () => {
    const body = p(`${r('Срок ')}<w:del w:author="Юрист" w:date="2026-12-28T10:00:00Z"><w:r><w:delText>30</w:delText></w:r></w:del>`
      + `<w:ins w:author="Юрист" w:date="2026-12-28T10:00:00Z">${r('4')}${r('5')}</w:ins>${r(' дней')}${r('тайно', '<w:vanish/>')}`
      + `<w:commentRangeStart w:id="4"/>${r(' с даты &lt;акта&gt;')}<w:commentRangeEnd w:id="4"/><w:r><w:commentReference w:id="4"/></w:r>`
      + '<w:r><w:instrText> PAGE </w:instrText></w:r>',
    `<w:rPr><w:ins w:author="Х"/></w:rPr><w:pPrChange w:author="Х"><w:pPr>${num(1, 0)}</w:pPr></w:pPrChange>`)
    const comments = `<w:comments><w:comment w:id="4" w:author="Проверяющий" w:date="2026-12-29T09:00:00Z">${p(r('Какого акта?'))}</w:comment><w:comment w:id="9" w:author="Без места">${p(r('Общее'))}</w:comment></w:comments>`
    const text = await officeText('а.docx', await docx(body, { 'word/comments.xml': comments }))
    assert.match(text, /добавлено мест — 1, удалено мест — 1, примечаний — 2, есть скрытый текст/)
    assert.ok(text.includes('Срок [[удалено (Юрист, 28.12.2026): 30]][[добавлено (Юрист, 28.12.2026): 45]] дней[[скрытый текст: тайно]] с даты <акта>[[примечание 1]]\n'), text)
    assert.ok(text.includes('1. Проверяющий, 29.12.2026 — к тексту «с даты <акта>»: Какого акта?\n2. Без места: Общее'), text)
    assert.ok(!text.includes('PAGE'))
  })

  it('таблицы, вложенные таблицы, удалённая строка, надпись один раз, сноски и колонтитул', async () => {
    const cell = (inner) => `<w:tc><w:tcPr/>${inner}</w:tc>`
    const inner = `<w:tbl><w:tr>${cell(p(r('в')))}${cell(p(r('г')))}</w:tr></w:tbl>`
    const box = `<w:r><mc:AlternateContent><mc:Choice><w:txbxContent>${p(r('Надпись'))}</w:txbxContent></mc:Choice><mc:Fallback><w:txbxContent>${p(r('Надпись'))}</w:txbxContent></mc:Fallback></mc:AlternateContent></w:r>`
    const lines = await wordLines(`<w:tbl><w:tr>${cell(p(r('а')) + p(r('б|в')))}${cell(inner + p(''))}</w:tr>`
      + `<w:tr><w:trPr><w:del w:author="Ю" w:date="2026-12-01T00:00:00Z"/></w:trPr>${cell(p(r('нет')))}${cell(p(''))}</w:tr></w:tbl>`
      + p(`${r('Текст')}<w:r><w:footnoteReference w:id="2"/></w:r>${box}`), {
      'word/footnotes.xml': `<w:footnotes><w:footnote w:type="separator" w:id="0">${p(r('---'))}</w:footnote><w:footnote w:id="2">${p(r('Сноска'))}</w:footnote></w:footnotes>`,
      'word/header1.xml': `<w:hdr>${p(r('Проект'))}</w:hdr>`,
    })
    assert.deepEqual(lines, ['| а / б\\|в | \\| в \\| г \\| |', '[[строка: удалено (Ю, 01.12.2026)]] | нет |  |', 'Надпись', 'Текст[[сноска 2]]', '## Сноски', '2. Сноска', '## Колонтитулы', 'Проект'])
  })

  it('не zip, нет основной части, битая разметка — исключение; старые форматы не берутся', async () => {
    await assert.rejects(officeText('а.docx', Buffer.from('не архив')), /zip/)
    await assert.rejects(officeText('а.docx', await zip({ 'a.txt': 'x' })), /word\/document\.xml/)
    await assert.rejects(officeText('а.docx', await zip({ 'word/document.xml': '<w:document><w:body' })), /не закрыт тег/)
    assert.equal(await officeText('а.doc', Buffer.from('x')), null)
    assert.deepEqual(['А.DOCX', 'а.xlsm', 'а.doc', 'а.xls', 'а.rtf', 'а.pdf', 'docx'].map(hasOfficeText), [true, true, false, false, false, false, false])
  })
})

describe('Текст Excel', () => {
  it('строки, даты, проценты, формулы, скрытые листы, столбцы и строки, примечания', async () => {
    const book = await zip({
      '_rels/.rels': rels([['r1', 'officeDocument', 'xl/workbook.xml']]),
      'xl/workbook.xml': '<workbook><sheets><sheet name="ПСДЦ &amp; итоги" sheetId="1" r:id="s1"/><sheet name="Тайный" sheetId="2" state="veryHidden" r:id="s2"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': rels([['s1', 'worksheet', 'worksheets/sheet1.xml'], ['s2', 'worksheet', '/xl/worksheets/sheet2.xml'], ['x', 'sharedStrings', 'sharedStrings.xml'], ['y', 'styles', 'styles.xml']]),
      'xl/sharedStrings.xml': '<sst><si><t>Работа</t></si><si><r><t>Мон</t></r><r><t xml:space="preserve">таж </t></r><rPh><t>х</t></rPh></si></sst>',
      'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy;@"/><numFmt numFmtId="165" formatCode="#,##0.00\\ &quot;руб&quot;"/><numFmt numFmtId="166" formatCode="[Red]0.0%"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="166"/><xf numFmtId="22"/></cellXfs></styleSheet>',
      'xl/worksheets/sheet1.xml': `<worksheet><cols><col min="2" max="3" hidden="1"/><col min="7" max="16384" hidden="1"/></cols><sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Наценка</t></is></c></row>
        <row r="3" hidden="1"><c r="A3" t="s"><v>1</v></c><c r="B3" s="1"><v>46384</v></c><c r="C3" s="2"><v>0.30000000000000004</v></c><c r="D3" s="3"><v>0.125</v></c><c r="E3" s="4"><v>46384.5</v></c><c r="F3"><f>A1*2</f></c></row>
        <row r="4"><c r="A4" t="b"><v>1</v></c><c r="D4" t="e"><v>#REF!</v></c><c r="F4" t="str"><f>X</f><v>а|б</v></c></row></sheetData></worksheet>`,
      'xl/worksheets/_rels/sheet1.xml.rels': rels([['c', 'comments', '../comments1.xml']]),
      'xl/comments1.xml': '<comments><authors><author>Сметчик</author></authors><commentList><comment ref="C3" authorId="0"><text><r><t>Проверить</t></r></text></comment></commentList></comments>',
      'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row><c><v>5</v></c><c><v>6</v></c></row></sheetData></worksheet>',
    })
    const text = await officeText('Смета.xlsx', book)
    assert.match(text, /Листов — 2;.*Есть скрытые/)
    assert.equal(text.split('\n').slice(3).join('\n').trim(), [
      '## Лист «ПСДЦ & итоги»', '', 'Скрытые столбцы с данными: B–C.', 'Скрытые строки с данными: 3.', '',
      '| № | A | B | C | D | E | F |', '|---|---|---|---|---|---|---|',
      '| 1 | Работа |  | Наценка |  |  |  |', '| 3 | Монтаж | 28.12.2026 | 0.3 | 12.5% | 28.12.2026 12:00 | =A1*2 |', '| 4 | ИСТИНА |  |  | #REF! |  | а\\|б |', '',
      'Примечания к ячейкам:', '- C3 (Сметчик): Проверить', '', '## Лист «Тайный» (скрытый)', '', '| № | A | B |', '|---|---|---|', '| 1 | 5 | 6 |'].join('\n'))
  })
})

describe('Файл, собранный во вред', () => {
  const book = (sheet, shared = '') => zip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="А" r:id="s"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': rels([['s', 'worksheet', 'worksheets/s.xml'], ['x', 'sharedStrings', 'sharedStrings.xml']]),
    'xl/worksheets/s.xml': `<worksheet>${sheet}</worksheet>`, 'xl/sharedStrings.xml': `<sst>${shared}</sst>`,
  })
  const within = async (ms, run) => { const t = performance.now(); const out = await run(); assert.ok(performance.now() - t < ms, `${Math.round(performance.now() - t)} мс`); return out }

  it('глубокие таблицы и тысячи пересекающихся примечаний не раздувают текст', async () => {
    const deep = await docx(`${'<w:tbl><w:tr><w:tc>'.repeat(3000)}${p(r('дно|'))}${'</w:tc></w:tr></w:tbl>'.repeat(3000)}`)
    assert.ok((await within(10_000, () => officeText('а.docx', deep))).length < 100_000)
    const anchors = await docx(p(`${Array.from({ length: 5000 }, (_, i) => `<w:commentRangeStart w:id="${i}"/>`).join('')}${r('слово ').repeat(5000)}`))
    assert.ok((await within(10_000, () => officeText('а.docx', anchors))).length < 100_000)
  })

  it('одна длинная строка в тысячах ячеек, данные по диагонали, столбцы вне листа — текст неполный, и это сказано', async () => {
    const same = await book(`<sheetData>${Array.from({ length: 3000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="s"><v>0</v></c></row>`).join('')}</sheetData>`, `<si><t>${'д'.repeat(30_000)}</t></si>`)
    const text = await within(10_000, () => officeText('а.xlsx', same))
    assert.match(text, /Файл слишком большой: текст неполный/)
    assert.ok(text.length < MAX_TEXT + 1000)
    const wide = await book('<cols><col min="-999999999999" max="999999999999" hidden="1"/></cols><sheetData><row r="1"><c r="A1"><v>7</v></c><c r="ZZZZZZZ1"><v>8</v></c></row></sheetData>')
    assert.match(await within(10_000, () => officeText('а.xlsx', wide)), /текст неполный[^]*\| 1 \| 7 \|/)
  })

  it('разбор в отдельном процессе: предел времени и памяти, ошибка разбора и пропавший файл — отказ без имени документа, программа жива', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-sync-office-'))
    try {
      const put = (name, bytes) => { fs.writeFileSync(path.join(dir, name), bytes); return path.join(dir, name) }
      const good = put('Срок & «дни» %PATH%.docx', await docx(p(r('Срок'))))
      assert.match(await textInProcess(path.basename(good), good), /Срок/)
      await assert.rejects(textInProcess('а.docx', good, { ms: 5, memoryMb: 256 }), /слишком много времени/)
      await assert.rejects(textInProcess('а.docx', put('плохой.docx', 'не архив')), /zip/)
      await assert.rejects(textInProcess('а.docx', path.join(dir, 'Фамилия.docx')), (err) => err.message === 'ENOENT')
      const heavy = put('тяжёлый.docx', await docx(p(r('слово ')).repeat(200_000)))
      await assert.rejects(textInProcess('а.docx', heavy, { ms: 60_000, memoryMb: 12 }), /прервался/)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('Тексты в задании', () => {
  let api
  let env
  beforeEach(async () => { api = await startFakeApi(); env = await makeAnalysisEnv(api) })
  afterEach(async () => { await api.close(); env.cleanup() })

  async function taken(files) {
    const { requestId } = seedRequest(api, { files })
    await env.cycle()
    api.addJob(requestId, { comment: null })
    env.alive()
    const service = env.service()
    await env.drive(service)
    return service
  }

  it('Word получает mdPath в папке задания; нечитаемый — null и запись в журнале без имени файла; PDF — как был', async () => {
    const good = storedFile(api, { n: 10, name: 'Соглашение.docx', content: await docx(p(r('Срок 45 дней'))) })
    const bad = storedFile(api, { n: 11, name: 'Секретная смета.xlsx' })
    await taken([good, bad])
    const byName = Object.fromEntries(env.job().files.map((f) => [f.name, f]))
    assert.equal(byName['Соглашение.docx'].mdPath, path.join(env.folder().folder, 'texts', `${good.id}.md`))
    assert.match(fs.readFileSync(byName['Соглашение.docx'].mdPath, 'utf8'), /Срок 45 дней/)
    assert.equal(byName['Секретная смета.xlsx'].mdPath, null)
    assert.equal(byName['Договор.pdf'].mdPath, null)
    const [record] = env.logged('analysis_text_failed')
    assert.ok(JSON.stringify(record).includes(bad.id) && !JSON.stringify(record).includes('Секретная'))
  })

  it('папка задания пропала — задание и тексты записаны заново', async () => {
    const good = storedFile(api, { n: 10, name: 'Соглашение.docx', content: await docx(p(r('Срок 45 дней'))) })
    const service = await taken([good])
    fs.rmSync(env.folder().folder, { recursive: true })
    await env.drive(service)
    const file = env.job().files.find((f) => f.id === good.id)
    assert.match(fs.readFileSync(file.mdPath, 'utf8'), /Срок 45 дней/)
  })

  it('запрос агенту говорит читать Word и Excel по mdPath', () => {
    assert.match(analysisPrompt('job.json', 'код'), /mdPath.*Для Word и Excel читай именно его/)
  })
})

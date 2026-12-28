// Модель экрана тендера подрядчика (src/pages/contractor-tender/model): кто что видит — без браузера. Вид экрана и вкладки — в
// tender-screen-model.test.mjs («Вид тендера для подрядчика»); весь экран — contractor-tender-screen.test.mjs.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  isTenderOpen, hasAccess, canOpenOffer, canEditOffer, canJoin, canDecline, offerDisabledReason, headChip, resultChip, packageSummary,
  offerSummary, groupTenderFiles, fileCounts, packageLink, CAN_PRICE, packageClosedKey, readClosedBlocks, writeClosedBlocks, previewSeesTemplate,
} from '../../src/pages/contractor-tender/model/contractorTenderModel.js'
import { isMissingResultFn, parseTenderResult, TENDER_RESULT_KINDS } from '../../src/utils/tenderResult.js'
import { fileExt } from '../../src/components/contractor/cabinet-files/fileExt.js'

const REPO = path.resolve(import.meta.dirname, '..', '..')
const open = (extra = {}) => ({ id: 't', status: 'Идет тендерная процедура', isOpen: true, access: 'invited', participationStatus: 'request_sent', pricedCount: 0, ...extra })
const closed = (extra = {}) => open({ status: 'Завершен', isOpen: false, ...extra })
const VOR = ['vor_statement', 'vor']

describe('Доступ организации к тендеру', () => {
  it('приём идёт — по признаку функции кабинета, без него (прежняя база) — по статусу', () => {
    assert.equal(isTenderOpen(open()), true)
    assert.equal(isTenderOpen(closed()), false)
    assert.equal(isTenderOpen({ status: 'Идет тендерная процедура' }), true)
    assert.equal(isTenderOpen({ status: 'Подведение итогов' }), false)
    assert.equal(isTenderOpen({ status: 'Подведение итогов', isOpen: true }), true, 'признак приёма сильнее статуса')
  })

  it('«Отправка КП» — после заявки или приглашения; отклонённая заявка и «нет заявки» недоступны с разной подсказкой', () => {
    for (const access of ['invited', 'accepted', 'pending']) assert.equal(canOpenOffer(access), true, access)
    for (const access of ['rejected', null, undefined, '']) assert.equal(canOpenOffer(access), false, String(access))
    assert.equal(offerDisabledReason(open({ access: null })), 'Доступно после заявки на участие')
    assert.equal(offerDisabledReason(open({ access: 'rejected' })), 'Заявка отклонена — отправка КП недоступна')
    assert.equal(offerDisabledReason(open()), '')
    assert.deepEqual([...CAN_PRICE].sort(), ['accepted', 'invited', 'pending'])
  })

  it('файлы тендера — при доступе, не у отклонённой заявки', () => {
    assert.deepEqual(['invited', 'accepted', 'pending', 'rejected', null].map(hasAccess), [true, true, true, false, false])
  })

  it('править цены и анкету — пока идёт приём, организация в игре и не отказалась; завершённый тендер — только чтение', () => {
    assert.equal(canEditOffer(open()), true)
    assert.equal(canEditOffer(open({ access: 'pending' })), true)
    assert.equal(canEditOffer(closed()), false)
    assert.equal(canEditOffer(open({ access: 'rejected' })), false)
    assert.equal(canEditOffer(open({ access: null })), false)
    assert.equal(canEditOffer(open({ participationStatus: 'declined' })), false, 'отказавшаяся организация править не может (В11)')
  })

  it('«Участвовать и расценить» — идёт приём, заявки нет, не отказывалась; «Отказаться» — приглашённому, не учётке с регистрации', () => {
    assert.equal(canJoin(open({ access: null, participationStatus: null })), true)
    assert.equal(canJoin(open()), false)
    assert.equal(canJoin(open({ access: 'rejected' })), false, 'отклонённая заявка — заново не подаётся')
    assert.equal(canJoin(closed({ access: null })), false)
    assert.equal(canDecline(open()), true)
    assert.equal(canDecline(open(), { selfRegistered: true }), false)
    assert.equal(canDecline(open({ access: 'pending', participationStatus: null })), false, 'заявку отказом не отзывают')
    assert.equal(canDecline(open({ participationStatus: 'declined' })), false)
    assert.equal(canDecline(closed()), false)
  })
})

describe('Плашка в шапке', () => {
  it('идущий тендер — участие организации', () => {
    assert.deepEqual(headChip(open(), null), { label: 'Участник', tone: 'done', note: '' })
    assert.deepEqual(headChip(open({ access: 'accepted' }), null), { label: 'Участник', tone: 'done', note: '' })
    assert.deepEqual(headChip(open({ access: 'pending' }), null), { label: 'Участник', tone: 'done', note: '' })
    assert.deepEqual(headChip(open({ access: 'rejected' }), null), { label: 'Отклонена', tone: 'off', note: '' })
    assert.deepEqual(headChip(open({ access: null }), null), { label: 'Не участвуете', tone: 'none', note: '' })
    assert.equal(headChip(open({ participationStatus: 'declined' }), null).label, 'Отказались')
  })

  it('завершённый тендер — итог; пока итог читается, плашки нет', () => {
    assert.equal(headChip(closed(), undefined), null)
    assert.deepEqual(headChip(closed(), { kind: 'second', cheaperPct: 7, scopeNote: '' }), { label: 'Вы на 2-м месте', tone: 'place', note: 'победитель дешевле на 7\u00A0%' })
  })

  it('каждый вид итога; без процента — только «Вы на 2-м месте»; победитель с частью работ; нет итога — «Тендер завершён»', () => {
    assert.deepEqual(resultChip({ kind: 'win', cheaperPct: null, scopeNote: '' }), { label: 'Вы победили', tone: 'win', note: '' })
    assert.deepEqual(resultChip({ kind: 'win', cheaperPct: null, scopeNote: 'окна, секции 1–2' }), { label: 'Вы победили', tone: 'win', note: 'часть работ: окна, секции 1–2' })
    assert.deepEqual(resultChip({ kind: 'second', cheaperPct: null, scopeNote: '' }), { label: 'Вы на 2-м месте', tone: 'place', note: '' })
    assert.deepEqual(resultChip({ kind: 'second', cheaperPct: 1, scopeNote: '' }).note, 'победитель дешевле на 1\u00A0%')
    assert.deepEqual(resultChip({ kind: 'summing' }), { label: 'Итоги подводятся', tone: 'wait', note: '' })
    assert.deepEqual(resultChip({ kind: 'restart' }), { label: 'Тендер перезапущен', tone: 'off', note: '' })
    assert.deepEqual(resultChip({ kind: 'closed' }), { label: 'Тендер завершён', tone: 'off', note: '' })
    assert.deepEqual(resultChip(null), { label: 'Тендер завершён', tone: 'off', note: '' }, 'старая база без функции — без итога')
  })
})

describe('Сводки вкладок', () => {
  it('пакет: с файлами — «ВОР N · РД N · документов N»; без доступа — файлов нет; учётка с регистрации — ВОР и документы (шаблон)', () => {
    const counts = { vor: 2, rd: 4, docs: 2 }
    assert.equal(packageSummary(open(), { counts }).text, 'ВОР 2 · РД 4 · документов 2')
    assert.equal(packageSummary(open(), { counts: null }).text, 'загрузка…')
    assert.equal(packageSummary(open({ access: null }), { counts }).text, 'файлы — после заявки')
    assert.equal(packageSummary(open({ access: 'rejected' }), { counts }).text, 'сведения о тендере')
    assert.equal(packageSummary(open(), { counts, selfRegistered: true }).text, 'ВОР 2 · документов 2')
    assert.equal(packageSummary(open(), { counts: { vor: 2, rd: 0, docs: 0 }, selfRegistered: true }).text, 'ВОР 2', 'без шаблона — только ВОР')
  })

  it('отправка КП: «расценено N из M», до открытия — по списку кабинета; завершённый и отказавшийся — «только чтение»', () => {
    assert.equal(offerSummary(open(), { bid: { priced: 5, total: 100, items: 8 } }).text, 'расценено 5 из 8')
    assert.equal(offerSummary(open({ pricedCount: 3 })).text, 'расценено 3')
    assert.equal(offerSummary(open({ pricedCount: 3 }), { bid: { priced: 0, total: 0, items: 0 } }).text, 'расценено 3', 'ведомости ещё читаются — «0 из 0» не показываем')
    assert.equal(offerSummary(open()).text, 'цены и анкета')
    assert.equal(offerSummary(closed()).text, 'только чтение')
    assert.equal(offerSummary(open({ participationStatus: 'declined' })).text, 'только чтение')
    assert.equal(offerSummary(open({ access: null })).text, 'после заявки')
    assert.equal(offerSummary(open({ access: 'rejected' })).text, 'заявка отклонена')
  })
})

describe('Файлы тендера', () => {
  const doc = (id, category, name) => ({ id, doc_category: category, file_name: name })
  it('ВОР — книги Excel категорий ВОР; документы пакета — tender_package; остальное (РД, PDF из «ВОРов и РД») — РД', () => {
    const g = groupTenderFiles([
      doc(1, 'vor_statement', 'ВОР 1.xlsx'), doc(2, 'vor', 'ВОР 2.XLSM'), doc(3, 'vor', 'Ведомость.pdf'), doc(4, 'rd', 'РД лист 1.pdf'),
      doc(5, 'tender_package', 'ТЗ.pdf'), doc(6, null, 'Без категории.pdf'), doc(7, 'rd', 'РД.xlsx'),
    ], VOR)
    assert.deepEqual(g.vor.map((d) => d.id), [1, 2])
    assert.deepEqual(g.rd.map((d) => d.id), [3, 4, 7])
    assert.deepEqual(g.docs.map((d) => d.id), [5, 6])
    assert.deepEqual(fileCounts(g), { vor: 2, rd: 3, docs: 2 })
    assert.deepEqual(groupTenderFiles(null, VOR), { vor: [], rd: [], docs: [] })
  })

  it('расширение для метки и ссылка на пакет отдела (только http/https)', () => {
    assert.equal(fileExt('ВОР Корпус 1.XLSX'), 'xlsx')
    assert.equal(fileExt('Без расширения'), '')
    assert.equal(packageLink({ tender_package_link: ' https://disk.example.ru/pack ' }), 'https://disk.example.ru/pack')
    for (const bad of ['\\\\server\\folder', 'javascript:alert(1)', 'disk.example.ru/pack', '', null]) assert.equal(packageLink({ tender_package_link: bad }), '', String(bad))
  })
})

describe('Итог тендера: разбор ответа функции bid_tender_result', () => {
  it('строка → { kind, cheaperPct, scopeNote }; массив из одной строки и сама строка; проценты — числом, пустое — null', () => {
    assert.deepEqual(parseTenderResult([{ kind: 'second', cheaper_pct: 7, scope_note: null }]), { kind: 'second', cheaperPct: 7, scopeNote: '' })
    assert.deepEqual(parseTenderResult({ kind: 'second', cheaper_pct: '12', scope_note: null }), { kind: 'second', cheaperPct: 12, scopeNote: '' })
    assert.deepEqual(parseTenderResult([{ kind: 'win', cheaper_pct: null, scope_note: '  окна, секции 1–2 ' }]), { kind: 'win', cheaperPct: null, scopeNote: 'окна, секции 1–2' })
    assert.deepEqual(parseTenderResult([{ kind: 'second', cheaper_pct: 'много', scope_note: undefined }]), { kind: 'second', cheaperPct: null, scopeNote: '' })
    for (const kind of TENDER_RESULT_KINDS) assert.equal(parseTenderResult([{ kind }]).kind, kind)
  })

  it('пусто, неизвестный вид и мусор — итога нет (null), а не догадка', () => {
    for (const bad of [[], null, undefined, '', [{ kind: 'victory' }], [{ kind: null }], [{}], { kind: 'WIN' }, 5]) assert.equal(parseTenderResult(bad), null, JSON.stringify(bad))
  })

  it('«функции нет» — PGRST202, 42883 и 404 шлюза с именем функции; остальные сбои — не она', () => {
    assert.equal(isMissingResultFn({ code: 'PGRST202', message: 'Could not find the function public.bid_tender_result(p_account, p_tender) in the schema cache' }), true)
    assert.equal(isMissingResultFn({ code: '42883', message: 'function public.bid_tender_result(uuid, uuid) does not exist' }), true)
    assert.equal(isMissingResultFn({ status: 404, message: 'bid_tender_result: not found' }), true)
    for (const e of [{ code: '42501', message: 'нет права' }, { code: 'PGRST301', message: 'JWT' }, { status: 404, message: 'другой маршрут' }, { status: 500, message: 'bid_tender_result' }, { message: 'Failed to fetch' }, null, undefined]) {
      assert.equal(isMissingResultFn(e), false, JSON.stringify(e))
    }
  })
})

describe('Граница модели экрана подрядчика', () => {
  it('модель — чистый файл: без React, сервисов, API и Supabase (её импортирует node --test)', () => {
    const src = fs.readFileSync(path.join(REPO, 'src/pages/contractor-tender/model/contractorTenderModel.js'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
    const specs = [...src.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)].map((m) => m[1])
    assert.deepEqual(specs, ['../../../utils/vorFiles.js'])
  })

  it('экран и его хуки читают сервер только через сервисы (src/api напрямую и Supabase не импортируются)', () => {
    const dir = path.join(REPO, 'src/pages/contractor-tender')
    const files = fs.readdirSync(dir, { recursive: true }).filter((n) => /\.(jsx?|mjs)$/.test(n))
    assert.ok(files.length >= 5, files.join(', '))
    for (const name of files) {
      const src = fs.readFileSync(path.join(dir, name), 'utf8')
      assert.doesNotMatch(src, /from\s*['"][^'"]*\/api(\/|['"])/, `${name}: прямой импорт src/api`)
      assert.doesNotMatch(src, /@supabase\//, `${name}: Supabase`)
      assert.doesNotMatch(src, /window\.open\(|location\.assign\(/, `${name}: скачивание — только downloadS3File / downloadVorFile`)
    }
  })

  it('сервис итога ходит в базу только через src/api (db.rpc) — функция bid_tender_result', () => {
    const src = fs.readFileSync(path.join(REPO, 'src/services/contractorTenderResult.js'), 'utf8')
    assert.match(src, /from '\.\.\/api'/)
    assert.match(src, /db\.rpc\('bid_tender_result'/)
    assert.match(src, /isMissingResultFn\(error\)\) return null/, 'функции нет — null без исключения')
    assert.doesNotMatch(src, /@supabase\//)
  })
})

describe('Блоки пакета: память свёрнутых по тендеру', () => {
  const store = (initial = {}) => {
    const data = { ...initial }
    return { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v) }, data }
  }
  it('ключ — по тендеру; чужое значение и недоступное хранилище — ничего не свёрнуто', () => {
    const s = store()
    assert.deepEqual(readClosedBlocks(s, 't1'), [])
    writeClosedBlocks(s, 't1', ['rd', 'docs'])
    assert.equal(packageClosedKey('t1'), 'osp:contractor-package-closed:t1')
    assert.deepEqual(Object.keys(s.data), ['osp:contractor-package-closed:t1'])
    assert.deepEqual(readClosedBlocks(s, 't1'), ['rd', 'docs'])
    assert.deepEqual(readClosedBlocks(s, 't2'), [])
    for (const bad of ['не json', '{"vor":true}', '["x","rd"]']) {
      assert.deepEqual(readClosedBlocks(store({ 'osp:contractor-package-closed:t1': bad }), 't1'), bad.includes('rd') ? ['rd'] : [], bad)
    }
    const broken = { getItem: () => { throw new Error('запрещено') }, setItem: () => { throw new Error('запрещено') } }
    assert.deepEqual(readClosedBlocks(broken, 't1'), [])
    assert.doesNotThrow(() => writeClosedBlocks(broken, 't1', ['vor']))
  })

  // Прежде запоминали раскрытые, под другим ключом. Прочитать его как свёрнутые — значит свернуть ровно то, что подрядчик открывал.
  it('прежний ключ раскрытых не читается: у подрядчика, заходившего раньше, всё раскрыто', () => {
    const s = store({ 'osp:contractor-package-open:t1': '["vor","docs"]' })
    assert.deepEqual(readClosedBlocks(s, 't1'), [])
  })
})

describe('Шаблон договора в просмотре «как подрядчик» и сводка при сбое', () => {
  it('просмотр видит шаблон там, где его отдал бы маршрут: участнику и заявке в идущем тендере, участнику и в закрытом', () => {
    const see = (access, isOpen, selfRegistered = false) => previewSeesTemplate({ access, isOpen }, { selfRegistered })
    assert.equal(see('invited', true), true)
    assert.equal(see('invited', false), true)
    assert.equal(see('pending', true), true)
    assert.equal(see('accepted', false), false)
    assert.equal(see('invited', false, true), false)
    assert.equal(see('pending', true, true), true)
    assert.equal(see('rejected', true), false)
    assert.equal(see(null, true), false)
  })
  it('список не прочитан — сводка так и говорит, а не «ВОР 0»', () => {
    const counts = { vor: 0, rd: 0, docs: 1 }
    assert.equal(packageSummary({ access: 'invited' }, { counts, failed: true }).text, 'файлы не загрузились')
    assert.equal(packageSummary({ access: null }, { counts, failed: true }).text, 'файлы — после заявки')
  })
})

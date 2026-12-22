// Запросы к шлюзу данных для проверки защищённых колонок контрагентов (server/osp-api/src/lib/dbProtectedColumns.js).
// Одни и те же списки читают два набора:
//   • tests/osp-api/db-protected-columns.test.mjs — шлюз и проверка без базы;
//   • tests/db/protected-columns-postgrest.test.mjs — те же запросы на настоящем PostgREST: каждый плохой запрос должен быть
//     отказан проверкой либо отклонён самим PostgREST, а хорошие (запросы интерфейса) — проходить и не ломаться.
// «{c}» в шаблоне — любая из шести защищённых колонок (пять колонок отчёта и focus_details — расширенные сведения, 20270405). Данные — вымышленные.
export const PROTECTED = ['focus_data', 'focus_report_date', 'focus_imported_at', 'ogrn', 'full_name', 'focus_details']
export const fill = (templates, column) => templates.map((t) => t.replaceAll('{c}', column))
export const everyBad = (templates) => PROTECTED.flatMap((c) => fill(templates, c).map((q) => [c, q]))

// Верхняя таблица counterparties.
export const BAD_ROOT = [
  'select=id,{c}', 'select={c}', 'select=id,alias:{c}', 'select=id,{c}::text', 'select=id,{c}->a', 'select=id,{c}->>a', 'select=x:{c}->a->>b::text',
  'select=id&{c}=eq.1', 'select=id&{c}=is.null', 'select=id&{c}=not.is.null', 'select=id&{c}->>a=eq.1', 'select=id&{c}=in.(1,2)',
  'select=id&or=({c}.eq.1,name.eq.x)', 'select=id&or=(name.eq.x,{c}.eq.1)', 'select=id&or=(name.eq.x,and(inn.eq.1,{c}.eq.2))',
  'select=id&and=(name.eq.x,or({c}.eq.1,inn.eq.2))', 'select=id&not.or=({c}.eq.1)', 'select=id&not.and=(name.eq.x,{c}.eq.1)',
  'select=id&or=({c}->>a.eq.1)', 'select=id&or=(name.in.(a,b),not.and(inn.eq.1,{c}.is.null))',
  'select=id&order={c}', 'select=id&order=name.asc,{c}.desc', 'select=id&order={c}.desc.nullslast', 'select=id&order={c}->>a.asc',
  'select=id&order=%22{c}%22.desc', 'select=id&order=%20{c}%20.desc', 'select=id&%22{c}%22=eq.1', 'select=id&%20{c}=eq.1', 'select=id&or=(%20{c}.eq.1)',
  'select=id&columns=name,{c}', 'select=id&on_conflict={c}',
  'select=id&select={c}',
]

// Связь counterparties в другой таблице (корень — tenders: прямой ключ winner_counterparty_id и tender_winners): под своим именем,
// псевдонимом, с подсказкой связи, разворотом, на любой вложенности. Путь связи в условиях — по имени или псевдониму, с пробелами и кавычками.
export const BAD_EMBED = [
  'select=id,counterparties({c})', 'select=id,winner:counterparties!winner_counterparty_id({c})', 'select=id,...counterparties({c})',
  'select=id,tender_winners(counterparties(id,{c}))', 'select=id,counterparties!inner(id,x:{c})',
  'select=id,counterparties(id)&counterparties.{c}=eq.1', 'select=id,winner:counterparties!winner_counterparty_id(id)&winner.{c}=eq.1',
  'select=id,tender_winners(counterparties(id))&tender_winners.counterparties.{c}->>a=eq.1',
  'select=id,counterparties(id)&counterparties.order={c}', 'select=id,counterparties(id)&order=counterparties({c})',
  'select=id,winner:counterparties(id)&winner.order=name,{c}.desc',
  'select=id,counterparties(id)&counterparties.or=({c}.eq.1)', 'select=id,counterparties(id)&or=(counterparties.{c}.eq.1)',
  'select=id,winner:counterparties(id)&or=(id.eq.1,and(winner.{c}.is.null))', 'select=id,counterparties(id)&counterparties.not.or=({c}.eq.1)',
  // Судейство 18.12.2026: путь по имени отношения при псевдониме, в кавычках, с пробелами — PostgREST читает их так же.
  'select=id,winner:counterparties!winner_counterparty_id!inner(id)&counterparties.{c}=eq.1111',
  'select=id,counterparties!winner_counterparty_id!inner(id)&%22counterparties%22.{c}=eq.1111',
  'select=id,counterparties!winner_counterparty_id!inner(id)&counterparties%20.{c}=eq.1111',
  'select=id,counterparties!winner_counterparty_id!inner(id)&%20counterparties.{c}=eq.1111',
  'select=id,winner:counterparties!winner_counterparty_id!inner(id)&counterparties.or=({c}.eq.1111)',
  'select=id,winner:counterparties!winner_counterparty_id!inner(id)&counterparties%20.or=({c}.eq.1111)',
  'select=id,winner:counterparties!winner_counterparty_id!inner(id)&%22counterparties%22.and=({c}.eq.1111)',
  'select=id,winner:counterparties!winner_counterparty_id(id)&counterparties.order={c}.desc',
  'select=id,winner:counterparties!winner_counterparty_id(id)&%22winner%22.order={c}',
  'select=id,winner:counterparties!winner_counterparty_id(id)&winner.order=%20{c}%20.desc',
  'select=id,tender_winners(id,c:counterparties!inner(id))&tender_winners.counterparties.{c}=eq.1111',
  'select=id,tender_winners(id,c:counterparties!inner(id))&tender_winners.counterparties.or=({c}.eq.1111)',
  'select=id,tender_winners(id,c:counterparties!inner(id))&%22tender_winners%22.%22counterparties%22.{c}=eq.1111',
  'select=id,tender_winners(id,c:counterparties!inner(id))&tender_winners.c.order={c}',
  'select=id,tender_winners(id,c:counterparties!inner(id))&tender_winners.counterparties.order=%22{c}%22.desc',
]

// Связь «многие ко многим» (корень projects, составной ключ в project_counterparties): имя и псевдоним, порядок и условия.
export const BAD_MANY = [
  'select=id,counterparties({c})', 'select=id,c:counterparties({c})',
  'select=id,counterparties(id)&counterparties.{c}=eq.1111', 'select=id,counterparties!inner(id)&counterparties.{c}=eq.1111',
  'select=id,c:counterparties!inner(id)&counterparties.{c}=eq.1111', 'select=id,c:counterparties!inner(id)&c.{c}=eq.1111',
  'select=id,counterparties(id)&counterparties.order={c}.desc', 'select=id,counterparties(id)&counterparties.order=%22{c}%22.desc',
  'select=id,counterparties(id)&counterparties.order=%20{c}%20.desc', 'select=id,c:counterparties(id)&counterparties.order={c}.desc',
  'select=id,c:counterparties(id)&c.order={c}.desc',
  'select=id,counterparties(id)&counterparties.or=({c}.eq.1111)', 'select=id,c:counterparties(id)&counterparties%20.or=({c}.eq.1111)',
  'select=id,counterparties(id)&counterparties.not.or=({c}.eq.1111)', 'select=id,counterparties(id)&%22counterparties%22.and=({c}.eq.1111)',
]

// Вложение по имени колонки-ключа (корень tenders): PostgREST принимает его за связь с таблицей, на которую ключ ссылается.
export const BAD_KEY = [
  'select=id,winner_counterparty_id(id,{c})', 'select=id,w:winner_counterparty_id({c})',
  'select=id,winner_counterparty_id!inner(id)&winner_counterparty_id.{c}=eq.1111',
  'select=id,winner_counterparty_id(id)&winner_counterparty_id.order={c}',
  'select=id,winner_counterparty_id(id)', 'select=id,w:winner_counterparty_id(*)',
]

// Путь связи, которого в select нет (корень tenders): PostgREST отвечает ошибкой, но проверка не полагается на это.
export const BAD_UNRESOLVED = [
  'select=id&counterparties.{c}=eq.1111', 'select=id,objects(id)&counterparties.{c}=eq.1111',
  'select=id,counterparties!winner_counterparty_id!inner(id)&tenders.counterparties.{c}=eq.1111',
  'select=id,counterparties!winner_counterparty_id!inner(id)&counterparties!winner_counterparty_id.{c}=eq.1111',
  'select=id,counterparties!winner_counterparty_id!inner(id)&Counterparties.{c}=eq.1111',
]

// Запросы интерфейса, которые должны работать: { table, query, rewrites } — rewrites: «*» защищённой таблицы раскрывается в перечень.
// Взяты из src/ (CounterpartiesPage, contractorBids, tenderWinners, TendersPage, ContractsPage, ContractDetailPage) и опроса таблиц
// (src/api/tablePolling.js); таблицы в стенде — урезанные копии.
export const GOOD = [
  { table: 'counterparties', rewrites: true, query: 'select=*,counterparty_contacts%20(id,%20full_name,%20position,%20phone,%20email)&order=name.asc&order=id.asc&limit=1000&offset=0' },
  { table: 'counterparties', rewrites: true, query: 'select=*&id=eq.c0000000-0000-4000-8000-000000000001' },
  { table: 'counterparties', rewrites: true, query: 'order=name.asc&order=id.asc' },
  { table: 'counterparties', query: 'select=id,name,inn,status&deleted_at=is.null&or=(status.eq.active,status.eq.limited)&order=name.asc,id.asc' },
  { table: 'counterparties', query: 'select=id,updated_at&updated_at=gt.2020-01-01T00:00:00Z&order=updated_at.asc,id.asc' },
  { table: 'counterparties', query: 'select=id,vat_rate,vat_exempt,registered_via,counterparty_number&limit=5' },
  { table: 'tenders', query: 'select=winner_counterparty_id,winner:counterparties!winner_counterparty_id(id,name),tender_winners(counterparty_id,scope_note,counterparties(id,name))' },
  { table: 'tenders', query: 'select=*,objects(name,status,address,map_link),winner:counterparties!winner_counterparty_id(id,name,status),tender_winners(counterparty_id,scope_note,counterparties(id,name,status)),responsible_contact:contacts!responsible_contact_id(id,full_name)' },
  { table: 'tenders', rewrites: true, query: 'select=*,winner:counterparties!winner_counterparty_id(*)' },
  { table: 'tenders', query: 'select=id,counterparties!winner_counterparty_id(id,name)&counterparties.name=ilike.*%D0%A1*&counterparties.order=name' },
  { table: 'tender_winners', rewrites: true, query: 'select=id,...counterparties(*)' },
  { table: 'tender_counterparties', rewrites: true, query: 'select=id,status,counterparties(*)' },
  { table: 'projects', rewrites: true, query: 'select=id,counterparties(*)' },
  { table: 'projects', query: 'select=id,c:counterparties!inner(id,name)&c.name=ilike.*%D0%92*&c.order=name.desc' },
  { table: 'contracts', query: 'select=*,objects(name,status),counterparties(id,name,inn),contract_counterparties(counterparty_id,sort_order,counterparties(id,name,inn))' },
  { table: 'contracts', query: 'select=id,counterparties(id,name,inn,kpp,legal_address,actual_address,website,work_type),contract_counterparties(sort_order,counterparties(id,name,inn))' },
  { table: 'counterparty_contacts', query: 'select=id,full_name,counterparties(id,name)&full_name=ilike.*%D0%9A*&order=full_name.asc' },
  { table: 'user_roles', query: 'select=id,full_name&full_name=ilike.*%D0%92*&order=full_name' },
]

// Колонки, которых не должно быть в ответе ни у верхней, ни у вложенной counterparties. full_name есть и у контактов — у строки контрагента
// её узнают по inn или номеру.
export function leaks(json) {
  const found = []
  const visit = (v, at) => {
    if (Array.isArray(v)) { v.forEach((x, i) => visit(x, `${at}[${i}]`)); return }
    if (!v || typeof v !== 'object') return
    for (const k of ['focus_data', 'focus_report_date', 'focus_imported_at', 'ogrn', 'focus_details']) if (k in v) found.push(`${at}.${k}`)
    if ('full_name' in v && ('inn' in v || 'counterparty_number' in v)) found.push(`${at}.full_name`)
    for (const [k, x] of Object.entries(v)) visit(x, `${at}.${k}`)
  }
  visit(json, '$')
  return found
}

// ── Порождаемая матрица: написание сегмента пути связи × где он стоит ─────────────────────────────────────────────────
// PostgREST читает «связь.колонка», «связь.or», «связь.and», «связь.order» по имени ИЛИ псевдониму, без пробелов по краям и в кавычках. Какие ещё
// написания он принимает, заранее неизвестно, поэтому на настоящем PostgREST (tests/db/protected-columns-postgrest.test.mjs) каждое написание
// пробуется с РАЗРЕШЁННОЙ колонкой (name): если PostgREST его принял и условие сработало, то же написание с защищённой колонкой проверка обязана отказать.
export const SPELLINGS = (name) => [
  name, `"${name}"`, ` ${name}`, `${name} `, `\t${name}`, `${name}\t`, `\n${name}`, '\r' + name, `\u00a0${name}`, `${name}\u00a0`, `\u200b${name}`, `\ufeff${name}`,
  `" ${name} "`, `"${name}" `, ` "${name}"`, `"\\${name[0]}${name.slice(1)}"`, name.toUpperCase(), name[0].toUpperCase() + name.slice(1),
  `${name}\\`, `'${name}'`, `\`${name}\``, `[${name}]`, `${name}$`, `${name}%`, `${name}\u0000`,
]
export const SEPARATORS = ['.', '%2E']
export const FAMILIES = ['filter', 'or', 'and', 'order']
const EMBEDS = [
  { id: 'm2m', table: 'projects', embed: 'counterparties!inner(id,name)', path: [['counterparties']], toMany: true },
  { id: 'm2m-alias', table: 'projects', embed: 'c:counterparties!inner(id,name)', path: [['c', 'counterparties']], toMany: true },
  { id: 'fk', table: 'tenders', embed: 'counterparties!winner_counterparty_id!inner(id,name)', path: [['counterparties']] },
  { id: 'fk-alias', table: 'tenders', embed: 'w:counterparties!winner_counterparty_id!inner(id,name)', path: [['w', 'counterparties']] },
  { id: 'nested', table: 'tenders', embed: 'tender_winners!inner(id,c:counterparties!inner(id,name))', path: [['tender_winners'], ['c', 'counterparties']] },
]
// → [{ id, table, family, embed, toMany, query(column) }]: query(column) — адрес с этой колонкой в условии (или порядке) связи.
export function pathMatrix() {
  const out = []
  for (const e of EMBEDS) {
    // Названия сегментов: для вложенной связи перебираются и имя, и псевдоним последнего сегмента; написание — одно на все сегменты пути.
    const lasts = e.path[e.path.length - 1]
    for (const last of lasts) {
      const names = [...e.path.slice(0, -1).map((alts) => alts[0]), last]
      for (let i = 0; i < SPELLINGS('x').length; i += 1) {
        for (const sep of SEPARATORS) {
          const prefix = names.map((n) => encodeURIComponent(SPELLINGS(n)[i])).join(sep)
          for (const family of FAMILIES) {
            if (family === 'order' && !e.toMany) continue
            const param = (column) => {
              if (family === 'filter') return `${prefix}${sep}${column}=eq.NOSUCH`
              if (family === 'or') return `${prefix}${sep}or=(${column}.eq.NOSUCH)`
              if (family === 'and') return `${prefix}${sep}and=(${column}.eq.NOSUCH)`
              return `${prefix}${sep}order=${column}.desc`
            }
            out.push({
              id: `${e.id}/${last}/${i}/${sep === '.' ? 'dot' : 'enc'}/${family}`, table: e.table, family, embed: e.embed, toMany: Boolean(e.toMany),
              query: (column) => `select=id,${e.embed}&${param(column)}`,
              // Тот же запрос с порядком по возрастанию (для сравнения с «desc»).
              ascending: (column) => `select=id,${e.embed}&${param(column).replace('.desc', '.asc')}`,
            })
          }
        }
      }
    }
  }
  return out
}

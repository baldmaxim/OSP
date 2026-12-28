// Профиль служебного ключа внешнего API: одно семейство ключей портала (src/lib/apiKeys.js) → граница его доступа. Служебный ключ — без
// учётки: в PostgREST уходит роль service_role, правила базы по строкам и запреты «для вошедшего» к нему не применяются, поэтому граница
// доступа — только здесь:
//   • sections — разделы карты db-sections.json (просмотр и правка); варианты правил «по роли» и «администратор» ключу не засчитываются;
//   • referenceTables — что ключ читает по правилу "employee" (любой сотрудник); запись и вызов функций по нему — нет;
//   • fileOwnerTables — владельцы файлов (вид владельца → таблицы), остальные файлы ключу недоступны;
//   • справочное чтение проверяется всегда (пробный режим OSP_DB_SECTIONS_READ_REFERENCE=log к ключу не применяется);
//   • gateway: false — ключ без шлюза /api/db (клиентский): шлюз его не допускает (resolveService), и прав по карте разделов у него нет;
//   • rate, concurrent — имена пределов запросов ключа (src/app.js, limiters).
// Расширение любого из списков — решение о доступе: ключ читает такие таблицы целиком.
export function serviceProfile({
  scope, title, base, decision, sections, referenceTables, fileOwnerTables, filesWhat,
  kind = 'служебный', gateway = true, rate = 'serviceApiRate', concurrent = 'serviceApiConcurrent',
}) {
  const own = new Set(gateway ? sections : [])
  const reasonOf = (what) => `Внешний API ${title}: ${what}; ${kind} ключ API портала с разделом ${scope} в заголовке X-API-Key (${decision})`
  const role = `api_${scope}`
  return Object.freeze({
    scope,
    title,
    kind,
    rate,
    concurrent,
    sections: Object.freeze([...sections]),
    fileOwnerTables: Object.freeze(fileOwnerTables),
    meUrl: `${base}/me`,
    filesUrl: `${base}/files`,
    reasonOf,
    meReason: reasonOf('проверка ключа, без данных'),
    filesReason: reasonOf(filesWhat),
    role,
    // Подпись в файлах (uploaded_by_name): учётки у ключа нет.
    actor: (key) => `API: ${String(key?.name || `ключ ${title}`).slice(0, 180)}`,
    // Права ключа для решения по карте разделов (src/lib/dbSections.js, evaluateKeyRule).
    rights: Object.freeze({
      role,
      roleLabel: `Ключ API ${title}`,
      admin: false,
      superadmin: false,
      employee: false,
      contractor: false,
      apiKey: true,
      referenceTables: new Set(gateway ? referenceTables : []),
      can: (section) => own.has(section),
    }),
    modes: Object.freeze({ write: 'enforce', readReference: 'enforce' }),
  })
}

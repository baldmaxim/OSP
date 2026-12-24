// Обмен справочников: отказ отмены загрузки — причины конфликтов с сервера по-русски (без запросов и без React).
// Функция базы ref_exchange_revert (migration/yandex/20270316_ref_exchange.sql) называет причины служебными именами:
//   «используется: <таблица> <число>; <таблица> <число>» — на добавленную запись ссылаются (имя таблицы, возможно со схемой);
//   «… (ограничение <имя>)» — отказ базы при возврате или удалении, имя ограничения;
//   «и ещё N записей с конфликтами (список обрезан)» — перечень обрезан на 1000 записях, полное число — в поле ответа total.
// Здесь — словарь «таблица / ограничение → русская подпись»; чего в словаре нет — остаётся именем как есть.

// Таблицы, которые ссылаются на объекты, контрагентов и цены (внешние ключи из каталога базы и ссылки без ключа, которые ищет отмена).
export const TABLE_LABELS = {
  user_roles: 'охват сотрудников (роли)',
  signal_nodes: 'узлы Signal',
  signal_aliases: 'названия объектов в Signal',
  signal_bindings: 'привязки папок Signal',
  s3_documents: 'файлы документов',
  kp_manual_rates: 'цены КП подрядчиков',
  supply_registry_rates: 'цены снабжения СУ-10',
  supply_doc_rates: 'цены из документов снабжения',
  tenders: 'тендеры',
  tender_winners: 'победители тендеров',
  tender_counterparties: 'участники тендеров',
  tender_counterparty_proposals: 'КП участников тендеров',
  tender_proposal_files: 'файлы КП участников',
  tender_bid_files: 'файлы заявок подрядчиков',
  tender_bid_forms: 'анкеты заявок подрядчиков',
  tender_bid_rates: 'расценки заявок подрядчиков',
  tender_bid_requests: 'заявки подрядчиков на тендеры',
  tender_bid_supply_access: 'доступ подрядчиков к ценам снабжения',
  tender_bid_confirmations: 'подтверждения КП подрядчиков',
  tender_proposal_marks: 'цвета компаний в «Сводных КП»',
  tender_supply_links: 'ссылки на документы снабжения тендеров',
  tender_work_rates: 'цены работ тендеров',
  tender_work_position_notes: 'комментарии и документы позиций работ',
  bid_company_answers: 'ответы анкеты компании',
  contracts: 'договоры',
  contract_counterparties: 'подрядчики договоров',
  contract_clause_comments: 'замечания к пунктам договоров',
  contract_clause_disputes: 'споры по пунктам договоров',
  counterparty_contract_links: 'связи контрагентов с договорами',
  counterparty_contacts: 'контактные лица контрагентов',
  counterparty_relations: 'связи между контрагентами',
  org_links: 'связи с организациями СУ-10',
  dc_requests: 'заявки на ДС',
  dp_requests: 'заявки на заключение ДП',
  doc_check_requests: 'заявки на проверку ДП/ДС',
  document_check_requests: 'заявки на проверку документов',
  vor_requests: 'заявки на ВОР',
  tasks: 'задачи',
  contacts: 'контакты',
  object_areas: 'площади объектов',
  object_contract_attachments: 'приложения договоров объектов',
  object_cost_plan: 'план затрат объекта',
  object_documents: 'документы объектов',
  object_estimate_items: 'смета объекта',
  object_site_contacts: 'контакты на площадке объекта',
  object_staff: 'сотрудники объектов',
  object_warranties: 'гарантии объектов',
  object_warranty_retentions: 'гарантийные удержания',
  cost_plan_compensation: 'компенсации плана затрат',
  cost_plan_economists: 'экономисты плана затрат',
  gpr_contracts: 'договоры ГПР',
  gpr_revisions: 'редакции ГПР',
  gpr_revision_sheets: 'листы ГПР',
  gpr_rows: 'строки ГПР',
  gpr_stages: 'этапы ГПР',
  object_gsr_items: 'позиции ГСР объектов',
  object_gsr_contractors: 'подрядчики позиций ГСР',
  object_gsr_log: 'история ГСР объектов',
  kp_estimates: 'сметы КП',
  kp_estimate_allocations: 'распределение сметы КП',
  bsm_contract_rates: 'договорные расценки',
  bsm_contractor_rates: 'расценки подрядчиков',
  bsm_supply_rates: 'расценки снабжения',
}

// Ограничения, которые называет отмена, когда база отказала при возврате или удалении.
export const CONSTRAINT_LABELS = {
  org_links_counterparty_fkey: 'контрагент связан с организацией СУ-10',
  supply_registry_rates_uniq: 'такая цена СУ-10 уже есть (то же наименование, единица, цена, день, объект и источник)',
}

// «osp_private.signal_nodes» → «signal_nodes»: схему в подписи не показываем.
const bareName = (name) => String(name || '').replace(/^(?:public|osp_private|osp_auth)\./, '')
const tablesByLength = Object.keys(TABLE_LABELS).sort((a, b) => b.length - a.length)

export function tableLabel(name) {
  const bare = bareName(name)
  return TABLE_LABELS[bare] || bare
}

// Подпись ограничения: словарь; для внешнего ключа вида «<таблица>_<столбец>_fkey» — подпись таблицы, которая ссылается; иначе имя как есть.
export function constraintLabel(name) {
  const bare = bareName(name)
  if (CONSTRAINT_LABELS[bare]) return CONSTRAINT_LABELS[bare]
  if (bare.endsWith('_fkey')) {
    const table = tablesByLength.find((t) => bare.startsWith(`${t}_`))
    if (table) return `«${TABLE_LABELS[table]}»`
  }
  return bare
}

const USAGE_PREFIX = 'используется: '
const USAGE_ITEM_RE = /^([A-Za-z_][\w.]*)\s+(\d+)$/
const CONSTRAINT_RE = /\s*\(ограничение ([^)]*)\)/
export const TRUNCATED_RE = /^и ещё (\d+) записей с конфликтами/

// Причина конфликта с сервера → по-русски. Служебные имена таблиц и ограничений заменяются подписями, прочий текст не меняется.
export function explainConflictReason(reason) {
  const out = []
  let usage = null
  const flush = () => {
    if (usage) out.push(`на запись ссылаются: ${usage.join(', ')}`)
    usage = null
  }
  for (const raw of String(reason ?? '').split('; ')) {
    let part = raw
    if (part.startsWith(USAGE_PREFIX)) {
      flush()
      part = part.slice(USAGE_PREFIX.length)
      if (USAGE_ITEM_RE.test(part)) usage = []
      else { out.push(raw); continue }
    }
    const item = usage && USAGE_ITEM_RE.exec(part)
    if (item) { usage.push(`${tableLabel(item[1])} — ${item[2]}`); continue }
    flush()
    out.push(part.replace(CONSTRAINT_RE, (_, name) => (bareName(name.trim()) === 'базы' ? '' : `: ${constraintLabel(name.trim())}`)))
  }
  flush()
  return out.join('; ')
}

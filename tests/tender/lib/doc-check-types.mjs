// Заявки доски на базе со всеми миграциями: с 20270430 прежние типы (dp, ds, dp_conclusion) — архивные, присвоить их нельзя никому,
// и тестам на копии прода тоже. Те же вставки идут с новыми типами того же поведения.
export const CURRENT_TYPE = { dp: 'check_contract', ds: 'check_ds', dp_conclusion: 'conclude_dp' }

/** Во вставках в doc_check_requests прежние типы заменены новыми; остальной текст (договоры реестра тоже 'dp') не тронут. */
export const withCurrentTypes = (sql) => sql.replace(/insert into public\.doc_check_requests\b[\s\S]*?(?:;|$)/gi,
  (insert) => insert.replace(/'(dp|ds|dp_conclusion)'/g, (_, type) => `'${CURRENT_TYPE[type]}'`))

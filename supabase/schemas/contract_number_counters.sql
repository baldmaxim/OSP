-- Нумерация договоров по объектам: КОД ОБЪЕКТА-ДП-ГГ-НОМЕР (АЛИЯ-ДП-26-001), у реализации, аренды и услуг — ДР, ДА, ДУ.
-- Миграции 20270110_contract_number_scheme (подряд) и 20270431_contract_number_auto.
-- Справочный файл: источник истины — миграция (там же коды 17 объектов и права).

-- Ключи: заглавные, латиница-двойник — кириллицей; NULL — не по правилам. Совпадают с src/utils/contractNumbering.js.
--   contract_code_norm(text)   — приведённая строка или NULL (недопустимые знаки);
--   contract_code_key(text)    — ключ кода объекта (до 20 знаков, с буквы/цифры, ими же заканчивается);
--   contract_number_key(text)  — «КОД|ГГГГ|N» для номера по схеме, иначе NULL.

-- Код объекта в номере договора; задаёт администратор (триггер objects_contract_code_guard), у двух объектов один код быть не может.
ALTER TABLE objects ADD COLUMN IF NOT EXISTS contract_code TEXT
  CONSTRAINT objects_contract_code_check CHECK (contract_code IS NULL OR contract_code_key(contract_code) IS NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS objects_contract_code_uniq ON objects (contract_code_key(contract_code)) WHERE contract_code IS NOT NULL;

-- Счётчик: последний выданный номер на код и год. Только растёт; пишут выдача (contract_number_issue) и contract_number_counter_raise —
-- номер не из счётчика (заявка, импорт, администратор) поднимает его не дальше чем на 100, а дальше — только если рядом (в пределах 100)
-- есть другой номер серии; его зовёт и триггер contracts_number_counter
-- (AFTER INSERT OR UPDATE OF contract_number, record_type ON contracts, только record_type = 'dp'). Читает сотрудник.
CREATE TABLE IF NOT EXISTS contract_number_counters (
  -- Ключ кода объекта (подряд) либо «КОД/ДР», «КОД/ДА», «КОД/ДУ» (20270431): у каждого вида свой счётчик с 001.
  code_key TEXT NOT NULL CHECK (coalesce(regexp_replace(code_key, '/(ДР|ДА|ДУ)$', '') = contract_code_key(regexp_replace(code_key, '/(ДР|ДА|ДУ)$', '')), false)),
  year INTEGER NOT NULL CHECK (year BETWEEN 2000 AND 2099),
  last_number INTEGER NOT NULL CHECK (last_number >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (code_key, year)
);
ALTER TABLE contract_number_counters ENABLE ROW LEVEL SECURITY;
CREATE POLICY contract_number_counters_read ON contract_number_counters FOR SELECT TO authenticated
  USING ((SELECT osp_is_employee()));

-- Номер по схеме у договоров (в том числе удалённых) не повторяется. Повтор прочих номеров не даёт триггер contracts_number_assign.
CREATE UNIQUE INDEX IF NOT EXISTS contracts_scheme_number_uniq ON contracts (contract_number_key(contract_number))
  WHERE record_type = 'dp' AND contract_number_key(contract_number) IS NOT NULL;

-- Номер присваивает база (миграция 20270431_contract_number_auto):
--   contract_number_full_key(text)  — ключ полного номера, в том числе не по схеме; NULL — номера нет (пусто, «б/н», прочерк);
--   contract_kind_mark(text)        — вид договора → метка в номере (ДП, ДР, ДА, ДУ);
--   contract_kind_of_request(text)  — тип заявки доски → вид договора; NULL — тип вида не называет;
--   contract_number_issue(uuid, text) — следующий номер объекта по виду: увеличивает счётчик в той же транзакции, пропускает занятые;
--                                     NULL — нет кода или вида;
--   contracts_number_assign()       — BEFORE INSERT OR UPDATE OF contract_number, number_source, record_type, deleted_at, contract_kind
--                                     ON contracts: присваивает номер, свой номер — только администратору, повтор — отказ с ID договора.

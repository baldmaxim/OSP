-- Таблица contracts (Реестр договоров)
-- Последовательность для компактного постоянного ID портала (display_id).
CREATE SEQUENCE IF NOT EXISTS contracts_display_id_seq;

CREATE TABLE IF NOT EXISTS contracts (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  -- Постоянный компактный ID портала (авто, уникален, не переиспользуется после удаления).
  display_id BIGINT NOT NULL DEFAULT nextval('contracts_display_id_seq') UNIQUE,
  -- Тип записи: dp — основной договор (ДП), ds — доп. соглашение (ДС). Существующие → dp.
  record_type TEXT NOT NULL DEFAULT 'dp' CHECK (record_type IN ('dp', 'ds')),
  -- Родительский договор для будущих ДС (не является ID самого ДС).
  parent_contract_id UUID REFERENCES contracts(id) ON DELETE SET NULL,
  contract_number VARCHAR(100),             -- необязателен; у договоров (dp) номер присваивает и проверяет на повтор база: триггер
                                            -- contracts_number_assign (20270431, contract_number_counters.sql). Прежние повторы остаются
  -- Откуда номер договора (20270431): scheme — присвоен базой, manual — вписал администратор, request — из заявки «Проверка ДП»,
  -- import — из Excel; NULL — внесён до миграции или ДС.
  number_source TEXT CONSTRAINT contracts_number_source_check CHECK (number_source IN ('scheme', 'manual', 'request', 'import')),
  -- Вид договора (20270431): podryad — подряд (ДП в номере), sale — реализация (ДР), lease — аренда (ДА), service — услуги (ДУ);
  -- NULL — не указан (договоры, внесённые до миграции) или это ДС.
  contract_kind TEXT CONSTRAINT contracts_contract_kind_check CHECK (contract_kind IN ('podryad', 'sale', 'lease', 'service')),
  -- Ключ полного номера для сравнения на повтор, вычисляет база.
  number_key TEXT GENERATED ALWAYS AS (contract_number_full_key(contract_number)) STORED,
  contract_date DATE,                       -- необязательна (можно завести договор без даты)
  counterparty_id UUID REFERENCES counterparties(id) ON DELETE SET NULL,
  object_id UUID REFERENCES objects(id) ON DELETE SET NULL,
  -- Сумма может отсутствовать до импорта ПСДЦ (затем считается из строк ПСДЦ).
  contract_amount DECIMAL(15, 2) CHECK (contract_amount >= 0),
  currency VARCHAR(3) NOT NULL DEFAULT 'RUB',         -- ISO 4217: RUB/CNY/USD/EUR
  vat_rate DECIMAL(5, 2),                             -- ставка НДС договора, % (0/5/22/…)
  amount_includes_vat BOOLEAN NOT NULL DEFAULT true,  -- суммы/цены заданы с НДС (TRUE) или без (FALSE)
  warranty_retention_percent DECIMAL(5, 2) CHECK (warranty_retention_percent >= 0 AND warranty_retention_percent <= 100),
  warranty_retention_period VARCHAR(100),
  work_start_date DATE,
  work_end_date DATE,
  accepted_date DATE,                                 -- Дата принятия в работу ДП (задача 391)
  signed_date DATE,                                   -- Дата подписания (задача 391)
  warranty_period VARCHAR(100),
  status VARCHAR(20) NOT NULL DEFAULT 'new_request',
  -- Путь к Larix.CPM: ссылка на карточку документа в Larix. Заполнено — документ
  -- внесён в Larix; отдельно это состояние не хранится (миграция 20261012).
  document_link TEXT,
  tender_id UUID REFERENCES tenders(id),
  work_name TEXT,
  responsible_contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  -- Понятийное соглашение — документ-основание для договора (с визой акционера).
  concept_agreement_s3_document_id UUID REFERENCES s3_documents(id) ON DELETE SET NULL,
  -- Прежняя отметка о внесении в Larix (миграция 20260805). С 20261012 интерфейс
  -- её не читает и не пишет: состояние выводится из document_link.
  larix_entered BOOLEAN NOT NULL DEFAULT false,
  larix_number TEXT,
  larix_entered_at TIMESTAMPTZ,
  larix_entered_by TEXT,
  notes TEXT,
  -- Новые свободные текстовые поля (без справочников и валидации).
  gen_director_name TEXT,
  phone TEXT,
  email TEXT,
  bsm TEXT,
  comments TEXT,
  -- Подразделение договора (миграция 20261112): коды подразделений ВОР, как tenders.vor_division.
  -- У ДС не заполняется — реестр показывает подразделение их договора.
  division TEXT CHECK (division IS NULL OR division IN ('monolith', 'nvf_spk', 'general', 'hvac_water', 'electrical', 'finishing')),
  -- Отметка «Загружено в Estimat» (миграция 20261211): своя у договора и у каждого ДС; кто и когда — только у выставленной.
  estimat_status TEXT NOT NULL DEFAULT 'none' CONSTRAINT contracts_estimat_status_check CHECK (estimat_status IN ('none', 'uploaded', 'skip')),
  estimat_status_at TIMESTAMPTZ,
  estimat_status_by TEXT,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Индексы для оптимизации запросов
CREATE INDEX IF NOT EXISTS idx_contracts_display_id ON contracts(display_id);
CREATE INDEX IF NOT EXISTS idx_contracts_record_type ON contracts(record_type);
CREATE INDEX IF NOT EXISTS idx_contracts_parent_contract_id ON contracts(parent_contract_id);
CREATE INDEX IF NOT EXISTS idx_contracts_contract_number ON contracts(contract_number);
CREATE INDEX IF NOT EXISTS contracts_number_key_idx ON contracts(number_key) WHERE number_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_contracts_counterparty_id ON contracts(counterparty_id);
CREATE INDEX IF NOT EXISTS idx_contracts_object_id ON contracts(object_id);
CREATE INDEX IF NOT EXISTS idx_contracts_contract_date ON contracts(contract_date);
CREATE INDEX IF NOT EXISTS idx_contracts_work_dates ON contracts(work_start_date, work_end_date);
CREATE INDEX IF NOT EXISTS idx_contracts_status ON contracts(status);
CREATE INDEX IF NOT EXISTS idx_contracts_deleted_at ON contracts(deleted_at);

-- Триггер для автоматического обновления updated_at
CREATE OR REPLACE FUNCTION update_contracts_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_update_contracts_updated_at
  BEFORE UPDATE ON contracts
  FOR EACH ROW
  EXECUTE FUNCTION update_contracts_updated_at();

-- Включение Row Level Security (RLS)
ALTER TABLE contracts ENABLE ROW LEVEL SECURITY;

-- Политики RLS (базовые - разрешить все операции для аутентифицированных пользователей)
CREATE POLICY "Enable read access for all users" ON contracts
  FOR SELECT USING (true);

CREATE POLICY "Enable insert for authenticated users" ON contracts
  FOR INSERT WITH CHECK (true);

CREATE POLICY "Enable update for authenticated users" ON contracts
  FOR UPDATE USING (true);

CREATE POLICY "Enable delete for authenticated users" ON contracts
  FOR DELETE USING (true);

-- Комментарии к таблице и столбцам
COMMENT ON TABLE contracts IS 'Реестр договоров с подрядчиками';
COMMENT ON COLUMN contracts.id IS 'Уникальный идентификатор договора';
COMMENT ON COLUMN contracts.contract_number IS 'Номер договора';
COMMENT ON COLUMN contracts.contract_date IS 'Дата заключения договора';
COMMENT ON COLUMN contracts.counterparty_id IS 'Ссылка на контрагента (подрядчика)';
COMMENT ON COLUMN contracts.object_id IS 'Ссылка на объект строительства';
COMMENT ON COLUMN contracts.contract_amount IS 'Сумма по договору (рубли)';
COMMENT ON COLUMN contracts.warranty_retention_percent IS 'Процент гарантийных удержаний';
COMMENT ON COLUMN contracts.warranty_retention_period IS 'Срок гарантийных удержаний';
COMMENT ON COLUMN contracts.work_start_date IS 'Дата начала работ';
COMMENT ON COLUMN contracts.work_end_date IS 'Дата окончания работ';
COMMENT ON COLUMN contracts.warranty_period IS 'Срок гарантии на выполненные работы';
COMMENT ON COLUMN contracts.document_link IS 'Путь к Larix.CPM: ссылка на карточку договора или ДС в Larix. Заполнено — документ внесён в Larix (состояние отдельно не хранится). Вносится в реестре под номером договора';
COMMENT ON COLUMN contracts.tender_id IS 'Ссылка на тендер, по которому заключён договор';
COMMENT ON COLUMN contracts.created_at IS 'Дата и время создания записи';
COMMENT ON COLUMN contracts.updated_at IS 'Дата и время последнего обновления записи';

-- Номера договоров присваивает база: КОД ОБЪЕКТА-ДП-ГГ-НОМЕР у подряда, ДР, ДА и ДУ у реализации, аренды и услуг; полный номер не
-- повторяется (решения владельца 29 и 30.12.2026). Схема, коды объектов и счётчик — 20270110; здесь — вид договора, выдача, защита от
-- повторов и договоры из заявок.
-- Тело (от «DO $$» до «── Права») — то же, что supabase/migrations/20270431_contract_number_auto.sql.
--
--  • Форма нового договора: номер ставит база при сохранении по виду договора; свой номер вписывает только администратор.
--  • Заявки на заключение — номер сразу при подаче. Проверка документов — номер документа, если он свободен; пуст или занят — по схеме.
--  • «Проверка: договор» и «Заключение: прочий договор» вида не говорят: договор без вида и без номера по схеме, вид выбирает юрист.
--  • Импорт из Excel — исключение: номера из файла, у всех, кто правит реестр; пустой номер остаётся пустым, вид — из файла или пуст.
--  • У объекта нет кода — договор без номера; потом — «Присвоить» в форме договора.
--  • Заявка ушла из «Новых» в «Отмену заявки» или «Нет визы ИВ» — договор или ДС остаётся «Новой заявкой», а не «В работе».
--  • Договоры, внесённые раньше, не меняются: вида и номера не получают, повторы остаются. Номера ДС — как раньше.
-- Нужны 20270110, 20270226, 20270228 и 20270430. Повтор безопасен. Проверка — 20270431_contract_number_auto.check.sql, для прода —
-- migration/backup/checks/20270431.sql; откат — migration/rollback/20270431_contract_number_auto_rollback.sql. В нерабочее время: колонка
-- number_key ненадолго блокирует договоры. Сайт — сразу следом.
-- Прежняя страница после миграции (и открытые вкладки со старой сборкой) number_source в импорте из Excel не шлёт. Строка «Завершено»
-- записывается как импорт: номер из файла, пустой остаётся пустым, вида нет. Остальные строки — как из формы: без номера получают вид
-- «подряд» и номер по схеме; номер по схеме этого объекта и года у не администратора заменяется следующим по счётчику, с другим своим
-- номером — отказ. Поэтому между migrate и both из Excel ничего не загружать.
DO $$
BEGIN
  IF to_regclass('public.contract_number_counters') IS NULL
     OR to_regprocedure('public.contract_number_key(text)') IS NULL
     OR to_regprocedure('public.dp_conclusion_contract_create(uuid, text)') IS NULL
     OR to_regprocedure('public.doc_check_registry_doc_create(uuid, text)') IS NULL
     OR to_regprocedure('public.doc_check_number_key(text)') IS NULL THEN
    RAISE EXCEPTION 'Нет нумерации договоров или договоров из заявок: сначала 20270110_contract_number_scheme, 20270226_registry_osp_lawyers и 20270228_doc_check_registry_docs';
  END IF;
  -- Функции заявок ниже собраны поверх 20270430: шесть типов документа и архивные прежние.
  IF to_regprocedure('public.doc_check_type_base(text)') IS NULL
     OR to_regprocedure('public.doc_check_type_title(text)') IS NULL
     OR to_regprocedure('public.doc_check_type_archived()') IS NULL THEN
    RAISE EXCEPTION 'Нет шести типов документа: сначала 20270430_doc_check_doc_types';
  END IF;
END
$$;

-- ── Вид договора ──────────────────────────────────────────────────────────────────────────────────────
-- Обозначение вида в номере (решение владельца 29.12.2026): подряд — ДП, реализация — ДР, аренда — ДА, услуги — ДУ.
CREATE OR REPLACE FUNCTION public.contract_kind_mark(p_kind text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = public, pg_temp
AS $$
  SELECT CASE p_kind WHEN 'podryad' THEN 'ДП' WHEN 'sale' THEN 'ДР' WHEN 'lease' THEN 'ДА' WHEN 'service' THEN 'ДУ' END
$$;

-- Вид договора по типу заявки. «Проверка: договор» и «Заключение: прочий договор» вида не говорят (NULL): его выбирает юрист в реестре.
-- Архивные «Проверка ДП» и «Заключение ДП» — договор подряда.
CREATE OR REPLACE FUNCTION public.contract_kind_of_request(p_type text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = public, pg_temp
AS $$
  SELECT CASE WHEN p_type IN ('conclude_dp', 'dp_conclusion', 'dp') THEN 'podryad'
              WHEN p_type IN ('check_sale', 'conclude_sale') THEN 'sale' END
$$;

-- ── Ключ полного номера ───────────────────────────────────────────────────────────────────────────────
-- По нему номера сравниваются на повтор: без пробелов, «№», кавычек и регистра, латиница-двойник = кириллица. Номер по схеме — в
-- том же виде, что у contract_number_key («КОД|ГГГГ|N»), в том числе записанный с «№» или пробелами; «Ё» в коде объекта при разборе
-- по схеме остаётся «Ё» (так ключ кода совпадает со счётчиком), в прочих номерах «Ё» = «Е». «|» в номере не по схеме заменяется, чтобы
-- он не выглядел служебным ключом. «б/н», «без номера» (и они же «от <дата>») и прочерк — номера нет (NULL). Номера других видов по
-- схеме — «КОД/ДР|ГГГГ|N» (ДА, ДУ), в начале ключа — ключ их счётчика; разбирает их только эта функция: contract_number_key,
-- уникальный индекс 20270110 и сверка с Signal — только про ДП. Та же функция страницы — fullNumberKey
-- (src/utils/contractNumbering.js).
CREATE OR REPLACE FUNCTION public.contract_number_full_key(p_number text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = public, pg_temp
AS $$
  SELECT coalesce(public.contract_number_key(p_number), public.contract_number_key(s.n),
                  CASE WHEN o.m[4]::int >= 1 THEN
                    public.contract_code_key(o.m[1]) || '/' || o.m[2] || '|' || (2000 + o.m[3]::int)::text || '|' || (o.m[4]::int)::text END,
                  translate(t.k, '|', '¦'))
  FROM (SELECT public.doc_check_number_key(p_number) AS k) t
  CROSS JOIN (SELECT regexp_replace(coalesce(public.doc_check_number_clean(p_number), ''), '[\s№"«»'']+', '', 'g') AS n) s
  CROSS JOIN LATERAL (SELECT coalesce(regexp_match(public.contract_code_norm(p_number), p.re),
                                      regexp_match(public.contract_code_norm(s.n), p.re)) AS m
                      FROM (VALUES ('^([0-9A-ZА-ЯЁ.-]+)-(ДР|ДА|ДУ)-([0-9]{2})-([0-9]{1,6})$')) p(re)) o
  WHERE t.k ~ '[0-9A-ZА-Я]'
    AND t.k !~ '^(Б[./\\-]?Н[.]?|БЕЗНОМЕРА)(ОТ[0-9]{1,4}([./-][0-9]{1,2}[./-][0-9]{1,4}|[А-Я]+[0-9]{4})(Г[.]?|ГОДА)?)?$'
$$;
COMMENT ON FUNCTION public.contract_number_full_key(text) IS
  'Ключ полного номера договора для сравнения на повтор; по схеме — «КОД|ГГГГ|N»; NULL — номера нет (пусто, «б/н», «б/н от <дата>», прочерк)';

-- Год номера — по Москве: договор, заведённый 31 декабря в 23:30 по Москве, — ещё этого года.
CREATE OR REPLACE FUNCTION public.contract_number_year(p_at timestamptz) RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = public, pg_temp
AS $$
  SELECT extract(year FROM p_at AT TIME ZONE 'Europe/Moscow')::integer
$$;

-- ── Колонки договора ──────────────────────────────────────────────────────────────────────────────────
-- number_source ставит база (триггер contracts_number_assign); у внесённых до этой миграции — NULL. number_key — ключ номера,
-- вычисляется сам; колонкой, а не индексом по функции: при правилах по строкам, действующих и на владельца, такой индекс не работает.
ALTER TABLE public.contracts ADD COLUMN IF NOT EXISTS number_source text;
ALTER TABLE public.contracts DROP CONSTRAINT IF EXISTS contracts_number_source_check;
ALTER TABLE public.contracts ADD CONSTRAINT contracts_number_source_check
  CHECK (number_source IS NULL OR number_source IN ('scheme', 'manual', 'request', 'import'));
COMMENT ON COLUMN public.contracts.number_source IS
  'Откуда номер договора: scheme — по схеме объекта (присвоила база; номер пуст — у объекта не было кода или не выбран вид), manual — вписал администратор, request — из заявки «Проверка ДП», import — из файла Excel; NULL — договор внесён до 20270431 или это ДС';

ALTER TABLE public.contracts ADD COLUMN IF NOT EXISTS contract_kind text;
ALTER TABLE public.contracts DROP CONSTRAINT IF EXISTS contracts_contract_kind_check;
ALTER TABLE public.contracts ADD CONSTRAINT contracts_contract_kind_check
  CHECK (contract_kind IS NULL OR contract_kind IN ('podryad', 'sale', 'lease', 'service'));
COMMENT ON COLUMN public.contracts.contract_kind IS
  'Вид договора: podryad — подряд (ДП в номере), sale — реализация (ДР), lease — аренда (ДА), service — услуги (ДУ); NULL — не указан или это ДС. У внесённых до 20270431 — NULL';

ALTER TABLE public.contracts
  ADD COLUMN IF NOT EXISTS number_key text GENERATED ALWAYS AS (public.contract_number_full_key(contract_number)) STORED;
COMMENT ON COLUMN public.contracts.number_key IS
  'Ключ номера для сравнения на повтор (contract_number_full_key); вычисляется базой';
CREATE INDEX IF NOT EXISTS contracts_number_key_idx ON public.contracts (number_key) WHERE number_key IS NOT NULL;

-- Счётчики других видов — в той же таблице под ключом «КОД/ДР», «КОД/ДА», «КОД/ДУ»; у подряда ключ прежний. В коде объекта «/» нельзя,
-- спутать нельзя. Прежняя проверка пропускала любую строку с «/»: contract_code_key отвечает на неё NULL, а NULL проверку проходит.
ALTER TABLE public.contract_number_counters DROP CONSTRAINT IF EXISTS contract_number_counters_code_key_check;
ALTER TABLE public.contract_number_counters ADD CONSTRAINT contract_number_counters_code_key_check
  CHECK (coalesce(regexp_replace(code_key, '/(ДР|ДА|ДУ)$', '') = public.contract_code_key(regexp_replace(code_key, '/(ДР|ДА|ДУ)$', '')), false));
COMMENT ON COLUMN public.contract_number_counters.code_key IS
  'Ключ счётчика: ключ кода объекта (подряд); «КОД/ДР», «КОД/ДА», «КОД/ДУ» — реализация, аренда, услуги';

-- ── Подъём счётчика ───────────────────────────────────────────────────────────────────────────────────
-- Номер, пришедший не из счётчика (заявка, импорт, администратор, начальное заполнение), поднимает счётчик, если он не дальше чем на 100
-- от текущего значения: одна опечатка не должна увести нумерацию объекта. Номер дальше поднимает его, только если у другого договора
-- той же серии (и удалённого) есть номер не дальше чем на 100 от него в любую сторону: это серия, начатая не с 001 (импорт ДП-26-120…135),
-- а не опечатка, и счётчик идёт к большему из двух — иначе выдача раздала бы номера 001–119, которые могут быть на бумаге. Номер, бывший
-- за пределом и попавший в него после подъёма, поднимает счётчик тоже: итог не зависит от порядка строк. Одиночный дальний номер выдача
-- пропустит, когда дойдёт до него. Соседи подтверждают только номера до 9999: иначе две заявки «…-999998» и «…-999999» (или «202601» и
-- «202602» — год и месяц) увели бы счётчик на сотни тысяч, а после 999999 выдача серии отказывает. Номер больше 9999 соседей не ищет и сам
-- соседом не считается; поднять им счётчик можно только обычным путём — не дальше чем на 100. Соседи ищутся по точным ключам (contracts_number_key_idx), а не перебором серии; выданный номер
-- (равный счётчику) соседей не ищет. p_contract — сам записываемый договор. Строка счётчика блокируется в любом случае.
CREATE OR REPLACE FUNCTION public.contract_number_counter_raise(p_key text, p_year integer, p_number integer, p_contract uuid)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_last integer;
  v_far boolean;
  v_near integer;
BEGIN
  SELECT c.last_number INTO v_last FROM public.contract_number_counters c WHERE c.code_key = p_key AND c.year = p_year FOR UPDATE;
  v_last := coalesce(v_last, 0);
  v_far := p_number > v_last + 100;
  IF v_far AND p_number > 9999 THEN RETURN; END IF;
  -- Дальний номер: соседи по обе стороны. Близкий: номера, что были за пределом, а теперь в пределах 100 от него. Соседи — до 9999.
  SELECT max(split_part(k.number_key, '|', 3)::integer) INTO v_near
  FROM public.contracts k
  WHERE k.number_key = ANY (ARRAY(SELECT p_key || '|' || p_year || '|' || g
                                  FROM generate_series(CASE WHEN v_far THEN p_number - 100 ELSE v_last + 101 END, least(p_number + 100, 9999)) g))
    AND k.record_type = 'dp' AND k.id <> p_contract;
  IF v_far AND v_near IS NULL THEN RETURN; END IF;
  INSERT INTO public.contract_number_counters AS c (code_key, year, last_number)
  VALUES (p_key, p_year, greatest(p_number, v_near))
  ON CONFLICT (code_key, year) DO UPDATE
    SET last_number = EXCLUDED.last_number, updated_at = now()
    WHERE c.last_number < EXCLUDED.last_number;
END
$$;

-- Триггер 20270110 (после записи договора подряда) — с тем же пределом, иначе он поднял бы счётчик сам.
CREATE OR REPLACE FUNCTION public.contracts_number_counter() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  k text;
BEGIN
  IF NEW.record_type IS DISTINCT FROM 'dp' THEN RETURN NULL; END IF;
  k := public.contract_number_key(NEW.contract_number);
  IF k IS NULL THEN RETURN NULL; END IF;
  PERFORM public.contract_number_counter_raise(split_part(k, '|', 1), split_part(k, '|', 2)::int, split_part(k, '|', 3)::int, NEW.id);
  RETURN NULL;
END
$$;

-- Номера по схеме, записанные раньше с «№» или пробелами, а других видов — вручную, счётчик не видел: по возрастанию, тем же правилом.
DO $seed$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT split_part(k.number_key, '|', 1) AS key, split_part(k.number_key, '|', 2)::integer AS year,
           split_part(k.number_key, '|', 3)::integer AS number, k.id
    FROM public.contracts k
    WHERE k.record_type = 'dp' AND k.number_key ~ '^[^|]+[|]20[0-9]{2}[|][1-9][0-9]{0,5}$'
      AND public.contract_code_key(regexp_replace(split_part(k.number_key, '|', 1), '/(ДР|ДА|ДУ)$', '')) IS NOT NULL
    ORDER BY 1, 2, 3
  LOOP
    PERFORM public.contract_number_counter_raise(r.key, r.year, r.number, r.id);
  END LOOP;
END
$seed$;

-- ── Выдача номера ─────────────────────────────────────────────────────────────────────────────────────
-- Следующий номер объекта по виду договора: КОД-ДП-ГГ-NNN (ДР, ДА, ДУ — у каждого вида свой счётчик с 001); NULL — нет объекта,
-- у него нет кода или вид не указан. Строка счётчика заблокирована до конца записи:
-- двое одновременно получают разные номера, отменённая запись номер возвращает. Занятый номер (записан мимо счётчика) пропускается,
-- занятая подряд полоса — одним запросом. Больше 999999 — отказ: такой номер уже не по схеме.
CREATE OR REPLACE FUNCTION public.contract_number_issue(p_object uuid, p_kind text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_code text;
  v_key text;
  v_mark text := public.contract_kind_mark(p_kind);
  v_year integer := public.contract_number_year(now());
  v_last integer;
  v_prefix text;
BEGIN
  SELECT btrim(o.contract_code, E' \t\r\n' || chr(160)) INTO v_code FROM public.objects o WHERE o.id = p_object;
  v_key := public.contract_code_key(v_code);
  IF v_key IS NULL OR v_mark IS NULL THEN RETURN NULL; END IF;
  IF v_mark <> 'ДП' THEN v_key := v_key || '/' || v_mark; END IF;
  v_prefix := v_key || '|' || v_year || '|';
  LOOP
    INSERT INTO public.contract_number_counters AS c (code_key, year, last_number)
    VALUES (v_key, v_year, 1)
    ON CONFLICT (code_key, year) DO UPDATE SET last_number = c.last_number + 1, updated_at = now()
    RETURNING c.last_number INTO v_last;
    IF v_last > 999999 THEN
      RAISE EXCEPTION 'Номер не присвоен: номера серии %-% за % год закончились (больше 999999). Проверьте номера договоров объекта',
        v_code, v_mark, v_year USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.contracts k WHERE k.record_type = 'dp' AND k.number_key = v_prefix || v_last) THEN
      -- Тот же замок, что у записи своего номера: дальний номер счётчик не держит.
      PERFORM pg_advisory_xact_lock(hashtextextended('contracts.number_key|' || v_prefix || v_last, 0));
      EXIT WHEN NOT EXISTS (SELECT 1 FROM public.contracts k WHERE k.record_type = 'dp' AND k.number_key = v_prefix || v_last);
    END IF;
    -- Занят: счётчик — сразу на конец занятой подряд полосы.
    WITH taken AS MATERIALIZED (
      SELECT DISTINCT substr(k.number_key, length(v_prefix) + 1) AS n FROM public.contracts k
      WHERE k.record_type = 'dp' AND starts_with(k.number_key, v_prefix)
    ),
    numbers AS MATERIALIZED (SELECT n::integer AS n FROM taken WHERE n ~ '^[1-9][0-9]{0,5}$')
    UPDATE public.contract_number_counters c
    SET last_number = (SELECT min(a.n) FROM numbers a LEFT JOIN numbers b ON b.n = a.n + 1 WHERE a.n >= v_last AND b.n IS NULL)
    WHERE c.code_key = v_key AND c.year = v_year;
  END LOOP;
  RETURN v_code || '-' || v_mark || '-' || lpad((v_year % 100)::text, 2, '0') || '-' || lpad(v_last::text, greatest(3, length(v_last::text)), '0');
END
$$;

-- ── Кому отвечать про номера ──────────────────────────────────────────────────────────────────────────
-- Триггер ниже работает раньше правил по строкам и видит весь реестр: без этой проверки посторонний отличал бы занятый номер от
-- свободного по тексту отказа. Отдельный триггер без SECURITY DEFINER — чтобы видеть, кто пишет; по имени он идёт первым. Условие —
-- то же, что у правил таблицы (сотрудник, на базе Яндекса — ещё свои объекты), и право правки реестра. Не проверяются: запись из
-- заявки (из триггера доски) и служебные операции — всё, на что правила по строкам не действуют (на базе Яндекса — их пропуск).
CREATE OR REPLACE FUNCTION public.contracts_number_access() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF NEW.record_type IS DISTINCT FROM 'dp' OR pg_trigger_depth() > 1 OR NOT row_security_active('public.contracts') THEN
    RETURN NEW;
  END IF;
  -- База Яндекса: правила действуют и на владельца, служебные операции пропускает osp_private.bypass().
  IF EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.contracts'::regclass AND polname = 'osp_internal') THEN
    EXECUTE 'SELECT osp_private.bypass()' INTO v_ok;
    IF v_ok THEN RETURN NEW; END IF;
  END IF;
  v_ok := auth.uid() IS NOT NULL; -- без входа функции ниже и не вызываются: права на них у анонима нет
  IF v_ok THEN v_ok := coalesce(public.is_portal_employee(), false); END IF;
  IF v_ok THEN v_ok := coalesce(public.osp_can('contracts', 'edit'), false); END IF;
  IF v_ok AND to_regprocedure('public.osp_object_scope()') IS NOT NULL THEN
    SELECT s.ids IS NULL OR coalesce(NEW.object_id = ANY (s.ids), false) INTO v_ok FROM (SELECT public.osp_object_scope() AS ids) s;
  END IF;
  IF NOT v_ok THEN RAISE EXCEPTION 'Нет права менять договоры этого объекта или реестр договоров' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS contracts_number_access ON public.contracts;
CREATE TRIGGER contracts_number_access
  BEFORE INSERT OR UPDATE OF contract_number, number_source, record_type, deleted_at, contract_kind ON public.contracts
  FOR EACH ROW EXECUTE FUNCTION public.contracts_number_access();

-- ── Номер договора при записи ─────────────────────────────────────────────────────────────────────────
-- Только договоры (record_type = 'dp'); номера ДС — как раньше, вида у ДС нет.
--  • Новый договор без вида, не импорт, — это прежняя страница: вид «подряд». Договор из заявки (вставка с заявкой из триггера доски
--    или служебной операции) остаётся без вида, если тип заявки его не говорит, — и без номера по схеме; страница так не напишет.
--  • Номер выдаётся по виду договора; смена вида номер сама не меняет. «Присвоить» без вида — отказ.
--  • Новый договор без номера — номер по схеме объекта. Импорт (number_source = 'import') — номер из файла, пустой остаётся пустым.
--  • Свой номер в новом договоре и смена номера, присвоенного базой, администратором или заявкой, — только администратор. Номер по
--    схеме своего объекта и текущего года по Москве, присланный другим сотрудником (так пишет прежняя страница), — просьба присвоить:
--    база выдаёт следующий. Номер другого года — отказ: настоящий номер подписанного договора молча не подменяется. Страница,
--    посчитавшая номер 31 декабря и сохранившая после полуночи, тоже получит отказ — ничего не записано и номер не потрачен.
--  • number_source = 'assign' — «Присвоить»: выдать номер по схеме договору без номера или с номером другого объекта или вида; у кого
--    номер по схеме этого объекта и вида уже есть, остаётся при нём. Иначе присланный номер обязан быть тем же, что в базе (пусто и NULL —
--    одно): форма, открытая до чужой правки, получает отказ, а не затирает вписанный номер. В базе значение 'assign' не хранится.
--  • Новый договор вошедшего (не из заявки) без вида, без number_source и сразу «Завершено» — импорт прежней страницы: номер как прислан,
--    пустой остаётся пустым, вида нет.
--  • Договоры, внесённые до миграции, и импортированные: номер правят все, кто правит реестр.
--  • Без вошедшего (миграции, служебные задания) и для номера из заявки (запись из триггера доски) — без проверки, кто вписал.
--  • Полный номер не повторяется: проверяются новый номер, смена номера и восстановление из «Удалённых»; прежние повторы не мешают
--    править другие поля. Номер по схеме занят и у удалённого договора, прочий после удаления свободен.
-- Страница, которая присваивает номер правкой, передаёт в той же записи contract_number: на эту колонку смотрят сверка с Signal и счётчик.
CREATE OR REPLACE FUNCTION public.contracts_number_assign() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_scheme constant text := '^[^|]+[|]20[0-9]{2}[|][1-9][0-9]{0,5}$';
  v_user boolean := auth.uid() IS NOT NULL;
  v_ask text := NEW.number_source;
  v_key text := public.contract_number_full_key(NEW.contract_number);
  v_old_key text;
  v_code text;
  v_series text;       -- ключ счётчика объекта и вида договора
  v_own boolean;       -- присланный номер — по схеме объекта и вида договора
  v_old_own boolean;   -- прежний номер — по схеме объекта и вида договора
  v_please boolean;    -- не администратор прислал такой номер текущего года — это просьба присвоить
  v_locked boolean;    -- номер меняет только администратор
  v_issue boolean := false;
  v_display bigint;
  v_deleted boolean;
BEGIN
  IF NEW.record_type IS DISTINCT FROM 'dp' THEN
    NEW.number_source := NULL;
    NEW.contract_kind := NULL;
    RETURN NEW;
  END IF;
  -- Импорт прежней страницы number_source не шлёт: завершённый договор без вида, записанный вошедшим не из заявки, — это он. Номер — как
  -- прислан, пустой остаётся пустым.
  IF TG_OP = 'INSERT' AND v_user AND pg_trigger_depth() = 1 AND v_ask IS NULL AND NEW.contract_kind IS NULL AND NEW.status = 'completed'
     AND NEW.doc_check_request_id IS NULL THEN
    v_ask := 'import';
    NEW.number_source := 'import';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.contract_kind IS NULL AND v_ask IS DISTINCT FROM 'import'
     AND NOT (NEW.doc_check_request_id IS NOT NULL AND (pg_trigger_depth() > 1 OR NOT v_user)) THEN
    NEW.contract_kind := 'podryad';
  END IF;
  SELECT public.contract_code_key(o.contract_code) INTO v_code FROM public.objects o WHERE o.id = NEW.object_id;
  v_series := v_code || CASE public.contract_kind_mark(NEW.contract_kind) WHEN 'ДП' THEN ''
                          ELSE '/' || public.contract_kind_mark(NEW.contract_kind) END;
  v_own := coalesce(v_key ~ v_scheme AND split_part(v_key, '|', 1) = v_series, false);
  v_please := v_own AND coalesce(split_part(v_key, '|', 2) = public.contract_number_year(now())::text, false);

  IF TG_OP = 'INSERT' THEN
    IF v_ask = 'import' THEN
      NULL;
    ELSIF v_key IS NULL OR v_ask = 'assign' THEN
      v_issue := true;
    ELSIF NOT v_user THEN
      NEW.number_source := CASE WHEN v_ask IN ('scheme', 'manual', 'request') THEN v_ask END;
    ELSIF v_ask = 'request' AND pg_trigger_depth() > 1 THEN
      NULL;
    ELSIF public.is_admin() THEN
      NEW.number_source := 'manual';
    ELSIF v_please THEN
      v_issue := true;
    ELSE
      RAISE EXCEPTION 'Свой номер договора вписывает администратор. Оставьте номер пустым — он присвоится по схеме объекта' USING ERRCODE = '42501';
    END IF;
  ELSE
    v_old_key := public.contract_number_full_key(OLD.contract_number);
    v_old_own := coalesce(v_old_key ~ v_scheme AND split_part(v_old_key, '|', 1) = v_series, false);
    v_locked := coalesce(OLD.number_source IN ('scheme', 'manual', 'request'), false);
    IF v_ask = 'assign' THEN
      NEW.number_source := OLD.number_source;
      IF NEW.contract_kind IS NULL THEN
        RAISE EXCEPTION 'Выберите вид договора' USING ERRCODE = '23514';
      ELSIF v_old_own THEN
        NEW.contract_number := OLD.contract_number;
        v_key := v_old_key;
      ELSIF btrim(coalesce(NEW.contract_number, '')) <> btrim(coalesce(OLD.contract_number, '')) THEN
        -- Форма открыта до того, как коллега сменил номер: выдача затёрла бы вписанное им.
        RAISE EXCEPTION 'Номер договора уже изменили — откройте договор заново' USING ERRCODE = '23514';
      ELSIF v_code IS NULL THEN
        RAISE EXCEPTION 'Номер не присвоен: у объекта нет кода для номеров договоров. Код задаёт администратор' USING ERRCODE = '23514';
      ELSIF v_user AND v_locked AND v_old_key IS NOT NULL AND v_old_key !~ v_scheme AND NOT public.is_admin() THEN
        RAISE EXCEPTION 'Номер этого договора меняет администратор' USING ERRCODE = '42501';
      ELSE
        v_issue := true;
      END IF;
    ELSIF btrim(coalesce(NEW.contract_number, '')) = btrim(coalesce(OLD.contract_number, '')) THEN
      IF v_user THEN NEW.number_source := OLD.number_source; END IF;
    ELSIF NOT v_user THEN
      NULL;
    ELSIF NOT v_locked THEN
      NEW.number_source := OLD.number_source;
    ELSIF public.is_admin() THEN
      NEW.number_source := 'manual';
    ELSIF v_please AND NOT v_old_own AND (v_old_key IS NULL OR v_old_key ~ v_scheme) THEN
      v_issue := true;
    ELSE
      RAISE EXCEPTION 'Номер этого договора меняет администратор' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_issue THEN
    NEW.contract_number := public.contract_number_issue(NEW.object_id, NEW.contract_kind);
    NEW.number_source := 'scheme';
    RETURN NEW;
  END IF;

  -- Повтор полного номера. Сначала строка счётчика, потом замок на ключ — в том же порядке, что и у выдачи: встречных ожиданий нет.
  IF v_key IS NOT NULL AND (TG_OP = 'INSERT' OR v_key IS DISTINCT FROM v_old_key OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)) THEN
    IF v_key ~ v_scheme AND public.contract_code_key(regexp_replace(split_part(v_key, '|', 1), '/(ДР|ДА|ДУ)$', '')) IS NOT NULL THEN
      PERFORM public.contract_number_counter_raise(split_part(v_key, '|', 1), split_part(v_key, '|', 2)::integer,
                                                   split_part(v_key, '|', 3)::integer, NEW.id);
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('contracts.number_key|' || v_key, 0));
    IF v_key ~ v_scheme OR NEW.deleted_at IS NULL THEN
      SELECT k.display_id, k.deleted_at IS NOT NULL INTO v_display, v_deleted FROM public.contracts k
      WHERE k.number_key = v_key AND k.record_type = 'dp' AND k.id <> NEW.id AND (v_key ~ v_scheme OR k.deleted_at IS NULL)
      ORDER BY (k.deleted_at IS NOT NULL), k.display_id LIMIT 1;
      IF FOUND THEN
        RAISE EXCEPTION 'Номер «%» уже есть у договора ID %. Номера договоров не повторяются',
          btrim(NEW.contract_number), v_display || CASE WHEN v_deleted THEN ' (в «Удалённых»)' ELSE '' END
          USING ERRCODE = '23505', CONSTRAINT = 'contracts_number_key_repeat';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS contracts_number_assign ON public.contracts;
CREATE TRIGGER contracts_number_assign
  BEFORE INSERT OR UPDATE OF contract_number, number_source, record_type, deleted_at, contract_kind ON public.contracts
  FOR EACH ROW EXECUTE FUNCTION public.contracts_number_assign();

-- ── Договоры из заявок ────────────────────────────────────────────────────────────────────────────────
-- Для «Истории»: как получился номер — присвоен по схеме, номер заявки занят, номера нет и почему.
CREATE OR REPLACE FUNCTION public.contract_number_note(p_number text, p_object uuid, p_kind text, p_taken text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = public, pg_temp
AS $$
  SELECT coalesce('; номер из заявки «' || p_taken || '» занят другим договором', '')
    || CASE WHEN p_number IS NOT NULL THEN '; номер присвоен по схеме объекта'
            WHEN p_object IS NULL THEN '; номер не присвоен: в заявке нет объекта'
              || CASE WHEN p_kind IS NULL THEN '; вид договора выбирают в «Реестре по договорам»' ELSE '' END
            WHEN p_kind IS NULL THEN '; номер не присвоен: вид договора выбирают в «Реестре по договорам», после этого — «Присвоить»'
            ELSE '; номер не присвоен: у объекта нет кода' END
$$;

-- Три функции ниже — тела 20270430 (шесть типов документа, архивные прежние) с тем, что добавляет эта миграция: номер, вид договора
-- и отмена заявки. Следующая миграция, которая их переопределяет, должна идти поверх этой.

-- Заключение договора → договор: как в 20270430; номер — сразу по схеме объекта и вида (решение владельца 29.12.2026).
CREATE OR REPLACE FUNCTION public.dp_conclusion_contract_create(p_request uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  r public.doc_check_requests%ROWTYPE;
  v_number text;
  v_tender uuid;
  v_new boolean;
  v_lawyer uuid;
  v_id uuid;
  v_display bigint;
  v_name text;
  v_role text;
  v_assigned text;
  v_kind text;
BEGIN
  SELECT * INTO r FROM public.doc_check_requests WHERE id = p_request;
  IF NOT FOUND OR public.doc_check_type_base(r.doc_type) IS DISTINCT FROM 'dp_conclusion' OR r.deleted_at IS NOT NULL THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM public.contracts c WHERE c.doc_check_request_id = r.id) THEN RETURN NULL; END IF;

  v_number := coalesce(to_jsonb(r) ->> 'request_number', '—');
  v_tender := (to_jsonb(r) ->> 'tender_id')::uuid;
  v_new := r.status IN ('new', 'cancelled', 'no_iv_visa'); -- отменённую заявку в работу не брали
  v_lawyer := public.osp_first_lawyer(r.assignee_ids);
  v_kind := public.contract_kind_of_request(r.doc_type);

  INSERT INTO public.contracts (record_type, status, object_id, counterparty_id, tender_id, accepted_date, notes, doc_check_request_id,
                                responsible_user_id, contract_kind)
  VALUES ('dp', CASE WHEN v_new THEN 'new_request' ELSE 'in_work' END, r.object_id, r.counterparty_id, v_tender,
          CASE WHEN v_new THEN NULL ELSE (now() AT TIME ZONE 'Europe/Moscow')::date END,
          concat_ws(E'\n', 'Из заявки «' || public.doc_check_type_title(r.doc_type) || '» ID ' || v_number, nullif(btrim(r.notes), '')), r.id, v_lawyer, v_kind)
  ON CONFLICT (doc_check_request_id) WHERE doc_check_request_id IS NOT NULL DO NOTHING
  RETURNING id, display_id, contract_number INTO v_id, v_display, v_assigned;
  IF v_id IS NULL THEN RETURN NULL; END IF;

  IF r.counterparty_id IS NOT NULL THEN
    INSERT INTO public.contract_counterparties (contract_id, counterparty_id, sort_order)
    VALUES (v_id, r.counterparty_id, 0)
    ON CONFLICT (contract_id, counterparty_id) DO NOTHING;
  END IF;

  -- Кто подал или перевёл заявку (у выкладки — никто).
  SELECT coalesce(nullif(btrim(ur.full_name), ''), nullif(btrim(ur.email), '')), ur.role INTO v_name, v_role
  FROM public.user_roles ur WHERE ur.user_id = auth.uid() LIMIT 1;

  INSERT INTO public.contract_audit_log (contract_id, event_type, new_value, description, changed_by_role, changed_by_name)
  VALUES (v_id, 'created', jsonb_build_object('doc_check_request_id', r.id, 'request_number', v_number, 'responsible_user_id', v_lawyer,
                                                 'contract_number', v_assigned),
          'Создан договор ' || coalesce('№ ' || v_assigned, '(без номера)') || ' ' || p_reason
            || public.contract_number_note(v_assigned, r.object_id, v_kind, NULL)
            || coalesce('; ответственный юрист — ' || public.osp_user_display_name(v_lawyer) || ' (исполнитель заявки)', ''),
          v_role, v_name);

  INSERT INTO public.doc_check_request_audit_log
    (request_id, event_type, field_name, new_value, description, changed_at, changed_by_role, changed_by_name)
  VALUES (r.id, 'contract_created', NULL, jsonb_build_object('contract_id', v_id, 'display_id', v_display, 'contract_number', v_assigned),
          'Договор создан в «Реестре по договорам»: ID ' || v_display || coalesce(', № ' || v_assigned, ', без номера')
            || CASE WHEN v_assigned IS NULL THEN public.contract_number_note(NULL, r.object_id, v_kind, NULL) ELSE '' END, now(), v_role, coalesce(v_name, 'Автоматически'));
  RETURN v_id;
END
$$;

-- Проверка документов → документ реестра: как в 20270430. Номер договора — из заявки, если он свободен; занят или пуст — по схеме
-- объекта и вида, занятый — в примечании (решение владельца 29.12.2026). Вид не известен — без номера по схеме. ДС — без изменений.
CREATE OR REPLACE FUNCTION public.doc_check_registry_doc_create(p_request uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  r public.doc_check_requests%ROWTYPE;
  p public.contracts%ROWTYPE;
  v_title text;
  v_base text; -- dp или ds: по нему решается, договор это или ДС
  v_num text;
  v_number text;
  v_key text;
  v_spaced text;
  v_new boolean;
  v_today date := (now() AT TIME ZONE 'Europe/Moscow')::date;
  v_lawyer uuid;
  v_dup_id uuid;
  v_dup_display bigint;
  v_total integer;
  v_hits integer;
  v_single uuid;
  v_list text;
  v_rest text;
  v_ds_number text;
  v_notes text;
  v_id uuid;
  v_display bigint;
  v_name text;
  v_role text;
  v_word text;
  v_assigned text;
  v_taken text;
  v_kind text;
BEGIN
  SELECT * INTO r FROM public.doc_check_requests WHERE id = p_request;
  IF NOT FOUND OR r.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
  v_base := public.doc_check_type_base(r.doc_type);
  IF v_base IS NULL OR v_base NOT IN ('dp', 'ds') THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.contracts c WHERE c.doc_check_request_id = r.id) THEN RETURN NULL; END IF;

  v_title := public.doc_check_type_title(r.doc_type);
  v_num := coalesce(to_jsonb(r) ->> 'request_number', '—');
  v_number := left(public.doc_check_number_clean(r.doc_number), 100);
  v_key := public.doc_check_number_key(r.doc_number);
  v_spaced := public.doc_check_number_spaced(r.doc_number);
  v_new := r.status IN ('new', 'cancelled', 'no_iv_visa'); -- отменённую заявку в работу не брали
  v_lawyer := public.osp_first_lawyer(r.assignee_ids);
  v_kind := public.contract_kind_of_request(r.doc_type);
  v_notes := concat_ws(E'\n', 'Из заявки «' || v_title || '» ID ' || v_num, nullif(btrim(r.notes), ''));

  IF v_base = 'dp' THEN
    v_word := 'Договор';
    -- «б/н», «без номера» и прочерк — номера нет: договор получит номер по схеме объекта.
    IF public.contract_number_full_key(v_number) IS NULL THEN
      v_number := NULL;
      v_key := NULL;
    END IF;
    IF r.object_id IS NOT NULL THEN
      SELECT c.id, c.display_id INTO v_dup_id, v_dup_display FROM public.contracts c
      WHERE c.record_type = 'dp' AND c.deleted_at IS NULL AND c.object_id = r.object_id
        AND (r.counterparty_id IS NULL OR c.counterparty_id = r.counterparty_id
             OR EXISTS (SELECT 1 FROM public.contract_counterparties cc WHERE cc.contract_id = c.id AND cc.counterparty_id = r.counterparty_id))
        AND CASE WHEN v_key IS NOT NULL THEN public.doc_check_number_key(c.contract_number) = v_key
                                             OR c.number_key = public.contract_number_full_key(v_number) -- без ведущих нулей
                 ELSE c.doc_check_request_id IS NULL AND c.created_at >= date_trunc('day', r.created_at) END
      ORDER BY c.created_at DESC, c.id LIMIT 1;
      IF v_dup_id IS NOT NULL THEN
        PERFORM public.doc_check_registry_note(r.id, 'registry_skipped',
          jsonb_build_object('reason', 'duplicate', 'contract_id', v_dup_id, 'display_id', v_dup_display),
          'В «Реестр по договорам» не внесена: там уже есть договор ID ' || v_dup_display
            || CASE WHEN v_key IS NOT NULL THEN ' с тем же номером, объектом и контрагентом'
                    ELSE ' того же объекта и контрагента, внесённый после подачи заявки' END);
        RETURN NULL;
      END IF;
    END IF;

    BEGIN
      INSERT INTO public.contracts (record_type, status, object_id, counterparty_id, tender_id, contract_number, contract_date,
                                    accepted_date, notes, doc_check_request_id, responsible_user_id, number_source, contract_kind)
      VALUES ('dp', CASE WHEN v_new THEN 'new_request' ELSE 'in_work' END, r.object_id, r.counterparty_id,
              (to_jsonb(r) ->> 'tender_id')::uuid, v_number, r.doc_date, CASE WHEN v_new THEN NULL ELSE v_today END,
              v_notes, r.id, v_lawyer, 'request', v_kind)
      ON CONFLICT (doc_check_request_id) WHERE doc_check_request_id IS NOT NULL DO NOTHING
      RETURNING id, display_id, contract_number INTO v_id, v_display, v_assigned;
    EXCEPTION WHEN unique_violation THEN
      -- Номер из заявки уже у другого договора (contracts_number_assign): договору — номер по схеме, номер заявки — в примечание.
      v_taken := v_number;
      INSERT INTO public.contracts (record_type, status, object_id, counterparty_id, tender_id, contract_number, contract_date,
                                    accepted_date, notes, doc_check_request_id, responsible_user_id, contract_kind)
      VALUES ('dp', CASE WHEN v_new THEN 'new_request' ELSE 'in_work' END, r.object_id, r.counterparty_id,
              (to_jsonb(r) ->> 'tender_id')::uuid, NULL, r.doc_date, CASE WHEN v_new THEN NULL ELSE v_today END,
              concat_ws(E'\n', v_notes, '№ в заявке: ' || v_number || ' — такой номер в реестре уже занят'), r.id, v_lawyer, v_kind)
      ON CONFLICT (doc_check_request_id) WHERE doc_check_request_id IS NOT NULL DO NOTHING
      RETURNING id, display_id, contract_number INTO v_id, v_display, v_assigned;
    END;
    IF v_id IS NULL THEN RETURN NULL; END IF;
    IF r.counterparty_id IS NOT NULL THEN
      INSERT INTO public.contract_counterparties (contract_id, counterparty_id, sort_order)
      VALUES (v_id, r.counterparty_id, 0)
      ON CONFLICT (contract_id, counterparty_id) DO NOTHING;
    END IF;
  ELSE
    v_word := 'ДС';
    IF r.object_id IS NULL OR r.counterparty_id IS NULL THEN
      PERFORM public.doc_check_registry_note(r.id, 'registry_skipped', jsonb_build_object('reason', 'no_contract'),
        'В «Реестр по договорам» не внесена: для ДС нужен договор, а в заявке не указан объект или контрагент');
      RETURN NULL;
    END IF;

    -- Договоры подрядчика на объекте; совпадение — номер договора стоит в номере ДС отдельным номером (doc_check_number_contains),
    -- из нескольких — самый длинный.
    WITH cand AS (
      SELECT c.id, c.display_id, public.doc_check_number_key(c.contract_number) AS k,
             public.doc_check_number_spaced(c.contract_number) AS sp FROM public.contracts c
      WHERE c.record_type = 'dp' AND c.deleted_at IS NULL AND c.object_id = r.object_id
        AND (c.counterparty_id = r.counterparty_id
             OR EXISTS (SELECT 1 FROM public.contract_counterparties cc WHERE cc.contract_id = c.id AND cc.counterparty_id = r.counterparty_id))
    ), hit AS (
      SELECT cand.id, length(cand.k) AS len FROM cand
      WHERE length(cand.k) >= 3 AND public.doc_check_number_contains(v_spaced, cand.sp)
    ), best AS (SELECT hit.id FROM hit WHERE hit.len = (SELECT max(h.len) FROM hit h))
    SELECT (SELECT count(*) FROM cand), (SELECT string_agg(cand.display_id::text, ', ' ORDER BY cand.display_id) FROM cand),
           (SELECT count(*) FROM best), (SELECT min(best.id::text)::uuid FROM best),
           (SELECT min(cand.id::text)::uuid FROM cand)
    INTO v_total, v_list, v_hits, v_dup_id, v_single;
    IF v_hits = 1 THEN
      SELECT * INTO p FROM public.contracts WHERE id = v_dup_id;
    ELSIF v_hits = 0 AND v_total = 1 THEN
      SELECT * INTO p FROM public.contracts WHERE id = v_single;
    ELSE
      PERFORM public.doc_check_registry_note(r.id, 'registry_skipped',
        jsonb_build_object('reason', 'no_contract', 'candidates', v_total),
        'В «Реестр по договорам» не внесена: ' || CASE WHEN v_total = 0 THEN 'договора с этим контрагентом на объекте в реестре нет'
          ELSE 'у контрагента на объекте несколько договоров (ID ' || v_list || '), номер договора в заявке не найден' END
          || ' — ДС внесёт юрист');
      RETURN NULL;
    END IF;

    -- Номер ДС: из номера заявки убираем номер договора, «ДС», «доп. соглашение», «к договору»; осталось голое число — оно.
    v_rest := coalesce(v_key, '');
    IF public.doc_check_number_key(p.contract_number) IS NOT NULL THEN
      v_rest := replace(v_rest, public.doc_check_number_key(p.contract_number), '');
    END IF;
    v_rest := regexp_replace(v_rest, 'ОТ[0-9]{1,2}[./][0-9]{1,2}[./][0-9]{2,4}(Г\.?)?$', '');
    v_rest := regexp_replace(v_rest, '^(ДОП\.?(ОЛНИТЕЛЬНОЕ)?\.?СОГЛАШЕНИЕ|ДС)', '');
    v_rest := regexp_replace(v_rest, '(К(ДОГОВОРУ|ДП)?|ДОГОВОРУ|ДП)$', '');
    v_rest := regexp_replace(v_rest, '^[-_.,:;/]+|[-_.,:;/]+$', '', 'g');
    v_ds_number := CASE WHEN v_rest ~ '^[0-9]{1,4}([./][0-9]{1,3})*$' THEN v_rest END;

    -- Дубль: такое ДС у договора уже есть; у заявки без номера ДС — ДС, внесённое вручную не раньше дня подачи.
    SELECT c.id, c.display_id INTO v_dup_id, v_dup_display FROM public.contracts c
    WHERE c.root_contract_id = p.id AND c.record_type <> 'dp' AND c.deleted_at IS NULL
      AND CASE WHEN v_ds_number IS NOT NULL THEN btrim(c.contract_number) = v_ds_number
               ELSE c.doc_check_request_id IS NULL AND c.created_at >= date_trunc('day', r.created_at) END
    ORDER BY c.created_at DESC, c.id LIMIT 1;
    IF v_dup_id IS NOT NULL THEN
      PERFORM public.doc_check_registry_note(r.id, 'registry_skipped',
        jsonb_build_object('reason', 'duplicate', 'contract_id', v_dup_id, 'display_id', v_dup_display),
        'В «Реестр по договорам» не внесена: у договора ID ' || p.display_id || ' уже есть ДС ID ' || v_dup_display
          || CASE WHEN v_ds_number IS NOT NULL THEN ' № ' || v_ds_number ELSE ', внесённое после подачи заявки' END);
      RETURN NULL;
    END IF;

    INSERT INTO public.contracts (record_type, parent_contract_id, status, object_id, counterparty_id, contract_number, contract_date,
                                  accepted_date, notes, doc_check_request_id, responsible_user_id)
    VALUES ('ds_extra', p.id, CASE WHEN v_new THEN 'new_request' ELSE 'in_work' END, p.object_id, p.counterparty_id,
            v_ds_number, r.doc_date, CASE WHEN v_new THEN NULL ELSE v_today END,
            concat_ws(E'\n', 'Из заявки «' || v_title || '» ID ' || v_num
                               || CASE WHEN v_number IS DISTINCT FROM v_ds_number THEN ' (№ в заявке: ' || v_number || ')' ELSE '' END,
                      nullif(btrim(r.notes), '')),
            r.id, v_lawyer)
    ON CONFLICT (doc_check_request_id) WHERE doc_check_request_id IS NOT NULL DO NOTHING
    RETURNING id, display_id INTO v_id, v_display;
    IF v_id IS NULL THEN RETURN NULL; END IF;
    INSERT INTO public.contract_counterparties (contract_id, counterparty_id, sort_order)
    SELECT v_id, cc.counterparty_id, cc.sort_order FROM public.contract_counterparties cc WHERE cc.contract_id = p.id
    ON CONFLICT (contract_id, counterparty_id) DO NOTHING;
  END IF;

  SELECT coalesce(nullif(btrim(ur.full_name), ''), nullif(btrim(ur.email), '')), ur.role INTO v_name, v_role
  FROM public.user_roles ur WHERE ur.user_id = auth.uid() LIMIT 1;

  INSERT INTO public.contract_audit_log (contract_id, event_type, new_value, description, changed_by_role, changed_by_name)
  VALUES (v_id, 'created',
          jsonb_build_object('doc_check_request_id', r.id, 'request_number', v_num, 'responsible_user_id', v_lawyer,
                             'parent_contract_id', p.id)
            || CASE WHEN v_base = 'dp' THEN jsonb_build_object('contract_number', v_assigned) ELSE '{}'::jsonb END,
          CASE WHEN v_base = 'dp' THEN 'Создан договор ' || coalesce('№ ' || v_assigned, '(без номера)') || ' ' ELSE 'Создано ДС на дополнительные работы к договору ID ' || p.display_id || ' ' END
            || p_reason
            || CASE WHEN v_base = 'dp' AND (v_taken IS NOT NULL OR v_number IS NULL)
                    THEN public.contract_number_note(v_assigned, r.object_id, v_kind, v_taken) ELSE '' END
            || coalesce('; ответственный юрист — ' || public.osp_user_display_name(v_lawyer) || ' (исполнитель заявки)', ''),
          v_role, v_name);

  PERFORM public.doc_check_registry_note(r.id, 'contract_created',
    jsonb_build_object('contract_id', v_id, 'display_id', v_display, 'record_type', CASE WHEN v_base = 'dp' THEN 'dp' ELSE 'ds_extra' END),
    CASE WHEN v_base = 'dp' THEN 'Договор создан' ELSE 'ДС создано' END || ' в «Реестре по договорам»: ID ' || v_display
      || CASE WHEN v_base = 'ds' THEN ' (к договору ID ' || p.display_id || ')'
              ELSE coalesce(', № ' || v_assigned, ', без номера')
                || CASE WHEN v_taken IS NOT NULL OR v_assigned IS NULL
                        THEN public.contract_number_note(v_assigned, r.object_id, v_kind, v_taken) ELSE '' END END);
  RETURN v_id;
EXCEPTION WHEN OTHERS THEN
  -- Отказ базы (проверки договоров, длина поля, сбой) заявку не роняет: она сохраняется, причина — в «Истории».
  PERFORM public.doc_check_registry_note(p_request, 'registry_skipped', jsonb_build_object('reason', 'error', 'error', SQLERRM),
    'В «Реестр по договорам» не внесена: ' || SQLERRM);
  RETURN NULL;
END
$$;

-- Доска → реестр: как в 20270430, кроме статуса документа (раньше он становился «В работе», когда заявка уходила из «Новых» куда угодно,
-- в том числе в «Отмену заявки» и «Нет визы ИВ»; переведённые так раньше миграция не меняет, их число — в .check.sql) и вида договора
-- при смене типа заявки.
CREATE OR REPLACE FUNCTION public.doc_check_dp_conclusion_contract() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  k public.contracts%ROWTYPE;
  v_has boolean;
  v_title text := public.doc_check_type_title(NEW.doc_type);
  v_base text := public.doc_check_type_base(NEW.doc_type);
  v_rebased boolean := false; -- сменилось поведение вида, а не только название (архивный → такой же новый — не смена)
  v_num text := coalesce(to_jsonb(NEW) ->> 'request_number', '—');
  v_what text;
  v_name text;
  v_role text;
  v_lawyer uuid;
  v_last record;
  v_kind text;
BEGIN
  SELECT * INTO k FROM public.contracts c WHERE c.doc_check_request_id = NEW.id;
  v_has := FOUND;
  IF TG_OP = 'UPDATE' THEN v_rebased := v_base IS DISTINCT FROM public.doc_check_type_base(OLD.doc_type); END IF;

  SELECT coalesce(nullif(btrim(ur.full_name), ''), nullif(btrim(ur.email), '')), ur.role INTO v_name, v_role
  FROM public.user_roles ur WHERE ur.user_id = auth.uid() LIMIT 1;
  v_name := coalesce(v_name, 'Автоматически');

  -- Вид сменили между ДП и ДС: документ другого вида, с которым ещё не работали, — в «Удалённые» и отвязан.
  IF v_has AND v_rebased
     AND (k.record_type = 'dp') <> (v_base <> 'ds') AND k.status = 'new_request' THEN
    BEGIN
      UPDATE public.contracts SET deleted_at = coalesce(deleted_at, now()), doc_check_request_id = NULL WHERE id = k.id;
      INSERT INTO public.contract_audit_log (contract_id, event_type, new_value, description, changed_by_role, changed_by_name)
      VALUES (k.id, 'soft_deleted', jsonb_build_object('doc_check_request_retyped', NEW.id),
              CASE WHEN k.record_type = 'dp' THEN 'Договор перенесён' ELSE 'ДС перенесено' END || ' в «Удалённые»: заявка ID '
                || v_num || ' стала «' || v_title || '»', v_role, v_name);
      v_has := false;
    EXCEPTION WHEN OTHERS THEN
      PERFORM public.doc_check_registry_note(NEW.id, 'registry_skipped', jsonb_build_object('reason', 'error', 'error', SQLERRM),
        'Вид заявки сменён, а документ реестра ID ' || k.display_id || ' остался: ' || SQLERRM);
      RETURN NULL;
    END;
  END IF;

  IF NOT v_has THEN
    IF NEW.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
    IF v_base = 'dp_conclusion' THEN
      IF TG_OP = 'INSERT' OR v_rebased OR OLD.deleted_at IS NOT NULL THEN
        BEGIN
          PERFORM public.dp_conclusion_contract_create(NEW.id, 'автоматически: '
            || CASE WHEN TG_OP = 'INSERT' THEN 'подана' ELSE 'на доске' END || ' заявка «' || v_title || '» ID ' || v_num);
        EXCEPTION WHEN OTHERS THEN
          PERFORM public.doc_check_registry_note(NEW.id, 'registry_skipped', jsonb_build_object('reason', 'error', 'error', SQLERRM),
            'В «Реестр по договорам» не внесена: ' || SQLERRM);
        END;
      END IF;
    ELSIF TG_OP = 'INSERT'
          OR (NEW.status = 'new' AND (v_rebased OR OLD.deleted_at IS NOT NULL
                                      OR NEW.object_id IS DISTINCT FROM OLD.object_id
                                      OR NEW.counterparty_id IS DISTINCT FROM OLD.counterparty_id
                                      OR NEW.doc_number IS DISTINCT FROM OLD.doc_number)) THEN
      PERFORM public.doc_check_registry_doc_create(NEW.id, 'автоматически: '
        || CASE WHEN TG_OP = 'INSERT' THEN 'подана' ELSE 'поправлена' END || ' заявка «' || v_title || '» ID ' || v_num);
    END IF;
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' THEN RETURN NULL; END IF;

  v_what := CASE WHEN k.record_type = 'dp' THEN 'Договор' ELSE 'ДС' END;

  -- Заявку удалили: документ, с которым ещё не начинали работать («Новая заявка»), — в «Удалённые».
  IF NEW.deleted_at IS NOT NULL THEN
    IF OLD.deleted_at IS NULL AND k.deleted_at IS NULL AND k.status = 'new_request' THEN
      BEGIN
        UPDATE public.contracts SET deleted_at = now() WHERE id = k.id;
        INSERT INTO public.contract_audit_log (contract_id, event_type, new_value, description, changed_by_role, changed_by_name)
        VALUES (k.id, 'soft_deleted', jsonb_build_object('doc_check_request_deleted', NEW.id),
                v_what || ' перенесён' || CASE WHEN v_what = 'ДС' THEN 'о' ELSE '' END || ' в «Удалённые»: заявка «' || v_title
                  || '» ID ' || v_num || ' удалена на доске', v_role, v_name);
      EXCEPTION WHEN OTHERS THEN
        PERFORM public.doc_check_registry_note(NEW.id, 'registry_skipped', jsonb_build_object('reason', 'error', 'error', SQLERRM),
          'Заявка удалена, а документ реестра ID ' || k.display_id || ' остался: ' || SQLERRM);
      END;
    END IF;
    RETURN NULL;
  END IF;

  -- Заявку восстановили: документ возвращается, если в «Удалённые» его унесло удаление заявки и с тех пор его не трогали.
  IF OLD.deleted_at IS NOT NULL AND k.deleted_at IS NOT NULL THEN
    SELECT l.event_type, l.new_value INTO v_last FROM public.contract_audit_log l
    WHERE l.contract_id = k.id ORDER BY l.changed_at DESC, l.id DESC LIMIT 1;
    IF v_last.event_type = 'soft_deleted' AND v_last.new_value ? 'doc_check_request_deleted' THEN
      BEGIN
        UPDATE public.contracts SET deleted_at = NULL WHERE id = k.id;
        k.deleted_at := NULL;
        INSERT INTO public.contract_audit_log (contract_id, event_type, description, changed_by_role, changed_by_name)
        VALUES (k.id, 'restored', v_what || ' восстановлен' || CASE WHEN v_what = 'ДС' THEN 'о' ELSE '' END || ': заявка «' || v_title
                  || '» ID ' || v_num || ' восстановлена на доске', v_role, v_name);
      EXCEPTION WHEN OTHERS THEN
        PERFORM public.doc_check_registry_note(NEW.id, 'registry_skipped', jsonb_build_object('reason', 'error', 'error', SQLERRM),
          'Заявка восстановлена, а документ реестра ID ' || k.display_id || ' остался в «Удалённых»: ' || SQLERRM);
      END;
    END IF;
  END IF;
  IF k.deleted_at IS NOT NULL THEN RETURN NULL; END IF;

  -- Тип заявки сменили, а вид договора пуст: если новый тип его называет, вид проставляется; номер не меняется.
  v_kind := public.contract_kind_of_request(NEW.doc_type);
  IF NEW.doc_type IS DISTINCT FROM OLD.doc_type AND k.record_type = 'dp' AND k.contract_kind IS NULL AND v_kind IS NOT NULL THEN
    BEGIN
      UPDATE public.contracts SET contract_kind = v_kind WHERE id = k.id;
      INSERT INTO public.contract_audit_log (contract_id, event_type, field_name, new_value, description, changed_by_role, changed_by_name)
      VALUES (k.id, 'field_updated', 'contract_kind', to_jsonb(CASE v_kind WHEN 'podryad' THEN 'Подряд' ELSE 'Реализация' END),
              'Вид договора: «' || CASE v_kind WHEN 'podryad' THEN 'Подряд' ELSE 'Реализация' END || '» — по типу заявки «' || v_title
                || '» ID ' || v_num, v_role, v_name);
    EXCEPTION WHEN OTHERS THEN
      PERFORM public.doc_check_registry_note(NEW.id, 'registry_skipped', jsonb_build_object('reason', 'error', 'error', SQLERRM),
        'Вид договора реестра ID ' || k.display_id || ' не проставлен: ' || SQLERRM);
    END;
  ELSIF NEW.doc_type IS DISTINCT FROM OLD.doc_type AND k.record_type = 'dp' AND k.contract_kind IS NOT NULL
        AND ((v_kind IS DISTINCT FROM k.contract_kind AND v_kind IS DISTINCT FROM public.contract_kind_of_request(OLD.doc_type)
              AND v_kind IS NOT NULL)
             -- Тип своего вида не называет, но прежний с ним не сходится: «Проверка договора» — не реализация,
             -- «Заключение: прочий договор» — не подряд и не реализация.
             OR (NEW.doc_type = 'check_contract' AND k.contract_kind = 'sale')
             OR (NEW.doc_type = 'conclude_other' AND k.contract_kind IN ('podryad', 'sale'))) THEN
    -- Вид и номер не меняются; расхождение видно в «Истории» договора.
    BEGIN
      INSERT INTO public.contract_audit_log (contract_id, event_type, field_name, description, changed_by_role, changed_by_name)
      VALUES (k.id, 'field_updated', 'contract_kind',
              'Тип заявки ID ' || v_num || ' сменён на «' || v_title || '», вид договора прежний — «'
                || CASE k.contract_kind WHEN 'podryad' THEN 'Подряд' WHEN 'sale' THEN 'Реализация' WHEN 'lease' THEN 'Аренда' ELSE 'Услуги' END
                || '»: проверьте вид и при необходимости нажмите «Присвоить по новому виду»', v_role, v_name);
    EXCEPTION WHEN OTHERS THEN
      PERFORM public.doc_check_registry_note(NEW.id, 'registry_skipped', jsonb_build_object('reason', 'error', 'error', SQLERRM),
        'Пометка о смене типа в «Историю» договора ID ' || k.display_id || ' не записана: ' || SQLERRM);
    END;
  END IF;

  -- Заявка ушла из «Новых»: «Новая заявка» → «В работе», «Принят в работу» — сегодня, если не стоит. «Отмена заявки» и «Нет визы ИВ» —
  -- не взятие в работу: документ остаётся «Новой заявкой» (решение владельца 29.12.2026).
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status NOT IN ('new', 'cancelled', 'no_iv_visa') AND k.status = 'new_request' THEN
    BEGIN
      UPDATE public.contracts SET status = 'in_work', accepted_date = coalesce(accepted_date, (now() AT TIME ZONE 'Europe/Moscow')::date)
      WHERE id = k.id;
      INSERT INTO public.contract_audit_log (contract_id, event_type, field_name, old_value, new_value, description, changed_by_role, changed_by_name)
      VALUES (k.id, 'status_changed', 'status', to_jsonb('new_request'::text), to_jsonb('in_work'::text),
              'Статус: «Новая заявка» → «В работе»: заявка «' || v_title || '» ID ' || v_num || ' взята в работу', v_role, v_name);
    EXCEPTION WHEN OTHERS THEN
      PERFORM public.doc_check_registry_note(NEW.id, 'registry_skipped', jsonb_build_object('reason', 'error', 'error', SQLERRM),
        'Статус документа реестра ID ' || k.display_id || ' не сменился: ' || SQLERRM);
    END;
  END IF;

  -- Исполнители заявки сменились: юрист документа — первый действующий юрист ОСП из них, пока юрист пуст или он из прежних
  -- исполнителей и снят с заявки. Поставленного в реестре вручную (не из исполнителей заявки) не трогаем.
  IF NEW.assignee_ids IS DISTINCT FROM OLD.assignee_ids
     AND (k.responsible_user_id IS NULL
          OR (k.responsible_user_id = ANY (coalesce(OLD.assignee_ids, '{}'::uuid[]))
              AND NOT k.responsible_user_id = ANY (coalesce(NEW.assignee_ids, '{}'::uuid[])))) THEN
    v_lawyer := public.osp_first_lawyer(NEW.assignee_ids);
    IF v_lawyer IS DISTINCT FROM k.responsible_user_id THEN
      BEGIN
        UPDATE public.contracts SET responsible_user_id = v_lawyer WHERE id = k.id;
        INSERT INTO public.contract_audit_log (contract_id, event_type, field_name, old_value, new_value, description, changed_by_role, changed_by_name)
        VALUES (k.id, 'field_updated', 'responsible_user_id',
                to_jsonb(public.osp_user_display_name(k.responsible_user_id)), to_jsonb(public.osp_user_display_name(v_lawyer)),
                'Ответственный юрист: ' || coalesce(public.osp_user_display_name(k.responsible_user_id), '—') || ' → '
                  || coalesce(public.osp_user_display_name(v_lawyer), '—') || ' (исполнители заявки «' || v_title || '» ID ' || v_num || ')',
                v_role, v_name);
      EXCEPTION WHEN OTHERS THEN
        PERFORM public.doc_check_registry_note(NEW.id, 'registry_skipped', jsonb_build_object('reason', 'error', 'error', SQLERRM),
          'Юрист документа реестра ID ' || k.display_id || ' не сменился: ' || SQLERRM);
      END;
    END IF;
  END IF;
  RETURN NULL;
END
$$;

-- ── Права ─────────────────────────────────────────────────────────────────────────────────────────────
-- Служебные — страница и шлюз их не вызывают; ключ номера — чистая функция вычисляемой колонки.
REVOKE ALL ON FUNCTION public.contract_number_full_key(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.contract_number_year(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.contract_number_issue(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.contract_kind_mark(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.contract_kind_of_request(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.contract_number_note(text, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.contracts_number_assign() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.contracts_number_access() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.contract_number_counter_raise(text, integer, integer, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.contracts_number_counter() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dp_conclusion_contract_create(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.doc_check_registry_doc_create(uuid, text) FROM PUBLIC;

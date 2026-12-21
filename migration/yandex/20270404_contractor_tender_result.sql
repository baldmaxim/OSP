-- Экран тендера подрядчика (план «7 правок», п. 5, поток B2a): итог завершённого тендера и права по решению 08.12 (В11).
-- Только база Яндекса (В10; прежний портал на Supabase только читается). Данные портала не меняются. Повтор безопасен.
-- Нужны 20261102 (заявки и расценка на сайте), 20261204 (osp_self_registered), 20270301 (источник цены «supply»),
-- 20270317 (версии ВОР: superseded_at) и таблица tender_winners (20260524).
--
-- ── 1. bid_tender_result — итог тендера для подрядчика ──────────────────────────────────────────────────
-- Одна строка (kind, cheaper_pct, scope_note) или пусто. Без имён, сумм и долей других участников.
--   kind: 'win' — организация среди победителей (scope_note — её часть работ, только если победителей несколько; у единственного победителя пусто);
--         'second' — тендер завершён, победитель выбран, организация не победила; cheaper_pct — «победитель дешевле на N %»;
--         'summing' — «Подведение итогов» (итоги подводятся);  'restart' — «Перезапуск» (тендер перезапущен);
--         'closed' — тендер завершён, а итога организации нет (отказалась, заявка отклонена или не рассмотрена, нет КП,
--                    победитель не выбран): экран показывает «Тендер завершён» без итога.
-- Кто вызывает:
--   • подрядчик — организация из сессии (osp_counterparty_id()); p_account обязан быть пустым (иначе 42501);
--   • администратор без организации (is_admin()) — просмотр «как подрядчик» — только с p_account: организация и признак
--     «с регистрации» берутся у этой учётки, правила те же, что у неё самой (организации у учётки нет, она не одобрена или
--     заблокирована — пусто);
--   • прочие сотрудники и вошедшие без организации — 42501. Образец bid_positions (20270304) здесь недостаточен: он отдаёт
--     администратору ведомости тендера без проверки выбранной организации, а итог проверяет права выбранной учётки.
-- Правила:
--   • учётке с регистрации — пусто; организации без доступа к тендеру (не участник и не подавала заявку) — пусто; тендер
--     удалён, не основной (материалы) или в другом статусе (приостановка, подготовка ВОР, идёт приём) — пусто;
--   • «Подведение итогов» → summing, «Перезапуск» → restart — организации с доступом, без цифр;
--   • «Завершен»: победителей нет → closed; организация среди победителей → win; отказалась (статус участника «Отказ»),
--     заявка отклонена или на рассмотрении (и участником её не сделали), нет КП → closed; иначе second.
--     Победители — tender_winners; строк нет — основной победитель tenders.winner_counterparty_id (как в отчётах и в
--     карточке тендера).
-- Сумма организации (решение владельца 21.12.2026) — одна и в двух видах, у каждой суммы свой вид:
--   1. «файл» — источник «Сравнения КП» (tender_compare_proposals, 20261123): сумма total_cost строк tender_counterparty_proposals
--      по текущему составу ВОР (tender_estimate_items.superseded_at IS NULL, без заголовков разделов); берётся, если она > 0;
--   2. иначе «сайт» — сумма tender_bid_rates.total (цена × объём на момент ввода) с тем же отбором, что у реестра «Расценки от
--      подрядчиков (КП)» (20270301): цена задана, источник не «supply» (цена, взятая у снабжения, — не цена подрядчика);
--   3. нет ни той, ни другой — суммы нет.
--   Расценка на сайте в «Сравнение КП» не попадает (оно читает только tender_counterparty_proposals), отсюда запасной вид.
-- «Есть КП» (для closed) — есть строки КП из файла (по любой версии ВОР) или цена на сайте (price IS NOT NULL; как в решении
-- владельца — цена «supply» тоже считается ценой организации в расценке, в сумму она не входит).
-- cheaper_pct — только для second: победитель один, суммы обеих организаций есть и > 0, обе одного вида («файл» с «файлом»
-- или «сайт» с «сайтом» — НДС в видах разный), сумма победителя меньше суммы организации; иначе null (экран покажет
-- просто «Вы на 2-м месте»): round((сумма_орг − сумма_поб) / сумма_орг × 100), не меньше 1. В ответе только целое:
-- сумму победителя точнее процента получить нельзя.
-- Служебная функция (SECURITY DEFINER): права и граница организации проверяются внутри. Права EXECUTE — по умолчанию, как у
-- соседних функций кабинета (роли Supabase в базе Яндекса нет; кому вызывать — решает список шлюза: -- osp:allow ниже).
CREATE OR REPLACE FUNCTION public.bid_tender_result(p_tender uuid, p_account uuid DEFAULT NULL)
RETURNS TABLE (kind text, cheaper_pct integer, scope_note text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
DECLARE
  v_cp uuid := public.osp_counterparty_id();
  v_self boolean := false;
  v_status text;
  v_member boolean;       -- организация — участник тендера (строка tender_counterparties)
  v_declined boolean;     -- участник со статусом «Отказ»
  v_request text;         -- статус заявки с сайта (если подавала)
  v_winners integer;      -- число победителей
  v_is_winner boolean;
  v_scope text;
  v_win uuid;             -- единственный победитель (иначе NULL)
  v_has_kp boolean;
  v_my_kind text;
  v_my_total numeric;
  v_win_kind text;
  v_win_total numeric;
  v_pct integer;
BEGIN
  IF v_cp IS NOT NULL THEN
    IF p_account IS NOT NULL THEN
      RAISE EXCEPTION 'Итог тендера от имени учётки — только для администратора' USING ERRCODE = '42501';
    END IF;
    v_self := public.osp_self_registered();
  ELSIF public.is_admin() THEN
    IF p_account IS NULL THEN
      RAISE EXCEPTION 'Итог тендера — только для подрядчика' USING ERRCODE = '42501';
    END IF;
    -- Просмотр «как подрядчик»: организация и признак «с регистрации» — у выбранной учётки (одобренной и не заблокированной,
    -- как её видит сама база через osp_counterparty_id()).
    SELECT ur.counterparty_id, coalesce(ur.self_registered, false) INTO v_cp, v_self
    FROM public.user_roles ur
    WHERE ur.user_id = p_account AND ur.is_approved = true AND ur.is_blocked = false
    LIMIT 1;
  ELSE
    RAISE EXCEPTION 'Итог тендера — только для подрядчика' USING ERRCODE = '42501';
  END IF;

  -- Учётке с регистрации итог не отдаётся (узкий доступ: идущие тендеры и своя расценка).
  IF v_cp IS NULL OR v_self THEN RETURN; END IF;

  SELECT t.status::text INTO v_status
  FROM public.tenders t
  WHERE t.id = p_tender AND t.deleted_at IS NULL AND (t.tender_type IS NULL OR t.tender_type = 'main');
  IF v_status IS NULL OR v_status NOT IN ('Подведение итогов', 'Перезапуск', 'Завершен') THEN RETURN; END IF;

  -- Доступ к тендеру: участник или подала заявку (любую). Нет ни того ни другого — тендера для организации нет.
  SELECT true, tc.status::text = 'declined' INTO v_member, v_declined
  FROM public.tender_counterparties tc
  WHERE tc.tender_id = p_tender AND tc.counterparty_id = v_cp
  LIMIT 1;
  v_member := coalesce(v_member, false);
  v_declined := coalesce(v_declined, false);
  SELECT r.status INTO v_request
  FROM public.tender_bid_requests r
  WHERE r.tender_id = p_tender AND r.counterparty_id = v_cp
  LIMIT 1;
  IF NOT v_member AND v_request IS NULL THEN RETURN; END IF;

  IF v_status = 'Подведение итогов' THEN
    RETURN QUERY SELECT 'summing'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;
  IF v_status = 'Перезапуск' THEN
    RETURN QUERY SELECT 'restart'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  -- «Завершен»: победители.
  SELECT count(*)::integer, coalesce(bool_or(w.counterparty_id = v_cp), false),
         max(NULLIF(btrim(w.scope_note), '')) FILTER (WHERE w.counterparty_id = v_cp),
         CASE WHEN count(*) = 1 THEN min(w.counterparty_id::text)::uuid END
    INTO v_winners, v_is_winner, v_scope, v_win
  FROM (
    SELECT tw.counterparty_id, tw.scope_note FROM public.tender_winners tw WHERE tw.tender_id = p_tender
    UNION ALL
    SELECT t.winner_counterparty_id, NULL::text FROM public.tenders t
    WHERE t.id = p_tender AND t.winner_counterparty_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.tender_winners x WHERE x.tender_id = t.id)
  ) w;
  IF v_winners = 0 THEN
    RETURN QUERY SELECT 'closed'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;
  IF v_is_winner THEN
    -- Часть работ — только при нескольких победителях: единственному победителю «со своей частью» не нужна (даже если отдел её заполнил).
    RETURN QUERY SELECT 'win'::text, NULL::integer, CASE WHEN v_winners > 1 THEN v_scope END;
    RETURN;
  END IF;

  -- «Есть КП»: файл (по любой версии ВОР) или цена на сайте.
  v_has_kp := EXISTS (SELECT 1 FROM public.tender_counterparty_proposals p WHERE p.tender_id = p_tender AND p.counterparty_id = v_cp)
           OR EXISTS (SELECT 1 FROM public.tender_bid_rates b WHERE b.tender_id = p_tender AND b.counterparty_id = v_cp AND b.price IS NOT NULL);
  IF v_declined OR (NOT v_member AND v_request IN ('rejected', 'pending')) OR NOT v_has_kp THEN
    RETURN QUERY SELECT 'closed'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  -- Суммы организации и единственного победителя: «файл», иначе «сайт» (см. правило сверху).
  SELECT max(x.kind) FILTER (WHERE x.cp = v_cp), max(x.total) FILTER (WHERE x.cp = v_cp),
         max(x.kind) FILTER (WHERE x.cp = v_win), max(x.total) FILTER (WHERE x.cp = v_win)
    INTO v_my_kind, v_my_total, v_win_kind, v_win_total
  FROM (
    SELECT c.cp,
           CASE WHEN f.total > 0 THEN 'file' WHEN s.total > 0 THEN 'site' END AS kind,
           CASE WHEN f.total > 0 THEN f.total WHEN s.total > 0 THEN s.total END AS total
    FROM (SELECT v_cp AS cp UNION SELECT v_win WHERE v_win IS NOT NULL) c
    LEFT JOIN LATERAL (
      SELECT sum(p.total_cost) AS total
      FROM public.tender_counterparty_proposals p
      JOIN public.tender_estimate_items i ON i.id = p.estimate_item_id AND i.tender_id = p.tender_id
      WHERE p.tender_id = p_tender AND p.counterparty_id = c.cp
        AND i.superseded_at IS NULL AND NOT coalesce(i.is_section, false)
    ) f ON true
    LEFT JOIN LATERAL (
      SELECT sum(b.total) AS total
      FROM public.tender_bid_rates b
      WHERE b.tender_id = p_tender AND b.counterparty_id = c.cp AND b.price IS NOT NULL AND b.source <> 'supply'
    ) s ON true
  ) x;

  IF v_win IS NOT NULL AND v_my_kind IS NOT NULL AND v_my_kind = v_win_kind
     AND v_my_total > 0 AND v_win_total > 0 AND v_win_total < v_my_total THEN
    v_pct := greatest(1, round((v_my_total - v_win_total) / v_my_total * 100))::integer;
  END IF;
  RETURN QUERY SELECT 'second'::text, v_pct, NULL::text;
END
$$;
COMMENT ON FUNCTION public.bid_tender_result(uuid, uuid) IS
  'Кабинет подрядчика: итог тендера (win | second | summing | restart | closed) и «победитель дешевле на N %» — без имён и сумм других участников. Администратору — для просмотра «как подрядчик», с p_account.';
-- osp:allow rpc bid_tender_result authenticated

-- ── 2. bid_can_edit — отказавшаяся организация цены и анкету не меняет (В11) ─────────────────────────────
-- Тело 20261102 (единственное: позже функция не менялась); добавлено одно условие — у организации нет строки участника со
-- статусом «Отказ» (declined). Раньше участник, отказавшийся от тендера, мог дальше записывать цены и анкету: «участник» давал
-- bid_access = 'invited', а статус отказа функция не смотрела. Отметку «Отказ» подрядчик ставит сам (contractor_set_participation)
-- и может снять, пока приём идёт; тогда запись снова доступна. Условие общее для всех, кто зовёт функцию: bid_rates_save,
-- bid_form_save, bid_supply_request/take, загрузка и замена своего ВОР, ответы «Моей компании» по открытым тендерам.
CREATE OR REPLACE FUNCTION public.bid_can_edit(p_tender uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET application_name = 'osp:internal'
AS $$
  SELECT coalesce(public.bid_access(p_tender) IN ('invited', 'pending', 'accepted'), false)
         AND public.bid_tender_open(p_tender)
         AND NOT EXISTS (SELECT 1 FROM public.tender_counterparties tc
                         WHERE tc.tender_id = p_tender AND tc.counterparty_id = public.osp_counterparty_id()
                           AND tc.status::text = 'declined')
$$;

-- ── 3. Имена сотрудников в разрешении на цены снабжения (В11) ────────────────────────────────────────────
-- Подрядчик читает tender_bid_supply_access своей организации (src/services/contractorBids.js, loadSupplyAccess: status,
-- requested_at, decided_at), а строка целиком содержит ещё decided_by / decided_by_name — кто из сотрудников решил — и
-- requested_by(_name). Колонок подрядчику через шлюз не закрыть было нечем: список allow-contractor.json держит таблицы целиком.
-- Решение — наименьшее изменение без новой функции и без правки данных: в allow-contractor.json появился список разрешённых
-- колонок для чтения таблицы (readColumns), шлюз (server/osp-api/src/routes/dbGateway.js, contractorReadColumnsProblem)
-- требует у подрядчика и учётки с регистрации перечислить колонки из него в select, условиях и сортировке (без «*»:
-- иначе имена можно было бы отфильтровать по значению). Таблица, правила по строкам и функции bid_supply_* не менялись;
-- сотруднику (в том числе при просмотре «как подрядчик») имена по-прежнему видны.

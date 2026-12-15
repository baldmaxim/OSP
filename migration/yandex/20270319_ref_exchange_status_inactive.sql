-- Обмен справочников (20270316_ref_exchange): статус контрагента «Неактивна» вместо «Малых сумм» (решение владельца 10.12.2026,
-- миграции 20270317–20270318). Только база Яндекса: у прежнего портала обмена справочников нет.
--  • osp_private.rx_spec('counterparties'): допустимые статусы — active, inactive, blacklist (limited больше не принимается;
--    книга с «Малыми суммами» читается в портале как «Действующий» — src/utils/refExchange/schemas.js).
--  • osp_private.rx_cp_log: подпись «Неактивна» для журнала контрагента; подпись «Малые суммы» остаётся для прежних значений.
-- Тела функций не переписываются заново: из каталога берётся действующее определение (pg_get_functiondef), в нём заменяется
-- ровно одна строка; не нашлась — миграция отменяется с объяснением (значит, функцию уже меняли — нужна сверка вручную).
-- Права, владелец, SET-параметры и SECURITY функций сохраняются (CREATE OR REPLACE с тем же заголовком). Повтор безопасен:
-- уже заменённая строка пропускается.
DO $rx_inactive$
DECLARE
  v_def text;
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('osp_private.rx_spec(text)',
       '"vals": ["active", "limited", "blacklist"]',
       '"vals": ["active", "inactive", "blacklist"]'),
      ('osp_private.rx_cp_log(uuid,jsonb,jsonb,text,text,text)',
       '''{"active": "Действующий", "limited": "Малые суммы", "blacklist": "Чёрный список"}''',
       '''{"active": "Действующий", "limited": "Малые суммы", "inactive": "Неактивна", "blacklist": "Чёрный список"}''')
    ) AS t(fn, old_text, new_text) LOOP
    v_def := pg_get_functiondef(r.fn::regprocedure);
    IF position(r.new_text IN v_def) > 0 THEN
      CONTINUE;
    END IF;
    IF (length(v_def) - length(replace(v_def, r.old_text, ''))) / length(r.old_text) <> 1 THEN
      RAISE EXCEPTION '20270319: в % не найдена ровно одна строка «%» — функцию меняли после 20270316, сверьте вручную',
        r.fn, r.old_text;
    END IF;
    EXECUTE replace(v_def, r.old_text, r.new_text);
  END LOOP;
END
$rx_inactive$;

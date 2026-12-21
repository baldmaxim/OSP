-- Допуск СУ-10 на связи учётки (этап 3 «Контур.Фокус», план ред. 5, §2 п. 3–4): воркер импорта применяет задание
-- сотрудника, вошедшего через СУ-10, только пока действует его допуск. Раньше отзыв доступа в СУ-10 лишь закрывал сессии
-- (и только при их наличии): понятия «допуска» у связи не было, а задание в очереди живёт дольше сессии.
--
-- Что добавляет к osp_auth.identity_links (только добавляет — связи, пароли, сессии и заявки не трогаются):
--   access_grant          — идентификатор допуска. Задание сотрудника запоминает его при постановке; воркер применяет задание,
--                           только если у связи тот же идентификатор и допуск не закрыт. Любой отзыв и любое восстановление
--                           выдают НОВЫЙ идентификатор: задание, поставленное при прежнем допуске, не оживает после возврата доступа;
--   access_revoked_at     — когда допуск закрыт (NULL — действует). Время берётся под блокировкой строки связи, а не по началу
--                           транзакции: так «закрыт до начала проверки» сравнивается с часами базы без расхождений;
--   access_revoked_reason — код причины (sso_access_revoked, org_denied, org_changed, org_exception_removed), для журнала и разбора.
-- Прежние связи — действующий допуск: у каждой строки свой идентификатор (волатильное значение по умолчанию считается по строке),
-- отзыва нет. Закрывает допуск единый механизм службы (server/osp-api/src/lib/auth/accessGrants.js): сверка группы, перепроверка
-- сессии, отказ организации, снятие исключения; восстанавливает — только вход, начатый после отзыва.
-- Только база Яндекса (связи СУ-10 есть только здесь). Правила по строкам (osp:auth) уже действуют на всю таблицу. Повтор безопасен.
-- ПОРЯДОК ВЫКЛАДКИ: сначала migrate, потом backend или both — новая служба обращается к колонкам; прежняя их не знает и не страдает.

ALTER TABLE osp_auth.identity_links
  ADD COLUMN IF NOT EXISTS access_grant uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS access_revoked_at timestamptz,
  ADD COLUMN IF NOT EXISTS access_revoked_reason text;

-- Допуск закрыт целиком (время и причина вместе) либо действует целиком (оба пусты).
ALTER TABLE osp_auth.identity_links DROP CONSTRAINT IF EXISTS identity_links_access_check;
ALTER TABLE osp_auth.identity_links ADD CONSTRAINT identity_links_access_check CHECK (
  (access_revoked_at IS NULL AND access_revoked_reason IS NULL)
  OR (access_revoked_at IS NOT NULL AND access_revoked_reason IS NOT NULL AND char_length(access_revoked_reason) BETWEEN 1 AND 100));

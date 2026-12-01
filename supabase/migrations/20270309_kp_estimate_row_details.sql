-- Смета КП / ПЗ объекта: состав позиции — ресурсы прямых затрат (просьба пользователя 27.11.2026: «нужно сделать эти
-- детальные данные мат и раб разбивки внутри позиций доступными при нажатии на неё»).
-- kp_estimate_rows.details — список ресурсов строки (мат / раб / суб-мат / суб-раб / комплекты) из файла «прямые затраты» или
-- листа КП с ресурсами. Пишется со строкой в черновик, потом не меняется (триггер kp_estimate_rows_touch). Читается окном строки
-- по одной строке — в общую загрузку таблицы не входит (services/kpEstimate.js ROW_COLUMNS). Права — правила строк таблицы и её
-- права (столбцовых прав у таблицы нет). Без миграции смета работает как раньше. Только добавление, повтор безопасен.
-- Требует 20270215_kp_estimate. База нового портала — migration/yandex/20270309_kp_estimate_row_details.sql (то же самое).

ALTER TABLE public.kp_estimate_rows ADD COLUMN IF NOT EXISTS details jsonb;
ALTER TABLE public.kp_estimate_rows DROP CONSTRAINT IF EXISTS kp_estimate_rows_details_check;
ALTER TABLE public.kp_estimate_rows ADD CONSTRAINT kp_estimate_rows_details_check
  CHECK (details IS NULL OR jsonb_typeof(details) = 'array');
COMMENT ON COLUMN public.kp_estimate_rows.details IS
  'Состав строки сметы КП / ПЗ: ресурсы прямых затрат (t — тип, n — наименование, u — ед. изм., q — кол-во, p — цена, s — сумма, m — осн/вспом, k — коэфф. расхода, dl — доставка за ед., note, url). Читается окном строки';

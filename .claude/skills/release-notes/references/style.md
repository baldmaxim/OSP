# Release entry style reference

## Vocabulary

Words as on screen and as users say them. A screen caption in quotes is a quote and always allowed: окно «Синхронизация
запущена», кнопка «Фильтр».

### Generic (any product)

| Don't write | Write |
|---|---|
| миграция, сервер, стенд, транзакция, блокировка, кеш, воркер, рендер, эндпоинт, деплой, рефакторинг | what the user saw or can do now |
| коды ответов (409, 500), исключение, стек | the message as a quote: «Ошибка сервера», or what happens now |
| тост, модалка, дропдаун, тултип | уведомление, окно, список, подсказка — or the caption as on screen |
| тег, бейдж, ярлык | метка (or the word the screen uses) |
| флаг, рубильник, фича | what the user can switch, by its on-screen caption — or nothing, if it is hidden |
| перерисовывается, перерисовка | what is seen: «список не загружается заново», «строка обновляется сразу» |
| закреплённая шапка, горизонтальная прокрутка, по ширине содержимого | «заголовки колонок остаются на месте при прокрутке», «таблица помещается по ширине экрана», «колонки подстраиваются под текст» |
| счётчик | число на вкладке, число строк |
| легенда | пояснение к цветам |
| внешняя система, интеграция | the system's name as on screen |
| снимок, поколение, синхронизация, контур | the meaning: «данные на момент выгрузки»; the word itself only as part of a quoted caption |
| волна, задача Т5, судья, ревью | nothing — the reader doesn't need the development process |

### Project vocabulary

Grows as reviews and judges find terms; an automated jargon check, once the version history has one, gets the clearly
forbidden words too.

| Don't write | Write |
|---|---|
| osp-api, шлюз, PostgREST, Supabase, база Яндекса, RLS, новый/прежний портал | what the user saw or can do now |
| охват объектов, scope | «объекты, к которым у вас есть доступ» |
| ключи ролей и разделов (`engineer`, `rates_registry`, …) | the role or section as on screen: «Инженер ОСП», раздел «Реестр расценок» |
| право edit / view | «право на правку» / «право на просмотр» раздела — as in the rights screen |
| обход, копия сметы, синхронизация с EstiMat / Larix / SIGNAL | what appeared on screen and from where, by the caption the screen uses |
| шаблон файла, разбор, парсер xlsx | «загрузка файла», «книга Excel», the button caption |

Don't confuse:
- «Тендеры» (the employee menu) and «Тендеры на материалы» — two menu sections; in the contractor's cabinet the menu
  item «Тендеры» is a third place: «Кабинет подрядчика › Тендеры».
- «Контрагенты» — the card of organizations under «Общая информация»; «Подрядчик» — the role and the person working in
  «Кабинет подрядчика».
- «ДП» and «ДС» — different documents: a request «Заявка на заключение ДП» is not «Заявка на ДС»; the menu section is
  «Договоры и ДС».
- «Версии ВОР» — a feature of tenders; a portal release is a different thing.

Users' own language — write as is, don't expand: ВОР, РД, КП, ПЗ, ДП, ДС, ПСДЦ, БСМ, ГПР, ДГП, ТЗ, ОСП, СУ-10,
«Смета КП / ПЗ», «Сводные КП».

## Samples

Good — one observable change, the place given separately, UI names quoted, the limit with numbers:

```text
Новое · Заявки › Окно заявки:
Заявку больше нельзя отправить без срока поставки: одна дата на всю заявку или своя дата у позиции в колонке
«График». Срок выбирается от сегодняшнего дня до года вперёд

Улучшено · Карточка заявки:
Колонка «Сверх сметы» показывает, сколько добавила сама заявка. У отменённой и отклонённой заявки вместо числа —
прочерк с подсказкой, почему
```

Bad → good:
- «узкая колонка «Материал» с переносом наименования и тегов» — a fragment with no "what happens now", plus jargon.
  Good: «Колонка «Материал» стала уже, поэтому на экране ноутбука таблица чаще помещается по ширине. Длинные
  наименования и метки переносятся на новую строку, а не наезжают на соседнюю колонку».
- «уточнены подсказки о типе закупки» — an empty item. Good: «Подсказки больше не предлагают заявителю выбрать тип
  закупки — его назначает экономист».
- «исправлена ошибка приёма файла» — the breakage instead of the behavior. Good: «Файл, выгруженный прежней версией,
  теперь принимается целиком».
- «добавлено поле delivery_date и проверка в API» — internal names and no user meaning. Good: the first sample above.

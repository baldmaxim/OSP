# Release notes profile: ОСП — портал отдела сопровождения подрядчиков

> **STATUS — inactive (owner's debt, 2026-12-08).** The project keeps no user-facing version history yet; the owner
> will introduce it soon. The sections marked «DEBT» still hold `<FILL` markers on purpose:
> `grep -n '<FILL' .claude/skills/release-notes/references/project-profile.md` lists exactly what is left.
> While any `<FILL` remains, the skill writes no entry and bumps no version: say that the version history is not set
> up yet (card «Навыки critique-loop, orchestrate-release, release-notes…» in `.local/tasks.md`) and stop. The
> orchestrator's release goes on without an entry.
>
> When the history is introduced: fill the DEBT sections from the code (file, its type, its test), remove this
> status block, add to `CLAUDE.md` «Запись в историю версий пишется только навыком `release-notes`», and update
> step 2 of the release procedure in `.claude/skills/orchestrate-release/references/project-profile.md`.

## Changelog — DEBT

- File: `<FILL: e.g. CHANGELOG.md | src/changelog.js — owner's choice when the history is introduced>`.
- Where users see it: `<FILL: e.g. the «История версий» window in the portal | nowhere — repo only>`.
- Entry language: Russian; quote style for UI names: «ёлочки».
- New entries go: `<FILL: at the start of the array / at the top of the file>`.

## Readers

People who work in the portal, in their own words:
- employees of ОСП and the construction company — the roles on screen: «Инженер ОСП», «Экономист ОСП», «Юрист ОСП»,
  «Руководитель строительства», «Администратор»;
- contractors (role «Подрядчик») in «Кабинет подрядчика».

They know their work — objects, tenders, ВОР and РД, КП, contracts and ДС, requests, rates — and the portal's screens
by their captions. They don't know the code, routes, the database, the API, the gateway, the two portals' migration,
task and stage names.

## Entry format — DEBT

```text
<FILL: the exact shape with field names — the default from the skill template, or the shape of the code the history
window reads>
```

- Kinds mapping: New → `<FILL>`, Improved → `<FILL>`, Fixed → `<FILL>`; how they show on screen: `<FILL: colors,
  labels>`.
- Top-level places (employee menu, `src/components/Sidebar.jsx`): «Общая информация», «Задачи», «Тендеры»,
  «Тендеры на материалы», «ВОРы и РД», «Договоры и ДС», «Реестр расценок», «Отчёты», «Администрирование»; for
  contractors — «Кабинет подрядчика» (its menu item is also called «Тендеры» — write «Кабинет подрядчика › Тендеры»,
  never bare «Тендеры»); common to all screens — «Весь портал». Under «Общая информация» the next element is its
  card as on screen: «Объекты», «Сотрудники СУ-10», «Контрагенты», «Документы», «Отделы»
  (`src/pages/GeneralInfoPage.jsx`). No constant for this list in code yet.
- Shared places (windows opened from several sections): none listed yet — add one when a judge finds it, named as on
  screen.
- Length limits: text ≤ 400 chars, ≤ 7 items.

Default format from the skill template — the owner picks it or names another:

```markdown
## 1.04 — 2026-12-08 — Раздел: что

- Новое · Раздел › Окно: что появилось и что теперь происходит
- Улучшено · Раздел › Вкладка: что стало удобнее и в чём именно
- Исправлено · Раздел: как теперь ведёт себя правильно
```

## Version — DEBT

- Scheme: `<FILL: e.g. previous + 0.01, two decimals, the first entry 1.00 | SemVer>`.
- Current version is read from: `<FILL: the first entry of the changelog on fresh origin/main>`.
- Other version-like values that must NOT be confused with it: the build ID `__BUILD_ID__` / `dist/version.json` (the
  «update available» prompt `src/components/UpdatePrompt.jsx`, telemetry `report_client_version`) — set by the build;
  `"version": "0.0.0"` in `package.json` — not the release version; the EstiMat API version
  (`tests/osp-api/fixtures/estimat-openapi-<версия>.json`); «Версии ВОР» — a product feature, not a release.

## Automated checks — DEBT

- `<FILL: test file and what it enforces (repeated number, order of numbers and dates, kinds, places, length,
  forbidden jargon) — or "none; check by eye">`.
- Command: `<FILL: how to run only this check>`.

## Commit block — DEBT

`<FILL: yes — the commit that adds the entry repeats it as a «Изменения (<version> — <title>):» block | no>`.
Technical commits (no visible change) carry no block and no entry.

## Task tracker

- Where tasks and their leftovers live: `.local/tasks.md` — card line «Хвосты»; `[владелец]` marks the owner's action.
- Marker that a task needs no entry: none yet — a task whose changes are invisible to users (tests, checks, deploy,
  docs) simply gets no entry.

## Feature switches

osp-api env switches (`server/osp-api/src/config.js`: `ESTIMAT_SYNC`, `LARIX_SYNC`, `SIGNAL_SYNC`, `SIGNAL_UPLOAD` and
the like) and features waiting for a migration not yet applied on prod. Their prod state is not in the repository: a
feature behind one counts as switched off — stays out of the entry — until the owner confirms it is on.

## Historical entries

None: the history starts with its first entry. No archive of originals.

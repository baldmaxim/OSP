---
name: release-notes
description: Release entry in the project's user-facing version history (changelog) — title and «Новое / Улучшено / Исправлено» items written for the product's users, verified against the release diff. Use when a wave or task group with user-visible changes merges into the main branch; to add or extend an entry or bump the version («запись выпуска», «история версий», «повысить версию», "release notes", "changelog entry", "bump the version"); when rewriting historical entries.
---

# Release entry in the version history

You write a release entry for the people who use the product, not the ones who build it. The entry retells what was
done in this reader's words and language; it is never derived from commit titles.

Project specifics — the changelog file and entry format, the reader, places, version scheme, automated checks, the
commit block — are in `references/project-profile.md`. Read it first. Vocabulary and samples —
`references/style.md`; read it when a wording or a term is in doubt.

## Read before starting

1. The release diff — all commits of the wave or task group — and their commit messages. Write about what was done,
   not what was planned. **A commit message is a hint where to look, not proof**: every claim of the entry is
   checked against the diff's code. Numbers from a commit message, a migration header or a test-database measurement
   never go into the entry.
2. The release's task cards or tickets (tracker — in the profile). Whatever is listed as left to do is not done —
   don't promise it. A task marked "no release entry needed" stays out of the entry.
3. The top two or three entries of the changelog — tone and length; if needed, the samples in the style reference.
4. For the number: fresh origin (`git fetch`), `git worktree list`, tasks in progress — is there a parallel branch
   that will merge first and take the number?
5. **What it was like before the release** — the code before the commit: `git show <commit>^:<file>`. Before every
   «теперь», «появилась», «больше не» ("now", "new", "no longer"), check that it really wasn't there before. The most
   common entry error is announcing as new what already existed.

## What goes into a release

- **A release is a wave or task group** brought to a merge into the main branch, not a commit. Intermediate commits
  of a wave don't bump the version or add an entry. The entry is added by one of the wave's last commits; a lone task
  outside a wave is its own group.
- The release isn't pushed yet and a new edit joined it → extend its entry, don't start a new one.
- The entry holds only what the user sees or feels after rollout: new or changed UI behavior, fields, buttons,
  columns, filters, rights and section availability, texts and messages, a fixed bug the user could see, a noticeable
  speedup.
- Excluded: code rework without behavior change, DB schema and API with no visible effect, tests, checks, logging,
  build, dependencies, deploy, rules, documentation. A feature behind a switched-off feature switch (an integration
  not yet configured, a disabled setting) is excluded — the release that turns it on writes about it.
- Nothing visible → no entry, the version doesn't change. Placeholders like «Технические улучшения и исправления»
  ("Technical improvements and fixes") are forbidden.

## Number and date

- The version scheme is in the profile (e.g. previous + 0.01, or SemVer). The base is always the **latest entry of
  fresh origin's main branch**, never a local copy.
- **The number is taken at merge into the main branch, not at the start of work.** A parallel branch merged earlier
  takes the number. A conflict in the changelog on merge → leave the other entry as is, put yours above it and
  renumber. Re-check before `git add`.
- Date — the merge day, `YYYY-MM-DD`.
- The profile names the automated check that catches a repeated number and a number or date out of order; no such
  check → verify the order by eye and suggest adding one.

## Title

- Names the release topic, not the date: «Заявки: обязательный срок поставки», «Приём файлов прежних выгрузок».
- 3–9 words, no trailing period. Form «Раздел: что» ("Section: what") or a short statement. A wave across several
  sections → a common topic, not a list of sections.

## Items

Kind — exactly one of three (the profile maps them onto the format):
- **New** («Новое») — something appeared that wasn't there — a button, tab, column, filter, export, required field;
- **Improved** («Улучшено») — something existing became more convenient, clearer, broader, faster;
- **Fixed** («Исправлено») — stopped behaving wrongly.

Edge cases: appeared for the first time → New, even if small (a marker, a history record, a warning); existed but
changed → Improved; a display error (a dash instead of a date, «Invalid Date», a truncated number) → Fixed.

Order: New → Improved → Fixed; within a kind, most noticeable first.

Place — where the user will see it:
- the first element is a top-level section of the product's menu (the list is in the profile) or «Весь портал» /
  "Everywhere" for something common to all screens;
- **a window or screen part shared by several sections** narrows to the window itself, without a section (the
  profile lists such shared places, if the format enforces it);
- then, if needed, one or two refinements — tab, window, column, named as on screen;
- behavior differs between sections → two items, each with its own section.

Text:
- one observable change: what happens now → if needed, one consequence, boundary, or what did NOT change
  («прежние файлы по-прежнему не принимаются»). The place is already given — don't repeat it in the text;
- UI names — exactly as on screen, in the project's quote style (Russian: «ёлочки»): кнопка «Отправить», колонка
  «Заявлено». Only what the eye sees: an icon button's hidden caption and the titles of a hidden header row are not
  on-screen text. An icon without a caption → «значок с подсказкой «…»» ("the icon with the tooltip "…"");
- compare with before: «теперь», «появилась», «больше не», «вместо … — …». No development history, no reasons for
  decisions;
- a fix is described as the correct behavior, not the breakage: «заявка больше не застревает после согласования»,
  not «исправлена ошибка назначения типа»;
- limits — honestly and with numbers: «от сегодняшнего дня до года вперёд», «кроме отменённых заявок»;
- a one-time data backfill at rollout — past tense, with the condition and what the user will see: «у заказов,
  созданных до выпуска, проставлен …». No result on screen → don't write it; a backfill run by hand whose run on prod
  is unknown → don't promise it;
- one or two sentences, usually 150–350 characters, no trailing period (hard limit — 400, unless the profile sets
  another).

Usually 2–6 items; more than seven is not allowed — split the release or merge small items of one window.

Forbidden in items and the title:
- names of files, tables, fields, status codes and server response codes, routes, migrations, task and wave numbers;
- development jargon — only words the user sees on screen or says themselves (vocabulary in the style reference);
- promising what isn't in the diff, what is still left to do, or what is hidden behind a switched-off feature switch;
- empty items: «уточнены подсказки», «доработан интерфейс», «мелкие исправления» ("improved hints", "UI polish",
  "minor fixes"). Wrote «уточнён», «улучшен», «доработан» → name what exactly happens now;
- surnames, phone numbers, emails;
- in Russian text — straight double quotes; only «ёлочки».

## Format

The entry's shape, its place in the file (usually at the start) and the field names — in the profile. The body of the
commit that adds the entry repeats it as a block, if the profile asks for it (in the project's commit language):

```
Изменения (<version> — <title>):
- Новое · Раздел › Окно: …
- Улучшено · Раздел › Вкладка: …
- Исправлено · Раздел: …
```

A commit without user-visible changes has no block — the gist is in the commit title and description. If the
project has a separate build identifier (for an "update available" banner or cache busting), the release version
doesn't replace it: intermediate commits without a version bump break nothing.

## Rewriting historical entries

Only when asked. Source — the version's commit (the earliest that introduced the number:
`git log -G"<version pattern>" -- <changelog file>`), its message and diff; the old text is only a hint what to look
for. Don't invent: what isn't visible in the diff isn't in the item — fewer items beat a guess. Don't split a
historical version: more than seven changes → merge small ones of one window. An old enumeration line is not one item:
break it down by window and kind. If the project keeps the originals (an archive for before → after comparison), the
profile says how; never edit the originals.

## Judge review

A **wave's** release entry is checked before the commit by a separate judge — a subagent that didn't write the
entry. It gets the entry, the wave diff and this skill, not the writer's reasoning. It checks every claim against the
diff (invented, lost, kind, place, vocabulary, clarity, novelty against the code before the commit) and fixes things
itself; it doesn't trust the writer. In practice judges corrected almost half of the entries in a large rewrite,
including invented claims — almost all came from commit and migration descriptions. A lone task → the self-check
below, on the same points.

## Self-check

- Would a user of the product (the readers named in the profile) understand each item without knowing the task?
- Is every claim confirmed by code, not by a commit message? Every «теперь» / "now" — by the code before the commit?
- Does every item have a place and "what happens now"?
- Is there an item not visible on screen after rollout, or undone work from the task's leftovers?
- Any «уточнены», «улучшены», «доработаны» ("improved", "polished") without saying what exactly?
- Is the kind right: appeared → New, became more convenient → Improved, stopped erring → Fixed?
- The number is fresh origin's latest + the profile's step; the changelog check (if any) is green.

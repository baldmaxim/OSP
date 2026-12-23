# Project profile: ОСП — портал отдела сопровождения подрядчиков (`/root/projects/OSP_clone`)

Source of rules — `CLAUDE.md` (sections «Коммит, пуш, выкатка», «Перед изменениями», «Обязательные ограничения
архитектуры», «Команды», «Готовность задачи», «Журнал задач», «Сессии — одна сессия на этап») and `.claude/rules/*.md`
(loaded by path). Topic references — `docs/claude-reference/00-index.md`, open only the needed topic; UI —
`docs/UI_GUIDELINES.md`. This profile maps them onto the orchestration. On a mismatch the project's instructions win —
except the exceptions named in «Deliberate exceptions».

Facts below were checked on 2026-12-08; recheck a fact before a decision rests on it.

## Language

- What the project keeps (commit messages, code comments, test names, UI texts, notes, memory, the orchestration log):
  Russian.
- Talking to the owner, reports, questions: Russian.
- Domain terms that stay as they are: system names (EstiMat, Larix, SIGNAL, Keycloak, Supabase, PostgREST, osp-api)
  and the users' abbreviations (ВОР, РД, КП, ПЗ, ДП, ДС, ПСДЦ, БСМ, ГПР, ДГП, ТЗ).

## Deliberate exceptions

Owner's decisions of 2026-12-08:
- **One session — one stage** («Сессии — одна сессия на этап») doesn't apply inside this skill: the orchestrator runs
  every stage from the plan to the release in one session. A handoff is still written when the session stops before
  the release — in the project's format: `npm run handoff:state -- <тема>` → `.local/handoff-<тема>-<YYYY-MM-DD>.md`,
  every «Заполнить» section filled, the card's «Передача» line updated.
- **Peer poll** («Коммит, пуш, выкатка»): commits to the task branch inside the task's own worktree need no poll. The
  poll stays mandatory, exactly as CLAUDE.md says, before: a commit in the main checkout, the fast-forward of `main` in
  the main checkout, a push, a deploy.

## Repository and workplaces

- Main branch: `main`; origin: GitHub (`git remote -v`).
- Remote CI: absent (no `.github/workflows`) — every gate is local.
- Git hooks: `scripts/git-hooks/pre-push` — lint, check:transport, `npm run test:api`,
  `tests/db/signal-migration.test.mjs` (no PostgreSQL → that test is skipped with a warning and the push goes on).
  Install: `npm run hooks:install`; active when `git config core.hooksPath` prints `scripts/git-hooks`. **Not active in
  this clone on 2026-12-08** → before a push the integrator runs `bash scripts/git-hooks/pre-push` explicitly, from the
  worktree root.
- Task worktree: `git -C /root/projects/OSP_clone fetch origin && git -C /root/projects/OSP_clone worktree add -b
  feature/<topic> /root/projects/OSP_clone-<topic> origin/main`. Location: a sibling directory
  `/root/projects/OSP_clone-<topic>` (the machine's convention `<project>-<topic>`).
- Dependencies in a new worktree — links to the main tree (checked 2026-12-08: lint, check:transport, an osp-api test,
  a Vite + Chromium test and a Docker DB test pass from such a worktree):

  ```bash
  W=/root/projects/OSP_clone-<topic>; M=/root/projects/OSP_clone
  for d in node_modules server/osp-api/node_modules; do [ -e "$W/$d" ] || ln -sn "$M/$d" "$W/$d"; done
  ```

  - `.gitignore` has `node_modules/` (directories only) → the links show as untracked `?? node_modules`; never
    `git add -A` / `git add .`.
  - Vite dev-server tests (`tests/tender`, `tests/release`, `tests/psdc` UI) write the pre-bundle cache into
    `node_modules/.vite` — through the link that is the main tree's cache: never run Vite tests in two trees at once.
  - Removing: `rm "$W/node_modules" "$W/server/osp-api/node_modules"` (no trailing slash — that removes the link, not
    the shared directory), then `git worktree remove "$W"`.

  Coders with `isolation: "worktree"` get a bare worktree — the same setup goes into their brief, before any check.
- Adding a dependency: in the worktree first remove the link (as above), then `npm ci` and `npm install <pkg>` there
  (root) or `npm ci --prefix server/osp-api` / `npm install --prefix server/osp-api <pkg>` (API). Both lockfiles are
  `lockfileVersion: 3`; `xlsx` comes from `vendor/xlsx-0.20.3.tgz` — keep it so.
- Machine resources: 8 cores, 11 GB RAM (about 3 GB free on 2026-12-08), ~30 other projects and their sessions and
  Docker containers on the same machine. Heavy runs — `test:tender`, `test:psdc`, `test:db`, `test:deploy`,
  `test:release`, Docker DB tests — one at a time, after `free -g`.

Proven defaults:
- **Shared tree.** Other sessions work in the main checkout with uncommitted edits — never `git checkout` /
  `git switch` there: it moves HEAD for them too. Allowed there: `git fetch`, `git worktree add`,
  `git branch <name> <commit>` and the final fast-forward (after the poll).
- **`git stash` is shared by all worktrees** (`refs/stash` lives in the common `.git`) — don't use it; copy files to
  the session folder instead.
- **Out-of-memory kills look like test failures.** A test file killed by a signal while all its cases passed →
  memory, not a regression: check the system log, rerun the file alone. Before heavy runs — check free memory; heavy
  runs never in parallel.
- **Links into shared directories:** create a link only if the target doesn't exist (`[ -e "$dst" ] || ln -sn "$src"
  "$dst"`): `ln -s` into an existing directory link lands inside the shared directory.

## Checks

Chosen by the touched area (all commands — from the worktree root; output of long runs — into the session folder):

| Area | Checks |
|---|---|
| docs, instructions, `.claude/`, `.local/` | none |
| UI: `src/pages`, `src/components`, `src/styles` | basic + the `tests/tender/*` / `tests/release/*` files covering the screen + `npm run build` |
| `src/api`, `src/services`, `src/contexts` | basic + tests of the module's area |
| `src/utils` file listed in `scripts/sync-osp-api-shared.mjs` | `node scripts/sync-osp-api-shared.mjs`, then basic + `tests/osp-api/shared-sync.test.mjs` + the API tests using it |
| `server/osp-api` | basic + `node --test tests/osp-api/<file>` + `tests/osp-api/access.test.mjs` |
| SQL: `supabase/`, `migration/` | basic + the `tests/db/*`, `tests/backup/*`, `tests/supply/*`, `tests/psdc/*` files reading the changed tables |
| supply pricing, contracts, ПСДЦ | basic + `tests/supply/*` / `npm run test:contracts` / `tests/psdc/*` |
| `deploy/`, `scripts/deploy-server.sh`, Docker | basic + the `tests/deploy/*` files touched |

A mixed change takes the stricter set.

**Basic (every stage):**

```text
npm run lint                                    — ESLint, whole repo, --max-warnings 0, ~10 s
npm run check:transport                         — server access only via src/api/, ~1 s
node scripts/sync-osp-api-shared.mjs --check    — osp-api copies of src/utils are current, <1 s
npm run build                                   — UI stages only, ~16 s (writes dist/, gitignored)
```

No type checker and no formatter in the project.

**Specialized (every stage):**

```text
node --test tests/<раздел>/<имя>.test.mjs …     — the stage's targeted files
node --test tests/osp-api/access.test.mjs       — routes and rights vs baseline, ~4 s: the fast structural gate for any server change
```

Test environment:
- PostgreSQL: only the `psql` 17 client is installed, no server binaries → DB tests start PostgreSQL in Docker
  (`postgres:17-alpine`, cached); force with `PG_TEST_MODE=docker`.
- Chromium: Playwright 1.60's own browser is not downloaded → UI tests need
  `PSDC_BROWSER=/root/.cache/ms-playwright/chromium-1148/chrome-linux/chrome`; without it they are skipped.
- **A skip is not a pass.** Read `# skipped N` (and `# SKIP` lines) in the output; a skipped file is reported as not
  checked, with the reason.
- `tests/db/rights-baseline.test.mjs`, `tests/db/gateway-allow.test.mjs` and `node scripts/build-db-allow.mjs` need
  the verified prod copy (`migration/backup/restore-copy.sh`). The copy holds real data and is the owner's → none on
  the machine: report as not checked.

- A targeted set always gets the fast structural gate and the tests that read the changed tables, modules or
  contracts. Proven default: a targeted set alone once missed a dozen failures that only the gate and neighbouring
  tests caught.
- What a kind of change owes the tests: CLAUDE.md «Перед изменениями», «Обязательные ограничения архитектуры» and the
  `.claude/rules/*.md` file of the area (frontend, api-transport, backend-security, database-migrations,
  files-and-downloads, supply-pricing). The brief names the ones the stage touches; the coder reads them before editing.
- Snapshots and generated files — regenerated on purpose by their command, the diff explained in the stage report;
  never edited or merged by hand:
  - `tests/osp-api/baseline/access.json`, `routes.json` — `UPDATE_BASELINE=1 npm run test:api`; any diff is an access
    change — the orchestrator's decision with a reason in the log;
  - `tests/db/baseline/rights.json` — `UPDATE_BASELINE=1 npm run test:db`, only after a new prod copy and with an
    empty `tests/db/baseline/candidate-migrations.txt`;
  - `server/osp-api/src/shared/*` — `node scripts/sync-osp-api-shared.mjs` (edit the originals in `src/utils`);
  - `server/osp-api/src/data/allow.json` — `node scripts/build-db-allow.mjs` (prod copy + `-- osp:allow` lines of
    `migration/yandex`);
  - `tests/osp-api/fixtures/estimat-openapi-<версия>.json` — `node scripts/estimat-openapi-digest.mjs <spec>`.
- Exception lists — they only shrink; widening is an access decision (CLAUDE.md), never a way to green: the owner's
  question, or the orchestrator's decision with a written reason in the log when the plan approved it explicitly.
  `server/osp-api/src/data/allow.json`, `db-sections.json`, `allow-contractor.json`, `allow-self-contractor.json`;
  `server/osp-api/src/open-routes.js`; `tests/db/baseline/approved-fixes.json`, `candidate-migrations.txt`. A new
  check rule gets a self-check on a known-bad sample: a check that can't fail looks the same as one with nothing to
  find.

**Full run:** on the owner's instruction. Mandatory before every push — the pre-push hook's checks (see «Git hooks»).

```text
npm run lint
npm run test:api          — npm ci --prefix server/osp-api first, if needed
npm run test:contracts
npm run test:supply       — PostgreSQL
npm run test:tender       — Chromium; part PostgreSQL/Docker
npm run test:psdc         — PostgreSQL + Chromium
npm run test:release
npm run test:db           — prod copy
npm run test:backup
npm run test:deploy       — Docker
```

Durations of the full sets were not measured (2026-12-08) — run them one after another, never in parallel, each
output into its own file in the session folder. No dead-code tool and no result cache in the project.
Waiting for a background run — by PID (`cmd & PID=$!; while kill -0 $PID …`) or by its result file, never
`pgrep -f`.

**Before release** (any release that changes `src/`, `public/`, `index.html`, `vite.config.*` or `deploy/docker/web`):

```text
npm run build             — ~16 s
npm run test:release      — the built site in a real browser: CSP, OCR, service worker, roles (Chromium)
```

No dependency audit in the project. A check that couldn't be run is named as such in the final report, never called
passed.

## Release procedure

Release = the task's commits pushed to `origin/main`. Running the skill "to release" is already the decision to push;
the peer poll right before the push still applies (CLAUDE.md). Deploy to prod (`deploy/docker/README.md`,
`migration/CUTOVER.md`: usually `migrate` → `both`) is always the owner's.

1. **Rebase.** In the worktree: `git fetch origin`; rebase the task branch onto `origin/main`. Conflicts:
   - snapshots and generated files — take origin's side, then regenerate by their command on the rebased tree;
   - migrations — a name collision (`ГГГГММДД_что_делает`) → rename your own (never applied on prod before the
     release) together with its set: `migration/yandex/<имя>.sql` and `.check.sql`, `migration/backup/checks/`,
     `migration/rollback/<имя>_rollback.sql`, the `supabase/migrations/` variant; search the references by the name
     stem, not only by the date;
   - version constants — none: the build ID (`__BUILD_ID__`, `dist/version.json`) is set by the build.

   After the rebase — dependency changes check, basic and specialized checks. A rebase without text conflicts can
   still break against new rules or checks that came from origin.
2. **Release entry** — none for now: the project has no user-facing version history yet (owner, 2026-12-08: debt, the
   system comes soon). Once `.claude/skills/release-notes/references/project-profile.md` has no `<FILL` left — only
   through the `release-notes` skill.
3. **Full run** on the final commit if the owner ordered it, and «Before release» if it applies. Red → the coder
   fixes; check — the failed files + the fast gate, then the full run again on the new SHA.
4. **Push.**
   - `git fetch origin` again: origin moved → back to step 1 (the runs of the old SHA are dead).
   - Pre-push checks: `bash scripts/git-hooks/pre-push` if the hook isn't active.
   - Peer poll per CLAUDE.md — operation (push + fast-forward of the main checkout), branch, commits and files.
     `~/.claude/bin/project-peers` is missing on this machine (2026-12-08): a missing tool is not an empty output →
     ask the owner (AskUserQuestion) whether to push without a poll; no answer → no push.
   - `git push origin feature/<topic>:main`. No `--no-verify`, no force-push. Rejected → step 1.
5. **Main checkout.** `git -C /root/projects/OSP_clone fetch origin && git -C /root/projects/OSP_clone merge --ff-only
   origin/main` — only if its `main` isn't ahead of origin, covered by the poll of step 4; never checkout. It refuses
   when others' uncommitted edits touch the same files → leave it, tell the owner.
6. **Report and cleanup.** `git log -1 origin/main`; a line «в main: <SHA>, запушено в origin» in the log. The task
   worktree is removed only clean and merged (links first, see «Dependencies»); temporary Docker containers stopped.

## Commits

- Isolated: `git add` by file, never `-A` / `.` (a tree with others' edits, the `node_modules` links); before
  committing, compare `git diff --cached` with the edits actually made.
- Message format: Russian, no conventional-commit prefixes. Title — an infinitive phrase («Добавить …», «Обновить …»)
  or «Раздел: что»; body — a dash list of what changed and why, wrapped; trailers — the attribution lines the session
  is told to use.
- Proven default: the message goes through a file — a heredoc with `'EOF'` into the session folder, then
  `git commit -F <file>`. Quotes inside `-m "…"` break the string, and what is staged slips into the next commit.
  After a series — `git show --stat HEAD`.
- Technical commits (tests, checks, instructions; no behavior change): no release entry; pushed by the same procedure
  — poll and pre-push checks.

## Migrations

- Two lines: `migration/yandex/` (the new portal, Yandex DB) and `supabase/migrations/` (the old portal); keep both
  unless the plan says «только Яндекс». Rules — `migration/yandex/README.md`, `.claude/rules/database-migrations.md`.
- Name `ГГГГММДД_что_делает.sql`; dates run ahead of the calendar (they are a sequence, not the day of writing): take
  the next one after the latest name in both directories — list them right before creating the file, again before the
  commit and after every rebase. A file's presence doesn't mean it is applied on prod.
- A set: the migration, `<имя>.check.sql` (`OK …` / `FAIL …` rows), `migration/backup/checks/<имя>.sql`,
  `migration/rollback/<имя>_rollback.sql`, targeted tests in `tests/db/`.
- Format: plain SQL, no `BEGIN` / `COMMIT` / `ROLLBACK` (`migrate.sh` sets the transaction), no psql commands, no
  `CONCURRENTLY`, no Supabase roles; repeat-safe where easy (`IF NOT EXISTS`, `DROP … IF EXISTS`); data changes
  checked before/after in `.check.sql`.
- A new table, view or function reaches the portal only via `-- osp:allow …` lines → `node scripts/build-db-allow.mjs`
  → `tests/db/gateway-allow.test.mjs` — an access decision (see «Exception lists»).
- The deploy applies them (`migrate`, then `backend` or `both`) — the owner's.
- Parallel stages: the schema contract (tables, columns, migration names, core API) is fixed in the log before they
  start.

## Task card, log, briefs

- Task tracker: `.local/tasks.md`, format and rules — CLAUDE.md «Журнал задач»: a card «в работе» at the start of
  «В работе» when the task starts; «Правка», «Хвосты», «Очистка» updated along the way; commit hashes after commits;
  at the end «готово <дата>» with what, where and how checked, the card moved to the start of «Готово». A shared file
  edited by several sessions — targeted insertion with a guard (count of `### [` cards before and after, size not
  shrinking), never a rewrite.
- Orchestration log — `.local/orchestration-<topic>-<YYYY-MM-DD>.md`, in Russian, linked from the card.
- Paths in briefs are absolute: a shell variable from an earlier Bash call is empty in the agent's shell, and
  `$DIR/file` lands in the root of the file system.
- Subagents write no report files: the report is text, the orchestrator saves what it needs.
- What needs the owner's action (prod check, deploy, prod copy, samples, secrets) → the card's «Хвосты» with
  `[владелец]` and the «за владельцем» list of the final report.

## Constraints that break the gates most often

- Server access only through `src/api/`; no Supabase client or `@supabase/*` import in pages and services
  (`npm run check:transport`).
- PostgREST returns at most 1000 rows even with `.limit(5000)`: `fetchAllRows` / `fetchAllRowsParallel` from
  `src/utils/fetchAllRows.js`, stable order ending with `id`, `chunkList` for long `.in()`.
- Rights live on the server and in the DB, not in hidden buttons or `RoleContext`. A new osp-api route: `config.access`
  and zod validation; open routes only in `server/osp-api/src/open-routes.js`; the access baseline diff is reviewed.
- A shared `src/utils` module changed without `node scripts/sync-osp-api-shared.mjs` → `shared-sync` test fails.
- Files: `src/api/` and `src/services/s3.js`; downloads via `downloadS3File` (`src/components/FileDownload.jsx`), never
  `window.open` or a new tab.
- UI: `docs/UI_GUIDELINES.md` first — pages have their own dense variants; Russian captions, phone width, no edit
  actions without rights; check a direct link / F5.
- No secrets, prod dumps, real names or phones from the DB in git, fixtures or examples.

## Modes set by the task

The task prompt may switch the orchestration into a mode the owner used before; then follow it over the skill's
defaults. Examples:
- **Shared-tree mode** (used for OSP SIGNAL, 2026-11): no worktree and no commits by executors — they work in the main
  checkout on disjoint files owned per brief; shared files (`package.json`, stands, fakes) are edited by their owner
  only, the others send the needed edit in the report.
- **Speed mode:** no judging between stages; at the end two independent Opus judges in parallel on the whole branch,
  then fixes by Sonnet; Haiku for routine.
- **Night window:** no questions to the owner until the release; a fork that can't be settled → recorded as an
  owner's debt with the chosen default, the work goes on. The push still needs the peer poll.

## Talking to the owner

- Everything for the owner — in Russian.
- Forks — AskUserQuestion in rounds of 3–4 questions, the recommended option first, consequences in the description,
  every question self-contained. Choosing a solution path — first the analysis in plain words as a separate answer,
  then the survey on what is left.

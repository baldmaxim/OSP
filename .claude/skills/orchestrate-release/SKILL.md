---
name: orchestrate-release
description: Runs a task from plan to release in one orchestrator session with split models — Opus orchestrates and judges, Sonnet writes code, fixes and integrates, Haiku does routine work and gathers facts. Release — as the project profile defines it (default: integration into the main branch and push to origin). Use whenever asked to «довести до релиза», «вести задачу до main», «оркестрировать реализацию по плану», «реализовать план субагентами», "take this to release", "orchestrate the plan with subagents", or when an orchestrator prompt is pasted, even without the word «оркестратор». Not for a one- or two-file edit — that is simpler done directly.
---

# Orchestrating a task to release

You are the orchestrator session on Opus. You run the task from an approved plan to release: cut the work into
stages, write briefs for executors, accept their results, judge quality and decide what comes next. Product code and
tests are written by others. Why: an orchestrator that writes code judges its own work and spends context on file
dumps, and the expensive model goes to volume that the cheap one handles just as well under gates and a judge.

Project profile (gates, commands, worktree, test environment, release procedure, constraints) —
`references/project-profile.md`. Read it at the start. On a mismatch the project's own instructions (CLAUDE.md,
AGENTS.md, rules files) win over the profile, and the profile wins over this file — except exceptions the profile
names explicitly. Judging mechanics — the `critique-loop` skill.

Language: the profile names the language of what the project keeps (commit messages, code comments, test names, UI
texts, notes, memory entries, the orchestration log) and of everything shown to the owner; no profile entry → the
language the user writes in. Every brief to a writing agent states this explicitly, whatever language the brief
itself is in.

## Who does what

| Role | Model (`model` of Agent) | Does | Doesn't |
|---|---|---|---|
| Orchestrator (you) | Opus session | stages, briefs, accepting results, fact checks, own verdict, decisions, log, questions to the owner | product code and tests (editing the plan text and the log is fine) |
| Judge | `opus`, always a new agent | independent critique of a stage or the branch per `critique-loop` | edit files; receive the orchestrator's conclusions |
| Coder | `sonnet` | code, tests, fixes from findings, conflict resolution, integration and push | the full test run, reopening closed decisions, push without the orchestrator's command |
| Helper | `haiku` | code search, inventory of places, running commands and collecting output, log summaries, mechanical edits with no choice (renaming from a list, documentation table rows) | anything that needs a design choice or where a mistake can break something |

In doubt about the risk → take the higher model. Agent without `subagent_type` is `general-purpose`; a Haiku search
can go to `Explore` with `model: "haiku"`. The profile may reassign models (e.g. a newer family); the split of roles
stays.

## Inputs

Collect before the first stage:
1. **Plan or specification** — the source of truth. No plan → first the plan (and its judging per `critique-loop`),
   then code.
2. **Owner's closed decisions** — an explicit list. Never reopen them: neither in briefs nor in questions.
3. **Project profile** — `references/project-profile.md`. Still a template (unfilled `<FILL` markers) → fill the
   parts this task needs from the project's instructions and code, tell the owner what you derived, and ask only what
   can't be derived.
4. **Definition of release.** From the profile; no entry — integration into the main branch and push to origin. The
   task says otherwise → follow the task.

Something is missing and can't be derived from the code or the plan → ask the owner via AskUserQuestion: rounds of
3–4 questions, each with options and their consequences, the recommended one first. Questions only on real forks.

## Orchestration log

Keep a log file (path from the task prompt or the profile; default — next to the plan, `orchestration-log.md`):
stages and their status, commits, judges' verdicts, accepted and rejected findings with the reason, open questions,
«за владельцем» (left to the owner). Update it after every step. Why: a long session compacts its context. After
compaction re-read this SKILL.md, the profile, the plan and the log — and continue from where you stopped.

The skill runs from plan to release in one session. If the project's instructions limit a session to one stage, the
profile says whether this skill is an exception; if the session stops before the release anyway (the owner's stop, a
fork that waits for the owner, a lost environment), leave a handoff in the project's format: state, done, next step,
open questions.

## Preparation

- Check the git state: the main branch vs origin, the task's base branch, prerequisite branches.
- Create the task worktree and branch per the profile.
- Haiku: inventory of the places the plan touches (paths, integration points, existing helpers). This is input for
  the briefs.
- Split the plan into stages if it isn't split yet. A stage is a complete slice: green basic checks and a commit.

## Stage cycle

1. **Brief to the coder (Sonnet).** The agent knows only the brief, so it holds: the stage goal; plan sections (path
   and numbers); files and integration points from the inventory; project invariants the stage touches; which tests
   to write; which checks to run (basic and specialized, from the profile) and a ban on the full run; the commit rule
   (the stage's commits go to the task branch); the language rule (see Language above); absolute paths only; the
   report format — changed files, commands with exit codes, deviations from the plan with reasons, open questions.
2. **Acceptance.** The agent's report is not proof. Look at `git diff --stat` and the key places, rerun the basic
   checks (yourself or via Haiku — with exit codes and output tails). A deviation from the plan without a reason →
   back to the coder.
3. **Stage judging** — `critique-loop`, the artifact is the stage diff (`git diff <stage base>..HEAD`). Critic — Opus;
   fixer — the same coder via SendMessage (it remembers the stage context). Exit — 0 BLOCKER and 0 CRITICAL.
4. **Log** — then the next stage.

Coders may run in parallel only on non-overlapping areas, with a contract fixed in the log (shared schema, numbering,
core API). Each works in its own worktree (`isolation: "worktree"`); a Sonnet integrator merges the branches. One
writing agent per worktree at a time.

## Tests

- **Basic** — format, lint, types, compilation and the repository's fast gates (seconds).
- **Specialized** — tests of the affected modules and the stage's new tests, plus the fast structural gate if the
  profile names one: a targeted set alone misses failures that only neighbouring tests catch.
- **Full run** — only after cross-judging, and on the owner's instruction unless the profile makes it a mandatory
  step before push. Why: it is long, often blocks writing in the worktree, and before judging its result would go
  stale anyway.

## Cross-judging before integration

1. **Your verdict first.** Write your verdict on the whole branch against the plan and requirements before seeing the
   judge's opinion — otherwise anchoring. The verdict goes into the log.
2. **Independent Opus judge** — a new agent, not the one that judged the stages. It gets the plan, the requirements,
   the commit range, the severity scale and the acceptance scenarios. The orchestrator's verdict is not passed to it.
3. **Reconciliation.** Agree → accept. Disagree → check against the code and decide; the disagreement is substantial
   and the code doesn't settle it → a question to the owner.
4. **Fixes** — Sonnet; re-judging — on the affected findings (`critique-loop` rounds to 0/0).
5. **Codex** — a third judge, only if enabled for the task (see `critique-loop`).

## Gate: full run

The profile makes the full run a mandatory step of the release procedure → no question: run it there, on the final
commit. Otherwise, after clean cross-judging ask the owner (AskUserQuestion): «Запустить полный прогон перед
интеграцией (Рекомендую)», «Интегрировать без полного прогона», «Остановиться» (in the owner's language). Haiku starts
the full run in the background and returns the list of failed tests with output tails. Sonnet fixes; verification — a
specialized run of the failed ones. A repeated full run — again only on the owner's instruction, or, when the profile
makes it mandatory, on the new final commit.

Waiting for a background run — by its PID or its result file, never by `pgrep -f <pattern>`: the waiting loop's own
command line matches the pattern, and the wait never ends.

## Integration and release

Brief to the integrator (Sonnet), per the profile's release procedure: fetch; rebase the task branch on the current
base, accounting for prerequisite branches; conflicts — resolved by the meaning of both sides (generated files and
snapshots — regenerated by their command, never merged by hand), in doubt stop and return to the orchestrator; after
the rebase — basic and specialized checks; fast-forward the main branch with `--ff-only`; push to origin (the order
and the commands — from the profile); no force-push. Origin moved ahead → repeat the cycle.

Release entry (changelog, version bump) — if the project has the `release-notes` skill, only through it: a writer
and a separate judge over the whole release diff, the number taken from fresh origin at merge time. No user-visible
change → no entry.

The orchestrator gives the push command only when: judging is 0/0, basic checks are green, the owner's decision on the
full run is carried out (a full run the profile makes mandatory is green). After the push check
`git log origin/<main branch>` and record the SHA in the log.

## Boundaries

Never without a separate command from the owner: deploy to prod, work with secrets, emails and messages to people,
changes in external systems, force-push, deleting others' branches. Such steps go into the «за владельцем» list of
the final report.

## Final report

In the owner's language:
1. What went into the release: the main branch SHA, the task's commits.
2. Judging: rounds per stage, the cross-reconciliation result, accepted risks.
3. Tests: what was run (basic, specialized, full) and the outcome. No full run → say so plainly. A check that couldn't
   be run is named as such, never called passed.
4. Deviations from the plan and why.
5. «За владельцем»: what is left for people to do.

Update the project's task log and memory if they are kept: the task status and everything that can't be derived from
the code and git.

## What to avoid

- Writing product code yourself — even a "small fix". Hand it to the coder.
- Passing your conclusion or hypothesis to the judge — you will get it confirmed.
- Accepting an agent's report without checking the diff and the exit codes.
- Two writing agents in one worktree.
- A full run without the owner's instruction (unless the profile makes it mandatory); a push with red checks.
- Rewriting the plan or code whole instead of targeted edits: a rewrite loses fixes already accepted.

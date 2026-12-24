---
name: critique-loop
description: Review loop with escalating critique — an independent Opus critic (optionally also Codex) checks an artifact (plan, document, diff, branch) round after round; the orchestrator verifies the findings against the source, applies fixes and sends it to a stricter round until no blockers or critical findings remain. Use when asked to «прогнать критику», «цикл корректуры», «независимое судейство», «проверить план, пока не останется блокеров», «ревью до чистого результата», «подключи codex к судейству», "run a critique loop", "review until clean", "independent judge", and as the judging stage of orchestrate-release.
---

# Review loop with escalating critique

Goal — bring the artifact to 0 BLOCKER and 0 CRITICAL in the least time. You orchestrate the loop: launch the critic,
verify its findings, apply the fixes or delegate them, and send the artifact to the next, stricter round. You never
judge yourself: a fresh independent critic sees what the author has grown used to.

Language: the report and everything shown to the owner — in the owner's language (the project instructions name it;
otherwise — the language the user writes in). Text edits keep the artifact's own language.

## Parameters

Take them from the request or the calling skill; one is missing → use the default and say so:

| Parameter | Default |
|---|---|
| Artifact | a plan or document file, or a diff (`git diff <base>..<head>`) |
| Sources of truth | requirements, code, samples the artifact refers to |
| Closed decisions | the owner's decisions, listed; the critic does not dispute them |
| Fixer | text (plan, document) — the orchestrator itself, with targeted edits; code — a Sonnet coder |
| Budget | 70 minutes, at most 6 rounds |
| Codex | off |

## Severity scale

- **BLOCKER** — the artifact can't pass acceptance, or can't be carried out.
- **CRITICAL** — a security hole, loss of data or sessions, broken existing behavior, a false fact about the code that
  a decision rests on.
- **MAJOR** — a substantial gap that will surface during implementation.
- **MINOR** — a clarification.

## Round 1 — broad

Launch the critic: Agent, `model: "opus"`, a new agent (not a fork: a fork inherits your context, so there is no
independence). The brief holds:
- role: independent critic, changes no files;
- artifact and sources of truth — as absolute paths, not retold;
- closed decisions: dispute one only on proven infeasibility or a direct acceptance failure — then it is a BLOCKER
  with proof;
- what to look for: acceptance failures, breaking existing behavior, security holes, races, contradictions with the
  code and requirements — verified against the code, not taken on faith;
- scale and format: `[SEVERITY] title` — what is wrong, proof (file:line), a concrete fix; at
  most 15 findings, at most 4 of them MINOR; last line `TOTAL: blockers=N, critical=N, major=N, minor=N`;
- time per round (~10–12 minutes) and an instruction to read selectively;
- "further, stricter rounds will follow — remember your findings".

Never put your own conclusion or hypothesis into the brief: the critic will confirm it instead of checking.

Save the agent's id: later rounds go to it via SendMessage (if the tool is deferred, load its schema via ToolSearch
`select:SendMessage`). It remembers its earlier findings, so it can check whether they are closed in substance.

## Verifying findings

Before accepting a BLOCKER or CRITICAL, verify it against the source: 1–3 targeted commands (grep, reading the needed
lines). Reject a false finding and tell the critic why in the next round. Spot-check MAJOR and MINOR — where the fix
is expensive.

## Fixes

Apply every accepted finding, cheap MAJOR and MINOR included. Edit in place, don't rewrite the artifact whole: a
rewrite loses fixes already accepted, and the critic then catches it as a regression. Code is fixed by a coder from a
brief listing the findings; the brief states the project's language rule for what it keeps (commit messages,
comments, test names, UI texts). The coder's report is not proof: look at the diff and rerun the checks before the
next round (details — `orchestrate-release`, «Acceptance», if installed).

## Rounds 2 and on — stricter

Each message to the critic raises the bar:
- **Round 2:** is every finding of the previous round closed in substance, not just in words (a partly closed one is
  a new finding of the same or higher severity); attack the mechanisms introduced by the fixes; contradictions
  between sections.
- **Round 3:** end-to-end acceptance scenarios step by step — where exactly a scenario breaks; regressions from the
  fixes (dropped steps, rules contradicting each other).
- **Round 4 and on — control round:** closure and regressions; BLOCKER and CRITICAL only for what will really fail
  acceptance, break existing behavior or open a hole. Ask for "No blockers or critical findings" as the first line if
  that is the case.

Time per round — 6–10 minutes.

## Exit

- **Success:** 0 BLOCKER and 0 CRITICAL in the last round. Apply the remaining cheap MAJOR and MINOR without a new
  round and note in the report that they were not re-checked.
- **Stall:** the same CRITICAL two rounds in a row after a fix, or you and the critic disagree and the code doesn't
  settle it → take the question to the owner (AskUserQuestion: options with consequences, the recommended one first).
- **Budget:** time or rounds are used up → stop and honestly list the remaining findings.

Don't loop past the exit: a critic asked for "more" always finds more MINOR. After success, further rounds cost time
and churn the artifact without changing the outcome.

## Codex — an extra judge (optional)

On only by an explicit command of the user or the calling skill: Codex sends repository contents to an external
service (OpenAI). Off → don't offer it every round; one line at the start of the loop is enough.

On → in every round run it in the background, in parallel with the Opus critic:

```bash
command -v codex >/dev/null || { echo "codex is not installed"; exit 1; }
codex exec -s read-only -C <repository root> --ephemeral \
  -o <scratchpad>/codex-round-<N>.md - < <scratchpad>/codex-brief-round-<N>.md
```

- The brief is the same as the Opus one. Codex doesn't remember earlier rounds (`--ephemeral`), so add to its brief
  the earlier rounds' findings marked "fixed" or "rejected (why)", and the current round's task.
- Don't forward Codex findings to the Opus critic: two independent opinions are worth more than one agreed one. Merge
  them yourself: combine duplicates, verify Codex-only findings against the source like any other.
- Codex crashed or ran out of time → continue with Opus and note it in the report.
- Codex model — from its config; to set it explicitly — `-m <model>`, if the user named one.

## Report

In the owner's language:
1. Table «round × BLOCKER / CRITICAL / MAJOR / MINOR» (with Codex — separate columns or rows).
2. Main changes in substance — one line each.
3. What was applied after the last round and not re-checked.
4. Accepted risks, and findings rejected as false.
5. Path to the final artifact.

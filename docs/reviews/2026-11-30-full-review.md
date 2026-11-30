# Full review — 2026-11-30

BMAD lenses: adversarial, edge-case-hunter, verification-gap, plus the earlier
editorial structure/prose pass on docs. This is the triage of the code review of
0.13.x.

## Verdict

The product is usable, but the review found real correctness holes around the
new review gate, the human gate, and concurrency. The highest-severity ones are
fixed in 0.13.1; the rest are listed below rather than hidden.

## Fixed in 0.13.1

| Finding | Fix |
|---|---|
| A review artifact counted as "work": a worker could add only `docs/reviews/x.md` and the ticket closed | `reviewOnlyChange()` makes evidence fail when the only change is under `docs/reviews/` |
| `verdict:` value was never checked; `changes`/`fail` were accepted | the validator requires `verdict: pass`, test covers `changes` and `fail` |
| `bmad_loop_checkpoint` accepted `approvePlan` while `runStateProblem` refuses an `awaiting` run | removed from checkpoint; the message now points at `bmad_loop_start({ approvePlan: true })` |
| `maxTickets: "abc"` persisted `NaN`, so the cap never applied | `maxTicketsFor()` falls back to the configured cap |
| `finish` closed a project that still had ready tickets | finish refuses a ready ticket |
| A failed overview poll blanked the panel list | error keeps `previous.data` |
| Host guard trusted only the `Host` header | it also checks `socket.remoteAddress`; IPv6 literals parse correctly |
| Docs contradicted the code (host range, key count, review semantics, missing tools) | README, DETAIL, PARITY, USAGE corrected |
| The lock-file path was never exercised | a test pre-creates a foreign lock and a stale one |

## Still open (real, not cosmetic)

1. **Lock takeover race** — two processes can both see a stale lock and both unlink/create; the release deletes whatever file exists, not its own. Needs a token + compare-and-unlink, and dead-pid detection.
2. **Corrupt `run.json`** — a `null`/primitive parses and later crashes `checkpoint`; an unparseable file is silently `undefined` and the next start overwrites it (losing completed/attempts/deferred). Needs validation + backup.
3. **`run.json` temp name** is fixed (`run.json.tmp`); concurrent writers can interleave.
4. **Human gate not applied at two dispatch sites** — `resume-empty` and the ticket picked right after a deferral go straight to a delegation; only fresh start and post-checkpoint check `needsApproval`.
5. **Environment faults are uncapped** — a verify command that always exits 127 pauses forever without spending an attempt; there is no "this is a config error" signal.
6. **`pickOutcome` prefers `inProgress[0]`** — a leftover `review` ticket can be adopted and closed by the loop.
7. **`run.deferred` never resets after a success**, so `maxDeferred` eventually pauses a healthy long run.
8. **Verify env-fault and defer/cap/HITL branches have no end-to-end coverage** — the e2e covers review refusal/acceptance and no-work only.
9. **`scaffold` has a title-collision race** (two inits can share a directory), and a corrupt `tasks.json` is presented as "no projects" without a warning.
10. **Panel limits**: 40-project truncation is silent, the detail cache has no eviction, and the journal is read whole on each poll.
11. **Token budgets, worktree isolation, deferred ledger** remain deliberately out of scope (no host data, one-repo-per-task, no triage flow).

## Evidence

- `node --test` → 110 passed.
- `npm run test:integration` → ALL INTEGRATION CHECKS PASSED.
- `npm run test:e2e` → E2E LOOP PASSED (real project, two tickets, review gate).

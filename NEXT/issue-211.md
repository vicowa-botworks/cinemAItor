# issue-211 — copilot runner-error readback

## What this branch shipped

- PR #214 (open at push time, head e7afd09; CI checks queued — Lint, Type Check, Format,
  Backend/Frontend Tests, E2E Smoke, Docker Build).
- Delivered (issue #211): the Model Copilot can now read a runner's error output from ANY attempt,
  instead of asking the user to run runner.py and paste it:
  - `job_errors` read-only tool — `job_id` deep read (error_text + event log of any failed queued
    job), `model_id` summary read (the model's recent jobs).
  - `smoke_test_runs` table (migration 0033) — every completed `runSmokeTest` result is recorded
    best-effort; bounded to the newest 10 runs per model, pruned on insert.
  - `smoke_test_results` read-only tool — reads a model's persisted smoke runs back, newest first,
    so a smoke error survives the 32-message agent-history trim and conversation resume.
  - System prompt: the "Fixing a model" rule now names both readback tools and forbids the
    ask-the-user-to-paste fallback.
- Decision: D-0003 (`DECISIONS/D-0003.md`), checkpoint 9330478, effect commit 0c0ecd9
  (`Decision: D-0003` trailer).
- Gate: `deno task lint && deno task check && deno fmt --check && deno task test` — lint 182 files
  clean, check backend+frontend clean, fmt 359 files clean, backend 118 passed (860 steps) /
  frontend 92 passed (582 steps), 0 failed.

## What this branch did not deliver / what is still owed

- No UI surface: both tools are copilot-internal (they appear as agent steps in the Model Copilot
  panel); no new button or history view. The issue asked for a readback system, not UI — if a
  follow-up wants one, `listSmokeRuns` in `backend/src/db/smoke_runs.ts` is the read path to build
  on.
- Smoke-run history has no REST route; only the copilot reads `smoke_test_runs`.
- Reviewer request: not a unit verb — the supervisor's path owns it; the PR's reviewer list was
  empty at push time.

## Constraints a stranger would break

- Migration numbering is per-branch: this branch claims 0033. If a sibling PR lands 0033 first,
  renumber this migration (`git mv`) and fix the three expected filename lists + the
  schema_migrations count in `backend/tests/migrations.test.ts`.
- `smoke_test_runs` must stay in `ALL_TABLES` in `backend/src/db/database.ts` — a new table missing
  from that list leaks rows across tests that use `resetDb()`.
- Smoke recording stays best-effort by design: a failed `createSmokeRun` must never fail a completed
  smoke test — the `settle()` wrapper in `backend/src/services/model_smoke.ts` swallows the record
  error.
- `job_errors`/`smoke_test_results` are read-only on purpose (auto-execute for every authenticated
  user, same gate as the job REST routes). Do not add a mutating variant without an approval
  proposal.

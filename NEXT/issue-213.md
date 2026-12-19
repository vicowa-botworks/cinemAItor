# issue-213 — device-shift button hidden for remote-API jobs

## What this branch shipped

- PR #216 (open at push time, head 6e3c373; CI: Lint, Type Check, Frontend Tests, E2E Smoke, Docker
  Build green; Backend Tests running; the first push's Format Check failed on this hand-off page's
  wrapping — fixed in the follow-up docs commit).
- Delivered (issue #213): the job card's Move to GPU/CPU button is now offered only for `local_cli`
  jobs, keyed on the job's own payload:
  - `GET /api/v1/jobs` and `GET /api/v1/jobs/:id` carry `model_backend` — the backend of each job's
    own model, LEFT JOINed from the model registry in `getJob`/`listJobs`
    (`backend/src/db/jobs.ts`). Every mutation path returns through `getJob`, so all job responses
    carry it; WS frames (`{kind, jobId, status|progress}`) are unchanged.
  - Model-less jobs and jobs whose model was deleted (`deleteModel` deletes unconditionally) read
    `null` — the gate fails closed.
  - `frontend/src/components/job-monitor.js` gates the button on
    `job.model_backend === "local_cli"`; the stale-prone `modelBackends` client map is removed
    (`modelNames` remains for display).
  - OpenAPI `Job` schema (`backend/src/openapi/schemas.ts`) gains `model_backend`.
- The server stays the single enforcer: `requeueJobOnDevice` still rejects non-`local_cli` shifts
  with a 400; the UI now matches it on every job, from every source.
- Decision: D-0007 (`DECISIONS/D-0007.md`), checkpoint 35b1ba8, effect commit carries the
  `Decision: D-0007` trailer.
- Reviewer: requested at push time via `abox pr-request-review` (`kind=team_reviewers`,
  `name=workers`) — verified `requested_teams: [workers]` (id 19038850). The team slug changed:
  `cinemaitor` (the slug in older notes) now 404s; the harness re-measured `workers` on 11 Nov
  (`factory/common.sh`). The `gh api` form of the same call is harness-refused on this box.
- Gate: `deno task lint && deno task check && deno fmt --check && deno task test` — lint 182 files
  clean, check backend+frontend clean, fmt 362 files clean, backend 118 passed (861 steps) /
  frontend 92 passed (582 steps), 0 failed.

## What this branch did not deliver / what is still owed

- No e2e coverage for the hidden button: the Playwright smoke specs do not exercise the job card's
  device controls; the new backend test pins the payload field, and the frontend gate is a one-line
  expression on it. A UI test would need a seeded job + model fixture.
- `local_http` (the other non-local backend) shares the gate — it is hidden too, matching the
  issue's "remote API" wording; no separate treatment was added for it.

## Constraints a stranger would break

- `listJobs`/`getJob` must keep the `j.`-qualified columns: `created_at` exists on both
  `generation_jobs` and `models`, so an unqualified WHERE/ORDER BY column makes the join ambiguous
  once a future edit drops the qualification.
- `model_backend` must stay nullable and fail closed: a missing/null value hides the button. Never
  default it to `"local_cli"` or re-derive visibility from a client-side model cache.
- The device-shift endpoint's `local_cli`-only check is the authority; the UI gate is a presentation
  match, not a second enforcement point. Do not relax the endpoint check.

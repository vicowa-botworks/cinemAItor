# issue-242 — Hardware warnings: readable render + the zero-VRAM guard

## What this branch shipped

- PR #249 (https://github.com/vicowa-botworks/cinemAItor/pull/249) for issue #242 from branch
  `issue-242` (head `33612df` fix + `844431a` hand-off page at first push; cut from `origin/main` @
  `11e89ab`, the #240 merge; main has since advanced to `47f22f0` via PR #248 with no file overlap).
  Checkpoint: `db3ea5d`. Decision: D-0042 (`DECISIONS/D-0042.md`, committed with the fix under a
  `Decision:` trailer).
- Delivered (issue #242 — the Models page Hardware panel rendered `⚠ [object Object]` because
  `model-manager.js` interpolated the whole `RequirementWarning` object, and a 0 MB VRAM requirement
  emitted a bogus "Requires 0 MB VRAM but no GPU was detected" warning):
  - **Frontend** — new DOM-free pure module `frontend/src/hardware-warnings.js`
    (`formatHardwareWarning`: "model name: warning text", bare-string passthrough, partial-object
    degradation, "" for malformed input — never `String(object)`); the Hardware panel's warning line
    renders through it, the `⚠` glyph staying in the template.
  - **Backend** — `backend/src/services/hardware.ts`: the VRAM guard now requires a positive
    requirement (`!== null && > 0`); 0 (or null) never emits a VRAM/GPU warning. The RAM branch is
    untouched — a 0 MB RAM requirement cannot emit a bogus warning there, the comparison
    (`mem_total_mb < ram_requirement_mb`) is false for any non-negative total.
  - **Tests** — zero- and null-requirement cases added to the existing "computes requirement
    warnings from hardware" test in `backend/tests/models.test.ts` (the test the issue names);
    `frontend/tests/hardware-warnings.test.js` pins the formatter (5 cases incl. the malformed-input
    refusals).
  - **Docs** — `docs/models.md` requirement-warnings bullet states the zero-requirement rule.
- Verification (all measured, not quoted):
  - Gate: `deno task lint && deno task check && deno fmt --check && deno task test` — green on the
    final tree (the run quoted in the PR body).
  - End-to-end probe (the issue's own probe, run against a seeded COPY of a DB, never the live
    file): with `gpu: null` (this host: the nvidia-smi NVML driver mismatch the issue reports, its
    stated environmental condition), the seeded `minimax_h3_api` (vram 0) yields no warning; the
    seeded FLUX.2-dev (vram 71000) yields the one truthful warning, rendered through the new
    formatter as `⚠ FLUX.2-dev Q4_K_M GGUF: Requires 71000 MB VRAM but no GPU was detected`. Note:
    this machine's `backend/cinemaItor.db` has an empty models table — the reporter's 5-model
    instance is not on this host — so the probe seeded the issue's two named models into the copy;
    the probe ran against the fixed tree.
  - Mutation probes (scratch clone, both pins go red): reverting the backend guard to the old
    `!== null` fails "computes requirement warnings from hardware" (AssertionError on the
    zero-requirement count); replacing the formatter body with `String(warning)` fails 4 of the 5
    formatter cases (the string-passthrough case survives, correctly — `String()` leaves a string
    unchanged).
- Review: asked via `abox pr-request-review` (`kind=team_reviewers`, `name=workers`) right after PR
  creation, per the standing workflow (project rule #6); verified with `abox pr-review-requests` at
  head `844431a`: `teams: [workers (id 19038850)]`, `users: []`. The factory skill leaves the ask to
  the supervisor either way; the supervisor's poke stays quiet while a team holds the request. This
  page's docs-only update pushes after the ask; a pending team request survives a push (only
  submitted reviews are dismissed) — re-verified after that push.

## What is still owed

- Nothing for issue #242 itself: both defects are fixed, pinned by tests that a mutation probe
  proves go red, and documented. The PR body carries the closing verb for #242.
- The host's NVML driver/library mismatch
  (`Failed to initialize NVML … NVML library version:
  620.85`) is a host condition the issue
  explicitly places out of scope — GPU detection degrades to `gpu: null` correctly and the remaining
  FLUX warning is truthful data about it. Do not "fix" detection as part of this ticket.

## Constraints a stranger would break

- The Hardware panel must render warnings through `formatHardwareWarning`; interpolating the raw
  object is the defect this branch exists to remove. The `⚠` glyph belongs to the template, not the
  formatter.
- The zero-VRAM rule is a contract, now stated in `docs/models.md`: a model declaring 0 MB needs no
  GPU and must never get a VRAM/GPU warning — do not widen the guard back to `!== null`.

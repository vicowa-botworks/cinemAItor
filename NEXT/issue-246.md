# issue-246 — Movie demo never silently drops to CPU: blocked steps park, the dialog asks, the runner's device is narrated

## What this branch shipped

- PR #252 (https://github.com/vicowa-botworks/cinemAItor/pull/252) for issue #246 from branch
  `issue-246` (head `43b2990` fix at first push; this hand-off page follows as the second commit;
  cut from `origin/main` @ `a8f3138`, the #245 merge). Checkpoint: `c8bea2b`. Decision: D-0047
  (`DECISIONS/D-0047.md`, committed with the fix under a `Decision:` trailer).
- Delivered (issue #246 — the #198 "ask instead of CPU" guard lived only in `resolveVramDevice`; the
  movie demo's four generation steps called `demoVramDevice` directly and queued with `device: null`
  when the model still did not fit, letting the runner fall back to CPU silently — December demo:
  2–4 h/image, three panel previews died on the 6 h timeout):
  - **Engine** (`frontend/src/components/demo-engine.js`) — two new work kinds:
    `{ kind: "blocked", note }` parks the run inside `_execute` (narrate + `pause`; `continue()`
    re-runs `execute`, `skip()` settles the step as skipped, `stop()` winds down; the park never
    auto-resumes) and `{ kind: "skipped", note? }` settles a step as skipped without a poll. New
    `awaitingDecision` getter.
  - **Steps** (`frontend/src/components/demo-movie.js`) — `resolveDemoDevice(ctx,
    model)`: on a
    shortfall it asks the host's #198 dialog when one can be shown (`requestVramChoice` +
    `isConnected` liveness), maps cuda/cpu/cancel to device="cuda" / device="cpu" (explicitly
    approved) / skip, otherwise parks. All four generation steps (assets, panel previews, clips,
    score) queue only after a decision — the refusal floor is unconditional.
  - **Mid-run device narration** — `pollJobs` reads each running job's events once for the
    `runner.log` lines the backend forwards (`RUNNER_STATUS {json}` → `device=…, free_vram_gib=…`,
    the exact `formatRunnerStatus` shape in `backend/src/services/adapters.ts`) and attaches the
    device the runner actually reports to the poll note; a cpu report warns "runs on the CPU and
    will be much slower". This is the evidence layer that also covers hardware-detection-blind hosts
    (#247 — NVML `Driver/library version mismatch` → `gpu: null` → the pre-check fails open and the
    guard never fires).
  - **Guard surface** (`frontend/src/components/vram-guard.js`) — public
    `requestVramChoice(model, check)` over the private `_openVramDialog`.
  - **Hosts** (`asset-list.js`, `project-list.js`) — both compose `VramGuard` and render
    `<vram-choice-dialog>`; the Projects page (the movie demo's home) previously had no dialog path
    at all.
  - **Runner panel** (`demo-runner.js`) — a re-adopted parked run shows the decision footer
    (Continue/Skip/Stop), not a silent in-flight spinner; the running-step line carries the park's
    note. `_rehydrate` adopts `awaitingDecision`.
  - **Docs** — `ARCHITECTURE.md` (vram-choice-dialog entry) and `docs/demo.md` (park contract in the
    step-contract listing + event table).
  - **Tests** — 5 new engine tests in `frontend/tests/demo-mode.test.js` (park + continue re-runs
    auto, skip settles the park, stop winds down, skipped settles without polling, guided park +
    retry) and 7 new in `frontend/tests/demo-movie.test.js` (park when short and no host can ask —
    nothing queued; disconnected host parks without being asked; cuda/cpu/cancel dialog mappings;
    runner.log device narration — cpu warns, cuda does not).
- Verification (all measured, not quoted):
  - Gate on the final tree:
    `deno task lint && deno task check && deno fmt --check &&
    deno task test` — green
    (`EXIT=0`); frontend `108 passed (682 steps) | 0 failed`.
  - The new tests pin the defect directly: the "asset step parks when VRAM is short and no host can
    ask" case asserts `api.created.assetGenerations.length === 0` — the December defect (queue
    anyway) fails it.
  - Push corroborated: `abox push` ok + `git ls-remote origin refs/heads/issue-246` = local HEAD
    `43b2990`.
- Review: asked via `abox pr-request-review` (`kind=team_reviewers`, `name=workers`) right after PR
  creation, per the standing workflow (project rule #6); verified with `abox pr-review-requests` at
  head `43b2990`: `teams: [workers (id 19038850)]`, `users: []`. The factory skill leaves the ask to
  the supervisor either way; the supervisor's poke stays quiet while a team holds the request. This
  page's docs-only update pushes after the ask; a pending team request survives a push (only
  submitted reviews are dismissed) — re-verified after that push.

## What is still owed

- The issue's **secondary item** — measure the runner's true peak VRAM
  (`torch.cuda.max_memory_allocated` over one 1024 px generation) and align `vram_requirement_mb`
  (registered: 71000, ~69.3 GiB) or record why 71000 is correct (the runner's own default threshold
  is 50 GiB). This needs the December host (the healthy GPU + the installed model); neither is
  reachable from this unit's environment (this host: empty models table, NVML broken). Blocked on
  host access — a human lever.
- Hardware-detection robustness on the December host (NVML-only detection, `gpu: null` → fail-open
  `vramPreCheck`) is tracked by #247 — do not fold it into this ticket; the mid-run narration above
  is the demo-side evidence layer that covers the blind case meanwhile.
- The PR body carries `Refs #246`, no closing verb: the secondary item above keeps the ticket open.

## Constraints a stranger would break

- The refusal floor is unconditional: a demo generation step must never queue when the device
  decision could not be made. Do not "simplify" `resolveDemoDevice` back to passing
  `demoVramDevice`'s result through — `device: null` there means _park_, not "let the runner
  decide".
- The engine park is settled only by an explicit Continue/Skip/Stop; no auto-resume, no timeout. A
  parked run re-adopted by the runner panel must show the decision footer (`awaitingDecision`), not
  the in-flight spinner.
- The device narration reads `runner.log` events in the backend's exact forwarded format
  (`key=value, ...` from `formatRunnerStatus`); changing that format on the backend silently empties
  the narration — the tests pin the format string.
- `demoVramDevice`'s force-free targets only the app's known local services (ComfyUI/llama); the
  December deficit was held by an unrelated process. Do not widen the force-free list without a
  decision — that is a policy change, not a fix.

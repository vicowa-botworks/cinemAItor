# issue-253 — vram-unload per-PID holder attribution residual: surfaced via `gpu_telemetry` (D-0049)

Branch `issue-253`. Issue #253 (residual filed by #247 / D-0048): per-PID holder attribution in
vram-unload is NVML-only — `nvidia-smi --query-compute-apps` comes back empty on an NVML-dead host
even when hardware detection proves the GPU present, so the `holders` breakdown and the auto-free
service detection cannot identify what holds VRAM, and the panel/guard could read that empty list as
"nothing holds VRAM".

## Shipped

- `backend/src/services/vram_free.ts`: both `VramServicesReport` and `VramHeldStatus` carry
  `gpu_telemetry: "nvml" | "cuda" | "device" | null`, projected from the same `detectHardware()`
  result that fills the report's `gpu` block (one probe, one report); `null` = no GPU detected. The
  `gpuProcesses()` residual comment now points at the surfacing contract instead of "follow-up
  filed".
- `backend/src/routes/models.ts`: openApiOps for `/vram-unload/services` + `/vram-held` gain the
  required `gpu_telemetry` (enum + nullable) and corrected descriptions; the services schema also
  documents the previously undocumented `holders` array (pre-existing drift fixed while in the
  block).
- `frontend/src/components/asset-generation.js`: `vramHoldersMeasurable(report)` — the one
  derivation rule (measurable ⟺ `gpu_telemetry === "nvml"`, fail-closed on a missing report/field).
- `frontend/src/components/vram-guard.js`: `_isVramHeldByOurs` returns false on an unattributable
  report before touching the split — the outcome matches today's arithmetic (empty split ⇒ `false`),
  the check pins the contract (D-0049 sub-decision 3) against future split changes.
- `frontend/src/components/model-manager.js`: empty holders on an NVML-dead host render
  "unmeasurable (nvidia-smi unavailable)" instead of "none"; the empty services state says GPU
  service detection is unavailable there instead of "there's nothing to free on this machine".
- Tests: `backend/tests/vram_free.test.ts` (both shape tests assert `gpu_telemetry` presence,
  enum/null state, and the gpu-null ⇔ telemetry-null consistency);
  `frontend/tests/
  asset-generation.test.js` (`vramHoldersMeasurable` unit cases);
  `frontend/tests/vram-guard.test.js` (three guard tests: the synthetic pin — a cuda report whose
  split would satisfy the arithmetic must still open the dialog; the realistic zero-split state; and
  the measurable-suppression regression).
- Docs: `docs/models.md` (Detection/holders bullet + vram-held bullet + UI bullet + the #247
  residual paragraph now reads "resolved by D-0049"; the section's stale `{label, used_mb}` /
  `{own, other}` shapes corrected to the real `kind`/`pids`/`vram_mb` and
  `cinemaitor_mb`/`other_mb`), `ARCHITECTURE.md` (vram-unload bullet).
- Decision: `DECISIONS/D-0049.md` (id from the harness allocator, REFRESH 28s union).

## Not delivered / still owed

- No live verification on an NVML-dead GPU host: the factory machine has no NVIDIA GPU at all (no
  `nvidia-smi`, no `/dev/nvidia*`, no `/proc/driver/nvidia`), so the `"cuda"`/`"device"` states are
  exercised through the field's one-line mirror of D-0048's telemetry (itself fixture-tested there)
  plus frontend unit tests — the route tests assert the shape and the gpu-null ⇔ telemetry-null
  consistency on the GPU-less test env only.
- True NVML-free per-PID attribution remains absent — the driver has no per-process memory
  accounting outside NVML (D-0049 option 1). If a surface ever appears, it replaces `gpuProcesses()`
  behind the same report shape.
- The 60 s hardware cache can transiently disagree with the fresh compute-apps probe (stale "nvml"
  with nvidia-smi just dead, or the reverse). Both directions fail safe — the guard shows the dialog
  — and the window self-heals; documented in D-0049 sub-decision 2, not fixed.

## Constraints a stranger would break

- `gpu_telemetry` is REQUIRED in both endpoint schemas and must be projected from the same
  `detectHardware()` result as the report's `gpu` block — never from a second probe.
- The derivation rule is fail-closed and exact: measurable ⟺ `gpu_telemetry === "nvml"`
  (`vramHoldersMeasurable`). Do not widen it to `gpu !== null` or `telemetry !== "device"` — a
  missing report or an older backend must read as unmeasurable.
- The guard's explicit `vramHoldersMeasurable` check in `_isVramHeldByOurs` stays even though the
  arithmetic below it already returns false for an empty split — the synthetic pin test in
  `frontend/tests/vram-guard.test.js` exists precisely to keep a future split change from silently
  reading "unmeasurable" as "GPU free of our jobs".
- The panel wording for empty holders on a cuda/device host is "unmeasurable (nvidia-smi
  unavailable)" — never "none", and never "there's nothing to free on this machine".
- Never treat empty `holders`/`services` lists as evidence that nothing holds VRAM on a host whose
  `gpu_telemetry` is not `"nvml"` — that is the whole #253 contract.

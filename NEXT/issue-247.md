# issue-247 — NVML-free hardware detection fallback (D-0048)

Branch `issue-247`. Issue #247: hardware detection is NVML-only — a failing `nvidia-smi` reports "no
GPU" while CUDA is alive (December demo host: NVML userland 620.85 vs loaded kernel module
620.73.04), every VRAM guard fails open, and the demo ran for hours on CPU.

## Shipped

- `backend/src/services/hardware.ts`: when `nvidia-smi` fails, GPU presence comes from
  `/proc/driver/nvidia/gpus/*` + `/dev/nvidia*` (the version file alone does not count); the numbers
  come from a bounded torch CUDA probe (`torch.cuda.mem_get_info()` through the installed models'
  venv pythons, ≤8 sorted, then `python3` from PATH; 30 s per candidate). New required field
  `GpuInfo.telemetry: "nvml" | "cuda" | "device"`. Requirement warnings now say "GPU present but
  nvidia-smi unavailable"; the copilot summary says present-with-unknown-VRAM instead of "no GPU
  detected". `runCommand` takes a timeout parameter.
- `backend/src/openapi/schemas.ts`: `telemetry` required + enum on the HardwareInfo gpu object.
- Tests: 7 new cases in `backend/tests/models.test.ts` (procfs/probe parsers, the full fallback
  chain through fixture procfs + device nodes + a fake venv python, "version file alone is not a
  GPU", warning + describe text); `telemetry` added to the hardware-route key list in
  `backend/tests/models_api.test.ts`.
- Docs: `docs/models.md` gains the "NVML-free fallback" section (states, probe bounds, residual);
  `ARCHITECTURE.md` hardware line updated; residual comment in `backend/src/services/vram_free.ts`.
- Decision: `DECISIONS/D-0048.md` (id from the harness allocator, REFRESH union 234 s).
- Follow-up filed: issue #253 — vram-unload per-PID holder attribution stays NVML-only (no CUDA side
  equivalent); deliberately out of scope for #247.

## Not delivered / still owed

- No live verification on an NVML-dead GPU host: the factory machine has no NVIDIA GPU at all (no
  `nvidia-smi`, no `/dev/nvidia*`, no `/proc/driver/nvidia`), so the broken-NVML state is
  fixture-simulated only (PATH fixtures + fake procfs/dev/venv python). The probe's torch path is
  untested against real torch — the issue reports it working on the affected host (free=64364 /
  total=97264 MiB while nvidia-smi fails), but no unit here could re-measure it.
- No frontend change: the guard and model manager act on the numbers through the existing shape
  (`_fmtMb(null)` already renders "unknown"). A UI that surfaces `telemetry` explicitly is
  unclaimed.
- Issue #253 (holder-attribution residual) is open and unclaimed.

## Constraints a stranger would break

- `GpuInfo.telemetry` is REQUIRED — any code constructing a GPU object (tests, mocks, fixtures) must
  set it; the OpenAPI schema requires it.
- The presence leg must stay "per-GPU procfs entries or device nodes" — never the version file alone
  (a loaded module with no GPU records is not a GPU); a regression test pins it.
- The probe is bounded (30 s/candidate, ≤8 venv pythons) and must never throw — MOD-009 applies to
  the whole detection surface.
- Do not "simplify" by probing torch unconditionally: it would add seconds to every hardware
  detection on GPU-less hosts, where the probe always fails.

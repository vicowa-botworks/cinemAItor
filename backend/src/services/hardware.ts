import { join } from "@std/path";
import { loadConfig } from "../config.ts";
import { storageLayout } from "../storage/paths.ts";

export interface GpuInfo {
  vendor: string;
  model: string;
  vram_mb: number | null;
  vram_used_mb: number | null;
  driver_version: string | null;
  cuda_version: string | null;
  /**
   * How the GPU was established (issue #247):
   * - `"nvml"` — `nvidia-smi` answered (full telemetry);
   * - `"cuda"` — `nvidia-smi` failed, but a CUDA driver-API probe (torch)
   *   supplied the VRAM numbers. NVML and the CUDA driver API are different
   *   interfaces: a driver/library version mismatch can kill NVML while CUDA
   *   keeps working, so this is the state where nvidia-smi is dead but the
   *   GPU is alive;
   * - `"device"` — only the driver's procfs / `/dev/nvidia*` device nodes
   *   proved the GPU exists; no source reported VRAM numbers.
   */
  telemetry: "nvml" | "cuda" | "device";
}

export interface HardwareInfo {
  platform: string;
  arch: string;
  cpu_count: number;
  mem_total_mb: number | null;
  gpu: GpuInfo | null;
  detected_at: string;
}

export interface RequirementWarning {
  model_id: string;
  model_name: string;
  warning: string;
}

const MB = 1024 * 1024;

async function countCpuInfo(): Promise<number | null> {
  const content = await readFull("/proc/cpuinfo");
  if (content === null) return null;
  const count = content.split("\n").filter((l) => l.startsWith("processor")).length;
  return count > 0 ? count : null;
}

async function readFull(path: string): Promise<string | null> {
  try {
    return await Deno.readTextFile(path);
  } catch {
    return null;
  }
}

export async function runCommand(
  cmd: string,
  args: string[],
  timeoutMs = 3000,
): Promise<string | null> {
  try {
    const child = new Deno.Command(cmd, {
      args,
      stdout: "piped",
      stderr: "null",
    }).spawn();
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // already exited
      }
    }, timeoutMs);
    try {
      const text = await new Response(child.stdout).text();
      const status = await child.status;
      if (!status.success) return null;
      return text.trim();
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

/**
 * Parse a `nvidia-smi` memory field ("97871 MiB", "95.6 GB", "1024") into
 * megabytes. nvidia-smi reports memory in MiB by default; unit handling is
 * kept so explicit units are honoured. Returns null when unparseable.
 */
export function parseNvidiaSmiMemory(value: string | undefined | null): number | null {
  if (!value) return null;
  const match = value.match(/([\d.]+)\s*([KMGT]?i?B)?/);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;
  const unit = (match[2] ?? "MiB").toLowerCase();
  const factorByMb: Record<string, number> = {
    "b": 1 / MB,
    "ib": 1 / MB,
    "kb": 1 / 1024,
    "kib": 1 / 1024,
    "mb": 1,
    "mib": 1,
    "gb": 1024,
    "gib": 1024,
    "tb": 1024 * 1024,
    "tib": 1024 * 1024,
  };
  const factor = factorByMb[unit] ?? 1;
  return Math.round(amount * factor);
}

// ---------------------------------------------------------------------------
// NVML-free GPU detection (issue #247)
//
// nvidia-smi (NVML) and the CUDA driver API are different interfaces: a
// driver/library version mismatch can kill NVML ("Failed to initialize NVML:
// Driver/library version mismatch") while the CUDA stack stays fully
// functional — torch keeps generating on the GPU. Detection must not read
// that state as "no GPU". When nvidia-smi fails:
//
//   1. presence — the driver's own procfs (`/proc/driver/nvidia/gpus/*`, one
//      entry per GPU, written by the kernel module) and/or `/dev/nvidia*`
//      device nodes prove a GPU without NVML. The version file alone does
//      not: a loaded module with no GPU records is not a GPU.
//   2. numbers — a bounded CUDA driver-API probe (`torch.cuda.mem_get_info()`)
//      through candidate pythons: the installed models' venv pythons (the
//      runners' own interpreters, verified working on NVML-dead hosts) first,
//      then `python3` from PATH. Numbers in → telemetry "cuda"; none → the
//      GPU is still reported, with null VRAM (telemetry "device"), so
//      warnings and the copilot can say "present, telemetry unavailable"
//      instead of "no GPU".
// ---------------------------------------------------------------------------

/** Parse the driver version from `/proc/driver/nvidia/version`. */
export function parseNvidiaProcVersion(text: string | null): string | null {
  if (!text) return null;
  const match = text.match(/NVRM version:.*Kernel Module\s+(\S+)/);
  return match ? match[1] : null;
}

/** Parse the model name from a GPU's `information` file under
 * `/proc/driver/nvidia/gpus/<gpu>/`. */
export function parseNvidiaProcInformation(text: string | null): string | null {
  if (!text) return null;
  const match = text.match(/^Model:\s*(.+)$/m);
  const model = match?.[1]?.trim();
  return model || null;
}

/**
 * NVIDIA device nodes in `devDir` (default `/dev`): any `nvidia*` entry
 * (nvidia0, nvidiactl, nvidia-uvm, …) is created by the driver for a GPU it
 * serves. Sorted for determinism; [] when the directory is unreadable.
 */
export async function listNvidiaDeviceNodes(devDir = "/dev"): Promise<string[]> {
  const names: string[] = [];
  try {
    for await (const entry of Deno.readDir(devDir)) {
      if (entry.name.startsWith("nvidia")) names.push(entry.name);
    }
  } catch {
    return [];
  }
  names.sort();
  return names;
}

/**
 * The CUDA probe script: prints one JSON object on stdout — either the VRAM
 * numbers (`total_mb`/`free_mb`/`name`/`cuda_version`) or an `error` key.
 * Never exits non-zero on a missing torch / unavailable CUDA: the caller
 * treats any non-conforming output as "this candidate has no numbers" and
 * moves to the next one. `except SystemExit: raise` keeps the script's own
 * `sys.exit(0)` calls from being swallowed by the BaseException handler.
 */
const CUDA_PROBE_SCRIPT = [
  "import json, sys",
  "",
  "def emit(obj):",
  "    print(json.dumps(obj))",
  "",
  "try:",
  "    import torch",
  "except BaseException as exc:",
  "    emit({'error': 'import: %s' % (exc,)})",
  "    sys.exit(0)",
  "",
  "try:",
  "    if not torch.cuda.is_available():",
  "        emit({'error': 'cuda-unavailable'})",
  "        sys.exit(0)",
  "    free, total = torch.cuda.mem_get_info()",
  "    emit({",
  "        'total_mb': round(total / (1024 * 1024)),",
  "        'free_mb': round(free / (1024 * 1024)),",
  "        'name': torch.cuda.get_device_name(0),",
  "        'cuda_version': torch.version.cuda,",
  "    })",
  "except SystemExit:",
  "    raise",
  "except BaseException as exc:",
  "    emit({'error': 'probe: %s' % (exc,)})",
  "",
].join("\n");

/** A torch-import timeout is generous: torch is large and cold imports read it from disk. */
const CUDA_PROBE_TIMEOUT_MS = 30_000;
/** Cap the venv-python candidates so a many-model host cannot stack probe latencies. */
const CUDA_PROBE_MAX_VENV_CANDIDATES = 8;

export interface CudaProbeResult {
  model: string | null;
  vram_mb: number;
  vram_used_mb: number;
  cuda_version: string | null;
}

/**
 * Parse the probe script's stdout: scan lines back to front and return the
 * last one that is a JSON object carrying usable numbers. Anything else
 * (error objects, garbage, stray noise, absent output) is null — the probe
 * simply has no numbers from this candidate.
 */
export function parseCudaProbeOutput(text: string | null): CudaProbeResult | null {
  if (!text) return null;
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    let data: unknown;
    try {
      data = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (typeof data !== "object" || data === null) continue;
    const obj = data as Record<string, unknown>;
    const total = obj.total_mb;
    const free = obj.free_mb;
    if (typeof total !== "number" || !Number.isFinite(total) || total <= 0) continue;
    if (typeof free !== "number" || !Number.isFinite(free) || free < 0) continue;
    const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : null;
    const cudaVersion = typeof obj.cuda_version === "string" && obj.cuda_version.trim()
      ? obj.cuda_version.trim()
      : null;
    return {
      model: name,
      vram_mb: Math.round(total),
      // A device that reports free > total (driver quirk) clamps to 0 used.
      vram_used_mb: Math.max(0, Math.round(total - Math.min(free, total))),
      cuda_version: cudaVersion,
    };
  }
  return null;
}

/**
 * Candidate pythons for the CUDA probe, in order: the `.venv/bin/python` of
 * up to `CUDA_PROBE_MAX_VENV_CANDIDATES` models under the app data dir (the
 * runners' own interpreters — a torch-bearing venv is exactly what a working
 * generation needs), then `python3` from PATH. Never throws.
 *
 * `appDataDir` defaults to the configured one (APP_DATA_DIR); tests pass a
 * fixture dir directly.
 */
export function collectCudaProbeCandidates(appDataDir?: string): string[] {
  const candidates: string[] = [];
  try {
    const root = appDataDir ?? loadConfig().appDataDir;
    const modelsDir = storageLayout(root).models;
    const modelIds: string[] = [];
    for (const entry of Deno.readDirSync(modelsDir)) {
      if (entry.isDirectory) modelIds.push(entry.name);
    }
    modelIds.sort();
    for (const modelId of modelIds.slice(0, CUDA_PROBE_MAX_VENV_CANDIDATES)) {
      const python = join(modelsDir, modelId, ".venv", "bin", "python");
      try {
        if (Deno.statSync(python).isFile) candidates.push(python);
      } catch {
        // no venv for this model — skip
      }
    }
  } catch {
    // no app data dir / no permission — fall through to PATH python
  }
  candidates.push("python3");
  return candidates;
}

/**
 * Run the CUDA probe through each candidate python until one answers with
 * numbers. Bounded per candidate (timeout) and never throws: a missing
 * python, an import error, unavailable CUDA, a probe failure, or a timeout
 * all move to the next candidate. Null when no candidate has numbers.
 */
export async function probeCudaVram(
  candidates: string[],
  timeoutMs = CUDA_PROBE_TIMEOUT_MS,
): Promise<CudaProbeResult | null> {
  for (const python of candidates) {
    const out = await runCommand(python, ["-c", CUDA_PROBE_SCRIPT], timeoutMs);
    const result = parseCudaProbeOutput(out);
    if (result) return result;
  }
  return null;
}

/**
 * The NVML-dead fallback: establish GPU presence from the driver procfs and/or
 * device nodes, then try the CUDA probe for numbers. Null when no presence
 * signal exists (a true GPU-less host). Never throws (MOD-009).
 *
 * `procRoot`/`devDir` are parameterized (defaults: the real kernel surface)
 * so the whole chain — presence → probe → "cuda"/"device" state — is
 * testable with fixture directories on a GPU-less host (issue #247).
 */
export async function detectNvidiaGpuWithoutNvml(
  options: { procRoot?: string; devDir?: string; appDataDir?: string } = {},
): Promise<GpuInfo | null> {
  const procRoot = options.procRoot ?? "/proc/driver/nvidia";
  const devDir = options.devDir ?? "/dev";
  const driverVersion = parseNvidiaProcVersion(await readFull(`${procRoot}/version`));

  // Per-GPU procfs entries (kernel-module written; one dir per GPU).
  let procGpuCount = 0;
  let procModel: string | null = null;
  try {
    const entries: string[] = [];
    for await (const entry of Deno.readDir(join(procRoot, "gpus"))) {
      if (entry.isDirectory) entries.push(entry.name);
    }
    entries.sort();
    procGpuCount = entries.length;
    for (const entry of entries) {
      procModel = parseNvidiaProcInformation(
        await readFull(join(procRoot, "gpus", entry, "information")),
      );
      if (procModel) break;
    }
  } catch {
    // procfs absent (e.g. containers without /proc/driver mounted)
  }

  const deviceNodes = await listNvidiaDeviceNodes(devDir);
  if (procGpuCount === 0 && deviceNodes.length === 0) return null;

  // GPU present, NVML dead: try the CUDA driver API for the numbers.
  const probe = await probeCudaVram(collectCudaProbeCandidates(options.appDataDir));
  if (probe) {
    return {
      vendor: "nvidia",
      model: probe.model ?? procModel ?? "unknown",
      vram_mb: probe.vram_mb,
      vram_used_mb: probe.vram_used_mb,
      driver_version: driverVersion,
      cuda_version: probe.cuda_version,
      telemetry: "cuda",
    };
  }
  return {
    vendor: "nvidia",
    model: procModel ?? "unknown",
    vram_mb: null,
    vram_used_mb: null,
    driver_version: driverVersion,
    cuda_version: null,
    telemetry: "device",
  };
}

/**
 * Best-effort hardware detection (MOD-009). Every field degrades gracefully:
 * unknown values are null/1 rather than throwing, so the API never fails on
 * exotic platforms.
 *
 * Detection spawns `nvidia-smi`, so results are cached for a short TTL: the
 * hardware does not change under a running server, and callers (diagnostics,
 * model warnings, the copilot system prompt) may ask on every request. When
 * `nvidia-smi` fails, a NVML-free fallback establishes GPU presence from the
 * driver procfs/device nodes and probes the CUDA driver API for the VRAM
 * numbers (issue #247) — see the fallback block below `parseNvidiaSmiMemory`.
 */
const HARDWARE_CACHE_TTL_MS = 60_000;
let hardwareCache: { at: number; info: HardwareInfo } | null = null;

/** Force the next detectHardware() call to re-probe (tests). */
export function invalidateHardwareCache(): void {
  hardwareCache = null;
}

export async function detectHardware(): Promise<HardwareInfo> {
  if (hardwareCache && Date.now() - hardwareCache.at < HARDWARE_CACHE_TTL_MS) {
    return hardwareCache.info;
  }
  const info = await detectHardwareFresh();
  hardwareCache = { at: Date.now(), info };
  return info;
}

async function detectHardwareFresh(): Promise<HardwareInfo> {
  let cpu_count = 1;
  let mem_total_mb: number | null = null;

  if (Deno.build.os === "linux") {
    cpu_count = (await countCpuInfo()) ?? 1;
    const meminfo = await readFull("/proc/meminfo");
    if (meminfo) {
      const match = meminfo.match(/MemTotal:\s+(\d+)\s+kB/);
      if (match) mem_total_mb = Math.round(Number(match[1]) * 1024 / MB);
    }
  } else if (Deno.build.os === "darwin") {
    const cpus = await runCommand("sysctl", ["-n", "hw.ncpu"]);
    if (cpus && /^\d+$/.test(cpus)) cpu_count = Number(cpus);
    const mem = await runCommand("sysctl", ["-n", "hw.memsize"]);
    if (mem && /^\d+$/.test(mem)) mem_total_mb = Math.round(Number(mem) / MB);
  }

  let gpu: GpuInfo | null = null;
  // nvidia-smi rejects the whole query when any field is invalid, and
  // drivers >= 590 dropped `cuda_version` from the queryable fields — so
  // the stable core fields are queried separately from the best-effort
  // CUDA version (query field first, `-q` output fallback).
  const nvidia = await runCommand("nvidia-smi", [
    "--query-gpu=name,memory.total,memory.used,driver_version",
    "--format=csv,noheader",
  ]);
  if (nvidia) {
    const [name, total, used, driver] = nvidia
      .split("\n")[0]
      .split(",")
      .map((s) => s.trim());
    let cuda = await runCommand("nvidia-smi", [
      "--query-gpu=cuda_version",
      "--format=csv,noheader",
    ]);
    if (cuda !== null) {
      cuda = cuda.split("\n")[0].trim() || null;
    } else {
      const detailed = await runCommand("nvidia-smi", ["-q"]);
      const match = detailed === null ? null : detailed.match(/CUDA Version\s*:\s*([\w.]+)/);
      cuda = match ? match[1] : null;
    }
    gpu = {
      vendor: "nvidia",
      model: name || "unknown",
      vram_mb: parseNvidiaSmiMemory(total),
      vram_used_mb: parseNvidiaSmiMemory(used),
      driver_version: driver || null,
      cuda_version: cuda || null,
      telemetry: "nvml",
    };
  }
  if (!gpu && Deno.build.os === "linux") {
    // nvidia-smi failed or is absent: a broken NVML must not read as "no GPU"
    // while the CUDA stack is alive (issue #247).
    gpu = await detectNvidiaGpuWithoutNvml();
  }

  return {
    platform: Deno.build.os,
    arch: Deno.build.arch,
    cpu_count,
    mem_total_mb,
    gpu,
    detected_at: new Date().toISOString(),
  };
}

function gb(mb: number): string {
  return (mb / 1024).toFixed(1).replace(/\.0$/, "");
}

/**
 * One-paragraph human/LLM-readable summary of the hardware, for embedding in
 * the copilot system prompt so it can judge whether a model will fit.
 */
export function describeHardware(info: HardwareInfo): string {
  const parts: string[] = [];
  if (info.mem_total_mb !== null) parts.push(`${gb(info.mem_total_mb)} GB RAM`);
  parts.push(`${info.cpu_count} CPU` + (info.cpu_count === 1 ? "" : "s"));
  if (info.gpu) {
    const vram = info.gpu.vram_mb !== null ? `${gb(info.gpu.vram_mb)} GB VRAM` : "unknown VRAM";
    let free = "";
    if (info.gpu.vram_mb !== null && info.gpu.vram_used_mb !== null) {
      const freeMb = info.gpu.vram_mb - info.gpu.vram_used_mb;
      free = freeMb > 0 ? `, ${gb(freeMb)} GB free` : ", fully in use";
    }
    if (info.gpu.vram_mb === null) {
      // Issue #247: the GPU is present — only its telemetry is broken (or no
      // probe had numbers). Never let the copilot read this as "no GPU".
      parts.push(
        `GPU: ${info.gpu.model} — present, but VRAM telemetry is unavailable ` +
          `(nvidia-smi failed); treat VRAM as unknown when judging fit`,
      );
    } else {
      parts.push(`GPU: ${info.gpu.model} with ${vram}${free}`);
    }
  } else {
    parts.push("no GPU detected (CPU-only inference)");
  }
  return parts.join(", ");
}

/**
 * Requirement warnings (MOD-010): compare a model's declared requirements
 * against detected hardware and locally available dependencies.
 */
export async function modelRequirementWarnings(
  model: {
    id: string;
    name: string;
    vram_requirement_mb: number | null;
    ram_requirement_mb: number | null;
    dependencies: string[];
  },
  hardware: HardwareInfo,
): Promise<RequirementWarning[]> {
  const warnings: RequirementWarning[] = [];
  const warn = (message: string) =>
    warnings.push({ model_id: model.id, model_name: model.name, warning: message });

  // Only a positive VRAM requirement can be unmet: a model declaring 0 MB
  // (e.g. a local_cli runner that calls a remote API) needs no GPU at all,
  // so it never gets a VRAM/GPU warning (issue #242 — the old `!== null`
  // guard let 0 through and emitted a bogus "Requires 0 MB VRAM but no GPU
  // was detected" on GPU-less hosts).
  if (model.vram_requirement_mb !== null && model.vram_requirement_mb > 0) {
    if (!hardware.gpu) {
      warn(
        `Requires ${model.vram_requirement_mb} MB VRAM but no GPU was detected`,
      );
    } else if (hardware.gpu.vram_mb === null) {
      // Issue #247: the GPU is present — nvidia-smi (NVML) is the broken part.
      // Say so instead of "no GPU was detected".
      warn(
        `Requires ${model.vram_requirement_mb} MB VRAM — GPU present but ` +
          `nvidia-smi unavailable (VRAM telemetry unknown)`,
      );
    } else if (
      hardware.gpu.vram_mb < model.vram_requirement_mb
    ) {
      warn(
        `Requires ${model.vram_requirement_mb} MB VRAM but only ` +
          `${hardware.gpu.vram_mb} MB detected on ${hardware.gpu.model}`,
      );
    }
  }

  if (model.ram_requirement_mb !== null && hardware.mem_total_mb !== null) {
    if (hardware.mem_total_mb < model.ram_requirement_mb) {
      warn(
        `Requires ${model.ram_requirement_mb} MB RAM but only ` +
          `${hardware.mem_total_mb} MB detected`,
      );
    }
  }

  for (const dep of model.dependencies) {
    const found = await runCommand("which", [dep]);
    if (found === null) {
      warn(`Missing dependency: ${dep}`);
    }
  }

  return warnings;
}

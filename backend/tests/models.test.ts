import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { join } from "@std/path";
import { Application } from "@oak/oak";
import { getDb, resetDb } from "../src/db/database.ts";
import * as schema from "../src/db/schema.ts";
import {
  deleteModel,
  findModelsForTask,
  getModel,
  listModels,
  registerModel,
  setModelHealth,
  setModelInstalled,
  updateModel,
} from "../src/db/models.ts";
import { type StorageLayout, storageLayout } from "../src/storage/paths.ts";
import {
  fileExists,
  installFromLocal,
  installFromUrl,
  modelDir,
  modelFile,
  readVerificationRecord,
  removeModelFiles,
  verifyModelFile,
} from "../src/services/model_files.ts";
import { checkModelHealth } from "../src/services/model_health.ts";
import {
  describeHardware,
  detectHardware,
  detectNvidiaGpuWithoutNvml,
  type HardwareInfo,
  invalidateHardwareCache,
  modelRequirementWarnings,
  parseCudaProbeOutput,
  parseNvidiaProcInformation,
  parseNvidiaProcVersion,
  parseNvidiaSmiMemory,
} from "../src/services/hardware.ts";

let dataDir = "";
let layout: StorageLayout;
let userId: number;

function fakeHardware(overrides: Partial<HardwareInfo> = {}): HardwareInfo {
  return {
    platform: "linux",
    arch: "x86_64",
    cpu_count: 8,
    mem_total_mb: 16_384,
    gpu: {
      vendor: "nvidia",
      model: "Test GPU",
      vram_mb: 4096,
      vram_used_mb: 0,
      driver_version: "550.0",
      cuda_version: "12.4",
      telemetry: "nvml",
    },
    detected_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

async function writeSourceFile(name: string, content: Uint8Array): Promise<string> {
  const path = join(dataDir, name);
  await Deno.writeFile(path, content);
  return path;
}

describe("model manager", () => {
  beforeEach(() => {
    getDb(":memory:");
    userId = schema.createUser(
      `owner.${Math.random().toString(36).slice(2)}@example.com`,
      "hash123",
      "Owner",
    );
    dataDir = Deno.makeTempDirSync({ prefix: "cinemaitor_models_test_" });
    layout = storageLayout(dataDir);
  });

  afterEach(() => {
    resetDb();
    Deno.removeSync(dataDir, { recursive: true });
  });

  function registerT2I(name = "test-sd", extra: Record<string, unknown> = {}) {
    return registerModel(userId, {
      name,
      version: "1.0",
      backend: "local_cli",
      source: "local",
      license: "OpenRAIL",
      task_types: ["text_to_image"],
      output_types: ["image"],
      default_settings: { command: "sd-runner", steps: 20 },
      vram_requirement_mb: 4096,
      dependencies: ["python3"],
      ...extra,
    });
  }

  it("registers, lists, gets and filters models", () => {
    const m1 = registerT2I("alpha", { enabled: true });
    registerT2I("beta", {
      task_types: ["image_to_video"],
      default_settings: { command: "i2v-runner", endpoint: "http://127.0.0.1:9999" },
    });
    registerT2I("gamma", { enabled: false });

    assertEquals(listModels().length, 3);
    assertEquals(listModels({ enabled: true }).length, 2);
    const t2i = listModels({ task_type: "text_to_image" });
    assertEquals(t2i.length, 2);
    assertEquals(t2i.map((m) => m.name).sort(), ["alpha", "gamma"]);
    const i2v = listModels({ task_type: "image_to_video" });
    assertEquals(i2v.length, 1);
    assertEquals(i2v[0].name, "beta");

    const fetched = getModel(m1.id);
    assert(fetched);
    assertEquals(fetched.name, "alpha");
    assertEquals(fetched.backend, "local_cli");
    assertEquals(fetched.task_types, ["text_to_image"]);
    assertEquals(fetched.default_settings, { command: "sd-runner", steps: 20 });
    assertEquals(fetched.license, "OpenRAIL");
    assertEquals(fetched.enabled, true);
    assertEquals(fetched.installed_at, null);
    assertEquals(fetched.health_status, null);
  });

  it("rejects invalid registration input", () => {
    assertThrows(
      () => registerModel(userId, { name: "", version: "1", backend: "mock" }),
      Error,
      "name is required",
    );
    assertThrows(
      () => registerModel(userId, { name: "x", version: "1", backend: "nope" as "mock" }),
      Error,
      "backend must be one of",
    );
    assertThrows(
      () =>
        registerModel(userId, {
          name: "x",
          version: "1",
          backend: "mock",
          task_types: ["bogus_task"],
        }),
      Error,
      "unknown task type",
    );
  });

  it("rejects backends registered without their required settings", () => {
    assertThrows(
      () => registerModel(userId, { name: "x", version: "1", backend: "local_cli" }),
      Error,
      "require a 'command'",
    );
    assertThrows(
      () =>
        registerModel(userId, {
          name: "x",
          version: "1",
          backend: "local_cli",
          default_settings: { command: "   " },
        }),
      Error,
      "require a 'command'",
    );
    assertThrows(
      () =>
        registerModel(userId, {
          name: "y",
          version: "1",
          backend: "comfyui",
          default_settings: { endpoint: "http://127.0.0.1:8188" },
        }),
      Error,
      "non-empty 'workflow'",
    );
    assertThrows(
      () =>
        registerModel(userId, {
          name: "z",
          version: "1",
          backend: "comfyui",
          default_settings: { workflow: { "1": {} } },
        }),
      Error,
      "an 'endpoint' http(s) URL",
    );
    const ok = registerModel(userId, {
      name: "valid",
      version: "1",
      backend: "local_cli",
      default_settings: { command: "runner", args: ["--out", "{output}"] },
    });
    assertEquals(ok.default_settings.command, "runner");
  });

  it("only re-validates settings on update when settings or backend are touched", () => {
    const m = registerModel(userId, {
      name: "updatable",
      version: "1",
      backend: "local_cli",
      default_settings: { command: "runner" },
    });
    // Unrelated edits pass without re-validating settings.
    const renamed = updateModel(userId, m.id, { name: "renamed" });
    assert(renamed);
    // Clearing the command is rejected.
    assertThrows(
      () => updateModel(userId, m.id, { default_settings: { steps: 20 } }),
      Error,
      "require a 'command'",
    );
    // Switching backend to local_cli without a command is rejected.
    const asMock = updateModel(userId, m.id, {
      backend: "mock",
      default_settings: {},
    });
    assert(asMock);
    assertThrows(
      () => updateModel(userId, m.id, { backend: "local_cli" }),
      Error,
      "require a 'command'",
    );
    // Switching back with valid settings works.
    const back = updateModel(userId, m.id, {
      backend: "local_cli",
      default_settings: { command: "other" },
    });
    assert(back);
    assertEquals(back.backend, "local_cli");
    assertEquals(back.default_settings, { command: "other" });
  });

  it("lets unrelated edits through on a legacy broken local_cli row", () => {
    // Pre-fix databases may hold local_cli rows without a command; edits that
    // don't touch settings/backend must not be blocked by that legacy state.
    const db = getDb();
    const now = new Date().toISOString();
    (
      db.prepare(
        `INSERT INTO models (id, name, version, backend, task_types_json, default_settings_json, created_at, updated_at)
         VALUES ('legacy-broken', 'legacy', '1', 'local_cli', '[]', '{}', ?, ?)`,
      ) as { run: (...params: unknown[]) => unknown }
    ).run(now, now);
    const renamed = updateModel(userId, "legacy-broken", { name: "legacy-renamed" });
    assert(renamed);
    assertEquals(renamed.name, "legacy-renamed");
    assertThrows(
      () => updateModel(userId, "legacy-broken", { default_settings: { steps: 5 } }),
      Error,
      "require a 'command'",
    );
  });

  it("normalizes HF dashed task type aliases to canonical underscores", () => {
    const m = registerT2I("dashed", {
      task_types: ["image-to-image", "text_to_image", "text-to-image"],
    });
    const fetched = getModel(m.id);
    assert(fetched);
    // Aliases normalize; duplicates collapse to the first canonical order.
    assertEquals(fetched.task_types, ["image_to_image", "text_to_image"]);

    const updated = updateModel(userId, m.id, { task_types: ["image-to-video"] });
    assert(updated);
    assertEquals(updated.task_types, ["image_to_video"]);

    assertThrows(
      () =>
        registerModel(userId, {
          name: "bad-alias",
          version: "1",
          backend: "mock",
          task_types: ["foo-bar"],
        }),
      Error,
      "unknown task type",
    );
  });

  it("task mapping returns only usable models for a task", () => {
    const m1 = registerT2I("t2i-model");
    const m2 = registerModel(userId, {
      name: "i2v-model",
      version: "1.0",
      backend: "local_cli",
      task_types: ["image_to_video"],
      enabled: false,
      default_settings: { command: "i2v-runner" },
    });
    const t2i = findModelsForTask("text_to_image");
    assertEquals(t2i.map((m) => m.id), [m1.id]);
    const i2vEnabled = findModelsForTask("image_to_video");
    assertEquals(i2vEnabled.length, 0);
    const i2vAll = findModelsForTask("image_to_video", false);
    assertEquals(i2vAll.map((m) => m.id), [m2.id]);
  });

  it("updates models including enable/disable", () => {
    const m = registerT2I();
    const disabled = updateModel(userId, m.id, { enabled: false });
    assert(disabled);
    assertEquals(disabled.enabled, false);
    const reenabled = updateModel(userId, m.id, {
      enabled: true,
      license: "MIT",
      default_settings: { command: "sd-runner", steps: 30 },
    });
    assert(reenabled);
    assertEquals(reenabled.enabled, true);
    assertEquals(reenabled.license, "MIT");
    assertEquals(reenabled.default_settings, { command: "sd-runner", steps: 30 });

    assertEquals(
      updateModel(userId, "missing-id", { enabled: true }),
      undefined,
    );
    assertThrows(
      () => updateModel(userId, m.id, { task_types: ["bogus"] }),
      Error,
      "unknown task type",
    );
  });

  it("installs a local model with checksum", async () => {
    const m = registerT2I();
    const source = await writeSourceFile("model-src.bin", new Uint8Array([1, 2, 3, 4]));

    const result = await installFromLocal(layout, m.id, source);
    assert(result.fileHash.length === 64);
    assertEquals(result.fileBytes, 4);

    const installed = setModelInstalled(m.id, result.fileHash);
    assert(installed);
    assertEquals(installed.file_hash, result.fileHash);
    assertEquals(installed.installed_at !== null, true);
    const file = modelFile(layout, m.id);
    const stat = await Deno.stat(file);
    assertEquals(stat.size, 4);
  });

  it("install from local rejects missing sources", async () => {
    const m = registerT2I();
    await assertRejects(
      () => installFromLocal(layout, m.id, join(dataDir, "nope.bin")),
      Error,
      "does not exist",
    );
  });

  it("verifies checksums and detects tampering", async () => {
    const m = registerT2I();
    const source = await writeSourceFile("m.bin", new Uint8Array([9, 9, 9]));
    const result = await installFromLocal(layout, m.id, source);
    const installed = setModelInstalled(m.id, result.fileHash);
    assert(installed);
    assert(installed.file_hash);

    const ok = await verifyModelFile(layout, m.id, installed.file_hash);
    assertEquals(ok.valid, true);

    await Deno.writeFile(modelFile(layout, m.id), new Uint8Array([0, 0, 0]));
    const bad = await verifyModelFile(layout, m.id, installed.file_hash);
    assertEquals(bad.valid, false);
    assert(bad.message.includes("mismatch"));
  });

  async function mockDownloadServerApp(app: Application): Promise<{
    url: string;
    stop: () => void;
  }> {
    const probe = await Deno.listen({ port: 0, hostname: "127.0.0.1" });
    const port = (probe.addr as Deno.NetAddr).port;
    await probe.close();
    const abort = new AbortController();
    const listenP = app.listen({ port, hostname: "127.0.0.1", signal: abort.signal });
    listenP.catch(() => {}); // aborted in stop(); nothing to do
    // Wait until the mock server answers.
    for (let i = 0; i < 100; i++) {
      try {
        await fetch(`http://127.0.0.1:${port}/`);
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 25));
      }
    }
    return { url: `http://127.0.0.1:${port}`, stop: () => abort.abort() };
  }

  function mockDownloadServer(body: Uint8Array) {
    const app = new Application();
    app.use((ctx) => {
      ctx.response.body = body;
      ctx.response.status = 200;
    });
    return mockDownloadServerApp(app);
  }

  interface ScriptedRequest {
    path: string;
    range: string | null;
    attempt: number;
  }

  interface ScriptedResponse {
    status: number;
    body?: Uint8Array;
    /** Advertise this Content-Length; if bigger than the body, simulates a truncated transfer. */
    truncatedContentLength?: number;
    contentRange?: string;
  }

  /** A mock download server driven by a per-path request script. */
  async function scriptedDownloadServer(
    script: (req: ScriptedRequest) => ScriptedResponse,
  ): Promise<{ url: string; requests: ScriptedRequest[]; stop: () => void }> {
    const requests: ScriptedRequest[] = [];
    const attempts = new Map<string, number>();
    const app = new Application();
    app.use((ctx) => {
      const path = ctx.request.url.pathname;
      const attempt = (attempts.get(path) ?? 0) + 1;
      attempts.set(path, attempt);
      const req: ScriptedRequest = { path, range: ctx.request.headers.get("range"), attempt };
      requests.push(req);
      const res = script(req);
      ctx.response.status = res.status;
      if (res.contentRange) ctx.response.headers.set("Content-Range", res.contentRange);
      if (res.status === 416) {
        ctx.response.body = new Uint8Array(0);
        return;
      }
      const body = res.body ?? new Uint8Array(0);
      if (res.truncatedContentLength !== undefined) {
        ctx.response.headers.set("Content-Length", String(res.truncatedContentLength));
        ctx.response.body = new ReadableStream({
          start(c) {
            c.enqueue(body);
            c.close();
          },
        });
      } else {
        ctx.response.body = body;
      }
    });
    return { ...(await mockDownloadServerApp(app)), requests };
  }

  it("installs from a URL source", async () => {
    const m = registerModel(userId, {
      name: "url-model",
      version: "1.0",
      backend: "mock",
      source: "url",
      repository_url: "",
    });
    const payload = new Uint8Array([...Array(256).keys()].map((i) => i % 251));
    const mock = await mockDownloadServer(payload);
    try {
      const result = await installFromUrl(layout, m.id, `${mock.url}/model.bin`, {
        maxBytes: 1024 * 1024,
      });
      assertEquals(result.fileBytes, 256);
      assertEquals(
        (await verifyModelFile(layout, m.id, result.fileHash)).valid,
        true,
      );
    } finally {
      mock.stop();
    }
  });

  it("reports download progress through onProgress with the remote total", async () => {
    const m = registerModel(userId, {
      name: "progress-model",
      version: "1.0",
      backend: "mock",
      source: "url",
      repository_url: "",
    });
    const payload = new Uint8Array(1000).fill(1);
    const app = new Application();
    app.use((ctx) => {
      ctx.response.status = 200;
      ctx.response.headers.set("Content-Length", String(payload.byteLength));
      // Stream in two spaced chunks so the callback fires more than once.
      ctx.response.body = new ReadableStream({
        async start(c) {
          c.enqueue(payload.slice(0, 600));
          await new Promise((r) => setTimeout(r, 10));
          c.enqueue(payload.slice(600));
          c.close();
        },
      });
    });
    const mock = await mockDownloadServerApp(app);
    try {
      const samples: [number, number | null][] = [];
      const result = await installFromUrl(layout, m.id, `${mock.url}/model.bin`, {
        maxBytes: 1024 * 1024,
        onProgress: (received, total) => samples.push([received, total]),
      });
      assertEquals(result.fileBytes, 1000);
      assert(samples.length >= 2, `expected multiple samples, got ${samples.length}`);
      assertEquals(samples[0][0], 0);
      assertEquals(samples[0][1], 1000);
      assertEquals(samples[samples.length - 1], [1000, 1000]);
      for (const sample of samples) assertEquals(sample[1], 1000);
      for (let i = 1; i < samples.length; i++) {
        assert(samples[i][0] >= samples[i - 1][0], "received must be non-decreasing");
      }
    } finally {
      mock.stop();
    }
  });

  it("reports indeterminate progress when the response has no Content-Length", async () => {
    const m = registerModel(userId, {
      name: "progress-indeterminate",
      version: "1.0",
      backend: "mock",
      source: "url",
      repository_url: "",
    });
    const payload = new Uint8Array(512).fill(2);
    const app = new Application();
    app.use((ctx) => {
      ctx.response.status = 200;
      // No Content-Length: chunked transfer, total unknown.
      ctx.response.body = new ReadableStream({
        start(c) {
          c.enqueue(payload);
          c.close();
        },
      });
    });
    const mock = await mockDownloadServerApp(app);
    try {
      const samples: [number, number | null][] = [];
      const result = await installFromUrl(layout, m.id, `${mock.url}/model.bin`, {
        maxBytes: 1024 * 1024,
        onProgress: (received, total) => samples.push([received, total]),
      });
      assertEquals(result.fileBytes, 512);
      assert(samples.length >= 2);
      for (const sample of samples) assertEquals(sample[1], null);
      assertEquals(samples[samples.length - 1][0], 512);
    } finally {
      mock.stop();
    }
  });

  it("url install forwards the HF token only for the HF origin", async () => {
    const m = registerModel(userId, {
      name: "hf-gated-model",
      version: "1.0",
      backend: "mock",
      source: "url",
      repository_url: "",
    });
    const seenAuth: (string | null)[] = [];
    const payload = new Uint8Array(64).fill(7);
    const app = new Application();
    app.use((ctx) => {
      seenAuth.push(ctx.request.headers.get("authorization"));
      ctx.response.body = payload;
      ctx.response.status = 200;
    });
    const mock = await mockDownloadServerApp(app);
    seenAuth.length = 0; // drop the readiness-probe request(s)
    const oldHfToken = Deno.env.get("HF_TOKEN");
    const oldHfPublicBase = Deno.env.get("HF_PUBLIC_BASE");
    Deno.env.set("HF_TOKEN", "hf_test_token_123");
    try {
      // Origin matches the HF public base → the token is forwarded so gated
      // repos (accepted gate + valid token) can download their weights.
      Deno.env.set("HF_PUBLIC_BASE", mock.url);
      await installFromUrl(layout, m.id, `${mock.url}/resolve/main/w.safetensors`, {
        maxBytes: 1024 * 1024,
      });
      assertEquals(seenAuth, ["Bearer hf_test_token_123"]);

      // A different origin → the token is never leaked to other hosts.
      seenAuth.length = 0;
      Deno.env.set("HF_PUBLIC_BASE", "http://127.0.0.1:9");
      await installFromUrl(layout, m.id, `${mock.url}/other/w.safetensors`, {
        maxBytes: 1024 * 1024,
      });
      assertEquals(seenAuth, [null]);
    } finally {
      if (oldHfToken === undefined) Deno.env.delete("HF_TOKEN");
      else Deno.env.set("HF_TOKEN", oldHfToken);
      if (oldHfPublicBase === undefined) Deno.env.delete("HF_PUBLIC_BASE");
      else Deno.env.set("HF_PUBLIC_BASE", oldHfPublicBase);
      mock.stop();
    }
  });

  it("url install rejects oversized payloads", async () => {
    const m = registerT2I();
    const mock = await mockDownloadServer(new Uint8Array(5).fill(1));
    try {
      await assertRejects(
        () => installFromUrl(layout, m.id, `${mock.url}/big`, { maxBytes: 2 }),
        Error,
        "exceeds limit",
      );
    } finally {
      mock.stop();
    }
  });

  it("url install streams to disk with no size limit when maxBytes is 0", async () => {
    const m = registerT2I();
    const payload = new Uint8Array(64 * 1024);
    for (let i = 0; i < payload.length; i++) payload[i] = i % 251;
    const mock = await mockDownloadServer(payload);
    try {
      const result = await installFromUrl(layout, m.id, `${mock.url}/model.bin`, {
        maxBytes: 0,
      });
      assertEquals(result.fileBytes, payload.length);
      assertEquals((await verifyModelFile(layout, m.id, result.fileHash)).valid, true);
      const dirEntries: string[] = [];
      for await (const entry of Deno.readDir(modelDir(layout, m.id))) {
        dirEntries.push(entry.name);
      }
      assertEquals([...dirEntries].sort(), ["model.bin", "model.bin.verified"]);
    } finally {
      mock.stop();
    }
  });

  it("url install enforces the cap mid-stream without Content-Length and cleans up", async () => {
    const m = registerT2I();
    const app = new Application();
    app.use((ctx) => {
      if (!ctx.request.url.pathname.endsWith("/model.bin")) {
        ctx.response.body = new Uint8Array(0);
        return;
      }
      // Chunked body (no Content-Length) larger than the 2-byte cap.
      ctx.response.body = new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(8).fill(9));
          c.close();
        },
      });
    });
    const mock = await mockDownloadServerApp(app);
    try {
      await assertRejects(
        () => installFromUrl(layout, m.id, `${mock.url}/model.bin`, { maxBytes: 2 }),
        Error,
        "exceeds limit",
      );
    } finally {
      mock.stop();
    }
    assert(!(await fileExists(modelFile(layout, m.id))));
    const leftovers: string[] = [];
    for await (const entry of Deno.readDir(modelDir(layout, m.id))) {
      leftovers.push(entry.name);
    }
    assertEquals(leftovers, []);
  });

  it("url install resumes from the part file after a mid-stream failure", async () => {
    const m = registerT2I();
    const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const mock = await scriptedDownloadServer((req) => {
      if (req.path !== "/resume") return { status: 200, body: new Uint8Array(0) };
      if (req.attempt === 1) {
        // First pass dies after 4 of 10 bytes.
        return { status: 200, body: payload.subarray(0, 4), truncatedContentLength: 10 };
      }
      // Second pass must resume the Range request.
      return { status: 206, body: payload.subarray(4), contentRange: "bytes 4-9/10" };
    });
    try {
      const result = await installFromUrl(layout, m.id, `${mock.url}/resume`, {
        maxBytes: 0,
        retryBaseDelayMs: 5,
        retryMaxDelayMs: 20,
      });
      assertEquals(result.fileBytes, 10);
      const onDisk = new Uint8Array(await Deno.readFile(modelFile(layout, m.id)));
      assertEquals(onDisk, payload);
      const res = mock.requests.filter((r) => r.path === "/resume");
      assertEquals(res.length, 2);
      assertEquals(res[0].range, null);
      assertEquals(res[1].range, "bytes=4-");
      assert(!(await fileExists(`${modelFile(layout, m.id)}.part`)));
    } finally {
      mock.stop();
    }
  });

  it("url install restarts cleanly when the server ignores Range", async () => {
    const m = registerT2I();
    const payload = new Uint8Array(10).fill(7);
    const mock = await scriptedDownloadServer((req) => {
      if (req.path !== "/full") return { status: 200, body: new Uint8Array(0) };
      if (req.attempt === 1) {
        return { status: 200, body: payload.subarray(0, 3), truncatedContentLength: 10 };
      }
      // Second pass: the server ignores Range and sends the whole file again.
      return { status: 200, body: payload };
    });
    try {
      const result = await installFromUrl(layout, m.id, `${mock.url}/full`, {
        maxBytes: 0,
        retryBaseDelayMs: 5,
        retryMaxDelayMs: 20,
      });
      assertEquals(result.fileBytes, 10);
      // Must be the full 10 bytes, not a 3 + 10 concatenation.
      const onDisk = new Uint8Array(await Deno.readFile(modelFile(layout, m.id)));
      assertEquals(onDisk, payload);
      const res = mock.requests.filter((r) => r.path === "/full");
      assertEquals(res.length, 2);
      assertEquals(res[1].range, "bytes=3-");
    } finally {
      mock.stop();
    }
  });

  it("url install finalizes a complete part file when the server answers 416", async () => {
    const m = registerT2I();
    const payload = new Uint8Array(10).fill(42);
    const mock = await scriptedDownloadServer((req) => {
      if (req.path !== "/done") return { status: 200, body: new Uint8Array(0) };
      return { status: 416, contentRange: "bytes */10" };
    });
    const partUrl = `${mock.url}/done`;
    await Deno.mkdir(modelDir(layout, m.id), { recursive: true });
    await Deno.writeFile(`${modelFile(layout, m.id)}.part`, payload);
    await Deno.writeTextFile(`${modelFile(layout, m.id)}.part.url`, partUrl);
    try {
      const result = await installFromUrl(layout, m.id, `${mock.url}/done`, {
        maxBytes: 0,
        retryBaseDelayMs: 5,
      });
      assertEquals(result.fileBytes, 10);
      const onDisk = new Uint8Array(await Deno.readFile(modelFile(layout, m.id)));
      assertEquals(onDisk, payload);
      assert(!(await fileExists(`${modelFile(layout, m.id)}.part`)));
    } finally {
      mock.stop();
    }
  });

  it("url install discards a part file left by a different source url", async () => {
    const m = registerT2I();
    const payload = new Uint8Array(5).fill(3);
    const mock = await scriptedDownloadServer((req) => {
      if (req.path !== "/other") return { status: 200, body: new Uint8Array(0) };
      return { status: 200, body: payload };
    });
    await Deno.mkdir(modelDir(layout, m.id), { recursive: true });
    await Deno.writeFile(`${modelFile(layout, m.id)}.part`, new Uint8Array(2).fill(99));
    await Deno.writeTextFile(
      `${modelFile(layout, m.id)}.part.url`,
      "https://example.com/some-old-weight.bin",
    );
    try {
      const result = await installFromUrl(layout, m.id, `${mock.url}/other`, {
        maxBytes: 0,
        retryBaseDelayMs: 5,
      });
      assertEquals(result.fileBytes, 5);
      const onDisk = new Uint8Array(await Deno.readFile(modelFile(layout, m.id)));
      assertEquals(onDisk, payload);
      // The stale part was discarded, so exactly one fresh download happened.
      assertEquals(mock.requests.filter((r) => r.path === "/other").length, 1);
    } finally {
      mock.stop();
    }
  });

  it("url install retries transient 5xx responses before succeeding", async () => {
    const m = registerT2I();
    const payload = new Uint8Array(6).fill(9);
    const mock = await scriptedDownloadServer((req) => {
      if (req.path !== "/flaky") return { status: 200, body: new Uint8Array(0) };
      if (req.attempt === 1) return { status: 503, body: new Uint8Array(0) };
      return { status: 200, body: payload };
    });
    try {
      const result = await installFromUrl(layout, m.id, `${mock.url}/flaky`, {
        maxBytes: 0,
        retryBaseDelayMs: 5,
        retryMaxDelayMs: 20,
      });
      assertEquals(result.fileBytes, 6);
      assertEquals(mock.requests.filter((r) => r.path === "/flaky").length, 2);
    } finally {
      mock.stop();
    }
  });

  it("url install leaves no files behind on permanent HTTP errors", async () => {
    const m = registerT2I();
    const mock = await scriptedDownloadServer((req) => {
      if (req.path !== "/missing") return { status: 200, body: new Uint8Array(0) };
      return { status: 404, body: new Uint8Array(0) };
    });
    try {
      await assertRejects(
        () =>
          installFromUrl(layout, m.id, `${mock.url}/missing`, {
            maxBytes: 0,
            retryBaseDelayMs: 5,
          }),
        Error,
        "HTTP 404",
      );
      // Permanent errors are not retried.
      assertEquals(mock.requests.filter((r) => r.path === "/missing").length, 1);
    } finally {
      mock.stop();
    }
    assert(!(await fileExists(modelFile(layout, m.id))));
    const leftovers: string[] = [];
    for await (const entry of Deno.readDir(modelDir(layout, m.id))) {
      leftovers.push(entry.name);
    }
    assertEquals(leftovers, []);
  });

  it("health check: mock, missing file, deps, checksum, endpoint", async () => {
    // mock backend is healthy without files
    const mock = registerModel(userId, {
      name: "mock-model",
      version: "1.0",
      backend: "mock",
      task_types: ["text_to_image"],
    });
    const mockHealth = await checkModelHealth(layout, mock);
    assertEquals(mockHealth.status, "ok");

    // uninstalled non-mock model
    const notInstalled = registerT2I("uninstalled");
    const missingFile = await checkModelHealth(layout, notInstalled);
    assertEquals(missingFile.status, "error");
    assert(missingFile.message.includes("not installed"));

    // installed with no external dependencies: healthy
    const installed = registerModel(userId, {
      name: "health-model",
      version: "1.0",
      backend: "local_cli",
      task_types: ["text_to_image"],
      default_settings: { command: "sd-runner" },
    });
    const src = await writeSourceFile("health-src.bin", new Uint8Array([5, 5]));
    const res = await installFromLocal(layout, installed.id, src);
    const installedRow = setModelInstalled(installed.id, res.fileHash);
    assert(installedRow);
    const healthy = await checkModelHealth(layout, installedRow);
    assertEquals(healthy.status, "ok");

    // missing dependency
    const noDep = registerModel(userId, {
      name: "nodep-model",
      version: "1.0",
      backend: "local_cli",
      task_types: ["text_to_image"],
      dependencies: ["definitely_not_a_real_command_xyz"],
      default_settings: { command: "sd-runner" },
    });
    const src2 = await writeSourceFile("nd-src.bin", new Uint8Array([7]));
    const r2 = await installFromLocal(layout, noDep.id, src2);
    setModelInstalled(noDep.id, r2.fileHash);
    const depHealth = await checkModelHealth(layout, noDep);
    assertEquals(depHealth.status, "error");
    assert(depHealth.message.includes("definitely_not_a_real_command_xyz"));

    // checksum mismatch
    await Deno.writeFile(modelFile(layout, installed.id), new Uint8Array([6, 6]));
    const mismatch = await checkModelHealth(layout, installedRow);
    assertEquals(mismatch.status, "error");
    assert(mismatch.message.includes("mismatch"));

    // http endpoint unreachable
    const http = registerModel(userId, {
      name: "http-model",
      version: "1.0",
      backend: "local_http",
      task_types: ["text_to_image"],
      default_settings: { endpoint: "http://127.0.0.1:1/health" },
    });
    const src3 = await writeSourceFile("h-src.bin", new Uint8Array([8]));
    const r3 = await installFromLocal(layout, http.id, src3);
    setModelInstalled(http.id, r3.fileHash);
    const unreachable = await checkModelHealth(layout, http);
    assertEquals(unreachable.status, "error");
    assert(unreachable.message.includes("unreachable"));

    // health persistence
    const updated = setModelHealth(installedRow.id, "error", "boom");
    assertEquals(updated?.health_status, "error");
    assertEquals(updated?.health_error, "boom");
  });

  it("health check: verification sidecar skips the re-hash for unchanged files", async () => {
    const m = registerModel(userId, {
      name: "cache-model",
      version: "1.0",
      backend: "local_cli",
      task_types: ["text_to_image"],
      default_settings: { command: "sd-runner" },
    });
    const src = await writeSourceFile("cache-src.bin", new Uint8Array([1, 2, 3]));
    const res = await installFromLocal(layout, m.id, src);
    const row = setModelInstalled(m.id, res.fileHash);
    assert(row);
    const file = modelFile(layout, m.id);

    // Install seeds the record; the health check takes the fast path.
    const record = await readVerificationRecord(layout, m.id);
    assert(record);
    assertEquals(record.hash, row.file_hash);
    const first = await checkModelHealth(layout, row);
    assertEquals(first.status, "ok");
    assert(first.message.includes("unchanged since last verification"));

    // Same size + restored mtime -> the record is trusted (documented
    // trade-off; the explicit verify endpoint always re-hashes).
    const before = await Deno.stat(file);
    await Deno.writeFile(file, new Uint8Array([9, 9, 9]));
    await Deno.utime(file, before.atime ?? new Date(0), before.mtime ?? new Date(0));
    const trusted = await checkModelHealth(layout, row);
    assertEquals(trusted.status, "ok");
    assert(trusted.message.includes("unchanged since last verification"));

    // A real rewrite changes the mtime -> full re-hash -> mismatch caught.
    // Set the mtime explicitly: two writes can land in the same mtime
    // granularity tick on a fast machine, which would take the fast path.
    await Deno.writeFile(file, new Uint8Array([4, 5, 6, 7]));
    await Deno.utime(
      file,
      before.atime ?? new Date(0),
      new Date((before.mtime?.getTime() ?? 0) + 60_000),
    );
    const stale = await checkModelHealth(layout, row);
    assertEquals(stale.status, "error");
    assert(stale.message.includes("mismatch"));

    // Restoring the file triggers a full re-hash and refreshes the record.
    // Set the mtime explicitly: the copy can land in the same granularity
    // tick as the install (as in the step above), which would take the
    // fast path instead of re-hashing.
    await Deno.copyFile(src, file);
    await Deno.utime(
      file,
      before.atime ?? new Date(0),
      new Date((before.mtime?.getTime() ?? 0) + 120_000),
    );
    const restored = await checkModelHealth(layout, row);
    assertEquals(restored.status, "ok");
    assert(restored.message.includes("File verified"));
    const fresh = await readVerificationRecord(layout, m.id);
    assert(fresh);
    assertEquals(fresh.hash, row.file_hash);

    // The explicit verify always performs a full hash (no fast path).
    const full = await verifyModelFile(layout, m.id, row.file_hash);
    assertEquals(full.valid, true);
    assertEquals(full.message, "Checksum matches");
  });

  it("health check: remote backends are healthy without a local file", async () => {
    const comfyDown = registerModel(userId, {
      name: "comfy-remote-down",
      version: "1.0",
      backend: "comfyui",
      task_types: ["text_to_image"],
      default_settings: { endpoint: "http://127.0.0.1:1/health", workflow: { "1": {} } },
    });
    const unreachable = await checkModelHealth(layout, comfyDown);
    assertEquals(unreachable.status, "error");
    assert(unreachable.message.includes("unreachable"));

    const server = await mockDownloadServer(new Uint8Array([1]));
    try {
      const comfyUp = registerModel(userId, {
        name: "comfy-remote-up",
        version: "1.0",
        backend: "comfyui",
        task_types: ["text_to_image"],
        default_settings: { endpoint: `${server.url}/health`, workflow: { "1": {} } },
      });
      const ok = await checkModelHealth(layout, comfyUp);
      assertEquals(ok.status, "ok");
      assert(ok.message.includes("remote runtime"));
    } finally {
      server.stop();
    }
  });

  it("removes model files and registry entry", async () => {
    const m = registerT2I();
    const src = await writeSourceFile("rm-src.bin", new Uint8Array([3]));
    const res = await installFromLocal(layout, m.id, src);
    setModelInstalled(m.id, res.fileHash);
    assertEquals(await Deno.stat(modelFile(layout, m.id)).then((s) => s.isFile), true);

    const deleted = deleteModel(userId, m.id);
    assertEquals(deleted, true);
    await removeModelFiles(layout, m.id);
    let exists = true;
    try {
      await Deno.stat(modelFile(layout, m.id));
    } catch {
      exists = false;
    }
    assertEquals(exists, false);
    assertEquals(getModel(m.id), undefined);
  });

  it("detects hardware with a stable shape", async () => {
    const hw = await detectHardware();
    assertEquals(hw.platform, Deno.build.os);
    assert(hw.cpu_count >= 1);
    assert(hw.mem_total_mb === null || hw.mem_total_mb > 0);
    if (hw.gpu) {
      assertEquals(typeof hw.gpu.model, "string");
      assert(hw.gpu.vram_mb === null || hw.gpu.vram_mb > 0);
      assert(hw.gpu.vram_used_mb === null || hw.gpu.vram_used_mb >= 0);
    }
  });

  it("parses nvidia-smi memory values with units", () => {
    assertEquals(parseNvidiaSmiMemory("97871 MiB"), 97871);
    assertEquals(parseNvidiaSmiMemory("97871"), 97871);
    assertEquals(parseNvidiaSmiMemory("95.5 GB"), 97792);
    assertEquals(parseNvidiaSmiMemory("1 GB"), 1024);
    assertEquals(parseNvidiaSmiMemory("2048 KB"), 2);
    assertEquals(parseNvidiaSmiMemory("512 B"), 0);
    assertEquals(parseNvidiaSmiMemory(null), null);
    assertEquals(parseNvidiaSmiMemory(""), null);
    assertEquals(parseNvidiaSmiMemory("n/a"), null);
  });

  it("describes hardware for the copilot system prompt", () => {
    const full: HardwareInfo = {
      platform: "linux",
      arch: "x86_64",
      cpu_count: 32,
      mem_total_mb: 262144,
      gpu: {
        vendor: "nvidia",
        model: "NVIDIA RTX PRO 6000 Blackwell",
        vram_mb: 97871,
        vram_used_mb: 2048,
        driver_version: "570.81.09",
        cuda_version: "12.6",
        telemetry: "nvml",
      },
      detected_at: "2026-08-26T00:00:00.000Z",
    };
    const desc = describeHardware(full);
    assert(desc.includes("256 GB RAM"), desc);
    assert(desc.includes("32 CPUs"), desc);
    assert(desc.includes("NVIDIA RTX PRO 6000 Blackwell"), desc);
    assert(desc.includes("95.6 GB VRAM"), desc);
    assert(desc.includes("93.6 GB free"), desc);

    const noGpu = describeHardware({ ...full, gpu: null });
    assert(noGpu.includes("no GPU detected (CPU-only inference)"), noGpu);

    const busy = describeHardware({
      ...full,
      gpu: { ...full.gpu as NonNullable<HardwareInfo["gpu"]>, vram_used_mb: 97871 },
    });
    assert(busy.includes("fully in use"), busy);
  });

  it("caches hardware detection for repeated calls", async () => {
    invalidateHardwareCache();
    const a = await detectHardware();
    const b = await detectHardware();
    assert(b === a, "expected the cached object to be reused");
    invalidateHardwareCache();
    const c = await detectHardware();
    assert(c !== a, "expected a fresh probe after invalidation");
    invalidateHardwareCache();
  });

  it("detects an nvidia gpu through nvidia-smi on PATH", async () => {
    const binDir = await Deno.makeTempDir();
    const bin = join(binDir, "nvidia-smi");
    // Argument-aware fake emulating an nvidia-smi where `cuda_version` is
    // still a valid --query-gpu field (drivers < 590).
    await Deno.writeTextFile(
      bin,
      [
        "#!/bin/sh",
        'case "$*" in',
        "  *--query-gpu=cuda_version*) printf '12.6\\n' ;;",
        "  *--query-gpu=*) printf 'NVIDIA RTX PRO 6000 Blackwell Max-Q, 97871 MiB, 2048 MiB, 570.81.09\\n' ;;",
        "  *) printf 'CUDA Version                                         : 12.6\\n' ;;",
        "esac",
        "",
      ].join("\n"),
    );
    await Deno.chmod(bin, 0o755);
    const oldPath = Deno.env.get("PATH") ?? "";
    Deno.env.set("PATH", `${binDir}:${oldPath}`);
    invalidateHardwareCache();
    try {
      const hw = await detectHardware();
      assertEquals(hw.gpu?.vendor, "nvidia");
      assertEquals(hw.gpu?.model, "NVIDIA RTX PRO 6000 Blackwell Max-Q");
      assertEquals(hw.gpu?.vram_mb, 97871);
      assertEquals(hw.gpu?.vram_used_mb, 2048);
      assertEquals(hw.gpu?.driver_version, "570.81.09");
      assertEquals(hw.gpu?.cuda_version, "12.6");
    } finally {
      invalidateHardwareCache();
      Deno.env.set("PATH", oldPath);
      await Deno.remove(binDir, { recursive: true });
    }
  });

  it("still detects the gpu when cuda_version is not a queryable field (driver >= 590)", async () => {
    const binDir = await Deno.makeTempDir();
    const bin = join(binDir, "nvidia-smi");
    // Emulates nvidia-smi 590+ (e.g. driver 595 on Blackwell): a query that
    // contains `cuda_version` fails the whole command, so the CUDA version
    // can only be read from the `-q` detailed output.
    await Deno.writeTextFile(
      bin,
      [
        "#!/bin/sh",
        'case "$*" in',
        "  *--query-gpu=cuda_version*) echo 'Field \"cuda_version\" is not a valid field to query.' >&2; exit 2 ;;",
        "  *--query-gpu=*) printf 'NVIDIA RTX PRO 6000 Blackwell Max-Q Workstation Edition, 97887 MiB, 85515 MiB, 595.84\\n' ;;",
        "  *) printf 'CUDA Version                                         : 13.2\\n' ;;",
        "esac",
        "",
      ].join("\n"),
    );
    await Deno.chmod(bin, 0o755);
    const oldPath = Deno.env.get("PATH") ?? "";
    Deno.env.set("PATH", `${binDir}:${oldPath}`);
    invalidateHardwareCache();
    try {
      const hw = await detectHardware();
      assertEquals(hw.gpu?.vendor, "nvidia");
      assertEquals(hw.gpu?.model, "NVIDIA RTX PRO 6000 Blackwell Max-Q Workstation Edition");
      assertEquals(hw.gpu?.vram_mb, 97887);
      assertEquals(hw.gpu?.vram_used_mb, 85515);
      assertEquals(hw.gpu?.driver_version, "595.84");
      // Fallback to the `-q` detailed output must recover the CUDA version.
      assertEquals(hw.gpu?.cuda_version, "13.2");
    } finally {
      invalidateHardwareCache();
      Deno.env.set("PATH", oldPath);
      await Deno.remove(binDir, { recursive: true });
    }
  });

  // -- issue #247: NVML dead, CUDA alive ------------------------------------
  //
  // The factory machine has no NVIDIA GPU at all, so the broken-NVML state
  // (nvidia-smi fails while the CUDA driver API keeps working) is simulated
  // with fixture directories: a fake procfs, fake device nodes, and a fake
  // model-venv python that answers the CUDA probe.

  it("parses the driver procfs version and per-GPU information", () => {
    assertEquals(
      parseNvidiaProcVersion(
        "NVRM version: NVIDIA UNIX x86_64 Kernel Module  620.73.04  " +
          "Wed Nov 12 18:23:09 UTC 2025\n" +
          "GCC version: gcc version 11.4.0 (Ubuntu 11.4.0-1ubuntu1~22.04)",
      ),
      "620.73.04",
    );
    assertEquals(parseNvidiaProcVersion(null), null);
    assertEquals(parseNvidiaProcVersion("garbage"), null);
    assertEquals(
      parseNvidiaProcInformation(
        "IRQ: Minor Number: 0\nVideo BIOS: 96.02.67.00.02\n" +
          "Model: NVIDIA GeForce RTX 4090\nGPU UUID: GPU-1234\n",
      ),
      "NVIDIA GeForce RTX 4090",
    );
    assertEquals(parseNvidiaProcInformation(null), null);
    assertEquals(parseNvidiaProcInformation("no model line"), null);
  });

  it("parses the CUDA probe output and rejects errors/garbage", () => {
    assertEquals(
      parseCudaProbeOutput(
        '{"total_mb": 97264, "free_mb": 64364, ' +
          '"name": "NVIDIA RTX PRO 6000 Blackwell", "cuda_version": "12.8"}',
      ),
      {
        model: "NVIDIA RTX PRO 6000 Blackwell",
        vram_mb: 97264,
        vram_used_mb: 32900,
        cuda_version: "12.8",
      },
    );
    // Stray noise around the JSON line is tolerated; the numbers line wins.
    assertEquals(
      parseCudaProbeOutput(
        "WARNING: torch build hint\n" + '{"total_mb": 24576, "free_mb": 20480}\n',
      ),
      { model: null, vram_mb: 24576, vram_used_mb: 4096, cuda_version: null },
    );
    // A torch import failure, unavailable CUDA, garbage, or empty output all
    // mean "this candidate has no numbers".
    assertEquals(
      parseCudaProbeOutput('{"error": "import: No module named \'torch\'"}'),
      null,
    );
    assertEquals(parseCudaProbeOutput('{"error": "cuda-unavailable"}'), null);
    assertEquals(parseCudaProbeOutput("Traceback (most recent call last):"), null);
    assertEquals(parseCudaProbeOutput(""), null);
    assertEquals(parseCudaProbeOutput(null), null);
    // free > total (driver quirk) clamps used to 0; total <= 0 is rejected.
    assertEquals(
      parseCudaProbeOutput('{"total_mb": 1024, "free_mb": 2048}'),
      { model: null, vram_mb: 1024, vram_used_mb: 0, cuda_version: null },
    );
    assertEquals(parseCudaProbeOutput('{"total_mb": 0, "free_mb": 0}'), null);
  });

  async function nvmlDeadFixture(root: string, probeLine: string | null) {
    // Fake kernel-module procfs: version + one GPU record.
    const procRoot = join(root, "proc");
    const gpuDir = join(procRoot, "gpus", "0000:01:00.0");
    await Deno.mkdir(gpuDir, { recursive: true });
    await Deno.writeTextFile(
      join(procRoot, "version"),
      "NVRM version: NVIDIA UNIX x86_64 Kernel Module  620.73.04  " +
        "Wed Nov 12 18:23:09 UTC 2025\n",
    );
    await Deno.writeTextFile(
      join(gpuDir, "information"),
      "IRQ: Minor Number: 0\nVideo BIOS: 96.02.67.00.02\n" +
        "Model: NVIDIA RTX PRO 6000 Blackwell\nGPU UUID: GPU-1\n",
    );
    // Fake device nodes.
    const devDir = join(root, "dev");
    await Deno.mkdir(devDir, { recursive: true });
    await Deno.writeTextFile(join(devDir, "nvidia0"), "");
    await Deno.writeTextFile(join(devDir, "nvidiactl"), "");
    // Fake model venv whose python answers (or refuses) the CUDA probe.
    const dataDir = join(root, "app_data");
    const venvBin = join(dataDir, "models", "blackwell", ".venv", "bin");
    await Deno.mkdir(venvBin, { recursive: true });
    const py = join(venvBin, "python");
    const lines = ["#!/bin/sh"];
    if (probeLine !== null) {
      lines.push(`printf '%s\\n' '${probeLine}'`);
    } else {
      lines.push(`printf '%s\\n' '{"error": "import: No module named \\'torch\\'"}'`);
    }
    lines.push("");
    await Deno.writeTextFile(py, lines.join("\n"));
    await Deno.chmod(py, 0o755);
    return { procRoot, devDir, dataDir };
  }

  it("keeps the GPU when nvidia-smi is dead: the CUDA probe supplies numbers", async () => {
    const root = await Deno.makeTempDir({ prefix: "cinemaitor_nvml_dead_" });
    try {
      const fixture = await nvmlDeadFixture(
        root,
        '{"total_mb": 97264, "free_mb": 64364, ' +
          '"name": "NVIDIA RTX PRO 6000 Blackwell", "cuda_version": "12.8"}',
      );
      const gpu = await detectNvidiaGpuWithoutNvml({
        procRoot: fixture.procRoot,
        devDir: fixture.devDir,
        appDataDir: fixture.dataDir,
      });
      assert(gpu !== null, "a dead nvidia-smi must not erase a present GPU");
      assertEquals(gpu.telemetry, "cuda");
      assertEquals(gpu.vram_mb, 97264);
      assertEquals(gpu.vram_used_mb, 32900);
      assertEquals(gpu.driver_version, "620.73.04");
      assertEquals(gpu.model, "NVIDIA RTX PRO 6000 Blackwell");
      assertEquals(gpu.cuda_version, "12.8");
    } finally {
      await Deno.remove(root, { recursive: true });
    }
  });

  it("reports presence-only when no probe candidate has numbers", async () => {
    const root = await Deno.makeTempDir({ prefix: "cinemaitor_nvml_device_" });
    try {
      const fixture = await nvmlDeadFixture(root, null); // python errors: no torch
      // Hermetic PATH: even a host python3 must not answer the probe.
      const binDir = join(root, "bin");
      await Deno.mkdir(binDir, { recursive: true });
      const py3 = join(binDir, "python3");
      await Deno.writeTextFile(
        py3,
        "#!/bin/sh\nprintf '%s\\n' '{\"error\": \"cuda-unavailable\"}'\n",
      );
      await Deno.chmod(py3, 0o755);
      const oldPath = Deno.env.get("PATH") ?? "";
      Deno.env.set("PATH", binDir);
      try {
        const gpu = await detectNvidiaGpuWithoutNvml({
          procRoot: fixture.procRoot,
          devDir: fixture.devDir,
          appDataDir: fixture.dataDir,
        });
        assert(gpu !== null, "the GPU is present — only its telemetry is dead");
        assertEquals(gpu.telemetry, "device");
        assertEquals(gpu.vram_mb, null);
        assertEquals(gpu.vram_used_mb, null);
        assertEquals(gpu.driver_version, "620.73.04");
        assertEquals(gpu.model, "NVIDIA RTX PRO 6000 Blackwell");
      } finally {
        Deno.env.set("PATH", oldPath);
      }
    } finally {
      await Deno.remove(root, { recursive: true });
    }
  });

  it("does not invent a GPU when only the driver version file exists", async () => {
    // A loaded kernel module with no GPU records and no device nodes is not
    // a GPU — presence requires the per-GPU procfs entries or device nodes.
    const root = await Deno.makeTempDir({ prefix: "cinemaitor_nvml_nogpu_" });
    try {
      const procRoot = join(root, "proc");
      await Deno.mkdir(procRoot, { recursive: true });
      await Deno.writeTextFile(
        join(procRoot, "version"),
        "NVRM version: NVIDIA UNIX x86_64 Kernel Module  620.73.04\n",
      );
      const devDir = join(root, "dev");
      await Deno.mkdir(devDir, { recursive: true });
      await Deno.writeTextFile(join(devDir, "null"), ""); // a non-nvidia node
      const gpu = await detectNvidiaGpuWithoutNvml({ procRoot, devDir });
      assertEquals(gpu, null);
    } finally {
      await Deno.remove(root, { recursive: true });
    }
  });

  it("warns GPU-present-but-telemetry-unavailable instead of no GPU", async () => {
    const modelShape = {
      id: "m1",
      name: "Big Model",
      vram_requirement_mb: 8192,
      ram_requirement_mb: null,
      dependencies: [],
    };
    const warnings = await modelRequirementWarnings(
      modelShape,
      fakeHardware({
        gpu: {
          vendor: "nvidia",
          model: "NVIDIA RTX PRO 6000 Blackwell",
          vram_mb: null,
          vram_used_mb: null,
          driver_version: "620.73.04",
          cuda_version: null,
          telemetry: "device",
        },
      }),
    );
    const text = warnings.map((w) => w.warning).join(" | ");
    assert(text.includes("GPU present but nvidia-smi unavailable"), text);
    assert(!text.includes("no GPU"), text);
  });

  it("describes an NVML-dead GPU as present with unknown VRAM", () => {
    const desc = describeHardware({
      platform: "linux",
      arch: "x86_64",
      cpu_count: 32,
      mem_total_mb: 262144,
      gpu: {
        vendor: "nvidia",
        model: "NVIDIA RTX PRO 6000 Blackwell",
        vram_mb: null,
        vram_used_mb: null,
        driver_version: "620.73.04",
        cuda_version: null,
        telemetry: "device",
      },
      detected_at: "2026-01-01T00:00:00.000Z",
    });
    assert(desc.includes("present, but VRAM telemetry is unavailable"), desc);
    assert(!desc.includes("no GPU detected"), desc);
  });

  it("computes requirement warnings from hardware", async () => {
    const modelShape = {
      id: "m1",
      name: "Big Model",
      vram_requirement_mb: 8192,
      ram_requirement_mb: 32_768,
      dependencies: ["definitely_not_a_real_command_xyz"],
    };
    const hw = fakeHardware();
    const warnings = await modelRequirementWarnings(modelShape, hw);
    const text = warnings.map((w) => w.warning);
    assert(
      text.some((t) => t.includes("VRAM")),
      `expected vram warning in ${text}`,
    );
    assert(
      text.some((t) => t.includes("RAM")),
      `expected ram warning in ${text}`,
    );
    assert(
      text.some((t) => t.includes("Missing dependency")),
      `expected dependency warning in ${text}`,
    );

    const satisfied = await modelRequirementWarnings(
      { ...modelShape, vram_requirement_mb: 2048, ram_requirement_mb: 1024, dependencies: [] },
      hw,
    );
    assertEquals(satisfied.length, 0);

    const noGpu = await modelRequirementWarnings(modelShape, fakeHardware({ gpu: null }));
    assert(
      noGpu.some((w) => w.warning.includes("no GPU")),
      "expected missing GPU warning",
    );

    // Issue #242: a zero (or null) VRAM requirement means the model needs
    // no GPU at all — never a VRAM/GPU warning, even on a GPU-less host.
    const zeroVram = await modelRequirementWarnings(
      { ...modelShape, vram_requirement_mb: 0, ram_requirement_mb: null, dependencies: [] },
      fakeHardware({ gpu: null }),
    );
    assertEquals(zeroVram.length, 0);
    const nullVram = await modelRequirementWarnings(
      { ...modelShape, vram_requirement_mb: null, ram_requirement_mb: null, dependencies: [] },
      fakeHardware({ gpu: null }),
    );
    assertEquals(nullVram.length, 0);
  });

  it("writes audit entries for model lifecycle", () => {
    const m = registerT2I();
    updateModel(userId, m.id, { enabled: false });
    deleteModel(userId, m.id);
    const db = getDb();
    const actions = (
      db.prepare("SELECT action FROM audit_logs WHERE entity_type = 'model' ORDER BY rowid")
        .all() as unknown as { action: string }[]
    ).map((r) => r.action);
    assertEquals(actions, ["model.register", "model.disable", "model.remove"]);
  });
});

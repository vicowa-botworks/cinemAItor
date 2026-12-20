import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { assert, assertEquals, assertRejects } from "@std/assert";
import * as schema from "../src/db/schema.ts";
import { getDb, resetDb } from "../src/db/database.ts";
import { createAsset, getAssetById } from "../src/db/assets.ts";
import { getModel, registerModel } from "../src/db/models.ts";
import {
  claimJob,
  createJob,
  finishJob,
  getJob,
  listJobEvents,
  listJobs,
  recoverStaleJobs,
  retryJob,
  updateJobLease,
} from "../src/db/jobs.ts";
import {
  type JobRunner,
  mergeProfileSettings,
  requeueJobOnDevice,
  startJobRunner,
} from "../src/services/job_runner.ts";
import { resetContentStore } from "../src/storage/content_store.ts";
import { MockAdapter } from "../src/services/adapters.ts";

let ownerId: number;
let appData: string;
let runners: JobRunner[] = [];

async function waitFor(
  fn: () => boolean,
  timeoutMs = 4000,
): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitFor timed out");
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

function eventTypes(jobId: string): string[] {
  return listJobEvents(jobId).map((e) => e.event_type);
}

describe("job runner", () => {
  beforeEach(() => {
    resetDb();
    getDb(":memory:");
    Deno.env.set("JWT_SECRET", "test-jwt-secret-for-ci-only");
    Deno.env.set(
      "APP_DATA_DIR",
      appData = Deno.makeTempDirSync({
        prefix: "cinemaitor_jobs_test_",
      }),
    );
    resetContentStore();
    ownerId = schema.createUser(
      `owner.${Math.random().toString(36).slice(2)}@example.com`,
      "hash123",
      "Owner",
    );
  });

  afterEach(async () => {
    for (const r of runners) await r.stop();
    runners = [];
    resetDb();
    Deno.removeSync(appData, { recursive: true });
  });

  function mockT2IModel(name = "mock-t2i") {
    const model = registerModel(ownerId, {
      name,
      version: "1.0",
      backend: "mock",
      task_types: ["text_to_image"],
      enabled: true,
    });
    return model;
  }

  function canvasAsset(): string {
    return createAsset(
      {
        unique_slug: `canvas_${Math.random().toString(36).slice(2, 8)}`,
        display_name: "Canvas",
        asset_type: "image",
        library_scope: "global",
      },
      ownerId,
    ).id;
  }

  it("parses text and reports a deterministic mock output for a fixed seed", async () => {
    const adapter = new MockAdapter();
    const input = {
      jobType: "text_to_image" as const,
      seed: "42",
      settings: { candidates: 2 },
      inputs: [],
      promptText: "a lighthouse",
      workDir: "/tmp",
    };
    const a = await adapter.generate(input, {
      onProgress: () => {},
      isCancelled: () => false,
    });
    const b = await adapter.generate(input, {
      onProgress: () => {},
      isCancelled: () => false,
    });
    assertEquals(a.seedUsed, "42");
    assertEquals(a.candidates.length, 2);
    assertEquals(a.candidates[0].content.length, 4096);
    // Deterministic for the same seed.
    assertEquals(
      new TextDecoder().decode(a.candidates[0].content.subarray(0, 8)),
      new TextDecoder().decode(b.candidates[0].content.subarray(0, 8)),
    );
    // Different per candidate.
    assert(
      !a.candidates[0].content.every(
        (v, i) => v === a.candidates[1].content[i],
      ),
      "candidates should differ",
    );
  });

  it("rejects inputless jobs for image tasks that require an input", async () => {
    const adapter = new MockAdapter();
    await assertRejects(
      () =>
        adapter.generate(
          {
            jobType: "image_to_video",
            seed: "1",
            settings: {},
            inputs: [],
            promptText: null,
            workDir: "/tmp",
          },
          { onProgress: () => {}, isCancelled: () => false },
        ),
      Error,
      "requires at least one input",
    );
  });

  it("claims queued jobs in order and executes them to success", async () => {
    const model = mockT2IModel();
    const asset = canvasAsset();
    const j1 = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "first",
      seed: "1",
    });
    const j2 = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "second",
      seed: "2",
    });

    // FIFO claim with leases.
    const claimed = claimJob("worker-a", 60);
    assertEquals(claimed?.id, j1.id);
    assertEquals(claimed?.status, "running");
    assertEquals(claimed?.lease_owner, "worker-a");
    assert(claimed?.lease_expires_at);
    assertEquals(claimJob("worker-b", 60)?.id, j2.id);
    assertEquals(claimJob("worker-c", 60), undefined);

    // The full run-to-success flow is covered by the runner; here the
    // manually claimed jobs are executed directly via the runner's drain
    // path: re-queue them and let the runner do the work.
    const db = getDb();
    db.prepare(
      `UPDATE generation_jobs SET status = 'queued', lease_owner = NULL,
       lease_expires_at = NULL, started_at = NULL WHERE id IN (?, ?)`,
    ).run(j1.id, j2.id);

    const runner = startJobRunner({ pollMs: 5 });
    runners.push(runner);
    await waitFor(() => {
      const a = getJob(j1.id);
      const b = getJob(j2.id);
      return a?.status === "succeeded" && b?.status === "succeeded";
    });
    for (const id of [j1.id, j2.id]) {
      const job = getJob(id);
      assert(job);
      assertEquals(job.progress, 100);
      assertEquals(job.candidate_count, 1);
      assert(job.output_asset_version_id);
      assertEquals(job.error_text, null);
    }
    const types = eventTypes(j1.id);
    for (const expected of ["created", "started", "progress", "succeeded"]) {
      assert(types.includes(expected), `missing ${expected}`);
    }
  });

  it("stores candidates as asset versions with provenance", async () => {
    const model = mockT2IModel();
    const asset = canvasAsset();
    const job = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "a red barn",
      negative_prompt: "blurry",
      seed: "77",
      settings: { candidates: 3 },
    });

    const runner = startJobRunner({ pollMs: 5 });
    runners.push(runner);
    await waitFor(() => getJob(job.id)?.status === "succeeded");

    const assetRow = getAssetById(asset);
    assert(assetRow);
    assert(assetRow.active_version_id);
    const meta = JSON.parse(
      (assetRow.active_version_id
        ? (getDb().prepare(
          "SELECT technical_metadata_json FROM asset_versions WHERE id = ?",
        ).get(assetRow.active_version_id) as {
          technical_metadata_json: string | null;
        }).technical_metadata_json
        : "") ?? "{}",
    ) as Record<string, unknown>;
    assertEquals(meta.job_id, job.id);
    assertEquals(meta.model_id, model.id);
    assertEquals(meta.prompt_text, "a red barn");
    assertEquals(meta.negative_prompt, "blurry");
    assertEquals(meta.seed_used, "77");
    assertEquals(meta.candidate_count, 3);
  });

  it("creates an asset for jobs with no target asset", async () => {
    const model = mockT2IModel();
    const job = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      prompt_text: "auto asset",
      seed: "9",
    });
    const runner = startJobRunner({ pollMs: 5 });
    runners.push(runner);
    await waitFor(() => getJob(job.id)?.status === "succeeded");
    const types = eventTypes(job.id);
    assert(types.includes("asset.created"));
  });

  it("fails jobs for models without a registered adapter", async () => {
    const model = registerModel(ownerId, {
      name: "no-adapter",
      version: "1.0",
      backend: "local_http",
      task_types: ["text_to_image"],
      enabled: true,
    });
    const asset = canvasAsset();
    const job = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "x",
    });
    const runner = startJobRunner({ pollMs: 5 });
    runners.push(runner);
    await waitFor(() => getJob(job.id)?.status === "failed");
    const failed = getJob(job.id);
    assert(failed);
    assert(failed.error_text?.includes("No adapter registered"));
  });

  it("cancels a running job and a queued job", async () => {
    const model = mockT2IModel();
    const asset = canvasAsset();
    // A quick job to occupy the queue, and one waiting behind it.
    const busy = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "busy",
      settings: {},
    });
    const waiting = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "waiting",
    });

    const runner = startJobRunner({ pollMs: 5, cpuConcurrency: 1 });
    runners.push(runner);
    await waitFor(() => getJob(waiting.id)?.status === "queued");

    // Cancel the waiting (queued) job immediately.
    finishJob(waiting.id, "cancelled", { progress: 0 });
    assertEquals(getJob(waiting.id)?.status, "cancelled");

    // Cancel the running job; runner finalizes it.
    await waitFor(() => getJob(busy.id)?.status === "running");
    finishJob(busy.id, "cancelling");
    await waitFor(() => getJob(busy.id)?.status === "cancelled");
    const busyRow = getJob(busy.id);
    assert(busyRow);
    assertEquals(busyRow.output_asset_version_id, null);
  });

  it("retries a failed job and preserves its input state", async () => {
    const model = registerModel(ownerId, {
      name: "flaky",
      version: "1.0",
      backend: "local_cli",
      task_types: ["text_to_image"],
      enabled: true,
      default_settings: { command: "sd-runner" },
    });
    const asset = canvasAsset();
    const job = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "retry me",
      seed: "5",
    });
    const runner = startJobRunner({ pollMs: 5 });
    runners.push(runner);
    await waitFor(() => getJob(job.id)?.status === "failed");

    const retried = retryJob(job.id);
    assert(retried);
    assertEquals(retried.status, "queued");
    assertEquals(retried.prompt_text, "retry me");
    assertEquals(retried.error_text, null);

    // Fails again (still no adapter), but the retry path is exercised.
    await waitFor(() => getJob(job.id)?.status === "failed");
    assert(eventTypes(job.id).includes("retried"));
  });

  it("recovers jobs with expired leases", async () => {
    const model = mockT2IModel();
    const asset = canvasAsset();
    const job = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "stuck",
    });
    // Simulate a crashed runner: mark running with an expired lease.
    const db = getDb();
    db.prepare(
      `UPDATE generation_jobs SET status = 'running', lease_owner = 'dead',
       lease_expires_at = datetime('now', '-1 hour'), started_at = datetime('now', '-1 hour')
       WHERE id = ?`,
    ).run(job.id);

    const recovered = recoverStaleJobs();
    assertEquals(recovered, [job.id]);
    assertEquals(getJob(job.id)?.status, "queued");

    const runner = startJobRunner({ pollMs: 5 });
    runners.push(runner);
    await waitFor(() => getJob(job.id)?.status === "succeeded");
  });

  it("renews the lease of a running job so recovery leaves it alone", async () => {
    // Regression: an execution longer than one lease used to look "stale" to
    // recovery, which re-queued the live job and started a second execution
    // of the same job every lease period. The runner must renew its lease.
    const model = registerModel(ownerId, {
      name: "slow-cli",
      version: "1.0",
      backend: "local_cli",
      task_types: ["text_to_image"],
      enabled: true,
      default_settings: {
        command: "sh",
        args: ["-c", "sleep 3; : > {output}"],
        timeout_seconds: 30,
      },
    });
    const asset = canvasAsset();
    const job = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "slow job",
    });

    const runner = startJobRunner({ pollMs: 10, leaseSeconds: 2 });
    runners.push(runner);
    await waitFor(() => getJob(job.id)?.status === "running");

    // Let more than one lease period pass, then run an aggressive recovery
    // pass (zero grace) like the runner's tick does on every poll.
    await new Promise((r) => setTimeout(r, 2500));
    assertEquals(recoverStaleJobs(0), []);
    const midTypes = eventTypes(job.id);
    assertEquals(midTypes.filter((t) => t === "recovered").length, 0);
    assertEquals(midTypes.filter((t) => t === "started").length, 1);

    await waitFor(() => getJob(job.id)?.status === "succeeded", 15000);
    const types = eventTypes(job.id);
    assertEquals(types.filter((t) => t === "started").length, 1);
    assertEquals(types.filter((t) => t === "recovered").length, 0);
  });

  it("surfaces RUNNER_STATUS lines from CLI runners as runner.log events", async () => {
    // The FLUX.2 GGUF runners emit `RUNNER_STATUS {"device":...}` right after
    // device selection; the job card must report the device while the
    // (multi-hour) generation is still running. Benchmark jobs pass
    // non-numeric seed strings (bench-<model-id>), so mirror that here.
    const model = registerModel(ownerId, {
      name: "status-cli",
      version: "1.0",
      backend: "local_cli",
      task_types: ["text_to_image"],
      enabled: true,
      default_settings: {
        command: "sh",
        args: [
          "-c",
          'echo \'RUNNER_STATUS {"device":"cuda","free_vram_gib":95.1}\'; : > {output}',
        ],
        timeout_seconds: 30,
      },
    });
    const asset = canvasAsset();
    const job = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "device check",
      seed: `bench-${model.id}`,
    });
    const runner = startJobRunner({ pollMs: 5 });
    runners.push(runner);
    await waitFor(() => getJob(job.id)?.status === "succeeded");
    const log = listJobEvents(job.id).find((e) => e.event_type === "runner.log");
    assert(log);
    assertEquals(log.message, "device=cuda, free_vram_gib=95.1");
  });

  it("injects RUNNER_TIMEOUT_SECONDS so runners align with the kill deadline", async () => {
    // The adapter SIGKILLs the runner after timeout_seconds; the runner needs
    // that deadline in its env to finish internal work (polling a remote job,
    // downloading the result) inside the time the app allows. Fail with the
    // observed value in the tail when it is missing or wrong.
    const model = registerModel(ownerId, {
      name: "timeout-env-cli",
      version: "1.0",
      backend: "local_cli",
      task_types: ["text_to_image"],
      enabled: true,
      default_settings: {
        command: "sh",
        args: [
          "-c",
          '[ "$RUNNER_TIMEOUT_SECONDS" = "777" ] && : > {output} || ' +
          '{ echo "RUNNER_TIMEOUT_SECONDS=${RUNNER_TIMEOUT_SECONDS:-unset}" >&2; false; }',
        ],
        timeout_seconds: 777,
      },
    });
    const asset = canvasAsset();
    const job = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "timeout env check",
    });
    const runner = startJobRunner({ pollMs: 5 });
    runners.push(runner);
    await waitFor(() => getJob(job.id)?.status === "succeeded", 15000);
  });

  it("drives the job progress bar from a numeric RUNNER_STATUS progress", async () => {
    // A runner polling a progress-reporting backend (e.g. the LiteLLM video
    // API) emits RUNNER_STATUS lines with a numeric `progress`; each one must
    // surface as a progress event carrying the value, not only a runner.log
    // line.
    const model = registerModel(ownerId, {
      name: "progress-cli",
      version: "1.0",
      backend: "local_cli",
      task_types: ["text_to_image"],
      enabled: true,
      default_settings: {
        command: "sh",
        args: [
          "-c",
          'echo \'RUNNER_STATUS {"status":"queued"}\'; ' +
          'echo \'RUNNER_STATUS {"status":"in_progress","progress":42}\'; ' +
          'echo \'RUNNER_STATUS {"status":"completed","progress":100}\'; ' +
          ": > {output}",
        ],
        timeout_seconds: 30,
      },
    });
    const asset = canvasAsset();
    const job = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "progress check",
    });
    const runner = startJobRunner({ pollMs: 5 });
    runners.push(runner);
    await waitFor(() => getJob(job.id)?.status === "succeeded", 15000);
    const progressEvents = listJobEvents(job.id).filter(
      (e) =>
        e.event_type === "progress" &&
        typeof (e.data as Record<string, unknown> | null)?.progress === "number",
    );
    const values = progressEvents.map(
      (e) => (e.data as Record<string, unknown>).progress,
    );
    // 42 and 100 come from the runner; the queued line has no progress key.
    assert(values.includes(42), `progress 42 missing from ${JSON.stringify(values)}`);
    assert(values.includes(100), `progress 100 missing from ${JSON.stringify(values)}`);
    const logMsgs = listJobEvents(job.id)
      .filter((e) => e.event_type === "runner.log")
      .map((e) => e.message);
    assert(
      logMsgs.includes("status=queued"),
      `runner.log for the queued line missing from ${JSON.stringify(logMsgs)}`,
    );
  });

  it("updateJobLease only extends leases owned by the caller", async () => {
    const model = mockT2IModel();
    const asset = canvasAsset();
    const job = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "lease",
    });
    const claimed = claimJob("owner-a", 60);
    assertEquals(claimed?.id, job.id);
    const before = getJob(job.id)?.lease_expires_at;
    assert(before);

    // A different owner (e.g. a superseded execution) cannot extend it.
    assertEquals(updateJobLease("owner-b", job.id, 60), false);
    // The owner can.
    await new Promise((r) => setTimeout(r, 1100));
    assertEquals(updateJobLease("owner-a", job.id, 60), true);
    const after = getJob(job.id)?.lease_expires_at;
    assert(after);
    assert(after > before);

    // Terminal jobs keep no lease.
    finishJob(job.id, "succeeded", { progress: 100 });
    assertEquals(updateJobLease("owner-a", job.id, 60), false);
  });

  it("respects concurrency limits for mock (cpu) jobs", async () => {
    const model = mockT2IModel();
    const asset = canvasAsset();
    for (let i = 0; i < 3; i++) {
      createJob(ownerId, {
        job_type: "text_to_image",
        model_id: model.id,
        asset_id: asset,
        prompt_text: `c${i}`,
      });
    }
    // cpuConcurrency 1: only one mock job runs at a time.
    const runner = startJobRunner({ pollMs: 5, cpuConcurrency: 1 });
    runners.push(runner);
    await waitFor(() => {
      const rows = listJobs({ status: "running" });
      return rows.length <= 1;
    });
    await waitFor(() => listJobs({ status: "queued" }).length === 0, 8000);
  });

  it("touching a job updates the model's last_used_at", async () => {
    const model = mockT2IModel();
    const before = getModel(model.id)?.last_used_at;
    const asset = canvasAsset();
    const job = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "touch",
    });
    const runner = startJobRunner({ pollMs: 5 });
    runners.push(runner);
    await waitFor(() => getJob(job.id)?.status === "succeeded");
    const after = getModel(model.id)?.last_used_at;
    assert(after);
    if (before !== null && before !== undefined) {
      assert(after >= before);
    }
  });

  it("re-queues a queued job on the requested device, preserving other settings", async () => {
    const model = registerModel(ownerId, {
      name: "shift-cli",
      version: "1.0",
      backend: "local_cli",
      task_types: ["text_to_image"],
      enabled: true,
      default_settings: { command: "sd-runner" },
    });
    const asset = canvasAsset();
    const job = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "shift me",
      seed: "11",
      settings: { candidates: 2 },
    });
    // Still queued (no runner started) — shift to cuda.
    const result = await requeueJobOnDevice(job.id, "cuda");
    assertEquals(result.status, "queued");
    const shifted = getJob(job.id);
    assert(shifted);
    assertEquals(shifted.settings.device, "cuda");
    // Every other setting and input is preserved.
    assertEquals(shifted.settings.candidates, 2);
    assertEquals(shifted.prompt_text, "shift me");
    assertEquals(shifted.seed, "11");
  });

  it("re-queues a terminal job on the requested device", async () => {
    const model = registerModel(ownerId, {
      name: "shift-cli-term",
      version: "1.0",
      backend: "local_cli",
      task_types: ["text_to_image"],
      enabled: true,
      default_settings: { command: "sd-runner" },
    });
    const asset = canvasAsset();
    const job = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "terminal shift",
    });
    finishJob(job.id, "succeeded", { progress: 100 });
    const result = await requeueJobOnDevice(job.id, "cuda");
    assertEquals(result.status, "queued");
    assertEquals(result.settings.device, "cuda");
  });

  it("refuses to shift a job that is already cancelling", async () => {
    const model = registerModel(ownerId, {
      name: "shift-cli-cancel",
      version: "1.0",
      backend: "local_cli",
      task_types: ["text_to_image"],
      enabled: true,
      default_settings: {
        command: "sh",
        args: ["-c", "sleep 3; : > {output}"],
        timeout_seconds: 30,
      },
    });
    const asset = canvasAsset();
    const job = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "cancelling",
    });
    const runner = startJobRunner({ pollMs: 10 });
    runners.push(runner);
    await waitFor(() => getJob(job.id)?.status === "running");
    // Put the job into the cancelling state, as a cancel request would. The
    // requeue guard checks status synchronously, so this is not a race with
    // the runner's cancel poll.
    finishJob(job.id, "cancelling");
    await assertRejects(
      () => requeueJobOnDevice(job.id, "cuda"),
      Error,
      "already cancelling",
    );
  });

  it("shifts a running job: cancels the in-flight run and re-queues on the new device", async () => {
    // The main use case: a job mid-generation (e.g. running on CPU) is moved
    // to the GPU. The in-flight run is cancelled and the job re-queued with the
    // new device; all other settings are intact.
    const model = registerModel(ownerId, {
      name: "shift-running-cli",
      version: "1.0",
      backend: "local_cli",
      task_types: ["text_to_image"],
      enabled: true,
      default_settings: {
        command: "sh",
        args: ["-c", "sleep 3; : > {output}"],
        timeout_seconds: 30,
      },
    });
    const asset = canvasAsset();
    const job = createJob(ownerId, {
      job_type: "text_to_image",
      model_id: model.id,
      asset_id: asset,
      prompt_text: "running shift",
      seed: "21",
    });
    const runner = startJobRunner({ pollMs: 10 });
    runners.push(runner);
    await waitFor(() => getJob(job.id)?.status === "running");

    const result = await requeueJobOnDevice(job.id, "cuda");
    assertEquals(result.status, "queued");
    assertEquals(result.settings.device, "cuda");

    // The re-queued job runs again (now tagged cuda) and completes.
    await waitFor(() => getJob(job.id)?.status === "succeeded", 15000);
    const final = getJob(job.id);
    assert(final);
    assertEquals(final.settings.device, "cuda");
    assert(final.output_asset_version_id);
  });

  it("merges generation profile settings: default < profile < job settings", () => {
    const model = getModel(
      registerModel(ownerId, {
        name: "profile-model",
        version: "1.0",
        backend: "mock",
        task_types: ["text_to_image"],
        enabled: true,
        default_settings: { resolution: "256", steps: 10, seed_policy: "keep" },
        draft_settings: { resolution: "512", steps: 4 },
        production_settings: { resolution: "1024", steps: 50 },
      }).id,
    )!;

    // No profile: defaults only (job settings pass through).
    assertEquals(
      mergeProfileSettings(model, { candidates: 3 }),
      { resolution: "256", steps: 10, seed_policy: "keep", candidates: 3 },
    );

    // Draft profile overrides matching keys, keeps the rest.
    assertEquals(
      mergeProfileSettings(model, { candidates: 3, profile: "draft" }),
      { resolution: "512", steps: 4, seed_policy: "keep", candidates: 3, profile: "draft" },
    );

    // Production profile overrides.
    assertEquals(
      mergeProfileSettings(model, { profile: "production" }),
      { resolution: "1024", steps: 50, seed_policy: "keep", profile: "production" },
    );

    // Job settings always beat the profile (operational + invocation keys).
    assertEquals(
      mergeProfileSettings(
        model,
        { profile: "production", resolution: "768", command: "real" },
      ),
      {
        resolution: "768",
        steps: 50,
        seed_policy: "keep",
        profile: "production",
        command: "real",
      },
    );

    // A model without the requested profile keeps its defaults (no-op).
    const bare = getModel(
      registerModel(ownerId, {
        name: "bare-model",
        version: "1.0",
        backend: "mock",
        task_types: ["text_to_video"],
        enabled: true,
        default_settings: { duration: 5 },
      }).id,
    )!;
    assertEquals(
      mergeProfileSettings(bare, { profile: "draft", candidates: 2 }),
      { duration: 5, profile: "draft", candidates: 2 },
    );

    // An empty profile object is a no-op too.
    const empty = getModel(
      registerModel(ownerId, {
        name: "empty-profile-model",
        version: "1.0",
        backend: "mock",
        task_types: ["text_to_video"],
        enabled: true,
        default_settings: { duration: 5 },
        draft_settings: {},
      }).id,
    )!;
    assertEquals(
      mergeProfileSettings(empty, { profile: "draft" }),
      { duration: 5, profile: "draft" },
    );
  });
});

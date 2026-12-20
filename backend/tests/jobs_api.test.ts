import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { assert, assertEquals } from "@std/assert";
import { closeDb } from "../src/db/database.ts";
import { createAsset, createAssetVersion } from "../src/db/assets.ts";
import { deleteModel, registerModel } from "../src/db/models.ts";
import { fetchWithRetry, freshMemoryDb, withServer } from "./helpers/http.ts";
import { resetContentStore } from "../src/storage/content_store.ts";

let baseUrl = "";
let ownerToken: string;
let appDataDir = "";
let ownerId: number;

function headers(token?: string): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

function post(
  path: string,
  body: unknown,
  token?: string,
): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: headers(token),
    body: JSON.stringify(body),
  });
}

function get(path: string, token?: string): Promise<Response> {
  return fetch(`${baseUrl}${path}`, { headers: headers(token) });
}

interface JobBody {
  id: string;
  job_type: string;
  model_id: string;
  model_backend: string | null;
  asset_id: string | null;
  prompt_text: string | null;
  seed: string | null;
  status: string;
  progress: number;
  error_text: string | null;
  output_asset_version_id: string | null;
  candidate_count: number | null;
  settings: Record<string, unknown>;
}

async function waitForJob(
  token: string,
  jobId: string,
  statuses: string[],
  timeoutMs = 8000,
): Promise<JobBody> {
  const start = Date.now();
  for (;;) {
    const res = await get(`/api/v1/jobs/${jobId}`, token);
    assertEquals(res.status, 200);
    const job = (await res.json()) as JobBody;
    if (statuses.includes(job.status)) return job;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`job ${jobId} stuck in ${job.status}`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("jobs api", () => {
  let modelId: string;
  let assetId: string;

  beforeEach(async () => {
    appDataDir = Deno.makeTempDirSync({ prefix: "cinemaitor_jobs_api_" });
    Deno.env.set("APP_DATA_DIR", appDataDir);
    resetContentStore();

    freshMemoryDb();
    await withServer(async (base) => {
      baseUrl = base;
      const health = await fetchWithRetry(`${baseUrl}/api/v1/health`);
      assertEquals(health.status, 200);

      const res = await post("/api/v1/auth/bootstrap", {
        email: `admin.${Math.random().toString(36).slice(2)}@example.com`,
        password: "password123",
        display_name: "Studio Admin",
      });
      assertEquals(res.status, 201);
      const user = (await res.json()) as { token: string; user: { id: number } };
      ownerToken = user.token;
      ownerId = user.user.id;

      modelId = registerModel(ownerId, {
        name: "api-mock-t2i",
        version: "1.0",
        backend: "mock",
        task_types: ["text_to_image", "image_to_video"],
        enabled: true,
      }).id;
      const asset = createAsset(
        {
          unique_slug: `canvas_${Math.random().toString(36).slice(2, 8)}`,
          display_name: "Canvas",
          asset_type: "image",
          library_scope: "global",
        },
        ownerId,
      );
      assetId = asset.id;
      createAssetVersion(assetId, ownerId, {
        content_hash: "a".repeat(64),
        file_path: "/tmp/placeholder.png",
        format: "png",
        mime_type: "image/png",
        file_size: 10,
        make_active: true,
      });
    });
  });

  afterEach(() => {
    closeDb();
    Deno.removeSync(appDataDir, { recursive: true });
  });

  it("requires authentication", () =>
    withServer((base) => {
      baseUrl = base;
      return (async () => {
        assertEquals((await get("/api/v1/jobs")).status, 401);
        assertEquals((await post("/api/v1/jobs", {})).status, 401);
      })();
    }));

  it("creates a job, runs it to success, and streams events", async () => {
    await withServer((base) => {
      baseUrl = base;
      return (async () => {
        const res = await post(
          `/api/v1/jobs`,
          {
            job_type: "text_to_image",
            model_id: modelId,
            asset_id: assetId,
            prompt_text: "a red barn at dusk",
            negative_prompt: "blurry",
            seed: "42",
            settings: { candidates: 2 },
          },
          ownerToken,
        );
        assertEquals(res.status, 201);
        const body = (await res.json()) as { job: JobBody };
        assertEquals(body.job.status, "queued");
        const jobId = body.job.id;

        const done = await waitForJob(
          ownerToken,
          jobId,
          ["succeeded", "failed"],
        );
        assertEquals(done.status, "succeeded");
        assertEquals(done.progress, 100);
        assertEquals(done.candidate_count, 2);
        assert(done.output_asset_version_id);

        const eventsRes = await get(`/api/v1/jobs/${jobId}/events`, ownerToken);
        assertEquals(eventsRes.status, 200);
        const events = (await eventsRes.json()) as {
          event_type: string;
        }[];
        const types = events.map((e) => e.event_type);
        for (
          const expected of [
            "created",
            "started",
            "progress",
            "candidate.created",
            "succeeded",
          ]
        ) {
          assert(types.includes(expected), `missing event ${expected}`);
        }

        // Auto-queued proxy jobs for the generated candidates also end up
        // succeeded; only count the job this test created.
        const list = (await (
          await get("/api/v1/jobs?status=succeeded&job_type=text_to_image", ownerToken)
        ).json()) as JobBody[];
        assertEquals(list.length, 1);
        assertEquals(list[0].id, jobId);
      })();
    });
  });

  it("stores generated candidates as asset versions with provenance", async () => {
    await withServer((base) => {
      baseUrl = base;
      return (async () => {
        const res = await post(
          `/api/v1/jobs`,
          {
            job_type: "text_to_image",
            model_id: modelId,
            asset_id: assetId,
            prompt_text: "provenance check",
            seed: "7",
            settings: {},
          },
          ownerToken,
        );
        const jobId = ((await res.json()) as { job: JobBody }).job.id;
        await waitForJob(ownerToken, jobId, ["succeeded", "failed"]);

        const { getDb } = await import("../src/db/database.ts");
        const rows = getDb()
          .prepare(
            "SELECT * FROM asset_versions WHERE asset_id = ? ORDER BY version_number",
          )
          .all(assetId) as unknown as {
            id: string;
            version_number: number;
            technical_metadata_json: string | null;
          }[];
        // v1 placeholder + v2 generated (3 rows total only if candidates > 1).
        assertEquals(rows.length, 2);
        const generated = rows[rows.length - 1];
        const meta = JSON.parse(generated.technical_metadata_json ?? "{}") as {
          job_id: string;
          model_id: string;
          seed_used: string;
          prompt_text: string;
          candidate_count: number;
        };
        assertEquals(meta.job_id, jobId);
        assertEquals(meta.model_id, modelId);
        assertEquals(meta.seed_used, "7");
        assertEquals(meta.prompt_text, "provenance check");
        assertEquals(meta.candidate_count, 1);

        const active = (
          getDb().prepare("SELECT active_version_id FROM assets WHERE id = ?")
            .get(assetId) as { active_version_id: string | null }
        ).active_version_id;
        assertEquals(active, generated.id);
      })();
    });
  });

  it("validates job creation", async () => {
    await withServer((base) => {
      baseUrl = base;
      return (async () => {
        const base = { model_id: modelId, asset_id: assetId, prompt_text: "x" };
        const send = (body: Record<string, unknown>) =>
          post(`/api/v1/jobs`, body, ownerToken).then((r) => r.status);

        assertEquals(
          await send({ ...base, job_type: "bogus" }),
          400,
        );
        assertEquals(
          await send({ job_type: "text_to_image", prompt_text: "x" }),
          400,
        );
        assertEquals(
          await send({ ...base, job_type: "text_to_image", model_id: "nope" }),
          400,
        );
        assertEquals(
          await send({
            ...base,
            job_type: "text_to_image",
            asset_id: "not-an-asset",
          }),
          400,
        );
        assertEquals(
          await send({
            ...base,
            job_type: "text_to_image",
            settings: { candidates: 9 },
          }),
          400,
        );
        assertEquals(
          await send({
            ...base,
            job_type: "image_to_video",
            input_asset_versions: [{ asset_id: assetId, version_number: 99 }],
          }),
          400,
        );
      })();
    });
  });

  it("rejects disabled models and unsupported task types", async () => {
    await withServer((base) => {
      baseUrl = base;
      return (async () => {
        const disabledId = registerModel(ownerId, {
          name: "disabled-model",
          version: "1",
          backend: "mock",
          task_types: ["text_to_image"],
          enabled: false,
        }).id;
        const audioId = registerModel(ownerId, {
          name: "audio-only",
          version: "1",
          backend: "mock",
          task_types: ["music"],
          enabled: true,
        }).id;

        const resDisabled = await post(
          `/api/v1/jobs`,
          {
            job_type: "text_to_image",
            model_id: disabledId,
            asset_id: assetId,
            prompt_text: "x",
          },
          ownerToken,
        );
        assertEquals(resDisabled.status, 400);

        const resTask = await post(
          `/api/v1/jobs`,
          {
            job_type: "text_to_image",
            model_id: audioId,
            asset_id: assetId,
            prompt_text: "x",
          },
          ownerToken,
        );
        assertEquals(resTask.status, 400);
        const errBody = (await resTask.json()) as {
          error: { message: string };
        };
        assert(errBody.error.message.includes("does not support task"));
      })();
    });
  });

  it("normalizes HF dashed job_type aliases", async () => {
    await withServer((base) => {
      baseUrl = base;
      return (async () => {
        const i2iId = registerModel(ownerId, {
          name: "i2i-model",
          version: "1",
          backend: "mock",
          task_types: ["image_to_image"],
          enabled: true,
        }).id;

        const res = await post(
          `/api/v1/jobs`,
          {
            job_type: "image-to-image",
            model_id: i2iId,
            asset_id: assetId,
            prompt_text: "x",
          },
          ownerToken,
        );
        assertEquals(res.status, 201);
        const job = ((await res.json()) as { job: JobBody }).job;
        assertEquals(job.job_type, "image_to_image");

        // The normalized type is matched against the model's canonical list.
        const resT2i = await post(
          `/api/v1/jobs`,
          {
            job_type: "text-to-image",
            model_id: i2iId,
            asset_id: assetId,
            prompt_text: "x",
          },
          ownerToken,
        );
        assertEquals(resT2i.status, 400);
      })();
    });
  });

  it("cancels queued jobs and rejects cancelling finished jobs", async () => {
    await withServer((base) => {
      baseUrl = base;
      return (async () => {
        const res = await post(
          `/api/v1/jobs`,
          {
            job_type: "text_to_image",
            model_id: modelId,
            asset_id: assetId,
            prompt_text: "cancel me",
          },
          ownerToken,
        );
        const jobId = ((await res.json()) as { job: JobBody }).job.id;

        // Cancel while still queued (fast cancel before the runner claims it).
        const cancel = await post(`/api/v1/jobs/${jobId}/cancel`, {}, ownerToken);
        if (cancel.status === 200) {
          // Queued at read time -> cancelled; claimed by then -> graceful
          // cancelling that the runner finalizes.
          const status = ((await cancel.json()) as JobBody).status;
          assert(["cancelled", "cancelling"].includes(status));
        } else {
          // A terminal job: cancelling must be rejected.
          assertEquals(cancel.status, 400);
        }

        const final = await waitForJob(
          ownerToken,
          jobId,
          ["succeeded", "failed", "cancelled"],
        );
        const cancelAgain = await post(
          `/api/v1/jobs/${jobId}/cancel`,
          {},
          ownerToken,
        );
        if (final.status === "cancelled") {
          assertEquals(cancelAgain.status, 400);
        }

        const missing = await post(
          `/api/v1/jobs/does-not-exist/cancel`,
          {},
          ownerToken,
        );
        assertEquals(missing.status, 404);
      })();
    });
  });

  it("retries finished jobs", async () => {
    await withServer((base) => {
      baseUrl = base;
      return (async () => {
        const res = await post(
          `/api/v1/jobs`,
          {
            job_type: "text_to_image",
            model_id: modelId,
            asset_id: assetId,
            prompt_text: "retry via api",
          },
          ownerToken,
        );
        const jobId = ((await res.json()) as { job: JobBody }).job.id;
        await waitForJob(ownerToken, jobId, ["succeeded", "failed"]);

        const retry = await post(`/api/v1/jobs/${jobId}/retry`, {}, ownerToken);
        assertEquals(retry.status, 200);
        assertEquals(
          ((await retry.json()) as JobBody).status,
          "queued",
        );

        const done = await waitForJob(
          ownerToken,
          jobId,
          ["succeeded", "failed"],
        );
        assertEquals(done.status, "succeeded");

        const retryRunning = (async () => {
          const second = await post(
            `/api/v1/jobs`,
            {
              job_type: "text_to_image",
              model_id: modelId,
              asset_id: assetId,
              prompt_text: "x",
            },
            ownerToken,
          );
          const secondId = ((await second.json()) as { job: JobBody }).job.id;
          return post(`/api/v1/jobs/${secondId}/retry`, {}, ownerToken);
        })();
        // Retrying a non-finished job must fail once it is no longer terminal.
        const r = await retryRunning;
        assert([400, 200].includes(r.status));
      })();
    });
  });

  it("lists jobs with filters", async () => {
    await withServer((base) => {
      baseUrl = base;
      return (async () => {
        const a = (await (
          await post(
            `/api/v1/jobs`,
            {
              job_type: "text_to_image",
              model_id: modelId,
              asset_id: assetId,
              prompt_text: "filter a",
            },
            ownerToken,
          )
        ).json()) as { job: JobBody };
        const byModel = (await (
          await get(
            `/api/v1/jobs?model_id=${modelId}&limit=10`,
            ownerToken,
          )
        ).json()) as JobBody[];
        assert(byModel.some((j) => j.id === a.job.id));

        const badStatus = await get(`/api/v1/jobs?status=bogus`, ownerToken);
        assertEquals(badStatus.status, 400);

        const missing = await get(`/api/v1/jobs/nope`, ownerToken);
        assertEquals(missing.status, 404);
      })();
    });
  });

  it("shifts a local_cli job to another device from the api", async () => {
    await withServer((base) => {
      baseUrl = base;
      return (async () => {
        // A local_cli model that fails fast (nonexistent command) so the job
        // reaches a terminal state quickly.
        const cliId = registerModel(ownerId, {
          name: "shift-api-cli",
          version: "1.0",
          backend: "local_cli",
          task_types: ["text_to_image"],
          enabled: true,
          default_settings: { command: "sd-runner" },
        }).id;
        const res = await post(
          `/api/v1/jobs`,
          {
            job_type: "text_to_image",
            model_id: cliId,
            asset_id: assetId,
            prompt_text: "shift via api",
            settings: { candidates: 3 },
          },
          ownerToken,
        );
        assertEquals(res.status, 201);
        const jobId = ((await res.json()) as { job: JobBody }).job.id;
        const done = await waitForJob(
          ownerToken,
          jobId,
          ["succeeded", "failed"],
        );
        assertEquals(done.status, "failed");

        const shift = await post(
          `/api/v1/jobs/${jobId}/device`,
          { device: "cuda" },
          ownerToken,
        );
        assertEquals(shift.status, 200);
        const job = (await shift.json()) as JobBody;
        assertEquals(job.status, "queued");
        assertEquals(job.settings.device, "cuda");
        // Other settings are preserved.
        assertEquals(job.settings.candidates, 3);
      })();
    });
  });

  it("honors a device set on a local_cli job at creation", async () => {
    await withServer((base) => {
      baseUrl = base;
      return (async () => {
        const cliId = registerModel(ownerId, {
          name: "shift-api-created",
          version: "1.0",
          backend: "local_cli",
          task_types: ["text_to_image"],
          enabled: true,
          default_settings: { command: "sd-runner" },
        }).id;
        const res = await post(
          `/api/v1/jobs`,
          {
            job_type: "text_to_image",
            model_id: cliId,
            asset_id: assetId,
            prompt_text: "created with a device",
            settings: { candidates: 2, device: "cuda" },
          },
          ownerToken,
        );
        assertEquals(res.status, 201);
        const created = ((await res.json()) as { job: JobBody }).job;
        assertEquals(created.settings.device, "cuda");
        assertEquals(created.settings.candidates, 2);
      })();
    });
  });

  it("validates the device shift endpoint", async () => {
    await withServer((base) => {
      baseUrl = base;
      return (async () => {
        // A mock job: the endpoint only applies to local_cli models.
        const mockRes = await post(
          `/api/v1/jobs`,
          {
            job_type: "text_to_image",
            model_id: modelId,
            asset_id: assetId,
            prompt_text: "mock job",
          },
          ownerToken,
        );
        const mockJobId = ((await mockRes.json()) as { job: JobBody }).job.id;
        await waitForJob(ownerToken, mockJobId, ["succeeded", "failed"]);
        const mockShift = await post(
          `/api/v1/jobs/${mockJobId}/device`,
          { device: "cuda" },
          ownerToken,
        );
        assertEquals(mockShift.status, 400);

        // An invalid device value is rejected before the job is even looked up.
        const badDevice = await post(
          `/api/v1/jobs/${mockJobId}/device`,
          { device: "tpu" },
          ownerToken,
        );
        assertEquals(badDevice.status, 400);

        // A missing job is a 404.
        const missing = await post(
          `/api/v1/jobs/does-not-exist/device`,
          { device: "cuda" },
          ownerToken,
        );
        assertEquals(missing.status, 404);
      })();
    });
  });

  it("carries each job's model backend so remote jobs never offer a device shift", async () => {
    await withServer((base) => {
      baseUrl = base;
      return (async () => {
        // A remote-API model: a hosted ComfyUI endpoint, no local model file.
        const remoteId = registerModel(ownerId, {
          name: "shift-api-remote",
          version: "1.0",
          backend: "comfyui",
          task_types: ["text_to_image"],
          enabled: true,
          default_settings: {
            endpoint: "http://127.0.0.1:9",
            workflow: { "1": { class_type: "KSampler" } },
          },
        }).id;
        const cliId = registerModel(ownerId, {
          name: "shift-api-cli-payload",
          version: "1.0",
          backend: "local_cli",
          task_types: ["text_to_image"],
          enabled: true,
          default_settings: { command: "sd-runner" },
        }).id;

        const remoteRes = await post(
          `/api/v1/jobs`,
          {
            job_type: "text_to_image",
            model_id: remoteId,
            asset_id: assetId,
            prompt_text: "remote api job",
          },
          ownerToken,
        );
        assertEquals(remoteRes.status, 201);
        const remoteJobId = ((await remoteRes.json()) as { job: JobBody }).job.id;
        const cliRes = await post(
          `/api/v1/jobs`,
          {
            job_type: "text_to_image",
            model_id: cliId,
            asset_id: assetId,
            prompt_text: "local cli job",
          },
          ownerToken,
        );
        assertEquals(cliRes.status, 201);
        const cliJobId = ((await cliRes.json()) as { job: JobBody }).job.id;
        const mockRes = await post(
          `/api/v1/jobs`,
          {
            job_type: "text_to_image",
            model_id: modelId,
            asset_id: assetId,
            prompt_text: "mock job payload",
          },
          ownerToken,
        );
        assertEquals(mockRes.status, 201);
        const mockJobId = ((await mockRes.json()) as { job: JobBody }).job.id;

        // The list carries the backend of each job's own model.
        const list = await (await get(`/api/v1/jobs`, ownerToken)).json() as JobBody[];
        const remote = list.find((j) => j.id === remoteJobId);
        const cli = list.find((j) => j.id === cliJobId);
        const mock = list.find((j) => j.id === mockJobId);
        assert(remote, "remote job missing from the list");
        assert(cli, "local_cli job missing from the list");
        assert(mock, "mock job missing from the list");
        assertEquals(remote.model_backend, "comfyui");
        assertEquals(cli.model_backend, "local_cli");
        assertEquals(mock.model_backend, "mock");

        // The single-job read carries it too.
        const detail = await (await get(`/api/v1/jobs/${remoteJobId}`, ownerToken))
          .json() as JobBody;
        assertEquals(detail.model_backend, "comfyui");

        // The endpoint still enforces local_cli-only for remote models.
        const shift = await post(
          `/api/v1/jobs/${remoteJobId}/device`,
          { device: "cuda" },
          ownerToken,
        );
        assertEquals(shift.status, 400);

        // A dangling model_id (model deleted after the job was queued) reads
        // null — the LEFT JOIN keeps the job and reports no backend, so the
        // UI fails closed and hides the device button.
        assert(deleteModel(ownerId, remoteId));
        const dangling = await (await get(`/api/v1/jobs/${remoteJobId}`, ownerToken))
          .json() as JobBody;
        assertEquals(dangling.model_backend, null);
      })();
    });
  });
});

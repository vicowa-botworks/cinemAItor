import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { assert, assertEquals } from "@std/assert";
import { closeDb } from "../src/db/database.ts";
import { createAsset, createAssetVersion } from "../src/db/assets.ts";
import { createProject } from "../src/db/projects.ts";
import { addPackItem, createPack } from "../src/db/reference_packs.ts";
import { registerModel } from "../src/db/models.ts";
import { fetchWithRetry, freshMemoryDb, withServer } from "./helpers/http.ts";

let baseUrl = "";
let ownerToken: string;
let ownerId: number;
let projectId: string;
let t2iModelId: string;
let i2iModelId: string;
let t2vModelId: string;
let i2vModelId: string;
let voiceModelId: string;
let musicModelId: string;

function headers(token?: string): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

async function req(
  method: string,
  path: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: headers(token),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, json };
}

const post = (path: string, body: unknown, token?: string) => req("POST", path, body, token);

function uniqueSlug(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * The established API-test pattern (reference_packs_api.test.ts): the
 * beforeEach setup server is aborted when the setup finishes, so every test
 * wraps its own requests in a fresh withServer.
 */
async function withTestServer(fn: () => Promise<void>): Promise<void> {
  await withServer(async (base) => {
    baseUrl = base;
    const health = await fetchWithRetry(`${baseUrl}/api/v1/health`);
    assertEquals(health.status, 200);
    await fn();
  });
}

function randomBytes(seed: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(64 + seed);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  crypto.getRandomValues(bytes.subarray(8));
  return bytes;
}

/** Create a metadata asset, upload a version of the given media kind, return its id. */
async function createMediaAsset(
  token: string,
  assetType: string,
  filename: string,
  slug: string,
): Promise<string> {
  const created = await post(
    "/api/v1/assets",
    { unique_slug: slug, display_name: `Media ${assetType}`, asset_type: assetType },
    token,
  );
  assertEquals(created.status, 201);
  const assetId = (created.json as { id: string }).id;
  const up = await fetch(`${baseUrl}/api/v1/assets/${assetId}/upload`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/octet-stream",
      "X-File-Name": encodeURIComponent(filename),
    },
    body: randomBytes(filename.length),
  });
  assertEquals(up.status, 201);
  return assetId;
}

async function waitForJob(
  token: string,
  jobId: string,
  statuses: string[],
  timeoutMs = 10000,
): Promise<Record<string, unknown>> {
  const start = Date.now();
  for (;;) {
    const { status, json } = await req("GET", `/api/v1/jobs/${jobId}`, undefined, token);
    assertEquals(status, 200);
    const job = json as Record<string, unknown>;
    if (statuses.includes(job.status as string)) return job;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`job ${jobId} stuck in ${job.status}`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

function inputsOf(job: Record<string, unknown>): { asset_id: string; version_number: number }[] {
  return (job.input_asset_versions as { asset_id: string; version_number: number }[]) ?? [];
}

function rolesOf(job: Record<string, unknown>): Record<string, string> {
  return ((job.reference_roles as Record<string, string> | null) ??
    {}) as Record<string, string>;
}

/** Create a pack with items in one call (db layer — same validation the route uses). */
function makePack(
  items: { asset_id: string; role?: string; alias?: string }[],
): { id: string; unique_slug: string } {
  const pack = createPack(
    { unique_slug: uniqueSlug("pack"), display_name: "Cast" },
    ownerId,
  );
  for (const item of items) {
    addPackItem(ownerId, pack.id, item);
  }
  return pack;
}

describe("reference-pack generation wiring", () => {
  beforeEach(async () => {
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
      const user = res.json as { token: string; user: { id: number } };
      ownerToken = user.token;
      ownerId = user.user.id;

      projectId = createProject({ name: "Refpack Film" }, ownerId).id;
      t2iModelId = registerModel(ownerId, {
        name: "rp-mock-t2i",
        version: "1.0",
        backend: "mock",
        task_types: ["text_to_image"],
        enabled: true,
      }).id;
      i2iModelId = registerModel(ownerId, {
        name: "rp-mock-i2i",
        version: "1.0",
        backend: "mock",
        task_types: ["image_to_image"],
        enabled: true,
      }).id;
      t2vModelId = registerModel(ownerId, {
        name: "rp-mock-t2v",
        version: "1.0",
        backend: "mock",
        task_types: ["text_to_video"],
        enabled: true,
      }).id;
      i2vModelId = registerModel(ownerId, {
        name: "rp-mock-i2v",
        version: "1.0",
        backend: "mock",
        task_types: ["image_to_video"],
        enabled: true,
      }).id;
      voiceModelId = registerModel(ownerId, {
        name: "rp-mock-voice",
        version: "1.0",
        backend: "mock",
        task_types: ["voice"],
        enabled: true,
      }).id;
      musicModelId = registerModel(ownerId, {
        name: "rp-mock-music",
        version: "1.0",
        backend: "mock",
        task_types: ["music"],
        enabled: true,
      }).id;
    });
  });

  afterEach(() => {
    closeDb();
  });

  it("expands a pack into role-tagged job inputs, in position order", async () => {
    await withTestServer(async () => {
      const heroId = await createMediaAsset(ownerToken, "image", "hero.png", "hero_ref");
      const harborId = await createMediaAsset(ownerToken, "image", "harbor.png", "harbor_ref");
      const pack = makePack([
        { asset_id: heroId, role: "character", alias: "Mai" },
        { asset_id: harborId, role: "location" },
      ]);

      const gen = await post(
        "/api/v1/assets/generate",
        {
          kind: "image",
          prompt: "Mai arrives at the harbor",
          unique_slug: uniqueSlug("scene"),
          pack_id: pack.id,
          model_id: i2iModelId,
        },
        ownerToken,
      );
      assertEquals(gen.status, 202);
      const body = gen.json as { job_id: string; job_type: string; warnings: string[] };
      // Pack inputs are job inputs, so the task upgrades to image_to_image.
      assertEquals(body.job_type, "image_to_image");
      assertEquals(body.warnings, []);

      const job = await waitForJob(ownerToken, body.job_id, ["succeeded"]);
      const inputs = inputsOf(job);
      assertEquals(inputs.map((i) => i.asset_id), [heroId, harborId]);
      // Registry alias wins over the slug fallback (D-0008 decision 2).
      assertEquals(rolesOf(job), { Mai: "character", harbor_ref: "location" });
    });
  });

  it("composes body references and pack items in order, deduped by asset", async () => {
    await withTestServer(async () => {
      const aId = await createMediaAsset(ownerToken, "image", "a.png", "ref_a");
      const bId = await createMediaAsset(ownerToken, "image", "b.png", "ref_b");
      const cId = await createMediaAsset(ownerToken, "image", "c.png", "ref_c");
      const pack = makePack([
        { asset_id: bId, role: "item" },
        { asset_id: cId, role: "reference" },
      ]);

      const gen = await post(
        "/api/v1/assets/generate",
        {
          kind: "image",
          prompt: "everything",
          unique_slug: uniqueSlug("scene"),
          references: [{ asset_id: aId }, { asset_id: bId, role: "style" }],
          pack_id: pack.id,
        },
        ownerToken,
      );
      assertEquals(gen.status, 202);
      const body = gen.json as { job_id: string };

      const job = await waitForJob(ownerToken, body.job_id, ["succeeded"]);
      // b dedupes: the body reference wins over the pack item, first occurrence.
      assertEquals(inputsOf(job).map((i) => i.asset_id), [aId, bId, cId]);
      // Only role-tagged inputs land in the roles map; b's role comes from the
      // body reference (style), not the pack item (item).
      assertEquals(rolesOf(job), { ref_b: "style", ref_c: "reference" });
    });
  });

  it("orders job inputs images → videos → audio, stable within a group", async () => {
    await withTestServer(async () => {
      const img1 = await createMediaAsset(ownerToken, "image", "one.png", "ord_img1");
      const aud = await createMediaAsset(ownerToken, "audio", "one.wav", "ord_aud");
      const vid = await createMediaAsset(ownerToken, "video", "one.mp4", "ord_vid");
      const img2 = await createMediaAsset(ownerToken, "image", "two.png", "ord_img2");

      // Mixed-kind body references, composed in a non-sorted order.
      const gen = await post(
        "/api/v1/assets/generate",
        {
          kind: "image",
          prompt: "mixed references",
          unique_slug: uniqueSlug("scene"),
          references: [
            { asset_id: aud },
            { asset_id: img1 },
            { asset_id: vid },
            { asset_id: img2 },
          ],
        },
        ownerToken,
      );
      assertEquals(gen.status, 202);
      const job = await waitForJob(ownerToken, (gen.json as { job_id: string }).job_id, [
        "succeeded",
      ]);
      // Images first, then video, then audio; the two images keep their
      // composed order within the group.
      assertEquals(inputsOf(job).map((i) => i.asset_id), [img1, img2, vid, aud]);

      // Pack items sort the same way, stable within a group by position.
      const pack = makePack([
        { asset_id: aud, role: "audio" },
        { asset_id: img2, role: "subject" },
        { asset_id: vid, role: "video" },
        { asset_id: img1, role: "character" },
      ]);
      const gen2 = await post(
        "/api/v1/assets/generate",
        {
          kind: "image",
          prompt: "pack order",
          unique_slug: uniqueSlug("scene2"),
          pack_id: pack.id,
        },
        ownerToken,
      );
      assertEquals(gen2.status, 202);
      const job2 = await waitForJob(ownerToken, (gen2.json as { job_id: string }).job_id, [
        "succeeded",
      ]);
      // Composition order is aud, img2, vid, img1 (positions); after the
      // stable image → video → audio partition: img2, img1, vid, aud.
      assertEquals(inputsOf(job2).map((i) => i.asset_id), [img2, img1, vid, aud]);
    });
  });

  it("rejects an invalid reference role with 400", async () => {
    await withTestServer(async () => {
      const aId = await createMediaAsset(ownerToken, "image", "a.png", "ref_a");
      const gen = await post(
        "/api/v1/assets/generate",
        {
          kind: "image",
          prompt: "x",
          unique_slug: uniqueSlug("scene"),
          references: [{ asset_id: aId, role: "not-a-role" }],
        },
        ownerToken,
      );
      assertEquals(gen.status, 400);
      assert(
        String((gen.json as { error: { message: string } }).error.message)
          .includes("must be one of"),
      );
    });
  });

  it("accepts more than 15 references (the cap was a UI nicety, D-0008 decision 5)", async () => {
    await withTestServer(async () => {
      const ids: string[] = [];
      for (let i = 0; i < 16; i++) {
        ids.push(await createMediaAsset(ownerToken, "image", `many_${i}.png`, `many_${i}`));
      }
      const gen = await post(
        "/api/v1/assets/generate",
        {
          kind: "image",
          prompt: "many references",
          unique_slug: uniqueSlug("scene"),
          references: ids.map((asset_id) => ({ asset_id })),
        },
        ownerToken,
      );
      assertEquals(gen.status, 202);
      const job = await waitForJob(ownerToken, (gen.json as { job_id: string }).job_id, [
        "succeeded",
      ]);
      assertEquals(inputsOf(job).length, 16);
    });
  });

  it("skips a dangling pack item with a warning and still generates", async () => {
    await withTestServer(async () => {
      const goodId = await createMediaAsset(ownerToken, "image", "good.png", "good_ref");
      const doomedId = await createMediaAsset(ownerToken, "image", "doomed.png", "doomed_ref");
      const pack = makePack([
        { asset_id: goodId, role: "subject" },
        { asset_id: doomedId, role: "reference" },
      ]);

      // Soft-delete the asset the second item points at.
      const del = await req("DELETE", `/api/v1/assets/${doomedId}`, undefined, ownerToken);
      assertEquals(del.status, 200);

      const gen = await post(
        "/api/v1/assets/generate",
        {
          kind: "image",
          prompt: "one good reference",
          unique_slug: uniqueSlug("scene"),
          pack_id: pack.id,
        },
        ownerToken,
      );
      assertEquals(gen.status, 202);
      const body = gen.json as { job_id: string; job_type: string; warnings: string[] };
      assertEquals(body.warnings.length, 1);
      assert(body.warnings[0].includes("deleted or missing"));
      assertEquals(body.job_type, "image_to_image");

      const job = await waitForJob(ownerToken, body.job_id, ["succeeded"]);
      assertEquals(inputsOf(job).map((i) => i.asset_id), [goodId]);
      assertEquals(rolesOf(job), { good_ref: "subject" });
    });
  });

  it("404s when a pack item points at an asset the caller cannot read", async () => {
    await withTestServer(async () => {
      // The established member pattern (asset_generation_api.test.ts).
      const memberRes = await post("/api/auth/register", {
        email: `member.${Math.random().toString(36).slice(2)}@example.com`,
        password: "password123",
        display_name: "Member",
      });
      assertEquals(memberRes.status, 201);
      const memberToken = (memberRes.json as { token: string }).token;

      // A project asset the member cannot see at all (the member has no
      // permission on the project; a second project would not change that —
      // the asset is simply unreadable for them).
      const hiddenId = createAsset(
        {
          unique_slug: uniqueSlug("hidden"),
          display_name: "Hidden",
          asset_type: "image",
          library_scope: "project",
          project_id: projectId,
        },
        ownerId,
      ).id;
      const upRes = await fetch(`${baseUrl}/api/v1/assets/${hiddenId}/upload`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ownerToken}`,
          "Content-Type": "application/octet-stream",
          "X-File-Name": encodeURIComponent("hidden.png"),
        },
        body: randomBytes(7),
      });
      assertEquals(upRes.status, 201);
      const pack = makePack([{ asset_id: hiddenId, role: "character" }]);

      const gen = await post(
        "/api/v1/assets/generate",
        {
          kind: "image",
          prompt: "sneaky",
          unique_slug: uniqueSlug("scene"),
          pack_id: pack.id,
        },
        memberToken,
      );
      assertEquals(gen.status, 404);
    });
  });

  it("keeps the panel preview at index 0 and appends the scene's pack items", async () => {
    await withTestServer(async () => {
      const heroId = await createMediaAsset(ownerToken, "image", "hero.png", "hero_scene");
      const pack = makePack([{ asset_id: heroId, role: "character" }]);

      const scene = await post(
        "/api/v1/scenes",
        {
          project_id: projectId,
          name: "Dock",
          prompt: "the dock at dawn",
          reference_pack_ids: [pack.id],
        },
        ownerToken,
      );
      assertEquals(scene.status, 201);
      const sceneId = (scene.json as { id: string }).id;

      const board = await post(
        "/api/v1/storyboards",
        { project_id: projectId, name: "Board" },
        ownerToken,
      );
      const boardId = (board.json as { id: string }).id;
      const panel = await post(
        `/api/v1/storyboards/${boardId}/panels`,
        { panel_order: 1, prompt: "the dock at dawn" },
        ownerToken,
      );
      assertEquals(panel.status, 201);
      const panelId = (panel.json as { id: string }).id;
      const preview = await post(
        `/api/v1/storyboards/${boardId}/panels/${panelId}/generate-preview`,
        { model_id: t2iModelId },
        ownerToken,
      );
      assertEquals(preview.status, 202);
      const previewBody = preview.json as { job_id: string; asset_id: string };
      const done = await waitForJob(ownerToken, previewBody.job_id, ["succeeded"]);
      assertEquals(done.status, "succeeded");

      const link = await req(
        "PATCH",
        `/api/v1/storyboards/${boardId}/panels/${panelId}`,
        { linked_scene_id: sceneId },
        ownerToken,
      );
      assertEquals(link.status, 200);

      const sceneGen = await post(
        `/api/v1/scenes/${sceneId}/generate`,
        { model_id: i2vModelId },
        ownerToken,
      );
      assertEquals(sceneGen.status, 202);
      const sg = sceneGen.json as { job_id: string; job_type: string };
      assertEquals(sg.job_type, "image_to_video");

      const job = await waitForJob(ownerToken, sg.job_id, ["succeeded"]);
      const inputs = inputsOf(job);
      // Index 0 is the panel preview (the i2v first-frame contract); the pack
      // item follows, the preview is not duplicated as a reference.
      assertEquals(inputs[0].asset_id, previewBody.asset_id);
      assertEquals(inputs.map((i) => i.asset_id), [previewBody.asset_id, heroId]);
      assertEquals(rolesOf(job), { hero_scene: "character" });
    });
  });

  it("scene generation succeeds after its attached pack is deleted (issue #226)", async () => {
    await withTestServer(async () => {
      const heroId = await createMediaAsset(ownerToken, "image", "hero.png", "hero_dangling");
      const pack = makePack([{ asset_id: heroId, role: "character" }]);

      const scene = await post(
        "/api/v1/scenes",
        {
          project_id: projectId,
          name: "Dock",
          prompt: "the dock at dawn",
          reference_pack_ids: [pack.id],
        },
        ownerToken,
      );
      assertEquals(scene.status, 201);
      const sceneId = (scene.json as { id: string }).id;

      const del = await req(
        "DELETE",
        `/api/v1/reference-packs/${pack.id}`,
        undefined,
        ownerToken,
      );
      assertEquals(del.status, 200);

      // Before D-0023 the dangling attachment id failed this with 404 —
      // expandReferencePacks throws notFound for a missing pack. The delete
      // now detaches the scene, so generation runs with no pack inputs.
      const gen = await post(
        `/api/v1/scenes/${sceneId}/generate`,
        { model_id: t2vModelId },
        ownerToken,
      );
      assertEquals(gen.status, 202);
      const job = await waitForJob(
        ownerToken,
        (gen.json as { job_id: string }).job_id,
        ["succeeded"],
      );
      assertEquals(job.status, "succeeded");
      assertEquals(inputsOf(job), []);
    });
  });

  it("batch-generate uses each shot's pack, falling back to the scene's", async () => {
    await withTestServer(async () => {
      const heroId = await createMediaAsset(ownerToken, "image", "hero.png", "hero_batch");
      const boatId = await createMediaAsset(ownerToken, "image", "boat.png", "boat_batch");
      const scenePack = makePack([{ asset_id: heroId, role: "character" }]);
      const shotPack = makePack([{ asset_id: boatId, role: "item" }]);

      const scene = await post(
        "/api/v1/scenes",
        {
          project_id: projectId,
          name: "Harbor",
          prompt: "the harbor",
          reference_pack_ids: [scenePack.id],
        },
        ownerToken,
      );
      assertEquals(scene.status, 201);
      const sceneId = (scene.json as { id: string }).id;

      const withOwn = await post(
        `/api/v1/scenes/${sceneId}/shots`,
        { shot_order: 1, prompt: "a boat drifts in", reference_pack_ids: [shotPack.id] },
        ownerToken,
      );
      assertEquals(withOwn.status, 201);
      const inherits = await post(
        `/api/v1/scenes/${sceneId}/shots`,
        { shot_order: 2, prompt: "gulls circle" },
        ownerToken,
      );
      assertEquals(inherits.status, 201);

      const batch = await post(
        `/api/v1/scenes/${sceneId}/batch-generate`,
        { model_id: t2vModelId },
        ownerToken,
      );
      assertEquals(batch.status, 202);
      const jobs = (batch.json as { jobs: { job_id: string; shot_id: string }[] }).jobs;
      assertEquals(jobs.length, 2);

      for (const entry of jobs) {
        const job = await waitForJob(ownerToken, entry.job_id, ["succeeded"]);
        const ids = inputsOf(job).map((i) => i.asset_id);
        if (entry.shot_id === (withOwn.json as { id: string }).id) {
          // The shot's own pack replaces the scene's (no union).
          assertEquals(ids, [boatId]);
          assertEquals(rolesOf(job), { boat_batch: "item" });
        } else {
          assertEquals(ids, [heroId]);
          assertEquals(rolesOf(job), { hero_batch: "character" });
        }
      }
    });
  });

  it("expands a panel's attached pack into the preview job", async () => {
    await withTestServer(async () => {
      const heroId = await createMediaAsset(ownerToken, "image", "hero.png", "hero_panel");
      const pack = makePack([{ asset_id: heroId, role: "character" }]);

      const board = await post(
        "/api/v1/storyboards",
        { project_id: projectId, name: "Board" },
        ownerToken,
      );
      const boardId = (board.json as { id: string }).id;
      const panel = await post(
        `/api/v1/storyboards/${boardId}/panels`,
        { panel_order: 1, prompt: "Mai at the dock", reference_pack_ids: [pack.id] },
        ownerToken,
      );
      assertEquals(panel.status, 201);
      const panelId = (panel.json as { id: string }).id;

      const preview = await post(
        `/api/v1/storyboards/${boardId}/panels/${panelId}/generate-preview`,
        { model_id: t2iModelId },
        ownerToken,
      );
      assertEquals(preview.status, 202);
      const job = await waitForJob(ownerToken, (preview.json as { job_id: string }).job_id, [
        "succeeded",
      ]);
      assertEquals(inputsOf(job).map((i) => i.asset_id), [heroId]);
      assertEquals(rolesOf(job), { hero_panel: "character" });
    });
  });

  it("accepts pack_id on audio generation", async () => {
    await withTestServer(async () => {
      const cueId = await createMediaAsset(ownerToken, "audio", "cue.wav", "cue_audio");
      const pack = makePack([{ asset_id: cueId, role: "audio" }]);

      const gen = await post(
        "/api/v1/audio/generate",
        {
          kind: "voiceover",
          prompt: "a calm narration",
          project_id: projectId,
          model_id: voiceModelId,
          pack_id: pack.id,
        },
        ownerToken,
      );
      assertEquals(gen.status, 202);
      const job = await waitForJob(ownerToken, (gen.json as { job_id: string }).job_id, [
        "succeeded",
      ]);
      assertEquals(inputsOf(job).map((i) => i.asset_id), [cueId]);
      assertEquals(rolesOf(job), { cue_audio: "audio" });
    });
  });

  it("accepts references and pack_id on timeline score", async () => {
    await withTestServer(async () => {
      const moodId = await createMediaAsset(ownerToken, "image", "mood.png", "mood_score");
      const pack = makePack([{ asset_id: moodId, role: "style" }]);

      // A cut is required for a score suggestion: stage a video item first.
      const clip = createAsset(
        {
          unique_slug: uniqueSlug("clip"),
          display_name: "Clip",
          asset_type: "video",
          library_scope: "global",
        },
        ownerId,
      );
      const clipVersion = createAssetVersion(clip.id, ownerId, {
        content_hash: "f".repeat(64),
        file_path: "/tmp/refpack_score.mp4",
        format: "mp4",
        mime_type: "video/mp4",
        file_size: 1000,
        make_active: true,
      }).id;
      const tl = await post(
        "/api/v1/timelines",
        { project_id: projectId, name: "Score cut" },
        ownerToken,
      );
      assertEquals(tl.status, 201);
      const timelineId = (tl.json as { id: string }).id;
      const track = await post(
        `/api/v1/timelines/${timelineId}/tracks`,
        { track_type: "video", name: "V1" },
        ownerToken,
      );
      assertEquals(track.status, 201);
      const trackId = (track.json as { id: string }).id;
      const item = await post(
        `/api/v1/timelines/${timelineId}/items`,
        { track_id: trackId, asset_version_id: clipVersion, start_time: 0, end_time: 4 },
        ownerToken,
      );
      assertEquals(item.status, 201);

      const score = await post(
        `/api/v1/timelines/${timelineId}/score`,
        { prompt: "tense underscore", model_id: musicModelId, pack_id: pack.id },
        ownerToken,
      );
      assertEquals(score.status, 202);
      const jobId = (score.json as { job: { job_id: string } }).job.job_id;
      const job = await waitForJob(ownerToken, jobId, ["succeeded"]);
      assertEquals(inputsOf(job).map((i) => i.asset_id), [moodId]);
      assertEquals(rolesOf(job), { mood_score: "style" });
    });
  });

  it("reports pack membership in the asset dependency view (AST-015)", async () => {
    await withTestServer(async () => {
      const heroId = await createMediaAsset(ownerToken, "image", "hero.png", "hero_deps");
      const pack = makePack([{ asset_id: heroId, role: "character", alias: "Mai" }]);

      const deps = await req(
        "GET",
        `/api/v1/assets/${heroId}/dependencies`,
        undefined,
        ownerToken,
      );
      assertEquals(deps.status, 200);
      const body = deps.json as {
        reference_packs: {
          pack_id: string;
          pack_slug: string;
          role: string;
          alias: string | null;
        }[];
        totals: { reference_packs: number; total: number };
      };
      assertEquals(body.reference_packs.map((p) => p.pack_id), [pack.id]);
      assertEquals(body.reference_packs[0].role, "character");
      assertEquals(body.reference_packs[0].alias, "Mai");
      assertEquals(body.totals.reference_packs, 1);
      assertEquals(body.totals.total, 1);
    });
  });
});

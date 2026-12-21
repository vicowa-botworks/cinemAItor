import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { assertEquals } from "@std/assert";
import { closeDb } from "../src/db/database.ts";
import { createAsset } from "../src/db/assets.ts";
import { createProject } from "../src/db/projects.ts";
import { createPack } from "../src/db/reference_packs.ts";
import { fetchWithRetry, freshMemoryDb, withServer } from "./helpers/http.ts";

let baseUrl = "";
let ownerToken: string;
let ownerId: number;
let projectId: string;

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
const patch = (path: string, body: unknown, token?: string) => req("PATCH", path, body, token);
const get = (path: string, token?: string) => req("GET", path, undefined, token);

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

describe("reference pack attachments on creative objects", () => {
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

      projectId = createProject({ name: "Attachment Film" }, ownerId).id;
      // A global asset so packs have something to hold.
      createAsset(
        {
          unique_slug: uniqueSlug("asset"),
          display_name: "Hero",
          asset_type: "character",
          library_scope: "global",
        },
        ownerId,
      );
    });
  });

  afterEach(() => closeDb());

  it("attaches and detaches packs on a scene via PATCH", async () => {
    await withTestServer(async () => {
      const pack = createPack({ unique_slug: uniqueSlug("pack"), display_name: "Cast" }, ownerId);

      const scene = await post(
        "/api/v1/scenes",
        { project_id: projectId, name: "Opening" },
        ownerToken,
      );
      assertEquals(scene.status, 201);
      const sceneId = (scene.json as { id: string }).id;
      assertEquals((scene.json as { reference_pack_ids: string[] }).reference_pack_ids, []);

      const attached = await patch(
        `/api/v1/scenes/${sceneId}`,
        { reference_pack_ids: [pack.id] },
        ownerToken,
      );
      assertEquals(attached.status, 200);
      assertEquals(
        (attached.json as { reference_pack_ids: string[] }).reference_pack_ids,
        [pack.id],
      );

      // Survives a re-read.
      const read = await get(`/api/v1/scenes/${sceneId}`, ownerToken);
      assertEquals(read.status, 200);
      assertEquals(
        (read.json as { scene: { reference_pack_ids: string[] } }).scene.reference_pack_ids,
        [pack.id],
      );

      // Detach with an empty array.
      const detached = await patch(
        `/api/v1/scenes/${sceneId}`,
        { reference_pack_ids: [] },
        ownerToken,
      );
      assertEquals(detached.status, 200);
      assertEquals(
        (detached.json as { reference_pack_ids: string[] }).reference_pack_ids,
        [],
      );
    });
  });

  it("accepts reference_pack_ids at scene creation", async () => {
    await withTestServer(async () => {
      const pack = createPack({ unique_slug: uniqueSlug("pack"), display_name: "Cast" }, ownerId);
      const scene = await post(
        "/api/v1/scenes",
        { project_id: projectId, name: "Opening", reference_pack_ids: [pack.id] },
        ownerToken,
      );
      assertEquals(scene.status, 201);
      assertEquals(
        (scene.json as { reference_pack_ids: string[] }).reference_pack_ids,
        [pack.id],
      );
    });
  });

  it("rejects an unknown pack with 404 and a non-array with 400", async () => {
    await withTestServer(async () => {
      const scene = await post(
        "/api/v1/scenes",
        { project_id: projectId, name: "Opening" },
        ownerToken,
      );
      const sceneId = (scene.json as { id: string }).id;

      const missing = await patch(
        `/api/v1/scenes/${sceneId}`,
        { reference_pack_ids: ["does-not-exist"] },
        ownerToken,
      );
      assertEquals(missing.status, 404);

      const wrongType = await patch(
        `/api/v1/scenes/${sceneId}`,
        { reference_pack_ids: "not-an-array" },
        ownerToken,
      );
      assertEquals(wrongType.status, 400);

      const badEntry = await patch(
        `/api/v1/scenes/${sceneId}`,
        { reference_pack_ids: [42] },
        ownerToken,
      );
      assertEquals(badEntry.status, 400);
    });
  });

  it("attaches and detaches packs on shots", async () => {
    await withTestServer(async () => {
      const pack = createPack({ unique_slug: uniqueSlug("pack"), display_name: "Cast" }, ownerId);
      const scene = await post(
        "/api/v1/scenes",
        { project_id: projectId, name: "Opening" },
        ownerToken,
      );
      const sceneId = (scene.json as { id: string }).id;

      const shot = await post(
        `/api/v1/scenes/${sceneId}/shots`,
        { shot_order: 1, reference_pack_ids: [pack.id] },
        ownerToken,
      );
      assertEquals(shot.status, 201);
      const shotId = (shot.json as { id: string }).id;
      assertEquals(
        (shot.json as { reference_pack_ids: string[] }).reference_pack_ids,
        [pack.id],
      );

      const replaced = await patch(
        `/api/v1/scenes/${sceneId}/shots/${shotId}`,
        { reference_pack_ids: [] },
        ownerToken,
      );
      assertEquals(replaced.status, 200);
      assertEquals(
        (replaced.json as { reference_pack_ids: string[] }).reference_pack_ids,
        [],
      );

      const missing = await patch(
        `/api/v1/scenes/${sceneId}/shots/${shotId}`,
        { reference_pack_ids: ["nope"] },
        ownerToken,
      );
      assertEquals(missing.status, 404);
    });
  });

  it("attaches and detaches packs on storyboard panels", async () => {
    await withTestServer(async () => {
      const pack = createPack({ unique_slug: uniqueSlug("pack"), display_name: "Cast" }, ownerId);
      const board = await post(
        "/api/v1/storyboards",
        { project_id: projectId, name: "Act 1" },
        ownerToken,
      );
      assertEquals(board.status, 201);
      const boardId = (board.json as { id: string }).id;

      const panel = await post(
        `/api/v1/storyboards/${boardId}/panels`,
        { panel_order: 1, reference_pack_ids: [pack.id] },
        ownerToken,
      );
      assertEquals(panel.status, 201);
      const panelId = (panel.json as { id: string }).id;
      assertEquals(
        (panel.json as { reference_pack_ids: string[] }).reference_pack_ids,
        [pack.id],
      );

      const updated = await patch(
        `/api/v1/storyboards/${boardId}/panels/${panelId}`,
        { reference_pack_ids: [] },
        ownerToken,
      );
      assertEquals(updated.status, 200);
      assertEquals(
        (updated.json as { reference_pack_ids: string[] }).reference_pack_ids,
        [],
      );
    });
  });

  it("collapses duplicate pack ids in first-seen order", async () => {
    await withTestServer(async () => {
      const packA = createPack({ unique_slug: uniqueSlug("pack"), display_name: "A" }, ownerId);
      const packB = createPack({ unique_slug: uniqueSlug("pack"), display_name: "B" }, ownerId);
      const scene = await post(
        "/api/v1/scenes",
        { project_id: projectId, name: "Opening" },
        ownerToken,
      );
      const sceneId = (scene.json as { id: string }).id;

      const attached = await patch(
        `/api/v1/scenes/${sceneId}`,
        { reference_pack_ids: [packB.id, packA.id, packB.id] },
        ownerToken,
      );
      assertEquals(attached.status, 200);
      assertEquals(
        (attached.json as { reference_pack_ids: string[] }).reference_pack_ids,
        [packB.id, packA.id],
      );
    });
  });

  it("deleting a pack detaches it from scenes, shots and panels (issue #226)", async () => {
    await withTestServer(async () => {
      const packA = createPack({ unique_slug: uniqueSlug("pack"), display_name: "A" }, ownerId);
      const packB = createPack({ unique_slug: uniqueSlug("pack"), display_name: "B" }, ownerId);

      const scene = await post(
        "/api/v1/scenes",
        { project_id: projectId, name: "Opening", reference_pack_ids: [packA.id, packB.id] },
        ownerToken,
      );
      assertEquals(scene.status, 201);
      const sceneId = (scene.json as { id: string }).id;

      const shot = await post(
        `/api/v1/scenes/${sceneId}/shots`,
        { shot_order: 1, reference_pack_ids: [packA.id] },
        ownerToken,
      );
      assertEquals(shot.status, 201);
      const shotId = (shot.json as { id: string }).id;

      const board = await post(
        "/api/v1/storyboards",
        { project_id: projectId, name: "Act 1" },
        ownerToken,
      );
      assertEquals(board.status, 201);
      const boardId = (board.json as { id: string }).id;

      const panel = await post(
        `/api/v1/storyboards/${boardId}/panels`,
        { panel_order: 1, reference_pack_ids: [packA.id] },
        ownerToken,
      );
      assertEquals(panel.status, 201);
      const panelId = (panel.json as { id: string }).id;

      const del = await req(
        "DELETE",
        `/api/v1/reference-packs/${packA.id}`,
        undefined,
        ownerToken,
      );
      assertEquals(del.status, 200);

      // The scene keeps B and loses A; the shot and the panel lose their
      // only pack — no dangling id survives the delete (issue #226, D-0023).
      const read = await get(`/api/v1/scenes/${sceneId}`, ownerToken);
      assertEquals(read.status, 200);
      const body = read.json as {
        scene: { reference_pack_ids: string[] };
        shots: { id: string; reference_pack_ids: string[] }[];
      };
      assertEquals(body.scene.reference_pack_ids, [packB.id]);
      assertEquals(body.shots.find((s) => s.id === shotId)?.reference_pack_ids, []);

      const panels = await get(`/api/v1/storyboards/${boardId}/panels`, ownerToken);
      assertEquals(panels.status, 200);
      const panelList = panels.json as unknown as { id: string; reference_pack_ids: string[] }[];
      assertEquals(panelList.find((p) => p.id === panelId)?.reference_pack_ids, []);

      // The repaired scene list saves cleanly through the normal path —
      // before the fix the stale id made every such save 404.
      const resave = await patch(
        `/api/v1/scenes/${sceneId}`,
        { reference_pack_ids: [packB.id] },
        ownerToken,
      );
      assertEquals(resave.status, 200);
    });
  });
});

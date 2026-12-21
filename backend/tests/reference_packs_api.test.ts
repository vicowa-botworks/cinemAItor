import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { assert, assertEquals } from "@std/assert";
import { closeDb, getDb } from "../src/db/database.ts";
import { fetchWithRetry, freshMemoryDb, withServer } from "./helpers/http.ts";

let baseUrl = "";

function headers(token?: string): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

function request(
  method: string,
  path: string,
  body: unknown,
  token?: string,
): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: headers(token),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const post = (path: string, body: unknown, token?: string) => request("POST", path, body, token);
const get = (path: string, token?: string) => request("GET", path, undefined, token);
const patch = (path: string, body: unknown, token?: string) => request("PATCH", path, body, token);
const del = (path: string, token?: string) => request("DELETE", path, undefined, token);

function uniqueSlug(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * The established API-test pattern (reference_engine_api.test.ts): the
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

async function bootstrapAdmin(): Promise<{ token: string; userId: number }> {
  const res = await post("/api/v1/auth/bootstrap", {
    email: `owner.${Math.random().toString(36).slice(2)}@example.com`,
    password: "password123",
    display_name: "Studio Owner",
  });
  assertEquals(res.status, 201);
  const body = await res.json() as { token: string; user: { id: number } };
  return { token: body.token, userId: body.user.id };
}

async function createAndLogin(
  adminToken: string,
  prefix: string,
): Promise<{ token: string; userId: number }> {
  const email = `${prefix}.${Math.random().toString(36).slice(2)}@example.com`;
  const res = await post(
    "/api/v1/users",
    { email, display_name: prefix, password: "password123", must_change_password: false },
    adminToken,
  );
  assertEquals(res.status, 201);
  const created = await res.json() as { user: { id: number } };
  const login = await post("/api/v1/auth/login", { email, password: "password123" });
  assertEquals(login.status, 200);
  const body = await login.json() as { token: string };
  return { token: body.token, userId: created.user.id };
}

async function createProject(token: string, name: string): Promise<string> {
  const res = await post("/api/v1/projects", { name }, token);
  assertEquals(res.status, 201);
  const project = await res.json() as { id: string };
  return project.id;
}

async function createAsset(
  token: string,
  opts: { scope?: "global" | "project"; project_id?: string } = {},
): Promise<string> {
  const res = await post(
    "/api/v1/assets",
    {
      unique_slug: uniqueSlug("asset"),
      display_name: "Asset",
      asset_type: "image",
      library_scope: opts.scope ?? "global",
      project_id: opts.project_id,
    },
    token,
  );
  assertEquals(res.status, 201);
  const asset = await res.json() as { id: string };
  return asset.id;
}

async function createPack(
  token: string,
  opts: { project_id?: string | null } = {},
): Promise<{ id: string; unique_slug: string }> {
  const res = await post(
    "/api/v1/reference-packs",
    {
      unique_slug: uniqueSlug("pack"),
      display_name: "Pack",
      project_id: opts.project_id ?? null,
    },
    token,
  );
  assertEquals(res.status, 201);
  return await res.json() as { id: string; unique_slug: string };
}

function assertHas<T extends { id: string }>(rows: T[], id: string): void {
  assert(
    rows.some((r) => r.id === id),
    `expected an entry with id ${id}`,
  );
}

/** Grants a project_permissions row directly (projects.test.ts pattern). */
function grantPermission(
  projectId: string,
  userId: number,
  permission: string,
): void {
  const db = getDb();
  const stmt = db.prepare(
    `INSERT INTO project_permissions (id, project_id, user_id, permission, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  );
  (stmt.run as (...params: unknown[]) => unknown)(
    crypto.randomUUID(),
    projectId,
    userId,
    permission,
    new Date().toISOString(),
  );
}

describe("reference packs api", () => {
  let ownerToken: string;
  let memberToken: string;
  let outsiderToken: string;
  let projectId: string;
  let otherProjectId: string;
  let globalAssetId: string;
  let otherProjectAssetId: string;

  beforeEach(async () => {
    freshMemoryDb();
    await withServer(async (base) => {
      baseUrl = base;
      const health = await fetchWithRetry(`${baseUrl}/api/v1/health`);
      assertEquals(health.status, 200);

      const owner = await bootstrapAdmin();
      ownerToken = owner.token;
      const member = await createAndLogin(ownerToken, "member");
      memberToken = member.token;
      const outsider = await createAndLogin(ownerToken, "outsider");
      outsiderToken = outsider.token;

      projectId = await createProject(ownerToken, "Film");
      // The member gets write on the Film project (projects.test.ts pattern):
      // project packs of that project are readable/writable for them but not
      // deletable; the Other Film project stays inaccessible to them.
      grantPermission(projectId, member.userId, "write");
      // A second project the member/outsider have no access to: its assets
      // are unreadable for them (the asset-readability 404 case).
      otherProjectId = await createProject(ownerToken, "Other Film");
      globalAssetId = await createAsset(ownerToken);
      otherProjectAssetId = await createAsset(ownerToken, {
        scope: "project",
        project_id: otherProjectId,
      });
    });
  });

  afterEach(() => {
    closeDb();
  });

  it("runs the full pack lifecycle", async () => {
    await withTestServer(async () => {
      const pack = await createPack(ownerToken);

      // List contains it; detail carries the empty item list.
      const list = await get("/api/v1/reference-packs", ownerToken);
      assertEquals(list.status, 200);
      const packs = await list.json() as { id: string }[];
      assertHas(packs, pack.id);

      const detail = await get(`/api/v1/reference-packs/${pack.id}`, ownerToken);
      assertEquals(detail.status, 200);
      const detailBody = await detail.json() as { items: unknown[] };
      assertEquals(detailBody.items, []);

      // Rename.
      const renamed = await patch(
        `/api/v1/reference-packs/${pack.id}`,
        { display_name: "Renamed" },
        ownerToken,
      );
      assertEquals(renamed.status, 200);
      assertEquals((await renamed.json() as { display_name: string }).display_name, "Renamed");

      // Items: add two, reorder, remove one.
      const item1 = await post(
        `/api/v1/reference-packs/${pack.id}/items`,
        { asset_id: globalAssetId, role: "Character" },
        ownerToken,
      );
      assertEquals(item1.status, 201);
      const item1Body = await item1.json() as { id: string; role: string; position: number };
      assertEquals(item1Body.role, "character");
      assertEquals(item1Body.position, 1);

      const item2 = await post(
        `/api/v1/reference-packs/${pack.id}/items`,
        { asset_id: globalAssetId, role: "style", alias: "Look" },
        ownerToken,
      );
      assertEquals(item2.status, 201);
      const item2Body = await item2.json() as { id: string };

      const reordered = await patch(
        `/api/v1/reference-packs/${pack.id}/items/${item1Body.id}`,
        { position: 2 },
        ownerToken,
      );
      assertEquals(reordered.status, 200);
      const order = await reordered.json() as { id: string }[];
      assertEquals(order.map((i) => i.id), [item2Body.id, item1Body.id]);

      const removed = await del(
        `/api/v1/reference-packs/${pack.id}/items/${item2Body.id}`,
        ownerToken,
      );
      assertEquals(removed.status, 200);

      // Delete the pack; the detail is gone.
      const deleted = await del(`/api/v1/reference-packs/${pack.id}`, ownerToken);
      assertEquals(deleted.status, 200);
      const gone = await get(`/api/v1/reference-packs/${pack.id}`, ownerToken);
      assertEquals(gone.status, 404);
    });
  });

  it("rejects invalid input with 400/404/409", async () => {
    await withTestServer(async () => {
      const pack = await createPack(ownerToken);

      // Slug format + duplicate slug + missing name.
      const badSlug = await post(
        "/api/v1/reference-packs",
        { unique_slug: "Bad Slug!", display_name: "x" },
        ownerToken,
      );
      assertEquals(badSlug.status, 400);

      const dupSlug = await post(
        "/api/v1/reference-packs",
        { unique_slug: pack.unique_slug, display_name: "x" },
        ownerToken,
      );
      assertEquals(dupSlug.status, 409);

      const noName = await post(
        "/api/v1/reference-packs",
        { unique_slug: uniqueSlug("pack") },
        ownerToken,
      );
      assertEquals(noName.status, 400);

      // Unknown project.
      const badProject = await post(
        "/api/v1/reference-packs",
        {
          unique_slug: uniqueSlug("pack"),
          display_name: "x",
          project_id: "no-such-project",
        },
        ownerToken,
      );
      assertEquals(badProject.status, 404);

      // Item validation.
      const noRole = await post(
        `/api/v1/reference-packs/${pack.id}/items`,
        { asset_id: globalAssetId },
        ownerToken,
      );
      assertEquals(noRole.status, 400);

      const badRole = await post(
        `/api/v1/reference-packs/${pack.id}/items`,
        { asset_id: globalAssetId, role: "nonsense" },
        ownerToken,
      );
      assertEquals(badRole.status, 400);

      const missingAsset = await post(
        `/api/v1/reference-packs/${pack.id}/items`,
        { asset_id: "no-such-asset", role: "subject" },
        ownerToken,
      );
      assertEquals(missingAsset.status, 404);

      // Alias clash is case-insensitive per pack.
      const first = await post(
        `/api/v1/reference-packs/${pack.id}/items`,
        { asset_id: globalAssetId, role: "item", alias: "Hero" },
        ownerToken,
      );
      assertEquals(first.status, 201);
      const clash = await post(
        `/api/v1/reference-packs/${pack.id}/items`,
        { asset_id: globalAssetId, role: "item", alias: "hero" },
        ownerToken,
      );
      assertEquals(clash.status, 409);

      // The same alias in another pack is fine.
      const other = await createPack(ownerToken);
      const otherItem = await post(
        `/api/v1/reference-packs/${other.id}/items`,
        { asset_id: globalAssetId, role: "item", alias: "HERO" },
        ownerToken,
      );
      assertEquals(otherItem.status, 201);

      // Reorder position validation.
      const itemId = ((await first.json()) as { id: string }).id;
      const badPos = await patch(
        `/api/v1/reference-packs/${pack.id}/items/${itemId}`,
        { position: 0 },
        ownerToken,
      );
      assertEquals(badPos.status, 400);

      // Empty patch body.
      const emptyPatch = await patch(`/api/v1/reference-packs/${pack.id}`, {}, ownerToken);
      assertEquals(emptyPatch.status, 400);
    });
  });

  it("enforces the permission matrix (401/403/404)", async () => {
    await withTestServer(async () => {
      // Unauthenticated.
      const anon = await get("/api/v1/reference-packs");
      assertEquals(anon.status, 401);

      const pack = await createPack(ownerToken);

      // Global pack: member can read but not mutate; the creator can.
      const memberRead = await get(`/api/v1/reference-packs/${pack.id}`, memberToken);
      assertEquals(memberRead.status, 200);
      const memberPatch = await patch(
        `/api/v1/reference-packs/${pack.id}`,
        { display_name: "hijack" },
        memberToken,
      );
      assertEquals(memberPatch.status, 403);
      const memberDelete = await del(`/api/v1/reference-packs/${pack.id}`, memberToken);
      assertEquals(memberDelete.status, 403);
      const ownerPatch = await patch(
        `/api/v1/reference-packs/${pack.id}`,
        { display_name: "owner touch" },
        ownerToken,
      );
      assertEquals(ownerPatch.status, 200);

      // Project pack: the write member can update but not delete; the owner
      // (project creator) can delete; the outsider cannot even read it.
      const projPack = await createPack(ownerToken, { project_id: projectId });
      const memberProjPatch = await patch(
        `/api/v1/reference-packs/${projPack.id}`,
        { display_name: "member edit" },
        memberToken,
      );
      assertEquals(memberProjPatch.status, 200);
      const memberProjDelete = await del(`/api/v1/reference-packs/${projPack.id}`, memberToken);
      assertEquals(memberProjDelete.status, 403);
      const outsiderRead = await get(`/api/v1/reference-packs/${projPack.id}`, outsiderToken);
      assertEquals(outsiderRead.status, 404);
      const outsiderPatch = await patch(
        `/api/v1/reference-packs/${projPack.id}`,
        { display_name: "x" },
        outsiderToken,
      );
      assertEquals(outsiderPatch.status, 404);
      const ownerProjDelete = await del(`/api/v1/reference-packs/${projPack.id}`, ownerToken);
      assertEquals(ownerProjDelete.status, 200);

      // Items: the outsider cannot write into the owner's global pack.
      const outsiderItem = await post(
        `/api/v1/reference-packs/${pack.id}/items`,
        { asset_id: globalAssetId, role: "subject" },
        outsiderToken,
      );
      assertEquals(outsiderItem.status, 403);

      // The member cannot attach an asset they cannot read (an asset of the
      // OTHER project, which the member has no access to) into their own
      // global pack.
      const memberPack = await createPack(memberToken);
      const unreadable = await post(
        `/api/v1/reference-packs/${memberPack.id}/items`,
        { asset_id: otherProjectAssetId, role: "subject" },
        memberToken,
      );
      assertEquals(unreadable.status, 404);

      // Missing resources are 404, not 403.
      const missingPack = await get(`/api/v1/reference-packs/no-such-pack`, memberToken);
      assertEquals(missingPack.status, 404);
    });
  });

  it("filters the list by project visibility", async () => {
    await withTestServer(async () => {
      const globalPack = await createPack(ownerToken);
      const projPack = await createPack(ownerToken, { project_id: projectId });

      const ownerView = await get("/api/v1/reference-packs", ownerToken);
      const ownerPacks = await ownerView.json() as { id: string }[];
      assertHas(ownerPacks, globalPack.id);
      assertHas(ownerPacks, projPack.id);

      const filtered = await get(
        `/api/v1/reference-packs?project=${projectId}`,
        ownerToken,
      );
      const filteredPacks = await filtered.json() as { id: string }[];
      assertHas(filteredPacks, globalPack.id);
      assertHas(filteredPacks, projPack.id);

      // The member reads the project pack too.
      const memberView = await get("/api/v1/reference-packs", memberToken);
      const memberPacks = await memberView.json() as { id: string }[];
      assertHas(memberPacks, projPack.id);

      // The outsider has no project access: the project pack is hidden, the
      // global one visible.
      const outsiderView = await get("/api/v1/reference-packs", outsiderToken);
      const outsiderPacks = await outsiderView.json() as { id: string }[];
      assertHas(outsiderPacks, globalPack.id);
      assert(
        !outsiderPacks.some((p) => p.id === projPack.id),
        "the project pack must not leak to a user without project access",
      );
    });
  });
});

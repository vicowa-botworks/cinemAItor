import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { assert, assertEquals, assertThrows } from "@std/assert";
import * as schema from "../src/db/schema.ts";
import { getDb, resetDb } from "../src/db/database.ts";
import { createProject } from "../src/db/projects.ts";
import { createScene, createShot, getScene, getShot } from "../src/db/scenes.ts";
import { createPanel, createStoryboard } from "../src/db/storyboards.ts";
import { createAsset, createAssetVersion } from "../src/db/assets.ts";
import {
  addPackItem,
  createPack,
  deletePack,
  getPackAccessible,
  getPackById,
  hasPackPermission,
  listPackItemDetails,
  listPackItems,
  listPacks,
  normalizeReferenceRole,
  parsePackIds,
  REFERENCE_ROLES,
  removePackItem,
  reorderPackItem,
  resolvePackReferences,
  updatePack,
} from "../src/db/reference_packs.ts";
import { AppError } from "../src/errors.ts";

let admin: number;
let owner: number;
let member: number;
let viewer: number;
let outsider: number;
let projectId: string;

function grantProjectPermission(
  projectId: string,
  userId: number,
  permission: string,
): void {
  const db = getDb();
  (db.prepare(
    `INSERT INTO project_permissions (id, project_id, user_id, permission, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run as (...params: unknown[]) => unknown)(
    crypto.randomUUID(),
    projectId,
    userId,
    permission,
    new Date().toISOString(),
  );
}

function makeAsset(
  userId: number,
  opts: { scope?: "global" | "project"; project_id?: string | null } = {},
) {
  return createAsset(
    {
      unique_slug: `asset_${Math.random().toString(36).slice(2, 10)}`,
      display_name: "Asset",
      asset_type: "image",
      library_scope: opts.scope ?? "global",
      project_id: opts.project_id ?? null,
    },
    userId,
  );
}

describe("reference packs repository", () => {
  beforeEach(() => {
    getDb(":memory:");
    admin = schema.createUser("admin@example.com", "hash1", "Admin", "admin");
    owner = schema.createUser("owner@example.com", "hash2", "Owner");
    member = schema.createUser("member@example.com", "hash3", "Member");
    viewer = schema.createUser("viewer@example.com", "hash4", "Viewer");
    outsider = schema.createUser("outsider@example.com", "hash5", "Outsider");
    projectId = createProject({ name: "Film" }, owner).id;
    grantProjectPermission(projectId, member, "write");
    grantProjectPermission(projectId, viewer, "read");
  });

  afterEach(() => {
    resetDb();
  });

  it("creates global and project packs with slug + name validation", () => {
    const global = createPack({ unique_slug: "hero_kit", display_name: "Hero Kit" }, owner);
    assertEquals(global.project_id, null);
    assertEquals(global.created_by_user_id, owner);
    assertEquals(global.unique_slug, "hero_kit");

    const projectPack = createPack(
      { unique_slug: "scene_kit", display_name: "Scene Kit", project_id: projectId },
      member,
    );
    assertEquals(projectPack.project_id, projectId);

    assertThrows(
      () => createPack({ unique_slug: "Bad Slug!", display_name: "x" }, owner),
      AppError,
      "unique_slug must match",
    );
    assertThrows(
      () => createPack({ unique_slug: "hero_kit", display_name: "x" }, owner),
      AppError,
      "already taken",
    );
    assertThrows(
      () => createPack({ unique_slug: "no_name", display_name: "  " }, owner),
      AppError,
      "display_name is required",
    );
    // A project pack needs write on the project: the outsider has none.
    assertThrows(
      () =>
        createPack(
          { unique_slug: "sneak", display_name: "x", project_id: projectId },
          outsider,
        ),
      AppError,
      "Project not found",
    );
  });

  it("global packs: anyone reads, creator-or-admin mutates (assets pattern)", () => {
    const pack = createPack({ unique_slug: "kit", display_name: "Kit" }, owner);

    assert(hasPackPermission(member, pack.id, "read"));
    assert(hasPackPermission(viewer, pack.id, "read"));
    assert(getPackAccessible(pack.id, outsider, "read") !== undefined);

    assert(hasPackPermission(owner, pack.id, "write"));
    assert(!hasPackPermission(member, pack.id, "write"));
    assert(hasPackPermission(admin, pack.id, "write"));

    // Delete needs admin rank: creator or admin, nobody else.
    assert(hasPackPermission(owner, pack.id, "admin"));
    assert(!hasPackPermission(member, pack.id, "admin"));
    assert(hasPackPermission(admin, pack.id, "admin"));

    assertEquals(updatePack(member, pack.id, { display_name: "x" }), undefined);
    assertEquals(deletePack(member, pack.id), false);
    assert(deletePack(owner, pack.id));
    assertEquals(getPackById(pack.id), undefined);
  });

  it("project packs follow the project permission rank", () => {
    const pack = createPack(
      { unique_slug: "proj_kit", display_name: "Kit", project_id: projectId },
      owner,
    );

    // read rank: creator + member (write ⊇ read) + viewer (read) + admin.
    assert(hasPackPermission(owner, pack.id, "read"));
    assert(hasPackPermission(member, pack.id, "read"));
    assert(hasPackPermission(viewer, pack.id, "read"));
    assert(hasPackPermission(admin, pack.id, "read"));
    // The outsider has no project permission at all: not even readable.
    assert(!hasPackPermission(outsider, pack.id, "read"));
    assert(getPackAccessible(pack.id, outsider, "read") === undefined);

    assert(hasPackPermission(member, pack.id, "write"));
    assert(!hasPackPermission(viewer, pack.id, "write"));
    // Delete is admin rank: the write-member cannot, the project creator can.
    assert(!hasPackPermission(member, pack.id, "admin"));
    assert(hasPackPermission(owner, pack.id, "admin"));

    assertEquals(deletePack(member, pack.id), false);
    assert(getPackById(pack.id) !== undefined);
    assert(deletePack(owner, pack.id));
  });

  it("updates metadata and keeps the slug immutable", () => {
    const pack = createPack({ unique_slug: "kit", display_name: "Kit" }, owner);
    const updated = updatePack(owner, pack.id, {
      display_name: "New Kit",
      description: "A better kit",
    });
    assertEquals(updated?.display_name, "New Kit");
    assertEquals(updated?.description, "A better kit");
    assertEquals(updated?.unique_slug, "kit");

    assertThrows(
      () => updatePack(owner, pack.id, { display_name: "  " }),
      AppError,
      "display_name cannot be empty",
    );
    // No-op update returns the pack unchanged.
    assertEquals(updatePack(owner, pack.id, {})?.display_name, "New Kit");
  });

  it("deletes a pack and cascades its items", () => {
    const pack = createPack({ unique_slug: "kit", display_name: "Kit" }, owner);
    const asset = makeAsset(owner);
    addPackItem(owner, pack.id, { asset_id: asset.id, role: "subject" });
    assert(deletePack(admin, pack.id));
    assertEquals(getPackById(pack.id), undefined);
    assertEquals(listPackItems(pack.id), []);
  });

  it("deleting a pack strips its id from scene, shot and panel attachments", async () => {
    const gone = createPack({ unique_slug: "gone", display_name: "Gone" }, owner);
    const keeper = createPack({ unique_slug: "keeper", display_name: "Keeper" }, owner);

    const scene = await createScene(owner, {
      project_id: projectId,
      name: "Opening",
      reference_pack_ids: [gone.id, keeper.id],
    });
    const shot = await createShot(owner, scene.id, {
      shot_order: 1,
      reference_pack_ids: [gone.id],
    });
    const board = createStoryboard(owner, { project_id: projectId, name: "Act 1" });
    const panel = await createPanel(owner, board.id, {
      panel_order: 1,
      reference_pack_ids: [gone.id],
    });
    // An object that never attached the deleted pack keeps its own list.
    const untouched = await createScene(owner, {
      project_id: projectId,
      name: "Later",
      reference_pack_ids: [keeper.id],
    });

    assert(deletePack(admin, gone.id));

    // The deleted pack's id is stripped everywhere it was attached; the
    // co-attached keeper survives (issue #226, D-0023).
    assertEquals(getScene(scene.id, owner)?.reference_pack_ids, [keeper.id]);
    assertEquals(getShot(shot.id, owner)?.reference_pack_ids, []);
    const panelRow = getDb().prepare(
      "SELECT reference_pack_ids_json FROM storyboard_panels WHERE id = ?",
    ).get(panel.id) as { reference_pack_ids_json: string };
    assertEquals(parsePackIds(panelRow.reference_pack_ids_json), []);
    assertEquals(getScene(untouched.id, owner)?.reference_pack_ids, [keeper.id]);
  });

  it("items normalize roles, enforce alias uniqueness and append positions", () => {
    const pack = createPack({ unique_slug: "kit", display_name: "Kit" }, owner);
    const a1 = makeAsset(owner);
    const a2 = makeAsset(owner);
    const a3 = makeAsset(owner);

    const i1 = addPackItem(owner, pack.id, { asset_id: a1.id, role: "CHARACTER" });
    assertEquals(i1.role, "character");
    assertEquals(i1.position, 1);
    const i2 = addPackItem(owner, pack.id, {
      asset_id: a2.id,
      role: "Location",
      alias: "Harbor",
    });
    assertEquals(i2.role, "location");
    assertEquals(i2.position, 2);
    const i3 = addPackItem(owner, pack.id, { asset_id: a3.id, role: "style" });
    assertEquals(i3.position, 3);

    assertThrows(
      () => addPackItem(owner, pack.id, { asset_id: a1.id, role: "nonsense" }),
      AppError,
      "role must be one of",
    );
    assertThrows(
      () => addPackItem(owner, pack.id, { asset_id: a1.id }),
      AppError,
      "role is required",
    );
    // Alias clash is case-insensitive, per pack, and a 409.
    assertThrows(
      () => addPackItem(owner, pack.id, { asset_id: a1.id, role: "item", alias: "harbor" }),
      AppError,
      "already used in this pack",
    );
    assertThrows(
      () => addPackItem(owner, pack.id, { asset_id: a1.id, role: "item", alias: "  " }),
      AppError,
      "alias must be a non-empty string",
    );

    // The same alias in a DIFFERENT pack is fine.
    const other = createPack({ unique_slug: "kit2", display_name: "Kit 2" }, owner);
    addPackItem(owner, other.id, { asset_id: a1.id, role: "item", alias: "Harbor" });

    assertEquals(listPackItems(pack.id).map((i) => i.position), [1, 2, 3]);
    assertEquals(normalizeReferenceRole(" Subject "), "subject");
    assertThrows(() => normalizeReferenceRole(42), AppError, "role is required");
    assertEquals(REFERENCE_ROLES.length, 10);
  });

  it("items reject assets the caller cannot read", () => {
    // A project asset of the owner's project: the member (write on the
    // project) can read it; the outsider cannot.
    const asset = makeAsset(owner, { scope: "project", project_id: projectId });

    const memberPack = createPack({ unique_slug: "m_kit", display_name: "M" }, member);
    addPackItem(member, memberPack.id, { asset_id: asset.id, role: "subject" });

    const outsiderPack = createPack(
      { unique_slug: "o_kit", display_name: "O" },
      outsider,
    );
    assertThrows(
      () => addPackItem(outsider, outsiderPack.id, { asset_id: asset.id, role: "subject" }),
      AppError,
      "Asset not found",
    );
    // A missing pack is a 404, not a 403.
    assertThrows(
      () => addPackItem(owner, "no-such-pack", { asset_id: asset.id, role: "subject" }),
      AppError,
      "Reference pack not found",
    );
  });

  it("reorders with swap semantics and removes items", () => {
    const pack = createPack({ unique_slug: "kit", display_name: "Kit" }, owner);
    const assets = [makeAsset(owner), makeAsset(owner), makeAsset(owner)];
    const [i1, i2, i3] = assets.map((a) =>
      addPackItem(owner, pack.id, { asset_id: a.id, role: "subject" })
    );

    // Move item 1 to position 3: the item at 3 swaps back to 1.
    const after = reorderPackItem(owner, pack.id, i1.id, 3);
    assertEquals(after.map((i) => i.id), [i3.id, i2.id, i1.id]);

    // Moving to the same position is a no-op.
    assertEquals(reorderPackItem(owner, pack.id, i3.id, 1).map((i) => i.id), [
      i3.id,
      i2.id,
      i1.id,
    ]);

    assertThrows(
      () => reorderPackItem(owner, pack.id, i1.id, 0),
      AppError,
      "position must be a positive integer",
    );
    // An item of another pack is not found.
    const other = createPack({ unique_slug: "kit2", display_name: "Kit 2" }, owner);
    assertThrows(
      () => reorderPackItem(owner, other.id, i1.id, 1),
      AppError,
      "Pack item not found",
    );

    assert(removePackItem(owner, pack.id, i2.id));
    assertEquals(listPackItems(pack.id).map((i) => i.id), [i3.id, i1.id]);
    assertThrows(
      () => removePackItem(owner, pack.id, i2.id),
      AppError,
      "Pack item not found",
    );
  });

  it("lists packs by visibility with the project filter", () => {
    const globalPack = createPack({ unique_slug: "g1", display_name: "G1" }, owner);
    const projPack = createPack(
      { unique_slug: "p1", display_name: "P1", project_id: projectId },
      owner,
    );
    createPack({ unique_slug: "o1", display_name: "O1" }, outsider);

    // The owner sees both of their own packs + the outsider's global one.
    const ownerView = listPacks(owner).map((p) => p.unique_slug).sort();
    assertEquals(ownerView, ["g1", "o1", "p1"]);

    // The member reads the project + globals, not the outsider's… globals
    // are global, so o1 IS visible; only the project pack depends on rank.
    const memberView = listPacks(member).map((p) => p.unique_slug).sort();
    assertEquals(memberView, ["g1", "o1", "p1"]);

    // The outsider has no project permission: the project pack is hidden.
    const outsiderView = listPacks(outsider).map((p) => p.unique_slug).sort();
    assertEquals(outsiderView, ["g1", "o1"]);

    // The ?project= filter includes the project's packs + the global ones.
    const filtered = listPacks(owner, { project_id: projectId }).map((p) => p.unique_slug)
      .sort();
    assertEquals(filtered, ["g1", "o1", "p1"]);

    // Admin sees everything.
    assertEquals(listPacks(admin).map((p) => p.unique_slug).sort(), [
      "g1",
      "o1",
      "p1",
    ]);
    assertEquals(globalPack.id !== projPack.id, true);
  });

  it("resolves pack references ordered by position with versions", () => {
    const pack = createPack({ unique_slug: "kit", display_name: "Kit" }, owner);
    const withVersion = makeAsset(owner);
    createAssetVersion(withVersion.id, owner, {
      content_hash: null,
      file_path: null,
      format: null,
      mime_type: null,
      file_size: null,
      make_active: true,
    });
    const withoutVersion = makeAsset(owner);
    addPackItem(owner, pack.id, { asset_id: withoutVersion.id, role: "style" });
    addPackItem(owner, pack.id, {
      asset_id: withVersion.id,
      role: "character",
      alias: "Hero",
    });

    const resolved = resolvePackReferences(pack.id);
    assertEquals(resolved.map((r) => r.role), ["style", "character"]);
    assertEquals(resolved[1].alias, "Hero");
    assertEquals(resolved[1].version_number, 1);
    assertEquals(resolved[0].version_number, null);
    assertEquals(resolved[1].asset_slug, withVersion.unique_slug);
  });

  it("exposes item details with asset identity", () => {
    const pack = createPack({ unique_slug: "kit", display_name: "Kit" }, owner);
    const asset = makeAsset(owner);
    addPackItem(owner, pack.id, { asset_id: asset.id, role: "subject" });
    const details = listPackItemDetails(pack.id);
    assertEquals(details.length, 1);
    assertEquals(details[0].asset.unique_slug, asset.unique_slug);
    assertEquals(details[0].asset.asset_type, "image");
    assertEquals(details[0].asset.status, "draft");
    assertEquals(details[0].asset.version_number, null);
  });

  it("adds the attachment column to creative objects (0034)", () => {
    const db = getDb();
    for (const table of ["scenes", "shots", "storyboard_panels"]) {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as {
        name: string;
      }[];
      assert(
        cols.some((c) => c.name === "reference_pack_ids_json"),
        `${table} should carry reference_pack_ids_json`,
      );
    }
  });

  it("parses stored pack-id lists defensively", () => {
    assertEquals(parsePackIds('["a","b"]'), ["a", "b"]);
    assertEquals(parsePackIds('["a", 3, null, ""]'), ["a"]);
    assertEquals(parsePackIds("not json"), []);
    assertEquals(parsePackIds('{"a":1}'), []);
    assertEquals(parsePackIds(null), []);
    assertEquals(parsePackIds(undefined), []);
  });
});

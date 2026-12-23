import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { assert, assertEquals, assertThrows } from "@std/assert";
import * as schema from "../src/db/schema.ts";
import { getDb, resetDb } from "../src/db/database.ts";
import { createProject } from "../src/db/projects.ts";
import { applyReferencePack, createScene, createShot, listShots } from "../src/db/scenes.ts";
import { addAlias, createAsset, createAssetVersion } from "../src/db/assets.ts";
import {
  addPackItem,
  createPack,
  createPackWithItems,
  listPacks,
  slugInUse,
} from "../src/db/reference_packs.ts";
import { savePromptVersion } from "../src/db/prompt_versions.ts";
import {
  snapshotSceneReferences,
  snapshotShotReferences,
} from "../src/services/reference_bundles.ts";
import { AppError } from "../src/errors.ts";

/**
 * Reference bundles (issue #221 work item 2): snapshot equivalence against
 * the generation composition, the settled design's role/alias/slug rules,
 * and the idempotent bulk-apply. Repository level, in-memory DB.
 */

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

/** An image asset with an active version (prompt @tokens resolve against it).
 * The version carries a file_path: the generation composition (which the
 * bundle snapshot reuses) skips pack items whose version has no stored
 * file — a metadata-only pack item is not a referenceable asset. */
function makeAsset(userId: number, slug: string) {
  const asset = createAsset(
    {
      unique_slug: slug,
      display_name: slug,
      asset_type: "image",
      library_scope: "global",
    },
    userId,
  );
  createAssetVersion(asset.id, userId, {
    content_hash: null,
    file_path: "test/fixture.png",
    format: "png",
    mime_type: "image/png",
    file_size: 0,
    make_active: true,
  });
  return asset;
}

function sceneInput(projectId: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    project_id: projectId,
    name,
    ...extra,
  };
}

describe("reference bundles", () => {
  beforeEach(() => {
    getDb(":memory:");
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

  it("scene snapshot equals the generation composition: prompt refs then pack items, in order", async () => {
    const hero = makeAsset(owner, "hero");
    const landscape = makeAsset(owner, "landscape");
    const mood = makeAsset(owner, "mood");
    const kitPack = createPack(
      { unique_slug: "kit", display_name: "Kit", project_id: projectId },
      owner,
    );
    addPackItem(owner, kitPack.id, { asset_id: landscape.id, role: "location" });
    addPackItem(owner, kitPack.id, { asset_id: hero.id, role: "character" });
    addPackItem(owner, kitPack.id, { asset_id: mood.id, role: "style" });

    const scene = await createScene(
      owner,
      sceneInput(projectId, "Opening", {
        prompt: "@hero @landscape",
        reference_pack_ids: [kitPack.id],
      }),
    );

    const snapshot = snapshotSceneReferences(owner, scene.id, {
      display_name: "Opening kit",
    });

    // The composition (D-0011) is the snapshot's source: prompt references
    // keep their stored order, then pack items in attachment order; the pack
    // items for assets already seen (hero, landscape) are deduped away, so
    // the pack's own roles only surface on the unseen item (mood).
    assertEquals(
      snapshot.items.map((i) => i.asset_id),
      [hero.id, landscape.id, mood.id],
    );
    assertEquals(snapshot.items.map((i) => i.role), ["reference", "reference", "style"]);
    assertEquals(snapshot.items.map((i) => i.position), [1, 2, 3]);
    // Alias priority: the registry alias first, slug fallback otherwise.
    assertEquals(snapshot.items[1].alias, "landscape");
    assertEquals(snapshot.pack.project_id, projectId);
    assertEquals(snapshot.pack.display_name, "Opening kit");
    // Derived slug from the display name.
    assertEquals(snapshot.pack.unique_slug, "opening_kit");
  });

  it("role-less prompt references default to the generic 'reference' role", async () => {
    makeAsset(owner, "hero");
    // createScene's prompt path stores no roles, so the @token resolves role-less.
    const scene = await createScene(
      owner,
      sceneInput(projectId, "Roleless", { prompt: "@hero" }),
    );

    const snapshot = snapshotSceneReferences(owner, scene.id, {
      display_name: "Roleless kit",
    });
    assertEquals(snapshot.items.map((i) => i.role), ["reference"]);
  });

  it("explicit prompt roles are carried into the pack items", async () => {
    makeAsset(owner, "hero");
    const scene = await createScene(owner, sceneInput(projectId, "Tagged"));
    await savePromptVersion(owner, "scene", scene.id, "@hero", { hero: "character" });

    const snapshot = snapshotSceneReferences(owner, scene.id, {
      display_name: "Tagged kit",
    });
    assertEquals(snapshot.items.map((i) => i.role), ["character"]);
  });

  it("alias collisions suffix deterministically (-2, -3)", async () => {
    const first = makeAsset(owner, "first");
    const second = makeAsset(owner, "second");
    addAlias(first.id, owner, "Hero");
    // The scene prompt references `first` (alias "Hero"); the attached pack
    // carries `second` under the same alias — a cross-asset collision the
    // snapshot must resolve without rejecting.
    const pack = createPack(
      { unique_slug: "collide_kit", display_name: "Collide", project_id: projectId },
      owner,
    );
    addPackItem(owner, pack.id, { asset_id: second.id, role: "style", alias: "Hero" });
    const scene = await createScene(
      owner,
      sceneInput(projectId, "Collide", { prompt: "@first", reference_pack_ids: [pack.id] }),
    );

    const snapshot = snapshotSceneReferences(owner, scene.id, {
      display_name: "Collide kit",
    });
    assertEquals(
      snapshot.items.map((i) => i.alias),
      ["Hero", "Hero-2"],
    );
  });

  it("an object with no resolved references refuses instead of storing an empty pack", async () => {
    const scene = await createScene(owner, sceneInput(projectId, "Empty"));
    assertThrows(
      () => snapshotSceneReferences(owner, scene.id, { display_name: "Empty kit" }),
      AppError,
      "Nothing to snapshot",
    );
  });

  it("slug derivation collision-suffixes; an explicit slug conflict is rejected", async () => {
    makeAsset(owner, "hero");
    const scene = await createScene(
      owner,
      sceneInput(projectId, "Slug", { prompt: "@hero" }),
    );

    const first = snapshotSceneReferences(owner, scene.id, {
      display_name: "My Scene Kit!",
    });
    assertEquals(first.pack.unique_slug, "my_scene_kit");

    const second = snapshotSceneReferences(owner, scene.id, {
      display_name: "My Scene Kit!",
    });
    assertEquals(second.pack.unique_slug, "my_scene_kit_2");

    assertThrows(
      () =>
        snapshotSceneReferences(owner, scene.id, {
          display_name: "x",
          unique_slug: "my_scene_kit",
        }),
      AppError,
      "already taken",
    );
  });

  it("scope: project by default, explicit global saves a global pack (D-0008 decision 1)", async () => {
    makeAsset(owner, "hero");
    const scene = await createScene(
      owner,
      sceneInput(projectId, "Scoped", { prompt: "@hero" }),
    );

    const projectScoped = snapshotSceneReferences(owner, scene.id, {
      display_name: "Scoped project",
    });
    assertEquals(projectScoped.pack.project_id, projectId);

    const global = snapshotSceneReferences(owner, scene.id, {
      display_name: "Scoped global",
      scope: "global",
    });
    assertEquals(global.pack.project_id, null);
  });

  it("shot snapshot uses the shot's own set; an untitled shot inherits the scene's", async () => {
    const hero = makeAsset(owner, "hero");
    const landscape = makeAsset(owner, "landscape");
    const ownPack = createPack(
      { unique_slug: "own_kit", display_name: "Own", project_id: projectId },
      owner,
    );
    addPackItem(owner, ownPack.id, { asset_id: hero.id, role: "character" });

    const scene = await createScene(
      owner,
      sceneInput(projectId, "Shot scope", {
        prompt: "@landscape",
        reference_pack_ids: [ownPack.id],
      }),
    );
    const inheritingShot = await createShot(owner, scene.id, { shot_order: 1 });
    const ownShot = await createShot(owner, scene.id, {
      shot_order: 2,
      prompt: "@hero",
      reference_pack_ids: [ownPack.id],
    });

    // The shot without its own prompt or packs snapshots the scene's set.
    const inherited = snapshotShotReferences(owner, scene.id, inheritingShot.id, {
      display_name: "Inherited set",
    });
    assertEquals(inherited.items.map((i) => i.asset_id), [landscape.id, hero.id]);
    assertEquals(inherited.pack.project_id, projectId);

    // The shot with its own prompt + packs snapshots only its own set.
    const own = snapshotShotReferences(owner, scene.id, ownShot.id, {
      display_name: "Own set",
    });
    assertEquals(own.items.map((i) => i.asset_id), [hero.id]);
  });

  it("snapshots and applies enforce the write gate (404, never a rank leak)", async () => {
    makeAsset(owner, "hero");
    const scene = await createScene(
      owner,
      sceneInput(projectId, "Gated", { prompt: "@hero" }),
    );
    const shot = await createShot(owner, scene.id, { shot_order: 1 });

    // The viewer has read on the project only: no snapshot, no apply.
    assertThrows(
      () => snapshotSceneReferences(viewer, scene.id, { display_name: "Sneak" }),
      AppError,
      "Scene not found",
    );
    assertThrows(
      () => snapshotShotReferences(viewer, scene.id, shot.id, { display_name: "Sneak" }),
      AppError,
      "Shot not found",
    );
    const anyPack = createPack(
      { unique_slug: "any_kit", display_name: "Any", project_id: projectId },
      owner,
    );
    assertThrows(
      () => applyReferencePack(viewer, scene.id, anyPack.id),
      AppError,
      "Scene not found",
    );

    // Missing scene / missing pack are 404s, existence before permission.
    assertThrows(
      () => snapshotSceneReferences(owner, "missing", { display_name: "x" }),
      AppError,
      "Scene not found",
    );
    assertThrows(
      () => applyReferencePack(owner, scene.id, "missing-pack"),
      AppError,
      "Reference pack not found",
    );

    // A project pack the caller cannot read is also a 404.
    const outsiderProject = createProject({ name: "Other" }, outsider).id;
    const outsiderPack = createPack(
      { unique_slug: "other_kit", display_name: "Other", project_id: outsiderProject },
      outsider,
    );
    assertThrows(
      () => applyReferencePack(owner, scene.id, outsiderPack.id),
      AppError,
      "Reference pack not found",
    );
  });

  it("bulk apply: appends own-pack shots, leaves inheriting shots alone, idempotent on re-apply", async () => {
    const hero = makeAsset(owner, "hero");
    const bundle = createPack(
      { unique_slug: "bundle_kit", display_name: "Bundle", project_id: projectId },
      owner,
    );
    addPackItem(owner, bundle.id, { asset_id: hero.id, role: "character" });

    const scene = await createScene(owner, sceneInput(projectId, "Apply"));
    // shotA starts with its own pack so the append path runs.
    const ownPack = createPack(
      { unique_slug: "pre_kit", display_name: "Pre", project_id: projectId },
      owner,
    );
    addPackItem(owner, ownPack.id, { asset_id: hero.id, role: "style" });
    const ownShotA = await createShot(owner, scene.id, {
      shot_order: 1,
      reference_pack_ids: [ownPack.id],
    });
    const ownShotB = await createShot(owner, scene.id, {
      shot_order: 2,
      reference_pack_ids: [ownPack.id],
    });
    const inheritingShot = await createShot(owner, scene.id, { shot_order: 3 });

    const first = applyReferencePack(owner, scene.id, bundle.id);
    assertEquals(first.scene, "attached");
    assertEquals(first.counts, { appended: 2, already: 0, inherits: 1 });
    assertEquals(
      first.shots.map((s) => s.outcome),
      ["appended", "appended", "inherits"],
    );

    // The DB state: scene + own-pack shots carry the bundle once, the
    // inheriting shot is untouched.
    const db = getDb();
    const sceneRow = db.prepare("SELECT reference_pack_ids_json FROM scenes WHERE id = ?")
      .get(scene.id) as { reference_pack_ids_json: string };
    assertEquals(JSON.parse(sceneRow.reference_pack_ids_json), [bundle.id]);
    for (const shotId of [ownShotA.id, ownShotB.id]) {
      const row = db.prepare("SELECT reference_pack_ids_json FROM shots WHERE id = ?")
        .get(shotId) as { reference_pack_ids_json: string };
      assertEquals(
        JSON.parse(row.reference_pack_ids_json).filter((x: string) => x === bundle.id)
          .length,
        1,
      );
    }
    const inheritingRow = db.prepare(
      "SELECT reference_pack_ids_json FROM shots WHERE id = ?",
    ).get(inheritingShot.id) as { reference_pack_ids_json: string };
    assertEquals(JSON.parse(inheritingRow.reference_pack_ids_json), []);

    // The audit row lands after the commit (D-0024).
    const audit = db.prepare(
      "SELECT action, entity_id, data_json FROM audit_logs WHERE entity_id = ? ORDER BY created_at",
    ).all(scene.id) as { action: string; entity_id: string; data_json: string }[];
    const applyAudit = audit.find((a) => a.action === "scene.bundle_apply");
    assert(applyAudit, "bundle apply audit row missing");
    assertEquals(JSON.parse(applyAudit.data_json).pack_id, bundle.id);

    // Idempotent re-apply: nothing duplicates, the inheriting shot still
    // inherits, and the counts say so.
    const second = applyReferencePack(owner, scene.id, bundle.id);
    assertEquals(second.scene, "already");
    assertEquals(second.counts, { appended: 0, already: 2, inherits: 1 });
    for (const shotId of [ownShotA.id, ownShotB.id]) {
      const row = db.prepare("SELECT reference_pack_ids_json FROM shots WHERE id = ?")
        .get(shotId) as { reference_pack_ids_json: string };
      const ids: string[] = JSON.parse(row.reference_pack_ids_json);
      assertEquals(ids.filter((x) => x === bundle.id).length, 1);
    }

    // listShots reflects the append (the UI re-reads through the repository).
    const shots = listShots(scene.id, owner);
    assert(shots.find((s) => s.id === ownShotA.id)?.reference_pack_ids.includes(bundle.id));
  });

  it("shot snapshot 404s when the URL's scene is not the shot's scene", async () => {
    const hero = makeAsset(owner, "hero");
    const sceneA = await createScene(
      owner,
      sceneInput(projectId, "Parent A", { prompt: "@hero" }),
    );
    const sceneB = await createScene(owner, sceneInput(projectId, "Parent B"));
    const shotOfA = await createShot(owner, sceneA.id, { shot_order: 1 });

    // The shot exists and the caller can write it, but the URL names scene
    // B: the parent in the URL is part of the resource's identity, and a
    // mismatch answers the same 404 shape as a missing shot (existence
    // before permission — #2086's order).
    assertThrows(
      () => snapshotShotReferences(owner, sceneB.id, shotOfA.id, { display_name: "Mismatch" }),
      AppError,
      "Shot not found",
    );
    // A scene id that does not exist mismatches the same way.
    assertThrows(
      () => snapshotShotReferences(owner, "missing-scene", shotOfA.id, { display_name: "x" }),
      AppError,
      "Shot not found",
    );
    // The matching parent snapshots normally (the shot inherits scene A's set).
    const ok = snapshotShotReferences(owner, sceneA.id, shotOfA.id, { display_name: "Match" });
    assertEquals(ok.items.map((i) => i.asset_id), [hero.id]);
  });

  it("the service owns the scope vocabulary: an invalid scope is the service's 400", async () => {
    makeAsset(owner, "hero");
    const scene = await createScene(
      owner,
      sceneInput(projectId, "Scoped bad", { prompt: "@hero" }),
    );

    // The route passes the body's scope string through untouched (D-0036):
    // the service validates the vocabulary, so the 400 has a single source.
    assertThrows(
      () =>
        snapshotSceneReferences(owner, scene.id, {
          display_name: "Bad scope",
          scope: "universe",
        }),
      AppError,
      "scope must be one of: project, global",
    );
  });

  it("the snapshot write is transactional: a mid-loop item failure rolls the whole pack back (D-0037)", () => {
    // createPackWithItems is the bundle snapshot's write side: pack + items
    // commit as one unit. A mid-loop failure (an asset the caller cannot
    // read) must leave no partially populated pack behind — the rollback
    // contract that makes save symmetric with applyReferencePack.
    const good = makeAsset(owner, "tx-good");
    assertThrows(
      () =>
        createPackWithItems(
          { unique_slug: "tx_kit", display_name: "Tx Kit", project_id: projectId },
          owner,
          [
            { asset_id: good.id, role: "reference", alias: "first" },
            { asset_id: crypto.randomUUID(), role: "reference", alias: "second" },
          ],
        ),
      AppError,
      "Asset not found",
    );
    // The rollback is total: no pack row, the first item rolled back with it,
    // the slug free again — and the connection clean for the next statement.
    assertEquals(slugInUse("tx_kit"), false);
    assertEquals(
      listPacks(owner).filter((p) => p.unique_slug === "tx_kit").length,
      0,
    );
  });
});

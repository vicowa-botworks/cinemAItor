import { afterEach, describe, it } from "@std/testing/bdd";
import { assert, assertEquals } from "@std/assert";
import { Database } from "@db/sqlite";
import { closeDb, getDb } from "../src/db/database.ts";
import { runMigrations } from "../src/db/migrate.ts";

function tableNames(db: Database): string[] {
  return ((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()) as unknown as { name: string }[]).map((r) => r.name);
}

describe("migrations", () => {
  afterEach(() => {
    closeDb();
  });

  it("creates the base schema", () => {
    const db = getDb(":memory:");
    const tables = tableNames(db);
    for (
      const expected of [
        "schema_migrations",
        "users",
        "movies",
        "scenes",
        "prompts",
        "projects",
        "project_permissions",
        "asset_permissions",
        "audit_logs",
        "sessions",
        "assets",
        "asset_aliases",
        "asset_tags",
        "asset_versions",
        "asset_references",
        "prompt_versions",
        "models",
        "task_type_defaults",
        "generation_jobs",
        "job_events",
        "storyboards",
        "storyboard_panels",
        "scenes",
        "shots",
        "review_decisions",
        "timelines",
        "tracks",
        "timeline_items",
        "timeline_markers",
        "timeline_snapshots",
        "render_presets",
        "render_jobs",
        "render_events",
        "exports",
        "diagnostics",
        "backups",
        "workflows",
        "movie_scripts",
        "mcp_servers",
        "smoke_test_runs",
        "reference_packs",
        "reference_pack_items",
        "derived_media_cache",
      ]
    ) {
      assert(tables.includes(expected), `expected table ${expected} to exist`);
    }
  });

  it("applies pending migrations exactly once", () => {
    const db = new Database(":memory:");
    try {
      const first = runMigrations(db);
      assertEquals(first.applied, [
        "0001_init.sql",
        "0002_sessions.sql",
        "0003_assets.sql",
        "0004_reference_engine.sql",
        "0005_models.sql",
        "0006_generation.sql",
        "0007_storyboard.sql",
        "0008_review.sql",
        "0009_timeline.sql",
        "0010_render.sql",
        "0011_diagnostics.sql",
        "0012_backups.sql",
        "0013_timeline_fx.sql",
        "0014_text_overlays.sql",
        "0015_proxy_workflow.sql",
        "0016_track_gain.sql",
        "0017_track_ducking.sql",
        "0018_project_templates.sql",
        "0019_skill_system.sql",
        "0020_model_benchmarks.sql",
        "0021_user_management.sql",
        "0022_advanced_presets.sql",
        "0023_sessions_jti.sql",
        "0024_email_system.sql",
        "0025_llm_conversations.sql",
        "0026_model_agent_auto_approve.sql",
        "0027_workflows.sql",
        "0028_movie_scripts.sql",
        "0029_mcp_servers.sql",
        "0030_generation_profiles.sql",
        "0031_asset_slug_partial_unique.sql",
        "0032_task_type_defaults.sql",
        "0033_smoke_test_runs.sql",
        "0034_reference_packs.sql",
        "0035_derived_media_cache.sql",
        "0036_delete_path_cascades.sql",
      ]);
      assertEquals(first.skipped, []);
      const second = runMigrations(db);
      assertEquals(second.applied, []);
      assertEquals(second.skipped, [
        "0001_init.sql",
        "0002_sessions.sql",
        "0003_assets.sql",
        "0004_reference_engine.sql",
        "0005_models.sql",
        "0006_generation.sql",
        "0007_storyboard.sql",
        "0008_review.sql",
        "0009_timeline.sql",
        "0010_render.sql",
        "0011_diagnostics.sql",
        "0012_backups.sql",
        "0013_timeline_fx.sql",
        "0014_text_overlays.sql",
        "0015_proxy_workflow.sql",
        "0016_track_gain.sql",
        "0017_track_ducking.sql",
        "0018_project_templates.sql",
        "0019_skill_system.sql",
        "0020_model_benchmarks.sql",
        "0021_user_management.sql",
        "0022_advanced_presets.sql",
        "0023_sessions_jti.sql",
        "0024_email_system.sql",
        "0025_llm_conversations.sql",
        "0026_model_agent_auto_approve.sql",
        "0027_workflows.sql",
        "0028_movie_scripts.sql",
        "0029_mcp_servers.sql",
        "0030_generation_profiles.sql",
        "0031_asset_slug_partial_unique.sql",
        "0032_task_type_defaults.sql",
        "0033_smoke_test_runs.sql",
        "0034_reference_packs.sql",
        "0035_derived_media_cache.sql",
        "0036_delete_path_cascades.sql",
      ]);
      assertEquals(
        (db.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get() as {
          n: number;
        }).n,
        36,
      );
    } finally {
      db.close();
    }
  });

  it("tracks applied migrations", () => {
    const db = getDb(":memory:");
    const rows = db.prepare("SELECT name FROM schema_migrations")
      .all() as unknown as { name: string }[];
    assertEquals(rows.map((r) => r.name), [
      "0001_init.sql",
      "0002_sessions.sql",
      "0003_assets.sql",
      "0004_reference_engine.sql",
      "0005_models.sql",
      "0006_generation.sql",
      "0007_storyboard.sql",
      "0008_review.sql",
      "0009_timeline.sql",
      "0010_render.sql",
      "0011_diagnostics.sql",
      "0012_backups.sql",
      "0013_timeline_fx.sql",
      "0014_text_overlays.sql",
      "0015_proxy_workflow.sql",
      "0016_track_gain.sql",
      "0017_track_ducking.sql",
      "0018_project_templates.sql",
      "0019_skill_system.sql",
      "0020_model_benchmarks.sql",
      "0021_user_management.sql",
      "0022_advanced_presets.sql",
      "0023_sessions_jti.sql",
      "0024_email_system.sql",
      "0025_llm_conversations.sql",
      "0026_model_agent_auto_approve.sql",
      "0027_workflows.sql",
      "0028_movie_scripts.sql",
      "0029_mcp_servers.sql",
      "0030_generation_profiles.sql",
      "0031_asset_slug_partial_unique.sql",
      "0032_task_type_defaults.sql",
      "0033_smoke_test_runs.sql",
      "0034_reference_packs.sql",
      "0035_derived_media_cache.sql",
      "0036_delete_path_cascades.sql",
    ]);
  });

  it("adds is_active to legacy users tables", () => {
    const db = getDb(":memory:");
    const cols = db.prepare("PRAGMA table_info(users)").all() as unknown as {
      name: string;
    }[];
    assert(cols.some((c) => c.name === "is_active"));
  });

  it("upgrades databases created before the jti column existed (0023)", () => {
    const db = new Database(":memory:");
    try {
      // Simulate a dev database created before 0002 was revised: 0001 + the
      // original 0002 (no jti column) already applied, with a live session row.
      db.exec(
        Deno.readTextFileSync(
          new URL("../src/db/migrations/0001_init.sql", import.meta.url),
        ),
      );
      db.exec(
        Deno.readTextFileSync(
          new URL("../src/db/migrations/0002_sessions.sql", import.meta.url),
        ),
      );
      db.exec(
        `CREATE TABLE schema_migrations (
           name TEXT PRIMARY KEY,
           applied_at TEXT NOT NULL
         )`,
      );
      db.exec(
        `INSERT INTO schema_migrations (name, applied_at) VALUES
         ('0001_init.sql', '2026-01-01T00:00:00.000Z'),
         ('0002_sessions.sql', '2026-01-01T00:00:00.000Z')`,
      );
      db.exec(
        `INSERT INTO users (email, password_hash, display_name, role, created_at, updated_at)
         VALUES ('old@example.com', 'salt:hash', 'Old User', 'admin',
                 '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      );
      db.exec(
        `INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at, revoked_at)
         VALUES ('sess-old', 1, 'token-hash-1', '2026-01-01T00:00:00.000Z',
                 '2026-01-08T00:00:00.000Z', NULL)`,
      );

      const result = runMigrations(db);
      assert(result.skipped.includes("0001_init.sql"));
      assert(result.skipped.includes("0002_sessions.sql"));
      assert(result.applied.includes("0023_sessions_jti.sql"));

      // The old session row survived with jti backfilled from the session id.
      const row = db.prepare(
        "SELECT id, user_id, jti, token_hash, created_at, expires_at, revoked_at FROM sessions WHERE id = 'sess-old'",
      ).get() as {
        id: string;
        user_id: number;
        jti: string;
        token_hash: string;
        created_at: string;
        expires_at: string;
        revoked_at: string | null;
      };
      assertEquals(row.user_id, 1);
      assertEquals(row.jti, "sess-old");
      assertEquals(row.token_hash, "token-hash-1");
      assertEquals(row.created_at, "2026-01-01T00:00:00.000Z");
      assertEquals(row.expires_at, "2026-01-08T00:00:00.000Z");
      assertEquals(row.revoked_at, null);

      // jti is now a unique column with its own index.
      const indexes = db.prepare("PRAGMA index_list(sessions)").all() as unknown as {
        name: string;
        "unique": number;
      }[];
      const jtiIndex = indexes.find((i) => {
        const cols = db.prepare(`PRAGMA index_info(${i.name})`)
          .all() as unknown as { name: string | null }[];
        return i["unique"] === 1 && cols.some((c) => c.name === "jti");
      });
      assert(jtiIndex, "expected a unique index over sessions.jti");

      // token_hash is no longer unique: duplicate hashes must be accepted.
      db.exec(
        `INSERT INTO sessions (id, user_id, jti, token_hash, created_at, expires_at)
         VALUES ('sess-new', 1, 'sess-new', 'token-hash-1',
                 '2026-01-01T00:00:00.000Z', '2026-01-08T00:00:00.000Z')`,
      );
    } finally {
      db.close();
    }
  });

  it("frees a slug when its only asset is deleted (0031)", () => {
    const db = getDb(":memory:");
    const insertAsset = (id: string, slug: string, status: string) =>
      db.exec(
        `INSERT INTO assets
           (id, library_scope, unique_slug, display_name, asset_type, status,
            created_at, updated_at)
         VALUES ('${id}', 'global', '${slug}', '${slug}', 'image', '${status}',
                 '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      );

    // A live asset and a deleted asset may share a slug — the partial index
    // ignores deleted rows, so the user's original scenario passes.
    insertAsset("a1", "shared", "draft");
    insertAsset("a2", "shared", "deleted");

    // But two live assets with the same slug are still rejected by the index.
    let liveDuplicateThrew = false;
    try {
      insertAsset("a3", "shared", "draft");
    } catch {
      liveDuplicateThrew = true;
    }
    assert(liveDuplicateThrew, "expected a duplicate live slug to be rejected");

    // A slug held only by deleted assets is freely reusable.
    insertAsset("a4", "freed", "deleted");
    insertAsset("a5", "freed", "draft");
  });

  it("keeps asset_versions alive across the 0031 assets rebuild (FK off in runner)", () => {
    const db = new Database(":memory:");
    try {
      // Apply the real migrations up to (not including) 0031 so 0031 — the one
      // that rebuilds `assets` via DROP TABLE — is the only pending migration.
      const dir = new URL("../src/db/migrations/", import.meta.url);
      db.exec(
        `CREATE TABLE IF NOT EXISTS schema_migrations (
           name TEXT PRIMARY KEY,
           applied_at TEXT NOT NULL
         )`,
      );
      const files = [...Deno.readDirSync(dir.pathname)]
        .filter((e) => e.isFile && e.name.endsWith(".sql"))
        .map((e) => e.name)
        .sort()
        .filter((name) => !name.startsWith("0031"));
      for (const name of files) {
        db.exec(Deno.readTextFileSync(new URL(name, dir)));
        db.exec(
          `INSERT INTO schema_migrations (name, applied_at) VALUES ('${name}', '2026-01-01T00:00:00.000Z')`,
        );
      }

      // Seed an asset + a version row: the data 0031's DROP TABLE would
      // cascade-wipe if FK enforcement were ON during the migration.
      db.exec(
        `INSERT INTO assets (id, library_scope, unique_slug, display_name, asset_type, created_at, updated_at)
         VALUES ('as-1', 'global', 'slug-1', 'Slug 1', 'image', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      );
      db.exec(
        `INSERT INTO asset_versions (id, asset_id, version_number, created_at)
         VALUES ('av-1', 'as-1', 1, '2026-01-01T00:00:00.000Z')`,
      );

      // The runner now applies only the pending 0031 (the rebuild).
      const result = runMigrations(db);
      assertEquals(result.applied, ["0031_asset_slug_partial_unique.sql"]);

      // Both rows must survive — proving the runner disabled FK around the
      // migration, so the DROP TABLE did not cascade into asset_versions.
      assertEquals(
        (db.prepare("SELECT COUNT(*) AS n FROM assets WHERE id = 'as-1'").get() as { n: number })
          .n,
        1,
        "the rebuilt assets table must keep the row",
      );
      assertEquals(
        (db.prepare("SELECT COUNT(*) AS n FROM asset_versions WHERE id = 'av-1'").get() as {
          n: number;
        }).n,
        1,
        "asset_versions must survive the 0031 assets rebuild",
      );
    } finally {
      db.close();
    }
  });

  it("0036 rebuild keeps data, cleans orphans, and the cascades fire", () => {
    const db = new Database(":memory:");
    try {
      // Apply every migration except 0036 so it is the only pending one.
      const dir = new URL("../src/db/migrations/", import.meta.url);
      db.exec(
        `CREATE TABLE IF NOT EXISTS schema_migrations (
           name TEXT PRIMARY KEY,
           applied_at TEXT NOT NULL
         )`,
      );
      const files = [...Deno.readDirSync(dir.pathname)]
        .filter((e) => e.isFile && e.name.endsWith(".sql"))
        .map((e) => e.name)
        .sort()
        .filter((name) => !name.startsWith("0036"));
      for (const name of files) {
        db.exec(Deno.readTextFileSync(new URL(name, dir)));
        db.exec(
          `INSERT INTO schema_migrations (name, applied_at) VALUES ('${name}', '2026-01-01T00:00:00.000Z')`,
        );
      }

      const now = "2026-01-01T00:00:00.000Z";
      db.exec(
        `INSERT INTO users (email, password_hash, display_name, role, created_at, updated_at)
         VALUES ('m0036@example.com', 'salt:hash', 'M0036', 'admin', '${now}', '${now}')`,
      );
      // Real rows on both delete paths…
      db.exec(
        `INSERT INTO llm_conversations (id, user_id, title, created_at, updated_at)
         VALUES ('conv-1', 1, 'kept', '${now}', '${now}')`,
      );
      db.exec(
        `INSERT INTO llm_messages (conversation_id, role, content, synthetic, created_at)
         VALUES ('conv-1', 'user', 'kept message', 0, '${now}')`,
      );
      db.exec(
        `INSERT INTO models (id, name, version, backend, created_at, updated_at)
         VALUES ('m-1', 'kept-model', '1.0', 'local_cli', '${now}', '${now}')`,
      );
      db.exec(
        `INSERT INTO task_type_defaults (task_type, model_id, updated_at)
         VALUES ('text_to_image', 'm-1', '${now}')`,
      );
      // …and orphan rows the new constraints would reject. The defaults
      // orphan inserts freely (the table has no FK until 0036); the message
      // orphan needs the FK off for the same reason no real database ever
      // grew one — the FK has been enforced since 0025.
      db.exec(
        `INSERT INTO task_type_defaults (task_type, model_id, updated_at)
         VALUES ('image_to_video', 'ghost-model', '${now}')`,
      );
      db.exec("PRAGMA foreign_keys=OFF");
      db.exec(
        `INSERT INTO llm_messages (conversation_id, role, content, synthetic, created_at)
         VALUES ('ghost-conversation', 'user', 'orphan', 0, '${now}')`,
      );
      db.exec("PRAGMA foreign_keys=ON");

      const result = runMigrations(db);
      assertEquals(result.applied, ["0036_delete_path_cascades.sql"]);

      // The orphans are swept; the real rows survived the rebuild.
      assertEquals(
        (db.prepare("SELECT COUNT(*) AS n FROM task_type_defaults").get() as {
          n: number;
        }).n,
        1,
        "the orphan default must be swept and the real one kept",
      );
      assertEquals(
        (db.prepare("SELECT COUNT(*) AS n FROM llm_messages").get() as {
          n: number;
        }).n,
        1,
        "the orphan message must be swept and the real one kept",
      );

      // No FK violation remains anywhere in the database.
      assertEquals(db.prepare("PRAGMA foreign_key_check").all(), []);

      // Both FKs exist and declare CASCADE.
      for (
        const [table, column] of [
          ["llm_messages", "conversation_id"],
          ["task_type_defaults", "model_id"],
        ] as const
      ) {
        const fks = db.prepare(`PRAGMA foreign_key_list(${table})`).all() as unknown as {
          from: string;
          on_delete: string;
        }[];
        const fk = fks.find((f) => f.from === column);
        assert(fk, `expected an FK on ${table}.${column}`);
        assertEquals(
          fk.on_delete,
          "CASCADE",
          `${table}.${column} must declare ON DELETE CASCADE`,
        );
      }

      // The message index survived the rebuild.
      const indexes = db.prepare("PRAGMA index_list(llm_messages)").all() as unknown as {
        name: string;
      }[];
      assert(
        indexes.some((i) => i.name === "idx_llm_messages_conversation"),
        "idx_llm_messages_conversation must be recreated by 0036",
      );

      // The cascades fire through the enforced connection: deleting a
      // conversation carries its messages, deleting a model carries its
      // default rows — the schema now owns both paths.
      db.exec("DELETE FROM llm_conversations WHERE id = 'conv-1'");
      assertEquals(
        (db.prepare("SELECT COUNT(*) AS n FROM llm_messages").get() as {
          n: number;
        }).n,
        0,
        "the conversation delete must cascade into llm_messages",
      );
      db.exec("DELETE FROM models WHERE id = 'm-1'");
      assertEquals(
        (db.prepare("SELECT COUNT(*) AS n FROM task_type_defaults").get() as {
          n: number;
        }).n,
        0,
        "the model delete must cascade into task_type_defaults",
      );

      // AUTOINCREMENT continued past the rebuilt table's ids (no reuse).
      db.exec(
        `INSERT INTO llm_conversations (id, user_id, title, created_at, updated_at)
         VALUES ('conv-2', 1, 'second', '${now}', '${now}')`,
      );
      db.exec(
        `INSERT INTO llm_messages (conversation_id, role, content, synthetic, created_at)
         VALUES ('conv-2', 'user', 'after rebuild', 0, '${now}')`,
      );
      const lastId = (db.prepare("SELECT MAX(id) AS m FROM llm_messages").get() as {
        m: number;
      }).m;
      assert(
        lastId >= 3,
        "a post-rebuild insert must not reuse the swept rows' ids",
      );
    } finally {
      db.close();
    }
  });
});

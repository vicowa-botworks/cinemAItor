import { after, afterEach, before, beforeEach, describe, it } from "@std/testing/bdd";
import { assert, assertEquals, assertNotEquals } from "@std/assert";
import * as schema from "../src/db/schema.ts";
import { getDb, resetDb } from "../src/db/database.ts";
import { createAsset, createAssetVersion } from "../src/db/assets.ts";
import { registerModel } from "../src/db/models.ts";
import { addJobEvent, createJob, listJobEvents } from "../src/db/jobs.ts";
import { getDerivedMedia, listDerivedMediaForCleanup } from "../src/db/derived_media.ts";
import {
  deriveMediaFile,
  parseDerivedPurpose,
  prepareDerivedMedia,
  purposeForInput,
} from "../src/services/derived_media.ts";
import { cleanupStorageCache } from "../src/services/diagnostics.ts";
import { getContentStore, resetContentStore } from "../src/storage/content_store.ts";
import { type AdapterInputRef } from "../src/services/adapters.ts";

let ownerId: number;
let appData: string;

function sourceFile(bytes: string): string {
  const path = `${appData}/source-${Math.random().toString(36).slice(2)}.bin`;
  Deno.writeFileSync(path, new TextEncoder().encode(bytes));
  return path;
}

describe("derived-media cache (issue #221)", () => {
  // Hermetic (D-0032, hermesvicowa re-review 2026-12-22T16:00:06Z): this suite
  // exercises the mock engine only; without the pin the suite's result depends
  // on the host (measured: 6 of 10 steps fail on an ffmpeg-present host — how
  // the invalid pad filter reached the branch). Real-engine coverage lives in
  // derived_media_real.test.ts and the CI job "Derivation (real ffmpeg)".
  before(() => {
    Deno.env.set("FFMPEG_PATH", "/nonexistent/ffmpeg-for-tests");
  });
  after(() => {
    Deno.env.delete("FFMPEG_PATH");
  });

  beforeEach(() => {
    resetDb();
    getDb(":memory:");
    Deno.env.set("JWT_SECRET", "test-jwt-secret-for-ci-only");
    Deno.env.set(
      "APP_DATA_DIR",
      appData = Deno.makeTempDirSync({ prefix: "cinemaitor_derived_test_" }),
    );
    resetContentStore();
    ownerId = schema.createUser(
      `owner.${Math.random().toString(36).slice(2)}@example.com`,
      "hash123",
      "Owner",
    );
  });

  afterEach(() => {
    resetDb();
    Deno.removeSync(appData, { recursive: true });
  });

  function videoVersion(sourcePath: string) {
    const asset = createAsset(
      {
        unique_slug: `ref_${Math.random().toString(36).slice(2, 8)}`,
        display_name: "Reference",
        asset_type: "video",
        library_scope: "global",
      },
      ownerId,
    );
    return createAssetVersion(asset.id, ownerId, {
      content_hash: null,
      file_path: sourcePath,
      format: "webm",
      mime_type: "video/webm",
      file_size: null,
    });
  }

  function imageVersion(sourcePath: string) {
    const asset = createAsset(
      {
        unique_slug: `ref_${Math.random().toString(36).slice(2, 8)}`,
        display_name: "Reference",
        asset_type: "image",
        library_scope: "global",
      },
      ownerId,
    );
    return createAssetVersion(asset.id, ownerId, {
      content_hash: null,
      file_path: sourcePath,
      format: "jpg",
      mime_type: "image/jpeg",
      file_size: null,
    });
  }

  function jobFor(jobType: string, settings: Record<string, unknown>) {
    const model = registerModel(ownerId, {
      name: `mock-${jobType}-${Math.random().toString(36).slice(2, 6)}`,
      version: "1.0",
      backend: "mock",
      task_types: [jobType],
      enabled: true,
    });
    return createJob(ownerId, {
      job_type: jobType,
      model_id: model.id,
      prompt_text: "test",
      settings,
    });
  }

  // -------------------------------------------------------------------------
  // Pure helpers
  // -------------------------------------------------------------------------

  it("parses the purpose vocabulary and rejects unknown shapes", () => {
    assertEquals(parseDerivedPurpose("image:1024x768"), {
      kind: "image",
      width: 1024,
      height: 768,
    });
    assertEquals(parseDerivedPurpose("video:mp4"), { kind: "video" });
    assertEquals(parseDerivedPurpose("image:0x100"), null);
    assertEquals(parseDerivedPurpose("audio:wav"), null);
    assertEquals(parseDerivedPurpose("nonsense"), null);
  });

  it("computes the purpose a job needs per reference kind", () => {
    // Image references prepare only when the job carries an output size.
    assertEquals(
      purposeForInput({ mime_type: "image/jpeg" }, { width: 1024, height: 768 }),
      "image:1024x768",
    );
    assertEquals(
      purposeForInput({ mime_type: "image/jpeg" }, { width: "512", height: "512" }),
      "image:512x512",
    );
    assertEquals(purposeForInput({ mime_type: "image/jpeg" }, { width: 1024 }), null);
    assertEquals(purposeForInput({ mime_type: "image/jpeg" }, null), null);
    // Video references always normalize to the canonical container.
    assertEquals(purposeForInput({ mime_type: "video/webm" }, null), "video:mp4");
    assertEquals(purposeForInput({ mime_type: "video/mp4" }, { width: 1 }), "video:mp4");
    // Audio and unknown mimes are not prepared in this phase.
    assertEquals(purposeForInput({ mime_type: "audio/wav" }, null), null);
    assertEquals(purposeForInput({ mime_type: null }, null), null);
  });

  // -------------------------------------------------------------------------
  // Cache behaviour
  // -------------------------------------------------------------------------

  it("derives once on a miss, then serves the cache entry on a hit", async () => {
    const version = videoVersion(sourceFile("fake-webm-bytes"));
    const job = jobFor("image_to_video", {});
    const ref: AdapterInputRef = {
      asset_id: version.asset_id,
      version_number: version.version_number,
      file_path: version.file_path!,
      format: version.format,
      mime_type: version.mime_type,
    };

    // Miss: derive, store, index, report.
    await prepareDerivedMedia(job, ref, 0, version);
    assertNotEquals(ref.file_path, version.file_path);
    assertEquals(ref.format, "mp4");
    assertEquals(ref.mime_type, "video/mp4");
    const row = getDerivedMedia(version.id, "video:mp4");
    assert(row, "cache index row must exist after a miss");
    const events = listJobEvents(job.id).filter((e) => e.event_type === "derived_media");
    assertEquals(events.length, 1);
    assert(
      ["derived", "derived-mock"].includes(events[0].data!.cache as string),
      "miss must report a fresh derivation",
    );

    // Hit: the same derived path is served, no re-derivation.
    const ref2: AdapterInputRef = { ...ref, file_path: version.file_path! };
    const derivedPath = ref.file_path;
    await prepareDerivedMedia(job, ref2, 0, version);
    assertEquals(ref2.file_path, derivedPath);
    const events2 = listJobEvents(job.id).filter((e) => e.event_type === "derived_media");
    assertEquals(events2.length, 2);
    assertEquals(events2[1].data!.cache, "hit");
  });

  it("re-derives when the indexed blob is missing (corruption)", async () => {
    const version = videoVersion(sourceFile("fake-webm-bytes-2"));
    const job = jobFor("image_to_video", {});
    const ref: AdapterInputRef = {
      asset_id: version.asset_id,
      version_number: version.version_number,
      file_path: version.file_path!,
      format: version.format,
      mime_type: version.mime_type,
    };
    await prepareDerivedMedia(job, ref, 0, version);
    const row = getDerivedMedia(version.id, "video:mp4")!;
    // Corrupt: remove the blob but keep the index row.
    const store = getContentStore();
    const blobPath = store.resolveExisting(row.content_hash);
    assert(blobPath, "derived blob must exist");
    await Deno.remove(blobPath);

    const ref2: AdapterInputRef = { ...ref, file_path: version.file_path! };
    await prepareDerivedMedia(job, ref2, 0, version);
    const events = listJobEvents(job.id).filter((e) => e.event_type === "derived_media");
    assertEquals(events.length, 2);
    assert(
      ["derived", "derived-mock"].includes(events[1].data!.cache as string),
      "corrupt hit must re-derive",
    );
    // The corruption was logged as a diagnostic (DIA-003).
    const diags = getDb().prepare(
      "SELECT message FROM diagnostics WHERE message LIKE '%missing blob%'",
    ).all();
    assertEquals(diags.length, 1);
    // And a fresh blob + index row exist again.
    const row2 = getDerivedMedia(version.id, "video:mp4")!;
    assert(store.resolveExisting(row2.content_hash), "re-derived blob must exist");
  });

  it("falls back to the source file when derivation fails (advisory)", async () => {
    const version = videoVersion("/nonexistent/source-file.webm");
    const job = jobFor("image_to_video", {});
    const ref: AdapterInputRef = {
      asset_id: version.asset_id,
      version_number: version.version_number,
      file_path: version.file_path!,
      format: version.format,
      mime_type: version.mime_type,
    };
    await prepareDerivedMedia(job, ref, 0, version);
    // The job proceeds on the source file; the event reports the fallback.
    assertEquals(ref.file_path, version.file_path);
    const events = listJobEvents(job.id).filter((e) => e.event_type === "derived_media");
    assertEquals(events.length, 1);
    assertEquals(events[0].data!.cache, "source-fallback");
    assertEquals(getDerivedMedia(version.id, "video:mp4"), undefined);
  });

  it("does not prepare audio references or sizeless image references", async () => {
    const version = imageVersion(sourceFile("fake-jpeg-bytes"));
    const job = jobFor("image_to_image", {});
    const ref: AdapterInputRef = {
      asset_id: version.asset_id,
      version_number: version.version_number,
      file_path: version.file_path!,
      format: version.format,
      mime_type: version.mime_type,
    };
    // No width/height in settings → no preparation.
    await prepareDerivedMedia(job, ref, 0, version);
    assertEquals(ref.file_path, version.file_path);
    assertEquals(
      listJobEvents(job.id).filter((e) => e.event_type === "derived_media").length,
      0,
    );
    // With an output size → prepared.
    const job2 = jobFor("image_to_image", { width: 512, height: 512 });
    const ref2: AdapterInputRef = { ...ref, file_path: version.file_path! };
    await prepareDerivedMedia(job2, ref2, 0, version);
    assertNotEquals(ref2.file_path, version.file_path);
    assertEquals(ref2.format, "png");
  });

  it("mock derivation is deterministic for the same source content", async () => {
    const path = sourceFile("deterministic-source");
    const a = await deriveMediaFile(path, "video:mp4");
    const b = await deriveMediaFile(path, "video:mp4");
    assertEquals(
      await Deno.readFile(a.path),
      await Deno.readFile(b.path),
    );
    await Deno.remove(a.path);
    await Deno.remove(b.path);
  });

  // -------------------------------------------------------------------------
  // Storage cleanup (STO-012 integration)
  // -------------------------------------------------------------------------

  it("cleanup removes derived cache blobs and index rows, never source media", async () => {
    const version = videoVersion(sourceFile("cleanup-source"));
    const job = jobFor("image_to_video", {});
    const ref: AdapterInputRef = {
      asset_id: version.asset_id,
      version_number: version.version_number,
      file_path: version.file_path!,
      format: version.format,
      mime_type: version.mime_type,
    };
    await prepareDerivedMedia(job, ref, 0, version);
    const derivedPath = ref.file_path;
    const row = getDerivedMedia(version.id, "video:mp4")!;
    const store = getContentStore();
    assert(store.resolveExisting(row.content_hash));

    const report = await cleanupStorageCache({ includeOrphanedMedia: false });
    assertEquals(report.derived_media.entries, 1);
    assertEquals(report.derived_media.files, 1);
    // Index emptied, blob gone, source file untouched.
    assertEquals(getDerivedMedia(version.id, "video:mp4"), undefined);
    assertEquals(listDerivedMediaForCleanup().length, 0);
    let blobGone = false;
    try {
      await Deno.stat(derivedPath);
    } catch {
      blobGone = true;
    }
    assert(blobGone, "derived blob must be removed by cleanup");
    await Deno.stat(version.file_path!); // still there
  });

  it("cleanup keeps a derived blob whose hash is also master media", async () => {
    const version = videoVersion(sourceFile("shared-hash-source"));
    const job = jobFor("image_to_video", {});
    const ref: AdapterInputRef = {
      asset_id: version.asset_id,
      version_number: version.version_number,
      file_path: version.file_path!,
      format: version.format,
      mime_type: version.mime_type,
    };
    await prepareDerivedMedia(job, ref, 0, version);
    const derivedPath = ref.file_path;
    const row = getDerivedMedia(version.id, "video:mp4")!;
    // Simulate the derived bytes being master media of another version.
    getDb().prepare(
      "UPDATE asset_versions SET content_hash = ? WHERE id = ?",
    ).run(row.content_hash, version.id);

    const report = await cleanupStorageCache({ includeOrphanedMedia: false });
    assertEquals(report.derived_media.entries, 1);
    assertEquals(report.derived_media.files, 0);
    assertEquals(getDerivedMedia(version.id, "video:mp4"), undefined);
    await Deno.stat(derivedPath); // master media survives cleanup
  });

  it("addJobEvent wiring: derived_media events land in the job event log", () => {
    const job = jobFor("image_to_video", {});
    addJobEvent(job.id, "derived_media", "test", { cache: "hit" });
    const events = listJobEvents(job.id).filter(
      (e) => e.event_type === "derived_media",
    );
    assertEquals(events.length, 1);
  });
});

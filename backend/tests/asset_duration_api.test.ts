// Issue #241: the asset library card needs a duration badge and video
// preview routing. These tests pin the backend half:
//  - list/detail payloads carry `preview_mime_type` + `duration_seconds`
//  - uploads and generated candidates capture the video duration at write
//    time into the version's technical metadata
//  - legacy video versions without metadata get it lazily on first read and
//    the result is persisted
// The real-probe legs need ffmpeg and are ignored without it (same pattern
// as derived_media_real.test.ts); the CI "Derivation (real ffmpeg)" leg
// installs ffmpeg so they run there.
import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { closeDb, getDb } from "../src/db/database.ts";
import { createAsset, createAssetVersion, getAssetVersion } from "../src/db/assets.ts";
import { createProject } from "../src/db/projects.ts";
import { isFfmpegAvailable } from "../src/services/media_proxy.ts";
import { resetContentStore } from "../src/storage/content_store.ts";
import { fetchWithRetry, freshMemoryDb, withServer } from "./helpers/http.ts";

const hasFfmpeg = await isFfmpegAvailable();
const ignore = !hasFfmpeg;

let baseUrl = "";
let ownerToken: string;
let ownerId: number;
let projectId: string;
let appData = "";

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
): Promise<{ status: number; json: unknown }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: headers(token),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as unknown;
  return { status: res.status, json };
}

interface AssetEntry {
  id: string;
  preview_mime_type: string | null;
  duration_seconds: number | null;
}

async function listAssets(): Promise<AssetEntry[]> {
  const r = await req("GET", "/api/v1/assets", undefined, ownerToken);
  assertEquals(r.status, 200);
  return r.json as AssetEntry[];
}

function unique(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function uploadRaw(
  assetId: string,
  fileName: string,
  bytes: BodyInit,
): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/assets/${assetId}/upload`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ownerToken}`,
      "Content-Type": "application/octet-stream",
      "X-File-Name": encodeURIComponent(fileName),
    },
    body: bytes,
  });
}

/** Render a real test clip with ffmpeg; ignored legs never call this. */
function makeTestClip(
  seconds: number,
): { path: string; bytes: Uint8Array<ArrayBuffer> } {
  const path = join(appData, `clip-${seconds}s.mp4`);
  const { success, stderr } = new Deno.Command("ffmpeg", {
    args: [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=320x240:rate=10",
      "-t",
      String(seconds),
      "-pix_fmt",
      "yuv420p",
      path,
    ],
    stdout: "null",
    stderr: "piped",
  }).outputSync();
  if (!success) {
    throw new Error(
      `ffmpeg fixture failed: ${new TextDecoder().decode(stderr).slice(-400)}`,
    );
  }
  // Copy into a fresh ArrayBuffer so the fetch body type-checks cleanly.
  const raw = Deno.readFileSync(path);
  return { path, bytes: new Uint8Array(raw) };
}

function assertDurationNear(
  value: number | null,
  expected: number,
  context: string,
): void {
  assert(typeof value === "number", `${context}: duration must be a number`);
  assert(
    Math.abs((value as number) - expected) < 0.5,
    `${context}: expected ~${expected}s, got ${value}`,
  );
}

describe("asset duration api", () => {
  beforeEach(async () => {
    appData = Deno.makeTempDirSync({ prefix: "cinemaitor_duration_api_" });
    Deno.env.set("APP_DATA_DIR", appData);
    resetContentStore();

    freshMemoryDb();
    await withServer(async (base) => {
      baseUrl = base;
      const health = await fetchWithRetry(`${baseUrl}/api/v1/health`);
      assertEquals(health.status, 200);

      const res = await req(
        "POST",
        "/api/v1/auth/bootstrap",
        {
          email: `admin.${Math.random().toString(36).slice(2)}@example.com`,
          password: "password123",
          display_name: "Studio Admin",
        },
      );
      assertEquals(res.status, 201);
      const user = res.json as { token: string; user: { id: number } };
      ownerToken = user.token;
      ownerId = user.user.id;

      projectId = createProject({ name: "Duration Film" }, ownerId).id;
    });
  });

  afterEach(() => {
    closeDb();
    Deno.removeSync(appData, { recursive: true });
    // Never leak probe-binary settings into other suites' files.
    Deno.env.delete("FFMPEG_PATH");
    Deno.env.delete("FFPROBE_PATH");
  });

  it("list and detail carry preview MIME and unknown duration without ffprobe", async () => {
    await withServer(async (base) => {
      baseUrl = base;
      Deno.env.set("FFMPEG_PATH", "/nonexistent/ffmpeg-duration-test");
      Deno.env.set("FFPROBE_PATH", "/nonexistent/ffprobe-duration-test");

      // A bare asset with no versions: no preview version at all.
      const bare = createAsset(
        {
          unique_slug: unique("bare"),
          display_name: "Bare",
          asset_type: "video",
          library_scope: "project",
          project_id: projectId,
        },
        ownerId,
      );

      const videoAsset = createAsset(
        {
          unique_slug: unique("vid"),
          display_name: "Clip",
          asset_type: "video",
          library_scope: "project",
          project_id: projectId,
        },
        ownerId,
      );
      const up = await uploadRaw(
        videoAsset.id,
        "clip.mp4",
        new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]),
      );
      assertEquals(up.status, 201);
      const upBody = (await up.json()) as {
        version: { technical_metadata_json: string | null };
      };
      // No ffprobe → duration stays unknown; metadata must not gain a block.
      assertEquals(upBody.version.technical_metadata_json, null);

      const imageAsset = createAsset(
        {
          unique_slug: unique("img"),
          display_name: "Still",
          asset_type: "image",
          library_scope: "project",
          project_id: projectId,
        },
        ownerId,
      );
      assertEquals(
        (await uploadRaw(imageAsset.id, "still.png", new Uint8Array([137, 80, 78, 71])))
          .status,
        201,
      );

      const entries = new Map((await listAssets()).map((a) => [a.id, a]));
      const bareEntry = entries.get(bare.id);
      assert(bareEntry, "bare asset missing from list");
      assertEquals(bareEntry.preview_mime_type, null);
      assertEquals(bareEntry.duration_seconds, null);
      assertEquals(entries.get(videoAsset.id)!.preview_mime_type, "video/mp4");
      assertEquals(entries.get(videoAsset.id)!.duration_seconds, null);
      assertEquals(entries.get(imageAsset.id)!.preview_mime_type, "image/png");
      assertEquals(entries.get(imageAsset.id)!.duration_seconds, null);

      const detail = await req(
        "GET",
        `/api/v1/assets/${videoAsset.id}`,
        undefined,
        ownerToken,
      );
      assertEquals(detail.status, 200);
      const detailBody = detail.json as AssetEntry;
      assertEquals(detailBody.preview_mime_type, "video/mp4");
      assertEquals(detailBody.duration_seconds, null);
    });
  });

  it(
    "captures the duration at upload time and serves it on list and detail",
    { ignore },
    async () => {
      await withServer(async (base) => {
        baseUrl = base;
        const asset = createAsset(
          {
            unique_slug: unique("vid"),
            display_name: "Real clip",
            asset_type: "video",
            library_scope: "project",
            project_id: projectId,
          },
          ownerId,
        );
        const clip = makeTestClip(2);
        const up = await uploadRaw(asset.id, "clip2s.mp4", clip.bytes);
        assertEquals(up.status, 201);
        const upBody = (await up.json()) as {
          version: { technical_metadata_json: string | null };
        };
        assert(
          upBody.version.technical_metadata_json,
          "duration should be captured at write time",
        );
        const meta = JSON.parse(upBody.version.technical_metadata_json!) as {
          video?: { duration_seconds?: number };
        };
        assertDurationNear(
          meta.video?.duration_seconds ?? null,
          2,
          "upload metadata",
        );

        const entry = (await listAssets()).find((a) => a.id === asset.id);
        assert(entry, "uploaded asset missing from list");
        assertEquals(entry.preview_mime_type, "video/mp4");
        assertDurationNear(entry.duration_seconds, 2, "list payload");

        const detail = await req(
          "GET",
          `/api/v1/assets/${asset.id}`,
          undefined,
          ownerToken,
        );
        assertEquals(detail.status, 200);
        const detailBody = detail.json as AssetEntry;
        assertEquals(detailBody.preview_mime_type, "video/mp4");
        assertDurationNear(detailBody.duration_seconds, 2, "detail payload");
      });
    },
  );

  it(
    "lazily probes and persists the duration of a legacy video version",
    { ignore },
    async () => {
      await withServer(async (base) => {
        baseUrl = base;
        const asset = createAsset(
          {
            unique_slug: unique("legacy"),
            display_name: "Legacy clip",
            asset_type: "video",
            library_scope: "project",
            project_id: projectId,
          },
          ownerId,
        );
        const clip = makeTestClip(3);
        const version = createAssetVersion(asset.id, ownerId, {
          content_hash: "cd".repeat(32),
          file_path: clip.path,
          format: "mp4",
          mime_type: "video/mp4",
          file_size: clip.bytes.length,
          make_active: true,
        });
        assertEquals(version.technical_metadata_json, null);

        // First list request probes the stored file and serves the result.
        const entry = (await listAssets()).find((a) => a.id === asset.id);
        assert(entry, "legacy asset missing from list");
        assertDurationNear(entry.duration_seconds, 3, "lazy backfill");

        // The probe result is persisted on the version, so later reads do
        // not re-probe (and survive even if the file later disappears).
        const stored = getAssetVersion(version.id);
        assert(stored?.technical_metadata_json, "backfilled duration must persist");
        const persisted = JSON.parse(stored.technical_metadata_json!) as {
          video?: { duration_seconds?: number };
        };
        assertDurationNear(
          persisted.video?.duration_seconds ?? null,
          3,
          "persisted metadata",
        );
        await Deno.remove(clip.path);
        const again = (await listAssets()).find((a) => a.id === asset.id);
        assertDurationNear(
          again?.duration_seconds ?? null,
          3,
          "served from metadata",
        );

        // The DB row is visible through the singleton connection the app uses.
        const row = getDb().prepare(
          "SELECT technical_metadata_json FROM asset_versions WHERE id = ?",
        ).get(version.id) as { technical_metadata_json: string | null };
        assert(row.technical_metadata_json?.includes("duration_seconds"));
      });
    },
  );
});

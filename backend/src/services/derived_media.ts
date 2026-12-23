/**
 * Derived-media cache (issue #221, refpacks Phase 3, D-0022).
 *
 * The generation path derives a reference asset once and stores the derived
 * file; repeated generations of the same source with the same derivation
 * upload the derived file instead of the original (and instead of
 * re-deriving). This is media PREPARATION, not a latents cache — the plan's
 * own scope note (NEXT/refpacks-plan.md §4.5): "what is cached is media
 * preparation, not latents."
 *
 * Purpose vocabulary (migration 0035):
 *   image:<width>x<height> — image reference resized (fit + pad) to the exact
 *                             output size the job carries, PNG output. This
 *                             is the plan's "image reference resized to the
 *                             model's expected input size".
 *   video:mp4              — video reference remuxed to a canonical MP4
 *                             container (lossless -c copy), so workflows get
 *                             a container their video loader definitely reads.
 *                             A codec pre-check keeps sources whose codecs
 *                             cannot live in MP4 (VP9/AV1, Opus/Vorbis) on the
 *                             source file rather than forcing a remux (D-0033).
 *
 * Audio references are not prepared in this phase; the index accepts any
 * future purpose string without a migration.
 *
 * Advisory contract: a cache problem never fails a generation job. A miss
 * derives; a hit whose blob vanished is corruption — the row is dropped, the
 * miss logged, and the job re-derives; a derivation failure falls back to
 * the source file. Every path reports through a `derived_media` job event
 * so the job card shows cache hits vs fresh derivations mid-run.
 *
 * Derivation runs through the configured ffmpeg binary when available
 * (`config.ffmpegPath`, same as the proxy pipeline); otherwise it falls back
 * to a deterministic mock derivation keyed on the source content hash, so
 * the cache behaves identically on hosts without ffmpeg (the media_proxy
 * precedent) instead of silently skipping preparation.
 */

import { loadConfig } from "../config.ts";
import { addDiagnostic } from "../db/diagnostics.ts";
import { deleteDerivedMedia, getDerivedMedia, setDerivedMedia } from "../db/derived_media.ts";
import { addJobEvent, type GenerationJob } from "../db/jobs.ts";
import { type AssetVersion } from "../db/assets.ts";
import { sha256File } from "../storage/checksums.ts";
import { getContentStore } from "../storage/content_store.ts";
import { type AdapterInputRef } from "./adapters.ts";
import { isFfmpegAvailable } from "./media_proxy.ts";

const DERIVED_TIMEOUT_MS = 120_000;
// MP4-compatible codec sets (D-0033), conservative by design: a false
// negative only costs a cache entry (the advisory contract serves the
// source), while a false positive would cache a container the video loader
// may not read. Names as ffmpeg's `-i` stderr prints them, lowercased.
const MP4_VIDEO_CODECS = new Set(["h264", "hevc", "mpeg4", "mpeg2video"]);
const MP4_AUDIO_CODECS = new Set(["aac", "mp3", "ac3", "eac3"]);
const PROBE_TIMEOUT_MS = 15_000;
const MOCK_MARKER = "CINEMAITOR-DERIVED-MOCK";

export interface DerivedPurpose {
  kind: "image" | "video";
  width?: number;
  height?: number;
}

/** Parse a purpose string; null when it is not a known derivation. */
export function parseDerivedPurpose(purpose: string): DerivedPurpose | null {
  const image = /^image:(\d+)x(\d+)$/.exec(purpose);
  if (image) {
    const width = Number(image[1]);
    const height = Number(image[2]);
    if (width > 0 && height > 0) return { kind: "image", width, height };
    return null;
  }
  if (purpose === "video:mp4") return { kind: "video" };
  return null;
}

function mediaKindForMime(mime: string | null): "image" | "video" | null {
  if (!mime) return null;
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  return null;
}

function sizeSetting(settings: Record<string, unknown> | null, key: string): number | null {
  const value = settings?.[key];
  const num = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(num) && num > 0 ? num : null;
}

/**
 * The derivation a job needs for one reference, or null when the job does
 * not prepare this reference (audio kind, image kind without an explicit
 * output size, unknown mime). Pure — unit-tested.
 */
export function purposeForInput(
  ref: Pick<AdapterInputRef, "mime_type">,
  settings: Record<string, unknown> | null,
): string | null {
  const kind = mediaKindForMime(ref.mime_type);
  if (kind === "image") {
    const width = sizeSetting(settings, "width");
    const height = sizeSetting(settings, "height");
    if (width !== null && height !== null) return `image:${width}x${height}`;
    return null;
  }
  if (kind === "video") return "video:mp4";
  return null;
}

function safeFilenamePart(purpose: string): string {
  return purpose.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "");
}

interface DerivedResult {
  path: string;
  ext: string;
  engine: "ffmpeg" | "mock";
}

async function mockDerive(
  sourcePath: string,
  purpose: string,
  ext: string,
): Promise<DerivedResult> {
  const sourceHash = await sha256File(sourcePath);
  const bytes = new TextEncoder().encode(
    `${MOCK_MARKER}\npurpose=${purpose}\nsource=${sourceHash}\n`,
  );
  const path = await Deno.makeTempFile({ suffix: `.${ext}` });
  await Deno.writeFile(path, bytes);
  return { path, ext, engine: "mock" };
}

/**
 * Codecs of `sourcePath` that cannot live in an MP4 container (D-0033), read
 * from ffmpeg's `-i` stderr. `ffmpeg -i` with no output file exits non-zero;
 * the stream lines are on stderr either way. A probe failure (unreadable
 * file) yields no codecs and the remux path reports the failure as before.
 */
async function mp4IncompatibleCodecs(
  sourcePath: string,
  ffmpegPath: string,
): Promise<string[]> {
  const child = new Deno.Command(ffmpegPath, {
    args: ["-hide_banner", "-i", sourcePath],
    stdout: "null",
    stderr: "piped",
  }).spawn();
  const timer = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {
      // already exited
    }
  }, PROBE_TIMEOUT_MS);
  Deno.unrefTimer(timer);
  try {
    const { stderr } = await child.output();
    const text = new TextDecoder().decode(stderr);
    const found = new Set<string>();
    for (
      const match of text.matchAll(
        /Stream #\d+[:.]\d+.*?: (Video|Audio): ([A-Za-z0-9_]+)/g,
      )
    ) {
      const kind = match[1];
      const codec = match[2].toLowerCase();
      if (kind !== "Video" && kind !== "Audio") continue;
      const known = kind === "Video" ? MP4_VIDEO_CODECS : MP4_AUDIO_CODECS;
      if (!known.has(codec)) found.add(codec);
    }
    return [...found];
  } finally {
    clearTimeout(timer);
  }
}

async function ffmpegDerive(
  sourcePath: string,
  purpose: DerivedPurpose,
): Promise<DerivedResult> {
  const config = loadConfig();
  if (purpose.kind === "video") {
    // D-0033: `-c copy` of VP9/AV1/Opus/Vorbis sources either fails or
    // (measured at 72223e5) produces a container the video loader may not
    // read; the pre-check keeps such sources on the source file instead.
    // The advisory contract already serves the source correctly.
    const incompatible = await mp4IncompatibleCodecs(
      sourcePath,
      config.ffmpegPath,
    );
    if (incompatible.length > 0) {
      throw new Error(
        `codec pre-check: ${
          incompatible.join(", ")
        } cannot live in an MP4 container — keeping the source file`,
      );
    }
  }
  const ext = purpose.kind === "image" ? "png" : "mp4";
  const path = await Deno.makeTempFile({ suffix: `.${ext}` });
  const args = purpose.kind === "image"
    ? [
      "-y",
      "-i",
      sourcePath,
      "-vf",
      `scale=${purpose.width}:${purpose.height}:force_original_aspect_ratio=decrease,pad=${purpose.width}:${purpose.height}:(ow-iw)/2:(oh-ih)/2:black`,
      "-frames:v",
      "1",
      path,
    ]
    : ["-y", "-i", sourcePath, "-c", "copy", path];
  const child = new Deno.Command(config.ffmpegPath, {
    args,
    stdout: "null",
    stderr: "piped",
  }).spawn();
  const timer = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {
      // already exited
    }
  }, DERIVED_TIMEOUT_MS);
  Deno.unrefTimer(timer);
  try {
    const { success } = await child.status;
    if (!success) {
      throw new Error(`ffmpeg derivation failed for purpose ${purpose.kind}`);
    }
    return { path, ext, engine: "ffmpeg" };
  } catch (error) {
    await Deno.remove(path).catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Derive `sourcePath` for `purpose` into a temp file. Throws on failure. */
export async function deriveMediaFile(
  sourcePath: string,
  purpose: string,
): Promise<DerivedResult> {
  const parsed = parseDerivedPurpose(purpose);
  if (!parsed) throw new Error(`Unknown derived-media purpose: ${purpose}`);
  if (!(await isFfmpegAvailable())) {
    return mockDerive(sourcePath, purpose, parsed.kind === "image" ? "png" : "mp4");
  }
  return ffmpegDerive(sourcePath, parsed);
}

function applyDerivedRef(ref: AdapterInputRef, purpose: string, path: string): void {
  ref.file_path = path;
  if (purpose.startsWith("image:")) {
    ref.format = "png";
    ref.mime_type = "image/png";
  } else if (purpose === "video:mp4") {
    ref.format = "mp4";
    ref.mime_type = "video/mp4";
  }
}

/**
 * Prepare one job reference through the cache, muting `ref` in place to the
 * derived file when preparation applies. Advisory: never throws — a miss
 * derives, a corrupt hit re-derives, a derivation failure keeps the source
 * file. Reports through a `derived_media` job event either way.
 */
export async function prepareDerivedMedia(
  job: GenerationJob,
  ref: AdapterInputRef,
  index: number,
  version: AssetVersion,
): Promise<void> {
  const purpose = purposeForInput(ref, job.settings);
  if (!purpose) return;
  const label = `Reference ${index + 1}`;
  const store = getContentStore();
  try {
    const row = getDerivedMedia(version.id, purpose);
    if (row) {
      const path = store.resolveExisting(row.content_hash);
      if (path) {
        applyDerivedRef(ref, purpose, path);
        addJobEvent(
          job.id,
          "derived_media",
          `${label}: cache hit (${purpose}) — uploading the derived file`,
          {
            index,
            asset_id: ref.asset_id,
            version_number: ref.version_number,
            purpose,
            cache: "hit",
          },
        );
        return;
      }
      // Corruption: the index row outlived its blob. Drop it and re-derive.
      deleteDerivedMedia(version.id, purpose);
      addDiagnostic(
        "storage",
        "warn",
        "Derived-media cache entry references a missing blob — re-deriving",
        { asset_version_id: version.id, purpose },
      );
    }
    const derived = await deriveMediaFile(ref.file_path, purpose);
    let stored;
    try {
      stored = await store.put(
        derived.path,
        `derived-${safeFilenamePart(purpose)}.${derived.ext}`,
      );
    } finally {
      await Deno.remove(derived.path).catch(() => {});
    }
    setDerivedMedia(version.id, purpose, stored.hash);
    applyDerivedRef(ref, purpose, stored.path);
    addJobEvent(
      job.id,
      "derived_media",
      `${label}: derived (${purpose}, ${derived.engine}) — uploading the derived file`,
      {
        index,
        asset_id: ref.asset_id,
        version_number: ref.version_number,
        purpose,
        cache: derived.engine === "mock" ? "derived-mock" : "derived",
        engine: derived.engine,
        reused: stored.reused,
      },
    );
  } catch (error) {
    // Advisory: the job proceeds on the source file; the failure is logged.
    addDiagnostic(
      "storage",
      "warn",
      "Derived-media preparation failed — using the source file",
      {
        job_id: job.id,
        asset_version_id: version.id,
        purpose,
        error: error instanceof Error ? error.message : String(error),
      },
    );
    addJobEvent(
      job.id,
      "derived_media",
      `${label}: derivation failed (${purpose}) — uploading the source file`,
      {
        index,
        asset_id: ref.asset_id,
        version_number: ref.version_number,
        purpose,
        cache: "source-fallback",
      },
    );
  }
}

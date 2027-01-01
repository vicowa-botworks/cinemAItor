import { type Asset, getAssetVersion, setVersionTechnicalMetadata } from "../db/assets.ts";
import { probeMediaDuration } from "./audio_info.ts";

/**
 * Video duration metadata (issue #241).
 *
 * The duration lives in the version's `technical_metadata_json` under
 * `video.duration_seconds`, mirroring the audio analysis metadata that
 * `buildAudioMetadata()` nests under `audio`. Contract (from
 * `probeMediaDuration`): `null` means unknown — never zero — and the UI
 * hides the duration badge when it is unknown.
 */

export const DURATION_SECONDS_KEY = "duration_seconds";

/** True for `video/*` MIME types (case-insensitive). */
export function isVideoMimeType(mimeType: string | null | undefined): boolean {
  return (mimeType ?? "").toLowerCase().startsWith("video/");
}

/** Read `video.duration_seconds` from a version's metadata JSON; null = unknown. */
export function parseVideoDurationSeconds(
  technicalMetadataJson: string | null | undefined,
): number | null {
  if (!technicalMetadataJson) return null;
  try {
    const parsed = JSON.parse(technicalMetadataJson) as {
      video?: { duration_seconds?: unknown };
    };
    const value = parsed.video?.duration_seconds;
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      return value;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Merge `video.duration_seconds` into a metadata JSON string, preserving
 * every other key (upload provenance, generation provenance, audio block).
 * A non-positive or non-finite duration is "unknown" and leaves the input
 * unchanged. Unparseable existing metadata is replaced rather than merged
 * into; a null input with a known duration starts a fresh object.
 */
export function withVideoDurationSeconds(
  technicalMetadataJson: string | null | undefined,
  durationSeconds: number | null,
): string | null {
  if (
    durationSeconds === null || !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0
  ) {
    return technicalMetadataJson ?? null;
  }
  let parsed: Record<string, unknown> = {};
  if (technicalMetadataJson) {
    try {
      const candidate: unknown = JSON.parse(technicalMetadataJson);
      if (
        candidate !== null && typeof candidate === "object" &&
        !Array.isArray(candidate)
      ) {
        parsed = candidate as Record<string, unknown>;
      }
    } catch {
      // Unparseable: start fresh instead of dropping the new duration.
    }
  }
  const existingVideo = parsed.video;
  const video: Record<string, unknown> =
    existingVideo !== null && typeof existingVideo === "object" &&
      !Array.isArray(existingVideo)
      ? { ...(existingVideo as Record<string, unknown>) }
      : {};
  video[DURATION_SECONDS_KEY] = durationSeconds;
  return JSON.stringify({ ...parsed, video });
}

/**
 * Probe a stored file's duration, but only for video MIME types. Returns
 * null when the file is not video, ffprobe is missing, or the probe fails —
 * callers must treat that as "unknown", never as zero.
 */
export function captureVideoDuration(
  filePath: string,
  mimeType: string | null | undefined,
): Promise<number | null> {
  if (!isVideoMimeType(mimeType)) return Promise.resolve(null);
  return probeMediaDuration(filePath);
}

/** The version that feeds an asset's preview card (same chain as the preview route). */
export function previewVersionOf(
  asset: Pick<Asset, "preview_version_id" | "active_version_id">,
): ReturnType<typeof getAssetVersion> {
  const versionId = asset.preview_version_id ?? asset.active_version_id;
  return versionId ? getAssetVersion(versionId) : undefined;
}

/** True when the asset/version is video by MIME or by asset type (the same
 *  fallback the thumbnail route applies via thumbnailKindFor). */
function isVideoAsset(
  mimeType: string | null | undefined,
  assetType: string | null | undefined,
): boolean {
  return isVideoMimeType(mimeType) || assetType === "video";
}

/**
 * Duration in seconds for an asset's preview version: read from the version's
 * persisted metadata, or — for video versions without one — lazily probe the
 * stored file and persist the result so later reads are instant. Only a
 * successful probe is persisted, so a machine without ffprobe retries on the
 * next read instead of freezing an "unknown" marker. Returns null = unknown.
 */
export async function resolvePreviewDurationSeconds(
  asset: Pick<Asset, "id" | "asset_type" | "preview_version_id" | "active_version_id">,
): Promise<number | null> {
  const version = previewVersionOf(asset);
  if (!version) return null;
  const persisted = parseVideoDurationSeconds(version.technical_metadata_json);
  if (persisted !== null) return persisted;
  if (!isVideoAsset(version.mime_type, asset.asset_type)) return null;
  if (!version.file_path) return null;
  const stat = await Deno.stat(version.file_path).catch(() => null);
  if (!stat) return null;
  const duration = await probeMediaDuration(version.file_path);
  if (duration === null) return null;
  const merged = withVideoDurationSeconds(
    version.technical_metadata_json,
    duration,
  );
  if (merged !== null) setVersionTechnicalMetadata(version.id, merged);
  return duration;
}

export interface AssetPreviewMeta {
  /** MIME type of the version feeding the preview (null when there is none). */
  preview_mime_type: string | null;
  /** Playback duration in seconds when known; null = unknown (badge hidden). */
  duration_seconds: number | null;
}

/** Preview metadata for one asset: the preview version's MIME + its duration. */
export async function previewMetaFor(asset: Asset): Promise<AssetPreviewMeta> {
  const version = previewVersionOf(asset);
  return {
    preview_mime_type: version?.mime_type ?? null,
    duration_seconds: await resolvePreviewDurationSeconds(asset),
  };
}

/**
 * The list/detail enrichment: every asset with `preview_mime_type` and
 * `duration_seconds` added. Probes run sequentially on purpose — the lazy
 * backfill is a one-time cost per version and a list load must not spawn a
 * storm of concurrent ffprobe processes.
 */
export async function previewMetaForAll(
  assets: Asset[],
): Promise<Array<Asset & AssetPreviewMeta>> {
  const result: Array<Asset & AssetPreviewMeta> = [];
  for (const asset of assets) {
    result.push({ ...asset, ...(await previewMetaFor(asset)) });
  }
  return result;
}

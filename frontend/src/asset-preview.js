/**
 * Pure helpers for the asset library preview card (issue #241): media-kind
 * routing, preview-version resolution, and the duration badge format.
 * DOM-free and unit-tested in frontend/tests/asset-preview.test.js;
 * consumed by components/asset-card.js.
 */

/**
 * The media kind a card renders its resting preview from:
 *  - "image": the image preview path (master preview blob, unchanged).
 *  - "video": the server thumbnail frame at rest + muted hover playback.
 *  - "other": placeholder icon (audio, 3D, documents, …).
 *
 * Routes on `preview_mime_type` first (the list/detail payload carries the
 * preview version's MIME), falling back to the asset type for payloads from
 * before the field existed — the same mime-first / asset-type-fallback order
 * the backend thumbnail service applies.
 */
export function previewMediaKind(asset) {
  const mime = asset?.preview_mime_type;
  if (mime) {
    if (mime.startsWith("image/")) return "image";
    if (mime.startsWith("video/")) return "video";
    return "other";
  }
  const type = asset?.asset_type;
  if (type === "image") return "image";
  if (type === "video") return "video";
  return "other";
}

/**
 * The version a card previews: `preview_version_id` when set, else
 * `active_version_id` — the same chain the backend preview/thumbnail routes
 * resolve. Null when the asset has no version to preview.
 */
export function previewVersionId(asset) {
  return asset?.preview_version_id ?? asset?.active_version_id ?? null;
}

/**
 * Duration badge text in `m:ss` (or `h:mm:ss` past one hour). Anything that
 * is not a positive finite number — unknown duration, no ffprobe, probe
 * failure — yields "" so the badge stays hidden; a wrong value is never
 * shown (the backend contract: null = unknown, never zero).
 */
export function formatDurationBadge(seconds) {
  if (
    typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0
  ) {
    return "";
  }
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = String(total % 60).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${secs}`;
  }
  return `${minutes}:${secs}`;
}

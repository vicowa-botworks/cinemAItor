-- 0035: Derived-media cache (issue #221, refpacks Phase 3)
--
-- The generation path derives a reference asset once and stores the derived
-- file (image resized to the model's expected input size, video normalized
-- to a canonical container); repeated generations of the same source with
-- the same derivation upload the derived file instead of re-deriving (and
-- instead of uploading the original). This table is the index that makes a
-- cache entry findable: one row per (source asset version, purpose).
--
-- The derived BYTES live in the content-addressed store like every other
-- media file (dedup by SHA-256 comes for free); this table only maps
-- (asset_version_id, purpose) -> content_hash.
--
-- Purpose vocabulary (services/derived_media.ts):
--   image:<width>x<height>  — image reference resized/padded to the exact
--                             output size the job carries (settings.width +
--                             settings.height), PNG output
--   video:mp4               — video reference remuxed to a canonical MP4
--                             container (lossless -c copy)
-- Audio references are not prepared in this phase; the index shape accepts
-- any future purpose string without a migration.
--
-- Validity contract: an entry is valid only while its source asset version
-- exists (FK cascade on asset_versions delete) and its blob is present in
-- the content store. A hit whose blob is missing is treated as corruption:
-- the row is dropped, the miss is logged, and the job re-derives — a cache
-- problem never fails a generation job (advisory, D-0022).
--
-- Cleanup: storage cleanup (STO-012) sweeps this index — every row is
-- removed, and a derived blob file is deleted only when no asset_versions
-- row references the same content hash (the derived bytes may be a reused
-- copy of master media). Source media are never touched.

CREATE TABLE IF NOT EXISTS derived_media_cache (
  asset_version_id TEXT NOT NULL REFERENCES asset_versions(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (asset_version_id, purpose)
);

CREATE INDEX IF NOT EXISTS idx_derived_media_cache_hash
  ON derived_media_cache(content_hash);

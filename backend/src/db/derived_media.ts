/**
 * Derived-media cache index repository (issue #221, refpacks Phase 3).
 *
 * Maps (asset_version_id, purpose) -> content_hash for the derived file the
 * generation path produces for a reference (services/derived_media.ts). The
 * derived bytes themselves live in the content-addressed store; this table
 * is only the index that makes an entry findable. See migration 0035.
 */

import { getDb } from "./database.ts";

export interface DerivedMediaCacheRow {
  asset_version_id: string;
  purpose: string;
  content_hash: string;
  created_at: string;
}

export function getDerivedMedia(
  assetVersionId: string,
  purpose: string,
): DerivedMediaCacheRow | undefined {
  const db = getDb();
  const row = db.prepare(
    `SELECT asset_version_id, purpose, content_hash, created_at
       FROM derived_media_cache
      WHERE asset_version_id = ? AND purpose = ?`,
  ).get(assetVersionId, purpose) as DerivedMediaCacheRow | undefined;
  return row;
}

export function setDerivedMedia(
  assetVersionId: string,
  purpose: string,
  contentHash: string,
): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO derived_media_cache (asset_version_id, purpose, content_hash, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(asset_version_id, purpose) DO UPDATE SET
       content_hash = excluded.content_hash,
       created_at = excluded.created_at`,
  ).run(assetVersionId, purpose, contentHash, new Date().toISOString());
}

export function deleteDerivedMedia(
  assetVersionId: string,
  purpose: string,
): void {
  const db = getDb();
  db.prepare(
    `DELETE FROM derived_media_cache WHERE asset_version_id = ? AND purpose = ?`,
  ).run(assetVersionId, purpose);
}

export interface DerivedMediaCleanupTarget {
  content_hash: string;
  entries: number;
}

/**
 * All cache rows grouped by content hash, for the storage cleanup sweep:
 * delete every row, then delete each blob file only when no asset_versions
 * row references the same hash (the derived bytes may be a reused copy of
 * master media). Returns the distinct hashes with their entry counts.
 */
export function listDerivedMediaForCleanup(): DerivedMediaCleanupTarget[] {
  const db = getDb();
  return db.prepare(
    `SELECT content_hash, COUNT(*) AS entries
       FROM derived_media_cache
      GROUP BY content_hash`,
  ).all() as DerivedMediaCleanupTarget[];
}

export function deleteAllDerivedMedia(): number {
  const db = getDb();
  return db.prepare(`DELETE FROM derived_media_cache`).run();
}

export function countAssetVersionsByHash(
  contentHash: string,
): number {
  const db = getDb();
  const row = db.prepare(
    `SELECT COUNT(*) AS n FROM asset_versions WHERE content_hash = ?`,
  ).get(contentHash) as { n: number };
  return row.n;
}

import type { Database } from "@db/sqlite";
import { getDb } from "./database.ts";
import { getUserById } from "./schema.ts";
import { getProjectAccessible, PERMISSION_RANK, projectPermissionRank } from "./projects.ts";
import { getAssetAccessible } from "./assets.ts";
import { logAudit } from "../services/audit.ts";
import { badRequest, conflict, forbidden, notFound } from "../errors.ts";

/**
 * Reference packs (issue #218, refpacks Phase 1a; DECISIONS/D-0008).
 *
 * A pack is a named, role-tagged set of asset references. Two tables
 * (reference_packs + reference_pack_items) so FK integrity and the AST-015
 * dependency machinery cover membership like every other asset usage.
 *
 * Scope (D-0008 decision 1): project_id IS NULL = global pack — any
 * authenticated user reads it, mutations are creator-or-admin (the assets
 * pattern); project packs are project-permission gated, mutations follow the
 * assets split (update = write, delete = admin).
 */

/**
 * The canonical role vocabulary, adopted verbatim from the BExplains RefPacks
 * ecosystem for interop — the vendored MiniMax H3 guide (sys-minimax-h3-
 * reference) already speaks its labels. Validated at every write boundary;
 * stored canonical lowercase.
 */
export const REFERENCE_ROLES = [
  "subject",
  "character",
  "item",
  "outfit",
  "location",
  "style",
  "reference",
  "motion",
  "video",
  "audio",
] as const;

export type ReferenceRole = (typeof REFERENCE_ROLES)[number];

/** Trim + lowercase + validate against REFERENCE_ROLES; 400 on unknown. */
export function normalizeReferenceRole(value: unknown, field = "role"): ReferenceRole {
  if (typeof value !== "string" || !value.trim()) {
    throw badRequest(`${field} is required`);
  }
  const normalized = value.trim().toLowerCase();
  if (!(REFERENCE_ROLES as readonly string[]).includes(normalized)) {
    throw badRequest(`${field} must be one of: ${REFERENCE_ROLES.join(", ")}`);
  }
  return normalized as ReferenceRole;
}

/** Same rules as asset slugs (routes/assets.ts SLUG_RE). */
const SLUG_RE = /^[a-z0-9][a-z0-9_]{0,63}$/;

export type PackPermission = keyof typeof PERMISSION_RANK;

export interface ReferencePack {
  id: string;
  project_id: string | null;
  unique_slug: string;
  display_name: string;
  description: string | null;
  created_by_user_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface ReferencePackItem {
  id: string;
  pack_id: string;
  asset_id: string;
  role: string;
  alias: string | null;
  position: number;
}

export interface ReferencePackInput {
  unique_slug: string;
  display_name: string;
  description?: string | null;
  project_id?: string | null;
}

export type ReferencePackUpdates = {
  display_name?: string;
  description?: string | null;
};

function nowIso(): string {
  return new Date().toISOString();
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

function rowToPack(row: Record<string, unknown>): ReferencePack {
  return {
    id: row.id as string,
    project_id: asNullableString(row.project_id),
    unique_slug: row.unique_slug as string,
    display_name: row.display_name as string,
    description: asNullableString(row.description),
    created_by_user_id: asNullableNumber(row.created_by_user_id),
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
  };
}

function rowToItem(row: Record<string, unknown>): ReferencePackItem {
  return {
    id: row.id as string,
    pack_id: row.pack_id as string,
    asset_id: row.asset_id as string,
    role: row.role as string,
    alias: asNullableString(row.alias),
    position: row.position as number,
  };
}

export function getPackById(id: string): ReferencePack | undefined {
  const row = getDb().prepare("SELECT * FROM reference_packs WHERE id = ?").get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToPack(row) : undefined;
}

/**
 * Effective permission rank for a pack (mirrors hasAssetPermission):
 * admins and the pack creator hold admin over it; otherwise the project
 * permission rank of its project (global packs: nobody but creator/admin).
 */
function packPermissionRank(userId: number, pack: ReferencePack): number {
  const user = getUserById(userId);
  if (!user) return 0;
  if (user.role === "admin") return PERMISSION_RANK.admin;
  if (pack.created_by_user_id === userId) return PERMISSION_RANK.admin;
  if (pack.project_id) return projectPermissionRank(userId, pack.project_id);
  // Global pack: any authenticated user reads (D-0008 decision 1); mutations
  // stay admin-or-creator because nobody else reaches admin rank here.
  return PERMISSION_RANK.read;
}

export function hasPackPermission(
  userId: number,
  packId: string,
  required: PackPermission = "read",
): boolean {
  const pack = getPackById(packId);
  if (!pack) return false;
  return packPermissionRank(userId, pack) >= PERMISSION_RANK[required];
}

export function getPackAccessible(
  id: string,
  userId: number,
  required: PackPermission = "read",
): ReferencePack | undefined {
  const pack = getPackById(id);
  if (!pack) return undefined;
  return packPermissionRank(userId, pack) >= PERMISSION_RANK[required] ? pack : undefined;
}

export function slugInUse(slug: string): boolean {
  const row = getDb().prepare(
    "SELECT 1 AS x FROM reference_packs WHERE unique_slug = ?",
  ).get(slug) as { x: number } | undefined;
  return row !== undefined;
}

export function createPack(input: ReferencePackInput, userId: number): ReferencePack {
  if (!SLUG_RE.test(input.unique_slug)) {
    throw badRequest(
      `unique_slug must match ${SLUG_RE} (lowercase letters, digits, underscore; max 64)`,
    );
  }
  if (slugInUse(input.unique_slug)) {
    throw conflict(`Slug '${input.unique_slug}' is already taken`, "unique_slug");
  }
  if (!input.display_name || !input.display_name.trim()) {
    throw badRequest("display_name is required");
  }
  if (input.project_id) {
    // Creating a pack inside a project needs write on the project; the
    // established creative-repository answer for a missing/unwritable project
    // is 404 (createStoryboard/createScene pattern), not a rank leak.
    const project = getProjectAccessible(input.project_id, userId, "write");
    if (!project) throw notFound("Project not found");
  }

  const db = getDb();
  const now = nowIso();
  const id = crypto.randomUUID();
  (db.prepare(
    `INSERT INTO reference_packs
       (id, project_id, unique_slug, display_name, description,
        created_by_user_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run as (...params: unknown[]) => unknown)(
    id,
    input.project_id ?? null,
    input.unique_slug,
    input.display_name.trim(),
    input.description ?? null,
    userId,
    now,
    now,
  );
  logAudit(userId, "reference_pack.create", "reference_pack", id, {
    slug: input.unique_slug,
    project_id: input.project_id ?? null,
  });
  const pack = getPackById(id);
  if (!pack) throw new Error("reference_pack insert did not persist");
  return pack;
}

export function updatePack(
  userId: number,
  id: string,
  updates: ReferencePackUpdates,
): ReferencePack | undefined {
  if (!hasPackPermission(userId, id, "write")) return undefined;
  const pack = getPackById(id);
  if (!pack) return undefined;

  const fields: string[] = [];
  const values: unknown[] = [];
  if (updates.display_name !== undefined) {
    if (!updates.display_name.trim()) throw badRequest("display_name cannot be empty");
    fields.push("display_name = ?");
    values.push(updates.display_name.trim());
  }
  if (updates.description !== undefined) {
    fields.push("description = ?");
    values.push(updates.description);
  }
  if (fields.length === 0) return pack;

  const db = getDb();
  (db.prepare(
    `UPDATE reference_packs SET ${fields.join(", ")}, updated_at = ? WHERE id = ?`,
  ).run as (...params: unknown[]) => unknown)(...values, nowIso(), id);
  logAudit(userId, "reference_pack.update", "reference_pack", id, {
    fields: Object.keys(updates),
  });
  return getPackById(id);
}

/**
 * Delete a pack and every attachment of it (issue #226, D-0023).
 *
 * The pack row goes first — its items cascade with it (the driver opens the
 * connection with foreign_keys=ON, measured against @db/sqlite 0.13.0) —
 * then the deleted id is stripped from the reference_pack_ids_json of every
 * scene, shot, and storyboard panel that attached it. The JSON columns carry
 * no FK, so that cleanup is explicit and runs inside the same transaction as
 * the delete. Before this fix a deleted pack left dangling ids behind, which
 * failed every later generation (expandReferencePacks throws notFound for the
 * missing pack) and made the whole attachment list unsaveable while any
 * stale id remained (validatePackAttachments 404s the list).
 */
export function deletePack(userId: number, id: string): boolean {
  // Delete follows the assets split: admin rank (project admin for project
  // packs; creator-or-admin for global packs).
  if (!hasPackPermission(userId, id, "admin")) return false;
  const db = getDb();
  let detached = { scenes: 0, shots: 0, panels: 0 };
  db.exec("BEGIN");
  try {
    (db.prepare("DELETE FROM reference_packs WHERE id = ?").run as (
      ...params: unknown[]
    ) => unknown)(id);
    detached = detachPackFromAttachments(db, id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  // The audit runs after the commit, outside the guarded block (D-0024).
  // Inside the try it sat after COMMIT, so a failing audit insert reached
  // the catch's ROLLBACK with no transaction active — measured against
  // @db/sqlite 0.13.0 that raises "cannot rollback - no transaction is
  // active" over the real error, and the already-committed delete surfaced
  // as a 500 with a phantom cause. COMMIT as the last throwable statement
  // in the try matches every other transaction block in this codebase.
  logAudit(userId, "reference_pack.delete", "reference_pack", id, {
    detached_scenes: detached.scenes,
    detached_shots: detached.shots,
    detached_panels: detached.panels,
  });
  return true;
}

/** The creative-object tables carrying a reference_pack_ids_json column. */
const ATTACHMENT_TABLES = [
  { table: "scenes", key: "scenes" },
  { table: "shots", key: "shots" },
  { table: "storyboard_panels", key: "panels" },
] as const;

/**
 * Strip a deleted pack's id from the attachment lists of every scene, shot,
 * and storyboard panel (issue #226, D-0023); called inside deletePack's
 * transaction. The LIKE prefilter matches the JSON-quoted id — pack ids are
 * crypto.randomUUID() output (hex digits and hyphens, no LIKE wildcards) —
 * and each candidate row is re-parsed, so only lists that actually carry the
 * id are rewritten. updated_at is deliberately untouched: this is
 * server-side referential cleanup, not a user edit.
 */
function detachPackFromAttachments(
  db: Database,
  packId: string,
): { scenes: number; shots: number; panels: number } {
  const counts = { scenes: 0, shots: 0, panels: 0 };
  const pattern = `%"${packId}"%`;
  for (const { table, key } of ATTACHMENT_TABLES) {
    const rows = db.prepare(
      `SELECT id, reference_pack_ids_json FROM ${table}
       WHERE reference_pack_ids_json LIKE ?`,
    ).all(pattern) as { id: string; reference_pack_ids_json: string }[];
    for (const row of rows) {
      const ids = parsePackIds(row.reference_pack_ids_json);
      if (!ids.includes(packId)) continue;
      const kept = ids.filter((entry) => entry !== packId);
      (db.prepare(
        `UPDATE ${table} SET reference_pack_ids_json = ? WHERE id = ?`,
      ).run as (...params: unknown[]) => unknown)(JSON.stringify(kept), row.id);
      counts[key]++;
    }
  }
  return counts;
}

export interface ReferencePackFilter {
  project_id?: string;
}

/**
 * Packs visible to the caller: global packs always; project packs of
 * projects the caller can read; plus any pack the caller created. With
 * `project_id` set, only that project's packs + the global ones (D-0008
 * decision 1: the list filter includes project + global).
 */
export function listPacks(userId: number, filter: ReferencePackFilter = {}): ReferencePack[] {
  const user = getUserById(userId);
  if (!user) return [];
  const isAdmin = user.role === "admin";

  const clauses: string[] = [
    `(p.project_id IS NULL OR p.created_by_user_id = ? OR EXISTS (
       SELECT 1 FROM projects pr
       WHERE pr.id = p.project_id
         AND pr.status != 'deleted'
         AND (pr.created_by_user_id = ?
           OR EXISTS (
             SELECT 1 FROM project_permissions pp
             WHERE pp.project_id = pr.id AND pp.user_id = ?
           )
         )
     ))`,
  ];
  const params: unknown[] = [userId, userId, userId];
  if (isAdmin) {
    clauses[0] = "1 = 1";
    params.length = 0;
  }
  if (filter.project_id) {
    clauses.push("(p.project_id = ? OR p.project_id IS NULL)");
    params.push(filter.project_id);
  }

  const db = getDb();
  const rows = (
    db.prepare(
      `SELECT p.* FROM reference_packs p WHERE ${clauses.join(" AND ")}
       ORDER BY p.updated_at DESC, p.id`,
    ).all as (...values: unknown[]) => unknown[]
  )(...params) as Record<string, unknown>[];
  return rows.map(rowToPack);
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

export function listPackItems(packId: string): ReferencePackItem[] {
  const rows = getDb().prepare(
    "SELECT * FROM reference_pack_items WHERE pack_id = ? ORDER BY position, id",
  ).all(packId) as unknown as Record<string, unknown>[];
  return rows.map(rowToItem);
}

export function getPackItemById(itemId: string): ReferencePackItem | undefined {
  const row = getDb().prepare("SELECT * FROM reference_pack_items WHERE id = ?").get(itemId) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToItem(row) : undefined;
}

/**
 * Validates a `reference_pack_ids` attachment value for creative objects
 * (scenes, shots, storyboard panels): an array of pack ids, each existing and
 * readable by the caller (404 otherwise, matching the pack routes'
 * existence-before-permission answer). Returns the id list, duplicates
 * collapsed in first-seen order.
 */
export function validatePackAttachments(userId: number, value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw badRequest("reference_pack_ids must be an array of pack ids");
  }
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !entry.trim()) {
      throw badRequest("reference_pack_ids entries must be non-empty strings");
    }
    const id = entry.trim();
    if (!ids.includes(id)) ids.push(id);
  }
  for (const id of ids) {
    const pack = getPackAccessible(id, userId, "read");
    if (!pack) {
      throw notFound(`Reference pack ${id} not found`);
    }
  }
  return ids;
}

/** Item plus the asset identity the pack-manager UI renders per member. */
export interface ReferencePackItemDetail extends ReferencePackItem {
  asset: {
    id: string;
    unique_slug: string;
    display_name: string;
    asset_type: string;
    status: string;
    active_version_id: string | null;
    version_number: number | null;
  };
}

export function listPackItemDetails(packId: string): ReferencePackItemDetail[] {
  const rows = getDb().prepare(
    `SELECT i.id, i.pack_id, i.asset_id, i.role, i.alias, i.position,
            a.unique_slug, a.display_name, a.asset_type, a.status,
            a.active_version_id, v.version_number
     FROM reference_pack_items i
     JOIN assets a ON a.id = i.asset_id
     LEFT JOIN asset_versions v ON v.id = a.active_version_id
     WHERE i.pack_id = ?
     ORDER BY i.position, i.id`,
  ).all(packId) as unknown as Record<string, unknown>[];
  return rows.map((row) => ({
    id: row.id as string,
    pack_id: row.pack_id as string,
    asset_id: row.asset_id as string,
    role: row.role as string,
    alias: asNullableString(row.alias),
    position: row.position as number,
    asset: {
      id: row.asset_id as string,
      unique_slug: row.unique_slug as string,
      display_name: row.display_name as string,
      asset_type: row.asset_type as string,
      status: row.status as string,
      active_version_id: asNullableString(row.active_version_id),
      version_number: row.version_number === null || row.version_number === undefined
        ? null
        : row.version_number as number,
    },
  }));
}

export function addPackItem(
  userId: number,
  packId: string,
  input: { asset_id: string; role?: unknown; alias?: unknown },
): ReferencePackItem {
  const pack = getPackById(packId);
  if (!pack) throw notFound("Reference pack not found");
  if (!hasPackPermission(userId, packId, "write")) throw forbidden();

  const role = normalizeReferenceRole(input.role);
  const asset = getAssetAccessible(input.asset_id, userId, "read");
  if (!asset) throw notFound("Asset not found");

  let alias: string | null = null;
  if (input.alias !== undefined && input.alias !== null) {
    if (typeof input.alias !== "string" || !input.alias.trim()) {
      throw badRequest("alias must be a non-empty string");
    }
    alias = input.alias.trim();
    // Alias uniqueness is per pack, case-insensitive (D-0008 decision 6):
    // the pack is the namespace for prompt-facing tags.
    const clash = getDb().prepare(
      "SELECT 1 AS x FROM reference_pack_items WHERE pack_id = ? AND lower(alias) = lower(?)",
    ).get(packId, alias) as { x: number } | undefined;
    if (clash) {
      throw conflict(`Alias '${alias}' is already used in this pack`, "alias_conflict");
    }
  }

  const db = getDb();
  const maxRow = db.prepare(
    "SELECT COALESCE(MAX(position), 0) AS max FROM reference_pack_items WHERE pack_id = ?",
  ).get(packId) as { max: number };
  const id = crypto.randomUUID();
  (db.prepare(
    `INSERT INTO reference_pack_items (id, pack_id, asset_id, role, alias, position)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run as (...params: unknown[]) => unknown)(
    id,
    packId,
    asset.id,
    role,
    alias,
    maxRow.max + 1,
  );
  logAudit(userId, "reference_pack.item.add", "reference_pack", packId, {
    item_id: id,
    asset_id: asset.id,
    role,
    alias,
  });
  const item = getPackItemById(id);
  if (!item) throw new Error("reference_pack_item insert did not persist");
  return item;
}

/**
 * Create a pack and its items as one unit (issue #221 work item 2, the bundle
 * snapshot's write side; D-0037). A mid-loop failure rolls the whole snapshot
 * back — no partially populated pack behind a 500 — mirroring the transactional
 * apply (`applyReferencePack`). The `createPack`/`addPackItem` validations and
 * audit rows run inside the transaction: on failure they roll back with it (no
 * phantom audit of a pack that never committed); on success they commit with it.
 * `COMMIT` is the last throwable statement in the try — the `deletePack` lesson:
 * a failing statement after COMMIT would hit the catch's ROLLBACK with no
 * transaction active and raise a phantom error over the real one.
 */
export function createPackWithItems(
  input: ReferencePackInput,
  userId: number,
  items: readonly { asset_id: string; role?: unknown; alias?: unknown }[],
): ReferencePack {
  const db = getDb();
  db.exec("BEGIN");
  try {
    const pack = createPack(input, userId);
    for (const item of items) {
      addPackItem(userId, pack.id, item);
    }
    db.exec("COMMIT");
    return pack;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function removePackItem(userId: number, packId: string, itemId: string): boolean {
  const pack = getPackById(packId);
  if (!pack) throw notFound("Reference pack not found");
  if (!hasPackPermission(userId, packId, "write")) throw forbidden();
  const item = getPackItemById(itemId);
  if (!item || item.pack_id !== packId) throw notFound("Pack item not found");
  const db = getDb();
  (db.prepare("DELETE FROM reference_pack_items WHERE id = ?").run as (
    ...params: unknown[]
  ) => unknown)(
    itemId,
  );
  logAudit(userId, "reference_pack.item.remove", "reference_pack", packId, {
    item_id: itemId,
  });
  return true;
}

/**
 * Move an item to `position` with swap semantics — the track reorder pattern
 * (updateTrack in db/timelines.ts): the item currently at the target position
 * moves back to this item's position. Positions are 1-based.
 */
export function reorderPackItem(
  userId: number,
  packId: string,
  itemId: string,
  position: number,
): ReferencePackItem[] {
  const pack = getPackById(packId);
  if (!pack) throw notFound("Reference pack not found");
  if (!hasPackPermission(userId, packId, "write")) throw forbidden();
  const item = getPackItemById(itemId);
  if (!item || item.pack_id !== packId) throw notFound("Pack item not found");
  if (typeof position !== "number" || !Number.isInteger(position) || position < 1) {
    throw badRequest("position must be a positive integer");
  }
  if (position === item.position) return listPackItems(packId);

  const db = getDb();
  const clash = db.prepare(
    "SELECT id FROM reference_pack_items WHERE pack_id = ? AND position = ?",
  ).get(packId, position) as { id: string } | undefined;
  if (clash) {
    // No UNIQUE constraint on position, but keep the swap atomic anyway.
    (db.prepare("UPDATE reference_pack_items SET position = -1 WHERE id = ?")
      .run as (...params: unknown[]) => unknown)(itemId);
    (db.prepare(
      "UPDATE reference_pack_items SET position = ? WHERE id = ?",
    ).run as (...params: unknown[]) => unknown)(item.position, clash.id);
  }
  (db.prepare("UPDATE reference_pack_items SET position = ? WHERE id = ?")
    .run as (...params: unknown[]) => unknown)(position, itemId);
  logAudit(userId, "reference_pack.item.reorder", "reference_pack", packId, {
    item_id: itemId,
    position,
  });
  return listPackItems(packId);
}

// ---------------------------------------------------------------------------
// Generation-side resolution (issue #218 work item 6 — used by the
// generation services; lives here so every path expands packs identically)
// ---------------------------------------------------------------------------

/** One pack item expanded for a generation job. */
export interface ResolvedPackReference {
  asset_id: string;
  asset_slug: string;
  version_number: number | null;
  role: string;
  alias: string | null;
  position: number;
}

/**
 * Expand a pack into its role-tagged references, ordered by position. The
 * caller resolves each asset's active version and applies its own permission
 * model; this function only reads the pack structure.
 */
export function resolvePackReferences(packId: string): ResolvedPackReference[] {
  const rows = getDb().prepare(
    `SELECT i.asset_id, i.role, i.alias, i.position, a.unique_slug AS asset_slug,
            v.version_number
     FROM reference_pack_items i
     JOIN assets a ON a.id = i.asset_id
     LEFT JOIN asset_versions v ON v.id = a.active_version_id
     WHERE i.pack_id = ?
     ORDER BY i.position, i.id`,
  ).all(packId) as unknown as Record<string, unknown>[];
  return rows.map((row) => ({
    asset_id: row.asset_id as string,
    asset_slug: row.asset_slug as string,
    version_number: row.version_number === null || row.version_number === undefined
      ? null
      : row.version_number as number,
    role: row.role as string,
    alias: asNullableString(row.alias),
    position: row.position as number,
  }));
}

/** Pack ids attached to a creative object row (scenes/shots/panels). */
export function parsePackIds(json: unknown): string[] {
  if (typeof json !== "string" || !json) return [];
  try {
    const value = JSON.parse(json) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((v): v is string => typeof v === "string" && v.length > 0);
  } catch {
    return [];
  }
}

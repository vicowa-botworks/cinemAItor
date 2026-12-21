-- 0034: Reference packs (issue #218, refpacks Phase 1a)
--
-- A reference pack is a named, role-tagged set of asset references that can
-- be attached once to a creative object (scene, shot, storyboard panel) and
-- reused across generations — the app-native counterpart of the BExplains
-- RefPacks "bundle" (DECISIONS/D-0008). Two tables instead of an items_json
-- column so FK integrity and the AST-015 dependency/"Used in" machinery
-- cover pack membership like every other asset usage.
--
-- reference_packs.project_id IS NULL means the pack is global (mirrors
-- assets' library_scope): any authenticated user reads it, mutations are
-- creator-or-admin. Project packs are project-permission gated.
--
-- reference_pack_items carries the per-reference role (canonical vocabulary
-- validated in app code: subject, character, item, outfit, location, style,
-- reference, motion, video, audio), the optional human alias (unique per
-- pack, case-insensitive — the pack is the namespace), and a stable 1-based
-- position that drives deterministic role-group ordering at generation time.
--
-- The creative objects the generation paths read (scenes, shots,
-- storyboard_panels) get a reference_pack_ids_json column — the app's
-- established JSON-column pattern for small id lists (scenes.audio_plan_json)
-- — holding the attached pack ids in attach order.

CREATE TABLE IF NOT EXISTS reference_packs (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  unique_slug TEXT NOT NULL,
  display_name TEXT NOT NULL,
  description TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reference_pack_items (
  id TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL REFERENCES reference_packs(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  alias TEXT,
  position INTEGER NOT NULL
);

-- Slug uniqueness is enforced in app code (409) and pinned here: packs have
-- no soft-delete status, so a plain unique index is correct (unlike assets,
-- whose partial index exists only to free deleted slugs — 0031).
CREATE UNIQUE INDEX IF NOT EXISTS idx_reference_packs_slug
  ON reference_packs(unique_slug);

CREATE INDEX IF NOT EXISTS idx_reference_packs_project
  ON reference_packs(project_id);

CREATE INDEX IF NOT EXISTS idx_reference_pack_items_pack
  ON reference_pack_items(pack_id, position);

CREATE INDEX IF NOT EXISTS idx_reference_pack_items_asset
  ON reference_pack_items(asset_id);

-- Creative-object attachment (work item 5): pack ids per scene/shot/panel,
-- identical column name on all three; NULL means "no packs attached".
ALTER TABLE scenes ADD COLUMN reference_pack_ids_json TEXT;
ALTER TABLE shots ADD COLUMN reference_pack_ids_json TEXT;
ALTER TABLE storyboard_panels ADD COLUMN reference_pack_ids_json TEXT;
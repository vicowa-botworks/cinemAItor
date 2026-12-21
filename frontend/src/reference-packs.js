/**
 * reference-packs — shared support for attaching reference packs to
 * generations (D-0008; backend db/reference_packs.ts). DOM-free; unit-tested.
 *
 * A pack expands into the same ad-hoc reference entries the picker produces
 * ({asset_id, role, alias?}), so this module mirrors the backend's item→
 * reference mapping only where the frontend needs it: deduping a pack
 * expansion against the current selection and reporting the warn-and-allow
 * overflow (D-0008 decision 5 — never a hard block).
 */

/**
 * The canonical role vocabulary, mirroring the backend's REFERENCE_ROLES
 * (backend/src/db/reference_packs.ts — the single source of truth; every
 * write boundary validates against it and 400s on anything else). A pack
 * item's role is always one of these (the backend validates on add); an
 * ad-hoc picker entry may carry none.
 */
export const REFERENCE_ROLES = Object.freeze([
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
]);

/**
 * The per-request reference cap (D-0008 decision 3). Enforced by the
 * warn-and-allow policy: the UI warns above it, generation still runs.
 */
export const MAX_REFERENCES = 15;

/**
 * Map a pack item (backend pack-item view) to an ad-hoc reference entry.
 * The role is carried over verbatim; an empty alias is omitted so the entry
 * stays minimal (the backend treats null and "" alike).
 */
export function packItemToReference(item) {
  const ref = { asset_id: item.asset_id, role: item.role };
  if (item.alias) ref.alias = item.alias;
  return ref;
}

/**
 * Expand pack items into a picker selection, deduping by asset id with
 * first-wins: the existing selection always beats pack items, and within the
 * pack items the first occurrence wins. A pack never replaces or duplicates
 * an already-selected asset. Returns the new selection plus counts so the
 * caller can report what happened.
 */
export function expandPackIntoSelection(items, existing) {
  const selection = [...(existing ?? [])];
  const seen = new Set();
  for (const ref of selection) {
    if (ref?.asset_id) seen.add(ref.asset_id);
  }
  let added = 0;
  let skipped = 0;
  for (const item of items ?? []) {
    const assetId = item?.asset_id;
    if (!assetId || seen.has(assetId)) {
      skipped += 1;
      continue;
    }
    seen.add(assetId);
    selection.push(packItemToReference(item));
    added += 1;
  }
  return { selection, added, skipped };
}

/**
 * The warn-and-allow notice (D-0008 decision 5): null while the count is
 * within the cap, otherwise a message naming the count and the cap. The UI
 * shows it but never blocks on it.
 */
export function overflowWarning(count) {
  if (!Number.isInteger(count) || count <= MAX_REFERENCES) return null;
  return `${count} references selected — above the usual ${MAX_REFERENCES}; generation will still run.`;
}

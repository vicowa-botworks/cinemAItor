// Deterministic client-side compilation of the picker's role-tagged
// references into the label map shown next to the prompt (issue #220, work
// item 3, D-0021). DOM-free; unit-tested in frontend/tests/reference-manifest.test.js.
//
// A pure mirror of the backend's compilation service
// (backend/src/services/reference_compilation.ts, D-0019): the same role-label
// families, the same independent per-family counters, the same presentation
// order (images → videos → audio, stable within a kind — #218's job-input
// ordering), and the same alias-when-present identity (D-0008 decision 3).
// The server-compiled manifest stays authoritative for the LLM assist
// injection (D-0020); this module only feeds the read-only UI display.
//
// Known divergence (documented in D-0021): the backend derives a reference's
// media kind from the resolved version's MIME type; this mirror derives it
// from the asset type family (IMAGE/VIDEO/AUDIO_ASSET_TYPES). The picker only
// offers those families, so the two agree for every reference the picker can
// select.

import {
  AUDIO_ASSET_TYPES,
  IMAGE_ASSET_TYPES,
  VIDEO_ASSET_TYPES,
} from "./components/asset-generation.js";

/**
 * The seven content roles and their role-label noun — mirrors the backend's
 * ROLE_LABELS (reference_compilation.ts). Pinned against the backend taxonomy
 * in the unit tests.
 */
export const ROLE_LABELS = Object.freeze({
  subject: "Subject",
  character: "Character",
  item: "Item",
  outfit: "Outfit",
  location: "Location",
  style: "Style",
  motion: "Motion",
});

/**
 * The three source roles — no role label; their taxonomy expression is the
 * media-kind slot. Mirrors the backend's SOURCE_ROLES.
 */
export const SOURCE_ROLES = Object.freeze(["reference", "video", "audio"]);

/** Media kind → slot noun — mirrors the backend's SLOT_LABELS. */
export const SLOT_LABELS = Object.freeze({
  image: "Picture",
  video: "Video",
  audio: "Audio",
});

/** Presentation order of the job inputs (images → videos → audio), #218. */
const MEDIA_KIND_RANK = Object.freeze({ image: 0, video: 1, audio: 2 });

/**
 * The media kind an asset type belongs to, or null when the type is not
 * referenceable media. Mirrors the picker's candidate families.
 */
export function mediaKindForAssetType(assetType) {
  if (IMAGE_ASSET_TYPES.includes(assetType)) return "image";
  if (VIDEO_ASSET_TYPES.includes(assetType)) return "video";
  if (AUDIO_ASSET_TYPES.includes(assetType)) return "audio";
  return null;
}

function mediaRank(kind) {
  if (!kind) return 3;
  return MEDIA_KIND_RANK[kind] ?? 3;
}

/**
 * Compile the picker selection into the label-map entries, in the manifest's
 * presentation order.
 *
 * @param selection the picker's change payload: [{ asset_id, role?, alias?,
 *   version_number? }] — untagged entries are not part of the manifest
 *   (D-0020) and are excluded here too.
 * @param assets Map of asset_id → resolved metadata { unique_slug?,
 *   asset_type? }, or null when the asset could not be resolved. Entries
 *   missing from the map degrade to an @asset-id label with no media kind.
 * @returns {{ entries: Array, visible: boolean }} — entries carry position,
 *   role, label ("<Character 1>" | null), slot ("<Picture 1>" | null), key
 *   (alias-when-present else slug), slug, alias, version_number, media_kind;
 *   visible is false when no role-tagged entry survives (the UI hides the map).
 */
export function compileReferenceLabelMap(selection, assets) {
  const list = Array.isArray(selection) ? selection : [];
  const lookup = assets instanceof Map ? assets : new Map();

  // Dedupe by asset id, first-wins — the same rule composeGenerationReferences
  // applies before the manifest filter, so a duplicate never renumbers a family.
  const seen = new Set();
  const tagged = [];
  for (const [order, ref] of list.entries()) {
    const assetId = ref?.asset_id;
    if (!assetId || seen.has(assetId)) continue;
    seen.add(assetId);
    const role = typeof ref.role === "string" ? ref.role : "";
    // Untagged entries carry no label (D-0020). An unknown role cannot reach
    // here — the picker's select is vocabulary-bound and pack items are
    // server-validated against REFERENCE_ROLES — so it is skipped defensively
    // rather than labeled with a family the backend would reject.
    if (!ROLE_LABELS[role] && !SOURCE_ROLES.includes(role)) continue;
    tagged.push({ ref, order, assetId, role });
  }

  // Stable presentation sort: media kind rank first, selection order within a
  // kind (the same canonicalization the backend compiles against).
  tagged.sort((a, b) => {
    const ka = mediaKindForAssetType(lookup.get(a.assetId)?.asset_type);
    const kb = mediaKindForAssetType(lookup.get(b.assetId)?.asset_type);
    return mediaRank(ka) - mediaRank(kb) || a.order - b.order;
  });

  const counters = new Map();
  const nextIn = (family) => {
    const n = (counters.get(family) ?? 0) + 1;
    counters.set(family, n);
    return n;
  };

  const entries = tagged.map(({ ref, assetId, role }, index) => {
    const meta = lookup.get(assetId) ?? null;
    const mediaKind = mediaKindForAssetType(meta?.asset_type);
    const slug = meta?.unique_slug || assetId;
    const alias = typeof ref.alias === "string" && ref.alias ? ref.alias : null;
    const version = Number.isInteger(ref.version_number) && ref.version_number > 0
      ? ref.version_number
      : null;
    return {
      position: index + 1,
      asset_id: assetId,
      role,
      alias,
      slug,
      media_kind: mediaKind,
      version_number: version,
      label: ROLE_LABELS[role] ? `<${ROLE_LABELS[role]} ${nextIn(`role:${role}`)}>` : null,
      slot: mediaKind && SLOT_LABELS[mediaKind]
        ? `<${SLOT_LABELS[mediaKind]} ${nextIn(`slot:${mediaKind}`)}>`
        : null,
      key: alias || slug,
    };
  });

  return { entries, visible: entries.length > 0 };
}

/**
 * The tag a label-map chip renders for one compiled entry (#234). Resolution
 * order: the role label ("<Character 1>"), then the media slot ("<Picture 1>").
 * Both are null only for a source role whose asset metadata could not be
 * resolved — the fetch failed or the asset was deleted after selection (the
 * picker only offers image/video/audio families, so a resolved asset always
 * carries a media kind) — and the chip then carries the explicit "unresolved"
 * marker instead of the empty span the old label/slot ternary rendered.
 *
 * @param entry one entry of compileReferenceLabelMap's result
 * @returns {{ text: string, unresolved: boolean }}
 */
export function chipTagFor(entry) {
  if (entry?.label) return { text: entry.label, unresolved: false };
  if (entry?.slot) return { text: entry.slot, unresolved: false };
  return { text: "unresolved", unresolved: true };
}

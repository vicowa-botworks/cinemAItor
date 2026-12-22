import { describe, it } from "jsr:@std/testing/bdd";
import { assertEquals } from "jsr:@std/assert";
import {
  chipTagFor,
  compileReferenceLabelMap,
  mediaKindForAssetType,
  ROLE_LABELS,
  SLOT_LABELS,
  SOURCE_ROLES,
} from "../src/reference-manifest.js";

/** Resolve helper: id → metadata map for the compiler's second argument. */
function assetsOf(...specs) {
  const map = new Map();
  for (const [id, unique_slug, asset_type] of specs) {
    map.set(id, { unique_slug, asset_type });
  }
  return map;
}

describe("taxonomy mirror (D-0019)", () => {
  it("role labels match the backend taxonomy exactly", () => {
    assertEquals(ROLE_LABELS, {
      subject: "Subject",
      character: "Character",
      item: "Item",
      outfit: "Outfit",
      location: "Location",
      style: "Style",
      motion: "Motion",
    });
  });

  it("source roles and slot nouns match the backend taxonomy exactly", () => {
    assertEquals(SOURCE_ROLES, ["reference", "video", "audio"]);
    assertEquals(SLOT_LABELS, {
      image: "Picture",
      video: "Video",
      audio: "Audio",
    });
  });

  it("maps asset type families to media kinds", () => {
    assertEquals(mediaKindForAssetType("image"), "image");
    assertEquals(mediaKindForAssetType("character"), "image");
    assertEquals(mediaKindForAssetType("prop"), "image");
    assertEquals(mediaKindForAssetType("video"), "video");
    assertEquals(mediaKindForAssetType("audio"), "audio");
    assertEquals(mediaKindForAssetType("voiceover"), "audio");
    assertEquals(mediaKindForAssetType("subtitle"), null);
    assertEquals(mediaKindForAssetType(undefined), null);
  });
});

describe("compileReferenceLabelMap", () => {
  it("numbers role labels with independent per-role counters", () => {
    const assets = assetsOf(
      ["c1", "mai", "image"],
      ["l1", "dock", "image"],
      ["c2", "keiji", "image"],
    );
    const { entries } = compileReferenceLabelMap(
      [
        { asset_id: "c1", role: "character" },
        { asset_id: "l1", role: "location" },
        { asset_id: "c2", role: "character" },
      ],
      assets,
    );
    assertEquals(
      entries.map((e) => e.label),
      ["<Character 1>", "<Location 1>", "<Character 2>"],
    );
  });

  it("gives source roles a media slot and no role label", () => {
    const assets = assetsOf(["v1", "intro-clip", "video"]);
    const { entries } = compileReferenceLabelMap(
      [{ asset_id: "v1", role: "video" }],
      assets,
    );
    assertEquals(entries.length, 1);
    assertEquals(entries[0].label, null);
    assertEquals(entries[0].slot, "<Video 1>");
  });

  it("orders images → videos → audio, stable within a kind by selection order", () => {
    const assets = assetsOf(
      ["a1", "song", "audio"],
      ["a2", "clip", "video"],
      ["a3", "hero", "image"],
      ["a4", "alley", "image"],
    );
    const { entries } = compileReferenceLabelMap(
      [
        { asset_id: "a1", role: "audio" },
        { asset_id: "a2", role: "video" },
        { asset_id: "a3", role: "character" },
        { asset_id: "a4", role: "location" },
      ],
      assets,
    );
    assertEquals(
      entries.map((e) => e.slug),
      ["hero", "alley", "clip", "song"],
    );
    // Slot families number independently in the same presentation order.
    assertEquals(
      entries.map((e) => e.slot),
      ["<Picture 1>", "<Picture 2>", "<Video 1>", "<Audio 1>"],
    );
  });

  it("binds the alias-when-present identity and carries the alias", () => {
    const assets = assetsOf(["c1", "mai", "image"]);
    const { entries } = compileReferenceLabelMap(
      [{ asset_id: "c1", role: "character", alias: "Mai" }],
      assets,
    );
    assertEquals(entries[0].key, "Mai");
    assertEquals(entries[0].alias, "Mai");
    assertEquals(entries[0].slug, "mai");
  });

  it("falls back to the slug identity without an alias", () => {
    const assets = assetsOf(["c1", "mai", "image"]);
    const { entries } = compileReferenceLabelMap(
      [{ asset_id: "c1", role: "character" }],
      assets,
    );
    assertEquals(entries[0].key, "mai");
    assertEquals(entries[0].alias, null);
  });

  it("keeps a positive-integer version pin and drops junk ones", () => {
    const assets = assetsOf(["c1", "mai", "image"]);
    const { entries } = compileReferenceLabelMap(
      [
        { asset_id: "c1", role: "character", version_number: 3 },
        { asset_id: "c1", role: "character", version_number: 0 },
      ],
      assets,
    );
    // First-wins dedupe: the second occurrence never reaches compilation.
    assertEquals(entries.length, 1);
    assertEquals(entries[0].version_number, 3);

    const loose = compileReferenceLabelMap(
      [{ asset_id: "c1", role: "character", version_number: -2 }],
      assets,
    );
    assertEquals(loose.entries[0].version_number, null);
  });

  it("dedupes by asset id first-wins across the whole selection", () => {
    const assets = assetsOf(["c1", "mai", "image"]);
    const { entries } = compileReferenceLabelMap(
      [
        { asset_id: "c1" }, // untagged first occurrence wins the slot
        { asset_id: "c1", role: "character" }, // duplicate — excluded
      ],
      assets,
    );
    // The winning (untagged) occurrence is not part of the manifest, so the
    // map stays empty rather than relabeling the duplicate.
    assertEquals(entries.length, 0);
  });

  it("excludes untagged and unknown-role entries", () => {
    const assets = assetsOf(["c1", "mai", "image"], ["x1", "misc", "image"]);
    const { entries, visible } = compileReferenceLabelMap(
      [
        { asset_id: "c1" },
        { asset_id: "x1", role: "wizard" },
      ],
      assets,
    );
    assertEquals(entries.length, 0);
    assertEquals(visible, false);
  });

  it("compiles an empty selection to an invisible map", () => {
    const { entries, visible } = compileReferenceLabelMap([], new Map());
    assertEquals(entries, []);
    assertEquals(visible, false);
    assertEquals(compileReferenceLabelMap(undefined, undefined).visible, false);
  });

  it("sorts unknown media kinds last with no slot", () => {
    const assets = assetsOf(
      ["s1", "notes", "subtitle"], // not a referenceable media family
      ["i1", "hero", "image"],
    );
    const { entries } = compileReferenceLabelMap(
      [
        { asset_id: "s1", role: "item" },
        { asset_id: "i1", role: "character" },
      ],
      assets,
    );
    assertEquals(
      entries.map((e) => e.slug),
      ["hero", "notes"],
    );
    assertEquals(entries[0].slot, "<Picture 1>");
    assertEquals(entries[1].media_kind, null);
    assertEquals(entries[1].slot, null);
  });

  it("degrades an unresolved asset to an @asset-id label with no media kind", () => {
    const { entries } = compileReferenceLabelMap(
      [{ asset_id: "gone", role: "character" }],
      new Map(), // nothing resolved
    );
    assertEquals(entries.length, 1);
    assertEquals(entries[0].slug, "gone");
    assertEquals(entries[0].label, "<Character 1>");
    assertEquals(entries[0].media_kind, null);
    assertEquals(entries[0].slot, null);
  });

  it("leaves both label and slot null for a source role with unresolved metadata (#234)", () => {
    // The both-null shape the chip's degradation branch keys on: a source role
    // (no role label by design) whose asset metadata fetch failed or whose
    // asset was deleted — the slot needs a media kind, the kind needs metadata.
    const { entries } = compileReferenceLabelMap(
      [{ asset_id: "gone", role: "reference" }],
      new Map(), // nothing resolved
    );
    assertEquals(entries.length, 1);
    assertEquals(entries[0].label, null);
    assertEquals(entries[0].slot, null);
    assertEquals(entries[0].slug, "gone");
  });
});

describe("chipTagFor (#234)", () => {
  it("prefers the role label", () => {
    assertEquals(
      chipTagFor({ label: "<Character 1>", slot: "<Picture 1>" }),
      { text: "<Character 1>", unresolved: false },
    );
  });

  it("falls back to the media slot for source roles with resolved metadata", () => {
    assertEquals(
      chipTagFor({ label: null, slot: "<Picture 1>" }),
      { text: "<Picture 1>", unresolved: false },
    );
  });

  it("renders the explicit unresolved marker when neither resolved", () => {
    assertEquals(chipTagFor({ label: null, slot: null }), {
      text: "unresolved",
      unresolved: true,
    });
  });

  it("degrades a missing entry to the marker rather than an empty tag", () => {
    assertEquals(chipTagFor(undefined), {
      text: "unresolved",
      unresolved: true,
    });
  });
});

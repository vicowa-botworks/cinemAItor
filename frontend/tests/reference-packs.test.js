import { describe, it } from "jsr:@std/testing/bdd";
import { assertEquals } from "jsr:@std/assert";
import {
  expandPackIntoSelection,
  MAX_REFERENCES,
  overflowWarning,
  packItemToReference,
  REFERENCE_ROLES,
} from "../src/reference-packs.js";

describe("REFERENCE_ROLES", () => {
  it("mirrors the backend vocabulary exactly", () => {
    assertEquals(REFERENCE_ROLES, [
      "style",
      "pose",
      "depth",
      "camera",
      "character_reference",
      "motion_reference",
      "background_plate",
      "lighting_reference",
      "composition_reference",
      "first_frame",
    ]);
  });
});

describe("packItemToReference", () => {
  it("maps a full item to a reference entry", () => {
    const ref = packItemToReference({
      asset_id: "a1",
      role: "style",
      alias: "hero",
    });
    assertEquals(ref, { asset_id: "a1", role: "style", alias: "hero" });
  });

  it("omits an empty alias so the entry stays minimal", () => {
    const ref = packItemToReference({
      asset_id: "a1",
      role: "pose",
      alias: "",
    });
    assertEquals(ref, { asset_id: "a1", role: "pose" });
    assertEquals("alias" in ref, false);
  });
});

describe("expandPackIntoSelection", () => {
  it("appends unseen items in pack order", () => {
    const { selection, added, skipped } = expandPackIntoSelection(
      [
        { asset_id: "a1", role: "style", alias: null },
        { asset_id: "a2", role: "pose", alias: "x" },
      ],
      [],
    );
    assertEquals(added, 2);
    assertEquals(skipped, 0);
    assertEquals(selection, [
      { asset_id: "a1", role: "style" },
      { asset_id: "a2", role: "pose", alias: "x" },
    ]);
  });

  it("leaves the existing selection untouched and does not mutate it", () => {
    const existing = [{ asset_id: "a1", role: "camera" }];
    const { selection } = expandPackIntoSelection(
      [{ asset_id: "a2", role: "depth" }],
      existing,
    );
    assertEquals(existing, [{ asset_id: "a1", role: "camera" }]);
    assertEquals(selection.length, 2);
  });

  it("skips items already selected (existing beats pack, first-wins)", () => {
    const existing = [{ asset_id: "a1", role: "style" }];
    const { selection, added, skipped } = expandPackIntoSelection(
      [
        { asset_id: "a1", role: "pose", alias: "dup-of-existing" },
        { asset_id: "a2", role: "depth" },
      ],
      existing,
    );
    assertEquals(added, 1);
    assertEquals(skipped, 1);
    // The existing entry keeps its role/alias — the pack never overwrites.
    assertEquals(selection[0], { asset_id: "a1", role: "style" });
    assertEquals(selection[1], { asset_id: "a2", role: "depth" });
  });

  it("dedupes within the pack items themselves (first wins)", () => {
    const { selection, added, skipped } = expandPackIntoSelection(
      [
        { asset_id: "a1", role: "style" },
        { asset_id: "a1", role: "pose", alias: "later" },
        { asset_id: "a2", role: "depth" },
      ],
      [],
    );
    assertEquals(added, 2);
    assertEquals(skipped, 1);
    assertEquals(selection[0], { asset_id: "a1", role: "style" });
    assertEquals(selection.length, 2);
  });

  it("tolerates missing/empty inputs", () => {
    assertEquals(expandPackIntoSelection(null, null).added, 0);
    assertEquals(expandPackIntoSelection(null, null).skipped, 0);
    assertEquals(expandPackIntoSelection([], undefined).selection, []);
    // An item without an asset id can never be added.
    const { added, skipped } = expandPackIntoSelection([{ role: "style" }], []);
    assertEquals(added, 0);
    assertEquals(skipped, 1);
  });
});

describe("overflowWarning", () => {
  it("is silent at and below the cap", () => {
    assertEquals(overflowWarning(0), null);
    assertEquals(overflowWarning(MAX_REFERENCES), null);
  });

  it("names the count and the cap above it", () => {
    const warning = overflowWarning(MAX_REFERENCES + 1);
    assertEquals(typeof warning, "string");
    assertEquals(warning.includes(String(MAX_REFERENCES + 1)), true);
    assertEquals(warning.includes(String(MAX_REFERENCES)), true);
  });

  it("ignores non-integer counts", () => {
    assertEquals(overflowWarning(NaN), null);
    assertEquals(overflowWarning(undefined), null);
  });
});

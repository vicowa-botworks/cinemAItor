import { describe, it } from "@std/testing/bdd";
import { assertEquals, assertThrows } from "@std/assert";
import { REFERENCE_ROLES } from "../src/db/reference_packs.ts";
import {
  compileReferenceManifest,
  type ReferenceManifestInput,
} from "../src/services/reference_compilation.ts";

function input(overrides: Partial<ReferenceManifestInput> = {}): ReferenceManifestInput {
  return {
    slug: "asset",
    role: "character",
    media_kind: "image",
    version_number: 1,
    ...overrides,
  };
}

describe("reference compilation (pure)", () => {
  it("numbers role labels in role-group order with independent per-role counters", () => {
    const manifest = compileReferenceManifest([
      input({ slug: "mai", role: "character" }),
      input({ slug: "lighthouse", role: "location" }),
      input({ slug: "mai_closeup", role: "character" }),
      input({ slug: "jacket", role: "item" }),
    ]);
    assertEquals(
      manifest.entries.map((e) => [e.slug, e.label]),
      [
        ["mai", "<Character 1>"],
        ["lighthouse", "<Location 1>"],
        ["mai_closeup", "<Character 2>"],
        ["jacket", "<Item 1>"],
      ],
    );
  });

  it("sorts into presentation order (images → videos → audio), stable within a kind", () => {
    const manifest = compileReferenceManifest([
      input({ slug: "theme", role: "audio", media_kind: "audio" }),
      input({ slug: "hero", role: "character" }),
      input({ slug: "intro", role: "video", media_kind: "video" }),
      input({ slug: "hero_alt", role: "character" }),
    ]);
    assertEquals(
      manifest.entries.map((e) => [e.slug, e.slot]),
      [
        ["hero", "<Picture 1>"],
        ["hero_alt", "<Picture 2>"],
        ["intro", "<Video 1>"],
        ["theme", "<Audio 1>"],
      ],
    );
    // Role-label counters follow presentation order too.
    assertEquals(
      manifest.entries.filter((e) => e.role === "character").map((e) => e.label),
      ["<Character 1>", "<Character 2>"],
    );
  });

  it("cross-kind input permutations that keep the within-kind order compile identically", () => {
    const refs = [
      input({ slug: "hero", role: "character" }),
      input({ slug: "intro", role: "video", media_kind: "video" }),
      input({ slug: "theme", role: "audio", media_kind: "audio" }),
    ];
    const a = compileReferenceManifest(refs);
    const b = compileReferenceManifest([refs[2], refs[0], refs[1]]);
    assertEquals(b.text, a.text);
    assertEquals(b.entries, a.entries);
  });

  it("is deterministic: the same inputs compile to a byte-identical manifest", () => {
    const refs = [
      input({ slug: "mai", role: "character", alias: "Mai" }),
      input({ slug: "lighthouse", role: "location" }),
      input({ slug: "motion_ref", role: "motion", media_kind: "video" }),
    ];
    assertEquals(compileReferenceManifest(refs).text, compileReferenceManifest(refs).text);
  });

  it("binds alias-when-present else slug, and renders the pinned version", () => {
    const manifest = compileReferenceManifest([
      input({ slug: "mai", role: "character", alias: "Mai", version_number: 3 }),
      input({ slug: "lighthouse", role: "location" }),
    ]);
    assertEquals(manifest.entries.map((e) => e.key), ["Mai", "lighthouse"]);
    assertEquals(manifest.entries[0].version_number, 3);
    assertEquals(
      manifest.text.includes('- <Character 1> = asset `mai:v3` (alias "Mai")'),
      true,
    );
  });

  it("gives source roles no role label but a media slot", () => {
    const manifest = compileReferenceManifest([
      input({ slug: "anchor", role: "reference", version_number: null }),
      input({ slug: "intro", role: "video", media_kind: "video", version_number: null }),
      input({ slug: "theme", role: "audio", media_kind: "audio", version_number: null }),
    ]);
    assertEquals(manifest.entries.map((e) => e.label), [null, null, null]);
    assertEquals(
      manifest.entries.map((e) => e.slot),
      ["<Picture 1>", "<Video 1>", "<Audio 1>"],
    );
    assertEquals(
      manifest.text.includes("- asset `intro` — role: video, slot: <Video 1>"),
      true,
    );
  });

  it("labels the subject role with the native <Subject n> family", () => {
    const manifest = compileReferenceManifest([
      input({ slug: "face", role: "subject" }),
      input({ slug: "face_back", role: "subject" }),
    ]);
    assertEquals(manifest.entries.map((e) => e.label), ["<Subject 1>", "<Subject 2>"]);
  });

  it("omits the slot for an unknown media kind and sorts it last", () => {
    const manifest = compileReferenceManifest([
      input({ slug: "mystery", role: "character", media_kind: null }),
      input({ slug: "hero", role: "character" }),
    ]);
    assertEquals(manifest.entries.map((e) => e.slug), ["hero", "mystery"]);
    assertEquals(manifest.entries[1].slot, null);
    // Counters follow presentation order: the media-less entry sorts last.
    assertEquals(manifest.entries[0].label, "<Character 1>");
    assertEquals(manifest.entries[1].label, "<Character 2>");
  });

  it("compiles empty input to an empty manifest (zero-change contract)", () => {
    const manifest = compileReferenceManifest([]);
    assertEquals(manifest.entries, []);
    assertEquals(manifest.text, "");
  });

  it("throws on an unknown role or an empty slug (programmer errors)", () => {
    assertThrows(
      () => compileReferenceManifest([input({ role: "bogus" })]),
      Error,
      'unknown role "bogus"',
    );
    assertThrows(
      () => compileReferenceManifest([input({ slug: "" })]),
      Error,
      "non-empty slug",
    );
  });

  it("knows exactly the REFERENCE_ROLES vocabulary (drift pin)", () => {
    // Every canonical role must compile without throwing; anything outside
    // the vocabulary must throw. If a role is added to REFERENCE_ROLES
    // without a manifest mapping, this test fails.
    for (const role of REFERENCE_ROLES) {
      compileReferenceManifest([input({ slug: "x", role })]);
    }
    assertThrows(
      () => compileReferenceManifest([input({ role: "video_clip" })]),
      Error,
      "unknown role",
    );
  });
});

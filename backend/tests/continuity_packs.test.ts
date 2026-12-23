// Pack-aware continuity findings (issue #221 work item 3): one test per new
// finding class plus the no-finding control. The pure analyzer needs no DB, so
// these construct ContinuityInput directly. The control pins the acceptance
// criterion: a pack-less project produces a byte-identical report (the new
// rules are gated on `packs` being present and on the object attaching a pack).
import { describe, it } from "@std/testing/bdd";
import { assertEquals } from "@std/assert";
import {
  analyzeContinuity,
  type ContinuityInput,
  type ContinuityIssue,
  type ContinuityPackRow,
  type ContinuitySceneRow,
  type ContinuityShotRow,
} from "../src/services/continuity.ts";

function pack(id: string, items: ContinuityPackRow["items"]): ContinuityPackRow {
  return { id, display_name: `Pack ${id}`, items };
}

function scene(overrides: Partial<ContinuitySceneRow> = {}): ContinuitySceneRow {
  return { id: "scene-a", name: "Scene A", target_duration: null, ...overrides };
}

function shot(overrides: Partial<ContinuityShotRow> = {}): ContinuityShotRow {
  return {
    id: "shot-1",
    scene_id: "scene-a",
    shot_order: 1,
    name: null,
    duration: null,
    prompt_created_at: null,
    clip_created_at: null,
    ...overrides,
  };
}

function rules(issues: ContinuityIssue[]): string[] {
  return issues.map((i) => i.rule);
}

describe("continuity pack-aware findings (pure)", () => {
  it("control: a pack-less project reports nothing (byte-identical)", () => {
    const input: ContinuityInput = {
      panels: [],
      scenes: [scene()],
      shots: [shot()],
    };
    assertEquals(analyzeContinuity(input), []);
  });

  it("cast-no-character: a shot whose scene cast has no character reference warns", () => {
    const input: ContinuityInput = {
      panels: [],
      scenes: [scene({ pack_ids: ["pack-props"] })],
      shots: [shot()],
      packs: {
        "pack-props": pack("pack-props", [
          { asset_id: "a1", role: "item", asset_missing: false },
          { asset_id: "a2", role: "location", asset_missing: false },
        ]),
      },
    };
    const issues = analyzeContinuity(input);
    assertEquals(rules(issues), ["cast-no-character"]);
    assertEquals(issues[0].object_type, "shot");
    assertEquals(issues[0].severity, "warning");
  });

  it("cast-no-character: the shot's own packs override the scene's (inheritance)", () => {
    // Shot carries a character-role pack of its own; the scene's pack has none.
    // The effective set is the shot's, so no finding.
    const input: ContinuityInput = {
      panels: [],
      scenes: [scene({ pack_ids: ["pack-props"] })],
      shots: [shot({ pack_ids: ["pack-cast"] })],
      packs: {
        "pack-props": pack("pack-props", [
          { asset_id: "a1", role: "item", asset_missing: false },
        ]),
        "pack-cast": pack("pack-cast", [
          { asset_id: "a2", role: "character", asset_missing: false },
        ]),
      },
    };
    assertEquals(rules(analyzeContinuity(input)), []);
  });

  it("cast-no-character: a character-role reference suppresses the finding", () => {
    const input: ContinuityInput = {
      panels: [],
      scenes: [scene({ pack_ids: ["pack-cast"] })],
      shots: [shot()],
      packs: {
        "pack-cast": pack("pack-cast", [
          { asset_id: "a1", role: "character", asset_missing: false },
          { asset_id: "a2", role: "item", asset_missing: false },
        ]),
      },
    };
    assertEquals(rules(analyzeContinuity(input)), []);
  });

  it("dangling-pack-item: a deleted asset in an attached pack is an error", () => {
    const input: ContinuityInput = {
      panels: [],
      scenes: [scene({ pack_ids: ["pack-cast"] })],
      shots: [],
      packs: {
        "pack-cast": pack("pack-cast", [
          { asset_id: "a1", role: "character", asset_missing: false },
          { asset_id: "gone", role: "item", asset_missing: true },
        ]),
      },
    };
    const issues = analyzeContinuity(input);
    assertEquals(rules(issues), ["dangling-pack-item"]);
    assertEquals(issues[0].object_type, "scene");
    assertEquals(issues[0].severity, "error");
  });

  it("dangling-pack-item: a live asset produces no finding", () => {
    const input: ContinuityInput = {
      panels: [],
      scenes: [scene({ pack_ids: ["pack-cast"] })],
      shots: [],
      packs: {
        "pack-cast": pack("pack-cast", [
          { asset_id: "a1", role: "character", asset_missing: false },
        ]),
      },
    };
    assertEquals(rules(analyzeContinuity(input)), []);
  });

  it("pack-kind-mismatch: an audio-only pack on an image-kind scene warns", () => {
    const input: ContinuityInput = {
      panels: [],
      scenes: [scene({ pack_ids: ["pack-audio"], generation_kinds: ["image"] })],
      shots: [],
      packs: {
        "pack-audio": pack("pack-audio", [
          { asset_id: "a1", role: "audio", asset_missing: false },
        ]),
      },
    };
    const issues = analyzeContinuity(input);
    assertEquals(rules(issues), ["pack-kind-mismatch"]);
    assertEquals(issues[0].object_type, "scene");
    assertEquals(issues[0].severity, "warning");
  });

  it("pack-kind-mismatch: a fitting pack kind on the scene's task kinds is silent", () => {
    const input: ContinuityInput = {
      panels: [],
      scenes: [scene({ pack_ids: ["pack-image"], generation_kinds: ["image", "video"] })],
      shots: [],
      packs: {
        "pack-image": pack("pack-image", [
          { asset_id: "a1", role: "character", asset_missing: false },
        ]),
      },
    };
    assertEquals(rules(analyzeContinuity(input)), []);
  });

  it("pack-kind-mismatch: no generation-task signal skips the rule", () => {
    const input: ContinuityInput = {
      panels: [],
      scenes: [scene({ pack_ids: ["pack-audio"] })],
      shots: [],
      packs: {
        "pack-audio": pack("pack-audio", [
          { asset_id: "a1", role: "audio", asset_missing: false },
        ]),
      },
    };
    assertEquals(rules(analyzeContinuity(input)), []);
  });

  it("motion and video roles count as video kind", () => {
    const input: ContinuityInput = {
      panels: [],
      scenes: [scene({ pack_ids: ["pack-motion"], generation_kinds: ["video"] })],
      shots: [],
      packs: {
        "pack-motion": pack("pack-motion", [
          { asset_id: "a1", role: "motion", asset_missing: false },
        ]),
      },
    };
    assertEquals(rules(analyzeContinuity(input)), []);
  });
});

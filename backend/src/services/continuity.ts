// Continuity analyzer (MS-8) — pure, deterministic rules over a project's
// creative objects (storyboard panels, scenes, shots). No DB, no DOM: the
// route layers a loader (loadProjectContinuityInput) on top, so every rule is
// unit-testable against plain rows.

export type ContinuitySeverity = "error" | "warning" | "info";

export interface ContinuityPanelRow {
  id: string;
  storyboard_name: string;
  panel_order: number;
  time_of_day: string | null;
  lighting: string | null;
  linked_scene_id: string | null;
  linked_shot_id: string | null;
  prompt_created_at: string | null;
  clip_created_at: string | null;
  // Pack awareness (issue #221 work item 3), optional — see ContinuitySceneRow.
  pack_ids?: string[];
}

export interface ContinuitySceneRow {
  id: string;
  name: string;
  target_duration: number | null;
  // Pack awareness (issue #221 work item 3). OPTIONAL so a pack-less project
  // produces a byte-identical report: every pack rule below is gated on the
  // field being present and non-empty.
  pack_ids?: string[];
  /**
   * Media kinds the scene's generation task consumes (image/video/audio).
   * Derived by the loader from the scene's non-pack references; when absent
   * the scene has no generation-task signal and the kind-fit rule skips it.
   */
  generation_kinds?: string[];
}

export interface ContinuityShotRow {
  id: string;
  scene_id: string;
  shot_order: number;
  name: string | null;
  duration: number | null;
  prompt_created_at: string | null;
  clip_created_at: string | null;
  // Pack awareness (issue #221 work item 3), optional — see ContinuitySceneRow.
  pack_ids?: string[];
}

/** One pack item as the pack-aware rules see it (issue #221 work item 3). */
export interface ContinuityPackItemRow {
  asset_id: string;
  role: string;
  /** True when the item's asset was deleted (soft-delete) or is gone. */
  asset_missing: boolean;
}

export interface ContinuityPackRow {
  id: string;
  display_name: string;
  items: ContinuityPackItemRow[];
}

export interface ContinuityInput {
  panels: ContinuityPanelRow[];
  scenes: ContinuitySceneRow[];
  shots: ContinuityShotRow[];
  /** Pack data keyed by pack id; absent in a pack-less project (byte-identical report). */
  packs?: Record<string, ContinuityPackRow>;
}

export interface ContinuityIssue {
  rule: string;
  severity: ContinuitySeverity;
  object_type: "panel" | "scene" | "shot";
  object_id: string;
  object_label: string;
  message: string;
}

export const CONTINUITY_RULES = [
  {
    id: "panel-link-mismatch",
    severity: "error",
    description: "Panel links reference a missing or foreign shot/scene",
  },
  {
    id: "time-of-day-jump",
    severity: "warning",
    description: "Panels in one scene declare different times of day",
  },
  {
    id: "lighting-conflict",
    severity: "warning",
    description: "Panels in one scene declare conflicting lighting",
  },
  {
    id: "stale-clip",
    severity: "warning",
    description: "Generated clip predates the current prompt version",
  },
  {
    id: "duration-mismatch",
    severity: "warning",
    description: "Scene target duration and shot durations disagree",
  },
  {
    id: "unlinked-panel",
    severity: "info",
    description: "Panel is linked to a scene but not to one of its shots",
  },
  {
    id: "cast-no-character",
    severity: "warning",
    description: "A shot's reference packs carry no character-role reference",
  },
  {
    id: "dangling-pack-item",
    severity: "error",
    description: "Pack item references a deleted or missing asset",
  },
  {
    id: "pack-kind-mismatch",
    severity: "warning",
    description: "Attached pack's media kinds do not fit the scene's generation task kinds",
  },
] as const;

const SEVERITY_RANK: Record<ContinuitySeverity, number> = { error: 0, warning: 1, info: 2 };

function panelLabel(panel: ContinuityPanelRow): string {
  return `${panel.storyboard_name} · panel ${panel.panel_order}`;
}

function shotLabel(shot: ContinuityShotRow, scenes: ContinuitySceneRow[]): string {
  const scene = scenes.find((s) => s.id === shot.scene_id);
  const prefix = scene ? scene.name : shot.scene_id;
  return shot.name ? `${prefix} · ${shot.name}` : `${prefix} · shot ${shot.shot_order}`;
}

function valuesCount(values: string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([value, count]) => `${value} (${count})`)
    .join(", ");
}

/** Stale when the current prompt version was created after the clip. */
function isStale(promptCreatedAt: string | null, clipCreatedAt: string | null): boolean {
  if (!promptCreatedAt || !clipCreatedAt) return false;
  // Both are ISO-8601 UTC strings; lexicographic order is chronological.
  return promptCreatedAt > clipCreatedAt;
}

/**
 * Media kind a pack item's role implies (issue #221 work item 3). Mirrors the
 * adapter's kind routing without duplicating it: the role vocabulary #218
 * stores maps onto image/video/audio. Roles that name a motion or video are
 * video; audio is audio; everything else (subject, character, item, outfit,
 * location, style, reference) is an image reference.
 */
const ROLE_VIDEO_KINDS = new Set(["video", "motion"]);
const ROLE_AUDIO_KINDS = new Set(["audio"]);

function roleMediaKind(role: string): "image" | "video" | "audio" {
  const normalized = role.trim().toLowerCase();
  if (ROLE_VIDEO_KINDS.has(normalized)) return "video";
  if (ROLE_AUDIO_KINDS.has(normalized)) return "audio";
  return "image";
}

export function analyzeContinuity(input: ContinuityInput): ContinuityIssue[] {
  const issues: ContinuityIssue[] = [];
  const { panels, scenes, shots } = input;
  const sceneById = new Map(scenes.map((s) => [s.id, s]));
  const shotById = new Map(shots.map((s) => [s.id, s]));
  const shotsByScene = new Map<string, ContinuityShotRow[]>();
  for (const shot of shots) {
    const list = shotsByScene.get(shot.scene_id);
    if (list) list.push(shot);
    else shotsByScene.set(shot.scene_id, [shot]);
  }

  // Rule 1: panel links must resolve inside this project.
  for (const panel of panels) {
    const problems: string[] = [];
    if (panel.linked_scene_id && !sceneById.has(panel.linked_scene_id)) {
      problems.push(`references a scene that does not exist in this project`);
    }
    if (panel.linked_shot_id) {
      const shot = shotById.get(panel.linked_shot_id);
      if (!shot) {
        problems.push(`references a shot that does not exist in this project`);
      } else if (panel.linked_scene_id && shot.scene_id !== panel.linked_scene_id) {
        const foreign = sceneById.get(shot.scene_id);
        problems.push(
          `is linked to scene "${panel.linked_scene_id}" but its shot belongs to scene "${
            foreign?.name ?? shot.scene_id
          }"`,
        );
      }
    }
    if (problems.length > 0) {
      issues.push({
        rule: "panel-link-mismatch",
        severity: "error",
        object_type: "panel",
        object_id: panel.id,
        object_label: panelLabel(panel),
        message: `Panel ${problems.join("; ")}.`,
      });
    }
  }

  // Rules 2+3: time_of_day / lighting consistency within a linked scene.
  const panelsByScene = new Map<string, ContinuityPanelRow[]>();
  for (const panel of panels) {
    if (!panel.linked_scene_id || !sceneById.has(panel.linked_scene_id)) continue;
    const list = panelsByScene.get(panel.linked_scene_id);
    if (list) list.push(panel);
    else panelsByScene.set(panel.linked_scene_id, [panel]);
  }
  for (const [sceneId, linkedPanels] of panelsByScene) {
    const scene = sceneById.get(sceneId);
    if (!scene || linkedPanels.length < 2) continue;
    for (
      const rule of [
        {
          id: "time-of-day-jump",
          values: linkedPanels.map((p) => p.time_of_day),
          field: "times of day",
        },
        { id: "lighting-conflict", values: linkedPanels.map((p) => p.lighting), field: "lighting" },
      ]
    ) {
      const distinct = [...new Set(rule.values.filter((v): v is string => v !== null))];
      if (distinct.length > 1) {
        issues.push({
          rule: rule.id,
          severity: "warning",
          object_type: "scene",
          object_id: scene.id,
          object_label: scene.name,
          message: `Linked panels declare different ${rule.field}: ${
            valuesCount(
              rule.values.filter((v): v is string => v !== null),
            )
          }.`,
        });
      }
    }
  }

  // Rule 4: clips generated from an older prompt version.
  const staleObjects: Array<{
    object_type: "panel" | "shot";
    row: ContinuityPanelRow | ContinuityShotRow;
    label: string;
  }> = [
    ...panels.map((p) => ({
      object_type: "panel" as const,
      row: p,
      label: panelLabel(p),
    })),
    ...shots.map((s) => ({ object_type: "shot" as const, row: s, label: shotLabel(s, scenes) })),
  ];
  for (const { object_type, row, label } of staleObjects) {
    if (isStale(row.prompt_created_at, row.clip_created_at)) {
      issues.push({
        rule: "stale-clip",
        severity: "warning",
        object_type,
        object_id: row.id,
        object_label: label,
        message: `The generated clip predates the current prompt version (edited ${
          new Date(row.prompt_created_at as string).toISOString()
        } after the clip was created). Regenerate to pick up the new prompt.`,
      });
    }
  }

  // Rule 5: scene target duration vs sum of shot durations.
  for (const scene of scenes) {
    if (scene.target_duration === null) continue;
    const sceneShots = shotsByScene.get(scene.id) ?? [];
    const total = sceneShots.reduce(
      (sum, shot) => sum + (shot.duration ?? 0),
      0,
    );
    if (sceneShots.length === 0 || total <= 0) continue;
    const tolerance = Math.max(0.5, scene.target_duration * 0.1);
    if (Math.abs(scene.target_duration - total) > tolerance) {
      const rounded = (n: number) => Math.round(n * 10) / 10;
      issues.push({
        rule: "duration-mismatch",
        severity: "warning",
        object_type: "scene",
        object_id: scene.id,
        object_label: scene.name,
        message: `Scene targets ${rounded(scene.target_duration)}s but its shots total ${
          rounded(total)
        }s.`,
      });
    }
  }

  // Rule 6: panel linked to a scene but left without a shot.
  for (const panel of panels) {
    if (!panel.linked_scene_id || panel.linked_shot_id) continue;
    const scene = sceneById.get(panel.linked_scene_id);
    if (!scene) continue;
    const sceneShots = shotsByScene.get(scene.id) ?? [];
    if (sceneShots.length > 0) {
      issues.push({
        rule: "unlinked-panel",
        severity: "info",
        object_type: "panel",
        object_id: panel.id,
        object_label: panelLabel(panel),
        message: `Panel is linked to scene "${scene.name}" but not to one of its shots.`,
      });
    }
  }

  // Rules 7-9: pack-aware findings (issue #221 work item 3). Every rule is
  // gated on `input.packs` being present and the object attaching at least one
  // pack, so a pack-less project produces a byte-identical report.
  const packs = input.packs;
  if (packs) {
    // Rule 7: a shot whose scene cast has no character-role reference — the
    // "protagonist changes face" risk RefPacks exists to prevent. The effective
    // pack set follows the generation inheritance rule (creative_generation.ts):
    // a shot with its own packs uses them, otherwise it inherits the scene's.
    for (const shot of shots) {
      const own = shot.pack_ids ?? [];
      const scene = sceneById.get(shot.scene_id);
      const effective = own.length > 0 ? own : (scene?.pack_ids ?? []);
      if (effective.length === 0) continue;
      const roles = new Set<string>();
      for (const packId of effective) {
        const pack = packs[packId];
        if (!pack) continue;
        for (const item of pack.items) roles.add(item.role.trim().toLowerCase());
      }
      if (roles.size > 0 && !roles.has("character")) {
        issues.push({
          rule: "cast-no-character",
          severity: "warning",
          object_type: "shot",
          object_id: shot.id,
          object_label: shotLabel(shot, scenes),
          message: `The shot's reference packs carry no character-role reference — ` +
            `the protagonist can change face between generations.`,
        });
      }
    }

    // Rule 8: a dangling pack item — the item's asset was deleted or is gone.
    // Reported on each object that attaches the pack directly (a scene's
    // inherited dangling item reports once, on the scene).
    const danglingFor = (
      objectType: ContinuityIssue["object_type"],
      objectId: string,
      label: string,
      packIds: string[] | undefined,
    ): void => {
      for (const packId of packIds ?? []) {
        const pack = packs[packId];
        if (!pack) continue;
        for (const item of pack.items) {
          if (!item.asset_missing) continue;
          issues.push({
            rule: "dangling-pack-item",
            severity: "error",
            object_type: objectType,
            object_id: objectId,
            object_label: label,
            message: `Pack "${pack.display_name}" references asset ${item.asset_id}, ` +
              `which was deleted or is missing.`,
          });
        }
      }
    };
    for (const scene of scenes) danglingFor("scene", scene.id, scene.name, scene.pack_ids);
    for (const shot of shots) {
      danglingFor("shot", shot.id, shotLabel(shot, scenes), shot.pack_ids);
    }
    for (const panel of panels) {
      danglingFor("panel", panel.id, panelLabel(panel), panel.pack_ids);
    }

    // Rule 9: a scene attaching a pack whose media kinds do not fit the
    // scene's generation task kinds — the pack's references have no slot. A
    // pack fits when any of its role-derived kinds is among the scene's
    // generation kinds; an audio-only pack on an image-kind scene does not.
    for (const scene of scenes) {
      const genKinds = scene.generation_kinds;
      if (!genKinds || genKinds.length === 0) continue;
      const genSet = new Set(genKinds);
      for (const packId of scene.pack_ids ?? []) {
        const pack = packs[packId];
        if (!pack || pack.items.length === 0) continue;
        const packKinds = new Set(pack.items.map((item) => roleMediaKind(item.role)));
        let fits = false;
        for (const kind of packKinds) {
          if (genSet.has(kind)) {
            fits = true;
            break;
          }
        }
        if (!fits) {
          issues.push({
            rule: "pack-kind-mismatch",
            severity: "warning",
            object_type: "scene",
            object_id: scene.id,
            object_label: scene.name,
            message: `Pack "${pack.display_name}" carries ${[...packKinds].sort().join(", ")} ` +
              `references, which do not fit the scene's generation task kinds ` +
              `(${[...genSet].sort().join(", ")}).`,
          });
        }
      }
    }
  }

  return issues.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      a.object_type.localeCompare(b.object_type) ||
      a.object_label.localeCompare(b.object_label) ||
      a.object_id.localeCompare(b.object_id),
  );
}

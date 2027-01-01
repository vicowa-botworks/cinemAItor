import { badRequest, notFound } from "../errors.ts";
import { findModelsForTask, getModel, type Model } from "../db/models.ts";
import { parseModelPreferences, resolveDefaultModel } from "../db/model_defaults.ts";
import { createJob } from "../db/jobs.ts";
import {
  createAsset,
  getAssetById,
  getAssetBySlug,
  getAssetVersion,
  hasAssetPermission,
} from "../db/assets.ts";
import { isAudioAssetType } from "../db/audio.ts";
import { type CreativePrompt, creativePrompt, getPanel, getStoryboard } from "../db/storyboards.ts";
import { creativePromptFor, getScene, rowToShot } from "../db/scenes.ts";
import { getProjectAccessible, getProjectById } from "../db/projects.ts";
import { listReferencesForSource, type ReferenceRow } from "../db/references.ts";
import { normalizeReferenceRole } from "../db/reference_packs.ts";
import { getDb } from "../db/database.ts";
import {
  type AssetReferenceInput,
  buildReferenceRoles,
  composeGenerationReferences,
  type GenerationDevice,
  resolveDevice,
  type ResolvedReference,
  resolveProfile,
} from "./asset_generation.ts";

export interface GenerateOptions {
  model_id?: string;
  seed?: string;
  device?: unknown;
  settings?: Record<string, unknown>;
  /** Body-level explicit references (D-0011), validated + role-tagged here. */
  references?: AssetReferenceInput[];
  /** Reference pack attached to the object; expanded into the job inputs. */
  pack_id?: string;
  /** Quality profile override (draft/production), docs/generation_profiles.md. */
  quality_profile?: unknown;
}

/**
 * Device-override job settings (the local_cli VRAM-choice modal). `device`
 * forces the runner's device (RUNNER_DEVICE env); for local_cli models with a
 * declared VRAM requirement, `min_free_vram_mb` aligns the runner's
 * auto-fallback threshold with the UI's pre-generation check (other backends
 * ignore both — see asset_generation.ts).
 */
export function deviceJobSettings(
  model: Model,
  device?: GenerationDevice,
): Record<string, unknown> {
  const settings: Record<string, unknown> = {};
  if (device) settings.device = device;
  if (model.backend === "local_cli" && model.vram_requirement_mb != null) {
    settings.min_free_vram_mb = model.vram_requirement_mb;
  }
  return settings;
}

/**
 * A project's per-task-type default overrides (its
 * `default_model_preferences_json`, migration 0001). Global assets and
 * project-less paths have none.
 */
function projectModelPreferences(
  projectId: string | null | undefined,
): Record<string, string> {
  if (!projectId) return {};
  return parseModelPreferences(getProjectById(projectId)?.default_model_preferences_json);
}

/**
 * The model a generation request runs on.
 *
 * An explicit `model_id` is validated and always wins. Otherwise the default
 * for the task type is resolved — project override, then the registry-wide
 * task-type default (docs/model_defaults.md) — and only when no default
 * applies does it fall back to the first enabled model for the task
 * (alphabetical, the historical behaviour).
 *
 * `projectId` scopes the project override; pass null/undefined for global
 * assets and project-less paths.
 */
export function pickModel(
  taskType: string,
  modelId: string | undefined,
  projectId?: string | null,
): Model {
  if (modelId) {
    const model = getModel(modelId);
    if (!model) throw badRequest("Model not found");
    if (!model.enabled) throw badRequest("Model is disabled");
    if (!model.task_types.includes(taskType)) {
      throw badRequest(
        `Model '${model.name}' does not support task '${taskType}'`,
      );
    }
    return model;
  }
  const preferred = resolveDefaultModel(taskType, projectModelPreferences(projectId));
  if (preferred) return preferred;
  const candidates = findModelsForTask(taskType);
  if (candidates.length === 0) {
    throw badRequest(
      `No enabled model available for '${taskType}'. Install and enable a model first.`,
    );
  }
  return candidates[0];
}

/**
 * A stored role value, normalized leniently: reference rows written before
 * the role vocabulary existed (or through the unvalidated /references/parse
 * roles map) may carry anything — an unknown role is dropped, never fatal.
 */
function safeRole(value: string | null): string | null {
  if (!value) return null;
  try {
    return normalizeReferenceRole(value);
  } catch {
    return null;
  }
}

/**
 * Prompt-derived @references as job inputs (D-0011): resolved rows only,
 * each with its stored role. Dangling rows are skipped — the prompt's
 * warnings already surface broken references.
 */
/** Resolved prompt @reference rows → the composition's ResolvedReference
 * shape. Exported for the bundle snapshot (issue #221 work item 2), which
 * composes the same source the generation paths compose. */
export function promptReferenceInputs(rows: ReferenceRow[]): ResolvedReference[] {
  const inputs: ResolvedReference[] = [];
  for (const row of rows) {
    if (row.status !== "resolved" || !row.asset_id || !row.asset_version_id) {
      continue;
    }
    const version = getAssetVersion(row.asset_version_id);
    if (!version) continue;
    inputs.push({
      asset_id: row.asset_id,
      version_number: version.version_number,
      role: safeRole(row.role),
    });
  }
  return inputs;
}

/** The job's reference_roles setting (empty maps are not stored). */
function rolesSetting(
  inputs: { alias: string; role: string | null }[],
): Record<string, string> | undefined {
  const roles = buildReferenceRoles(inputs);
  return Object.keys(roles).length > 0 ? roles : undefined;
}

export interface PanelGenerateResult {
  job_id: string;
  asset_id: string;
  model_id: string;
  warnings: string[];
}

/** Generate a storyboard panel preview (t2i job with panel references). */
export function generatePanelPreview(
  userId: number,
  panelId: string,
  options: GenerateOptions = {},
): PanelGenerateResult {
  const panel = getPanel(panelId, userId, "write");
  if (!panel) throw notFound("Panel not found");
  const prompt: CreativePrompt | null = creativePrompt(
    "storyboard_panel",
    panelId,
    userId,
  );
  if (!prompt) throw badRequest("Panel has no prompt");

  // The storyboard's project scopes the model defaults (pickModel) and is
  // stamped on the job (#245): every other creative job path records its
  // project, and consumers discover a job's assets through the project's
  // job listing — a panel-preview job without project_id leaks its global
  // preview asset on demo reset.
  const storyboard = getStoryboard(panel.storyboard_id, userId, "read");
  const model = pickModel(
    "text_to_image",
    options.model_id,
    storyboard?.project_id,
  );

  // Target asset: one image asset per panel, created on first use.
  const slug = `panel_${panelId.slice(0, 8)}`;
  let asset = getAssetBySlug(slug);
  if (!asset || asset.status === "deleted") {
    asset = createAsset(
      {
        unique_slug: slug,
        display_name: `Panel ${panelId.slice(0, 8)}`,
        asset_type: "image",
        library_scope: "global",
      },
      userId,
    );
  }

  // D-0011: prompt @references + body references + the panel's attached
  // packs compose the job inputs in that order; the panel preview has no
  // head input to protect.
  const composition = composeGenerationReferences(userId, {
    promptReferences: promptReferenceInputs(
      listReferencesForSource("storyboard_panel", prompt.version_id),
    ),
    references: options.references,
    packIds: [...panel.reference_pack_ids, options.pack_id],
  });
  const profile = resolveProfile(options.quality_profile);
  const referenceRoles = rolesSetting(composition.inputs);

  const job = createJob(userId, {
    job_type: "text_to_image",
    model_id: model.id,
    asset_id: asset.id,
    project_id: storyboard?.project_id,
    prompt_text: prompt.content,
    seed: options.seed,
    settings: {
      ...deviceJobSettings(model, resolveDevice(options.device)),
      ...(profile ? { profile } : {}),
      ...(options.settings ?? {}),
    },
    input_asset_versions: composition.inputs.map(({ asset_id, version_number }) => ({
      asset_id,
      version_number,
    })),
    ...(referenceRoles ? { reference_roles: referenceRoles } : {}),
    storyboard_panel_id: panelId,
  });

  const db = getDb();
  (db.prepare(
    "UPDATE storyboard_panels SET status = 'generating', updated_at = ? WHERE id = ?",
  ).run as (...params: unknown[]) => unknown)(
    new Date().toISOString(),
    panelId,
  );

  return {
    job_id: job.id,
    asset_id: asset.id,
    model_id: model.id,
    warnings: [...prompt.warnings, ...composition.warnings],
  };
}

export interface SceneGenerateResult {
  job_id: string;
  job_type: "image_to_video" | "text_to_video";
  asset_id: string;
  model_id: string;
  warnings: string[];
}

/**
 * Generate a scene: image-to-video when a linked panel already has a preview
 * image, text-to-video otherwise. The scene prompt's @references, body-level
 * references, and the scene's attached reference packs compose the job
 * inputs (a panel preview, when present, stays at index 0 for the i2v
 * first-frame input).
 */
export function generateScene(
  userId: number,
  sceneId: string,
  options: GenerateOptions = {},
): SceneGenerateResult {
  const scene = getScene(sceneId, userId, "write");
  if (!scene) throw notFound("Scene not found");
  const prompt = creativePromptFor("scene", sceneId, userId);
  if (!prompt) throw badRequest("Scene has no prompt");

  const db = getDb();
  const inputRow = db.prepare(
    `SELECT av.asset_id, av.version_number
       FROM storyboard_panels p
       JOIN asset_versions av ON av.id = p.preview_asset_version_id
       WHERE p.linked_scene_id = ?
         AND p.preview_asset_version_id IS NOT NULL
       ORDER BY p.panel_order DESC
       LIMIT 1`,
  ).get(sceneId) as { asset_id: string; version_number: number } | undefined;

  let jobType: "image_to_video" | "text_to_video";
  let model: Model;
  const preferences = projectModelPreferences(scene.project_id);
  if (inputRow) {
    model = pickModel("image_to_video", options.model_id, scene.project_id);
    jobType = "image_to_video";
  } else if (options.model_id) {
    model = pickModel("text_to_video", options.model_id, scene.project_id);
    jobType = "text_to_video";
  } else {
    // No explicit model: the task-type default (project override first), then
    // the first enabled t2v model — resolved here rather than through
    // pickModel so this path keeps its own guidance for a user with no t2v
    // model at all.
    const t2v = resolveDefaultModel("text_to_video", preferences) ??
      findModelsForTask("text_to_video")[0];
    if (!t2v) {
      throw badRequest(
        "No image input found and no enabled text_to_video model available. " +
          "Generate a linked panel preview first, or install a text_to_video model.",
      );
    }
    model = t2v;
    jobType = "text_to_video";
  }

  // D-0011: the scene prompt's @references, body-level references, and the
  // scene's attached packs compose the job inputs. A panel preview, when
  // present, stays at index 0 for the i2v first-frame input and is skipped
  // as a duplicate reference.
  const composition = composeGenerationReferences(userId, {
    promptReferences: promptReferenceInputs(
      listReferencesForSource("scene", prompt.version_id),
    ),
    references: options.references,
    packIds: [...scene.reference_pack_ids, options.pack_id],
    skip: inputRow,
  });
  const profile = resolveProfile(options.quality_profile);
  const referenceRoles = rolesSetting(composition.inputs);
  const inputs: { asset_id: string; version_number: number }[] = [
    ...(inputRow ? [inputRow] : []),
    ...composition.inputs.map(({ asset_id, version_number }) => ({ asset_id, version_number })),
  ];

  const slug = `scene_${sceneId.slice(0, 8)}`;
  let asset = getAssetBySlug(slug);
  if (!asset || asset.status === "deleted") {
    asset = createAsset(
      {
        unique_slug: slug,
        display_name: `Scene ${sceneId.slice(0, 8)}`,
        asset_type: "video",
        library_scope: "global",
      },
      userId,
    );
  }

  const job = createJob(userId, {
    job_type: jobType,
    model_id: model.id,
    asset_id: asset.id,
    project_id: scene.project_id,
    scene_id: sceneId,
    prompt_text: prompt.content,
    seed: options.seed,
    settings: {
      ...deviceJobSettings(model, resolveDevice(options.device)),
      ...(profile ? { profile } : {}),
      ...(options.settings ?? {}),
    },
    input_asset_versions: inputs,
    ...(referenceRoles ? { reference_roles: referenceRoles } : {}),
  });

  return {
    job_id: job.id,
    job_type: jobType,
    asset_id: asset.id,
    model_id: model.id,
    warnings: [...prompt.warnings, ...composition.warnings],
  };
}

// ---------------------------------------------------------------------------
// Batch generation: queue one generation job per shot of a scene
// ---------------------------------------------------------------------------

export interface BatchGenerateResult {
  scene_id: string;
  job_type: "image_to_video" | "text_to_video";
  model_id: string;
  jobs: { shot_id: string; job_id: string; asset_id: string }[];
  skipped: { shot_id: string; reason: string }[];
  warnings: string[];
}

/**
 * Create one generation job per shot of a scene (Milestone 7: "batch generate
 * multiple shots"). Each shot uses its own prompt when present, falling back
 * to the scene prompt; the shot's @references and attached packs (or the
 * scene prompt's references and the scene's packs, when inherited) compose
 * the job inputs after the shared panel-preview input. Shots without
 * any prompt are skipped with a reason.
 */
export function batchGenerateScene(
  userId: number,
  sceneId: string,
  options: GenerateOptions = {},
): BatchGenerateResult {
  const scene = getScene(sceneId, userId, "write");
  if (!scene) throw notFound("Scene not found");

  const db = getDb();
  const rows = db.prepare(
    "SELECT * FROM shots WHERE scene_id = ? ORDER BY shot_order",
  ).all(sceneId) as Record<string, unknown>[];
  if (rows.length === 0) throw badRequest("Scene has no shots");

  // Panel preview input (i2v) is shared by every shot of the scene.
  const inputRow = db.prepare(
    `SELECT av.asset_id, av.version_number
       FROM storyboard_panels p
       JOIN asset_versions av ON av.id = p.preview_asset_version_id
       WHERE p.linked_scene_id = ?
         AND p.preview_asset_version_id IS NOT NULL
       ORDER BY p.panel_order DESC
       LIMIT 1`,
  ).get(sceneId) as { asset_id: string; version_number: number } | undefined;

  const jobType: "image_to_video" | "text_to_video" = inputRow ? "image_to_video" : "text_to_video";
  const model = pickModel(jobType, options.model_id, scene.project_id);
  const scenePrompt = creativePromptFor("scene", sceneId, userId);
  // Shared fallback references: shots without their own prompt inherit the
  // scene prompt (and its @references and attached packs).
  const sceneRefRows = scenePrompt ? listReferencesForSource("scene", scenePrompt.version_id) : [];
  const profile = resolveProfile(options.quality_profile);

  const now = new Date().toISOString();
  const jobs: { shot_id: string; job_id: string; asset_id: string }[] = [];
  const skipped: { shot_id: string; reason: string }[] = [];
  const warnings: string[] = [];

  for (const row of rows) {
    const shotId = row.id as string;
    const shotPrompt = creativePromptFor("shot", shotId, userId);
    const prompt = shotPrompt ?? scenePrompt;
    if (!prompt) {
      skipped.push({ shot_id: shotId, reason: "no prompt" });
      continue;
    }
    warnings.push(...prompt.warnings);
    // D-0011: the shot's own prompt + references + attached packs when it has
    // one; otherwise the scene prompt's references and the scene's packs.
    const shot = rowToShot(row);
    const composition = composeGenerationReferences(userId, {
      promptReferences: promptReferenceInputs(
        shotPrompt ? listReferencesForSource("shot", shotPrompt.version_id) : sceneRefRows,
      ),
      references: options.references,
      packIds: [
        // A shot without its own packs inherits its scene's (the plan's
        // inheritance rule — keyed on the shot's packs, not its prompt).
        ...(shot.reference_pack_ids.length > 0
          ? shot.reference_pack_ids
          : scene.reference_pack_ids),
        options.pack_id,
      ],
      skip: inputRow,
    });
    const referenceRoles = rolesSetting(composition.inputs);
    const inputs: { asset_id: string; version_number: number }[] = [
      ...(inputRow ? [inputRow] : []),
      ...composition.inputs.map(({ asset_id, version_number }) => ({ asset_id, version_number })),
    ];

    const slug = `shot_${shotId.slice(0, 8)}`;
    let asset = getAssetBySlug(slug);
    if (!asset || asset.status === "deleted") {
      asset = createAsset(
        {
          unique_slug: slug,
          display_name: `Shot ${shotId.slice(0, 8)}`,
          asset_type: "video",
          library_scope: "global",
        },
        userId,
      );
    }

    const job = createJob(userId, {
      job_type: jobType,
      model_id: model.id,
      asset_id: asset.id,
      project_id: scene.project_id,
      scene_id: sceneId,
      shot_id: shotId,
      prompt_text: prompt.content,
      prompt_version_id: prompt.version_id,
      seed: options.seed,
      settings: {
        ...deviceJobSettings(model, resolveDevice(options.device)),
        ...(profile ? { profile } : {}),
        ...(options.settings ?? {}),
      },
      input_asset_versions: inputs,
      ...(referenceRoles ? { reference_roles: referenceRoles } : {}),
    });

    (db.prepare(
      "UPDATE shots SET status = 'queued', updated_at = ? WHERE id = ?",
    ).run as (...params: unknown[]) => unknown)(now, shotId);

    jobs.push({ shot_id: shotId, job_id: job.id, asset_id: asset.id });
  }

  if (jobs.length === 0) {
    throw badRequest("No shot in this scene has a prompt; nothing to generate");
  }

  return {
    scene_id: sceneId,
    job_type: jobType,
    model_id: model.id,
    jobs,
    skipped,
    warnings: [...new Set(warnings)],
  };
}

// ---------------------------------------------------------------------------
// Audio generation (AUD-009 music, AUD-010 voiceover, AUD-011 sfx)
// ---------------------------------------------------------------------------

export const AUDIO_GENERATION_KINDS = ["music", "voiceover", "sfx"] as const;
export type AudioGenerationKind = (typeof AUDIO_GENERATION_KINDS)[number];

export const AUDIO_KIND_TASK_TYPES: Record<AudioGenerationKind, string> = {
  music: "music",
  voiceover: "voice",
  sfx: "audio",
};

export interface AudioGenerateOptions {
  kind: AudioGenerationKind;
  prompt: string;
  project_id?: string;
  scene_id?: string;
  model_id?: string;
  seed?: string;
  device?: unknown;
  settings?: Record<string, unknown>;
  /** Body-level explicit references (D-0011), validated + role-tagged here. */
  references?: AssetReferenceInput[];
  /** Reference pack expanded into the job inputs (D-0011). */
  pack_id?: string;
  /** Quality profile override (draft/production), docs/generation_profiles.md. */
  quality_profile?: unknown;
}

export interface AudioGenerateResult {
  job_id: string;
  job_type: string;
  asset_id: string;
  model_id: string;
  /** Reference-pack expansion warnings (skipped dangling items, D-0011). */
  warnings: string[];
}

/**
 * Generate music, voiceover (text to speech) or an SFX from a prompt. Each
 * call targets a fresh audio asset; candidates are picked in the review
 * workflow.
 */
export function generateAudio(
  userId: number,
  options: AudioGenerateOptions,
): AudioGenerateResult {
  const kind = options.kind;
  if (!AUDIO_GENERATION_KINDS.includes(kind)) {
    throw badRequest(
      `kind must be one of: ${AUDIO_GENERATION_KINDS.join(", ")}`,
    );
  }
  const prompt = options.prompt?.trim();
  if (!prompt) throw badRequest("prompt is required");

  let projectId: string | undefined;
  if (options.scene_id) {
    const scene = getScene(options.scene_id, userId, "write");
    if (!scene) throw notFound("Scene not found");
    projectId = scene.project_id;
  } else if (options.project_id) {
    const project = getProjectAccessible(options.project_id, userId, "write");
    if (!project) throw notFound("Project not found");
    projectId = project.id;
  } else {
    throw badRequest("project_id or scene_id is required");
  }

  const taskType = AUDIO_KIND_TASK_TYPES[kind];
  const model = pickModel(taskType, options.model_id, projectId);

  const hex = Array.from(
    crypto.getRandomValues(new Uint8Array(4)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  const asset = createAsset(
    {
      unique_slug: `${kind}_${hex}`,
      display_name: `${kind.charAt(0).toUpperCase()}${kind.slice(1)}: ${prompt.slice(0, 40)}`,
      asset_type: "audio",
      library_scope: "global",
    },
    userId,
  );

  // D-0011: body-level references + an ad-hoc pack compose the job inputs.
  const composition = composeGenerationReferences(userId, {
    references: options.references,
    packIds: [options.pack_id],
  });
  const profile = resolveProfile(options.quality_profile);
  const referenceRoles = rolesSetting(composition.inputs);

  const job = createJob(userId, {
    job_type: taskType,
    model_id: model.id,
    asset_id: asset.id,
    project_id: projectId,
    scene_id: options.scene_id,
    prompt_text: prompt,
    seed: options.seed,
    settings: {
      ...deviceJobSettings(model, resolveDevice(options.device)),
      ...(profile ? { profile } : {}),
      ...(options.settings ?? {}),
    },
    input_asset_versions: composition.inputs.map(({ asset_id, version_number }) => ({
      asset_id,
      version_number,
    })),
    ...(referenceRoles ? { reference_roles: referenceRoles } : {}),
  });

  return {
    job_id: job.id,
    job_type: taskType,
    asset_id: asset.id,
    model_id: model.id,
    warnings: composition.warnings,
  };
}

// ---------------------------------------------------------------------------
// Subtitle generation (AUD-014): transcribe an audio (dialogue/voiceover)
// version into SRT candidates on a fresh `subtitle` asset
// ---------------------------------------------------------------------------

export const SUBTITLE_JOB_TYPE = "transcribe";

export interface SubtitleGenerateOptions {
  model_id?: string;
  seed?: string;
  device?: unknown;
  settings?: Record<string, unknown>;
}

export interface SubtitleGenerateResult {
  job_id: string;
  job_type: "transcribe";
  asset_id: string;
  model_id: string;
  source_asset_id: string;
  source_version_id: string;
  source_version_number: number;
}

/**
 * Queue a `transcribe` model job for an audio asset version. The job's
 * candidates become SRT versions of a fresh global `subtitle` asset so they
 * flow through the normal review (approve/reject/shortlist) workflow.
 */
export function generateSubtitles(
  userId: number,
  assetId: string,
  versionId: string,
  options: SubtitleGenerateOptions = {},
): SubtitleGenerateResult {
  const asset = getAssetById(assetId);
  if (!asset || asset.status === "deleted") throw notFound("Asset not found");
  if (!hasAssetPermission(userId, assetId, "write")) throw notFound("Asset not found");
  if (!isAudioAssetType(asset.asset_type)) {
    throw badRequest("Asset is not an audio asset");
  }

  const version = getAssetVersion(versionId);
  if (!version || version.asset_id !== assetId) {
    throw notFound("Asset version not found");
  }
  if (!version.file_path) {
    throw badRequest("Asset version has no stored file");
  }

  const model = pickModel(SUBTITLE_JOB_TYPE, options.model_id, asset.project_id);

  const hex = Array.from(
    crypto.getRandomValues(new Uint8Array(4)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  const subtitleAsset = createAsset(
    {
      unique_slug: `subtitle_${hex}`,
      display_name: `Subtitles: ${asset.display_name}`,
      asset_type: "subtitle",
      library_scope: "global",
    },
    userId,
  );

  const settings: Record<string, unknown> = {
    ...deviceJobSettings(model, resolveDevice(options.device)),
    ...(options.settings ?? {}),
    source: {
      asset_id: assetId,
      version_id: versionId,
      version_number: version.version_number,
      display_name: asset.display_name,
    },
  };
  const storedMeta = version.technical_metadata_json
    ? (JSON.parse(version.technical_metadata_json) as Record<string, unknown>)
    : null;
  const duration = storedMeta?.audio as Record<string, unknown> | undefined;
  if (typeof duration?.duration === "number" && duration.duration > 0) {
    settings.source_duration = duration.duration;
  }

  const job = createJob(userId, {
    job_type: SUBTITLE_JOB_TYPE,
    model_id: model.id,
    asset_id: subtitleAsset.id,
    project_id: asset.project_id ?? undefined,
    prompt_text: `Transcribe "${asset.display_name}" (version ${version.version_number})`,
    seed: options.seed,
    settings,
    input_asset_versions: [{ asset_id: assetId, version_number: version.version_number }],
  });

  return {
    job_id: job.id,
    job_type: "transcribe",
    asset_id: subtitleAsset.id,
    model_id: model.id,
    source_asset_id: assetId,
    source_version_id: versionId,
    source_version_number: version.version_number,
  };
}

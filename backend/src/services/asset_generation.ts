import { badRequest, notFound } from "../errors.ts";
import { pickModel } from "./creative_generation.ts";
import { createJob } from "../db/jobs.ts";
import {
  createAsset,
  getAssetAccessible,
  getAssetById,
  getAssetVersion,
  getAssetVersionByNumber,
  listAliases,
} from "../db/assets.ts";
import { getProjectAccessible } from "../db/projects.ts";
import {
  getPackById,
  normalizeReferenceRole,
  resolvePackReferences,
} from "../db/reference_packs.ts";

/**
 * Prompt-based asset generation (image/video). Two entry points:
 *
 * - generateNewAsset: create a fresh asset + enqueue a generation job.
 * - generateIntoAsset: enqueue a generation/edit job targeting an existing
 *   asset (the current version and/or other assets act as references).
 *
 * Task type selection mirrors the creative pipeline: no inputs means a text
 * task (text_to_image / text_to_video); any image/video input upgrades it to
 * the image-conditioned variant (image_to_image / image_to_video).
 * Candidates are stored as new versions of the target asset and picked in
 * the review workflow.
 */

export const ASSET_GENERATION_KINDS = ["image", "video"] as const;
export type AssetGenerationKind = (typeof ASSET_GENERATION_KINDS)[number];

export const KIND_TASK_TYPES: Record<
  AssetGenerationKind,
  { text: string; input: string }
> = {
  image: { text: "text_to_image", input: "image_to_image" },
  video: { text: "text_to_video", input: "image_to_video" },
};

const IMAGE_ASSET_TYPES = new Set(["image", "character", "location", "prop"]);
const VIDEO_ASSET_TYPES = new Set(["video"]);

const SLUG_RE = /^[a-z0-9][a-z0-9_]{0,63}$/;

export const MIN_CANDIDATES = 1;
export const MAX_CANDIDATES = 8;
export const DEFAULT_CANDIDATES = 2;

/**
 * Execution device hint for local_cli generation. When set, the runner is
 * told via RUNNER_DEVICE to use it instead of its own auto fallback (GPU
 * when enough VRAM is free, CPU otherwise). The UI offers this from the
 * pre-generation VRAM check: "use CPU" when free VRAM is short of the
 * model's requirement.
 */
export const GENERATION_DEVICES = ["cpu", "cuda"] as const;
export type GenerationDevice = (typeof GENERATION_DEVICES)[number];

/**
 * Quality profiles for prompt-based generation (Workstream 18, issue #155).
 * Selects the model's optional override profile that the runner merges over
 * the model's default_settings (under the job's own settings): "draft" is
 * speed-first (composition iterations), "production" is quality-first (the
 * final take). Models without the profile keep their default settings.
 */
export const GENERATION_PROFILES = ["draft", "production"] as const;
export type GenerationProfile = (typeof GENERATION_PROFILES)[number];

/**
 * Output aspect ratio / resolution for prompt-based image generation (image
 * kind only). `aspect_ratio` is a "w:h" string (e.g. "16:9"); `resolution` is
 * the base edge — the short edge — in pixels. Together they yield a concrete
 * width/height (the long edge scaled by the ratio, rounded to a multiple of 8
 * so diffusion samers tile cleanly) that the runner exposes to the model.
 * Both are optional: "auto" (unset) means the model's own default settings
 * decide the size, so nothing is sent.
 */
export const MIN_IMAGE_EDGE = 64;
export const MAX_IMAGE_EDGE = 8192;
const ASPECT_RATIO_RE = /^(\d{1,4}):(\d{1,4})$/;

export interface ImageSize {
  width: number;
  height: number;
}

export function resolveAspectRatio(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !ASPECT_RATIO_RE.test(value)) {
    throw badRequest(
      `aspect_ratio must be a "w:h" ratio like "16:9" (got ${
        JSON.stringify(value)
      })`,
    );
  }
  return value.trim();
}

export function resolveResolution(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw badRequest(
      `resolution must be an integer number of pixels (got ${
        JSON.stringify(value)
      })`,
    );
  }
  if (value < MIN_IMAGE_EDGE || value > MAX_IMAGE_EDGE) {
    throw badRequest(
      `resolution must be between ${MIN_IMAGE_EDGE} and ${MAX_IMAGE_EDGE} pixels`,
    );
  }
  return value;
}

/**
 * Concrete pixel size for an ("w:h" aspect ratio, base edge). The short edge
 * equals the base; the long edge scales by the ratio and rounds to the nearest
 * multiple of 8 (diffusion models tile in 8px blocks). Returns undefined when
 * either input is absent — i.e. "auto", the model decides.
 */
export function computeImageSize(
  aspectRatio: string | undefined,
  base: number | undefined,
): ImageSize | undefined {
  if (aspectRatio === undefined || base === undefined) return undefined;
  const m = ASPECT_RATIO_RE.exec(aspectRatio);
  if (!m) return undefined;
  const w = Number(m[1]);
  const h = Number(m[2]);
  const round8 = (n: number): number => Math.max(8, Math.round(n / 8) * 8);
  if (w >= h) return { width: round8((base * w) / h), height: base };
  return { width: base, height: round8((base * h) / w) };
}

export interface AssetReferenceInput {
  asset_id: string;
  version_number?: number;
  /** Canonical reference role (REFERENCE_ROLES); carried into the job's
   * reference_roles_json when set (D-0011). */
  role?: string | null;
}

export interface GenerateNewAssetOptions {
  kind: unknown;
  prompt?: string;
  unique_slug?: string;
  display_name?: string;
  asset_type?: string;
  library_scope?: "global" | "project" | undefined;
  project_id?: string;
  model_id?: string;
  seed?: string;
  candidates?: unknown;
  references?: AssetReferenceInput[];
  /** Ad-hoc reference pack expanded into the job's inputs (D-0011). */
  pack_id?: string;
  device?: unknown;
  profile?: unknown;
  aspect_ratio?: unknown;
  resolution?: unknown;
}

export interface GenerateIntoAssetOptions {
  kind: unknown;
  prompt?: string;
  model_id?: string;
  seed?: string;
  candidates?: unknown;
  include_current?: boolean;
  references?: AssetReferenceInput[];
  /** Ad-hoc reference pack expanded into the job's inputs (D-0011). */
  pack_id?: string;
  device?: unknown;
  profile?: unknown;
  aspect_ratio?: unknown;
  resolution?: unknown;
}

export interface AssetGenerateResult {
  job_id: string;
  job_type: string;
  asset_id: string;
  model_id: string;
  /** Reference-pack expansion warnings (skipped dangling items, D-0011). */
  warnings: string[];
}

function requireKind(kind: unknown): AssetGenerationKind {
  if (kind !== "image" && kind !== "video") {
    throw badRequest(
      `kind must be one of: ${ASSET_GENERATION_KINDS.join(", ")}`,
    );
  }
  return kind;
}

function requirePrompt(prompt: string | undefined): string {
  const trimmed = prompt?.trim();
  if (!trimmed) throw badRequest("prompt is required");
  return trimmed;
}

export function resolveCandidateCount(value: unknown): number {
  if (value === undefined || value === null) return DEFAULT_CANDIDATES;
  if (
    typeof value !== "number" || !Number.isInteger(value) ||
    value < MIN_CANDIDATES || value > MAX_CANDIDATES
  ) {
    throw badRequest(
      `candidates must be an integer between ${MIN_CANDIDATES} and ${MAX_CANDIDATES}`,
    );
  }
  return value;
}

export function resolveDevice(value: unknown): GenerationDevice | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (value !== "cpu" && value !== "cuda") {
    throw badRequest(`device must be one of: ${GENERATION_DEVICES.join(", ")}`);
  }
  return value;
}

export function resolveProfile(value: unknown): GenerationProfile | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (value !== "draft" && value !== "production") {
    throw badRequest(
      `profile must be one of: ${GENERATION_PROFILES.join(", ")}`,
    );
  }
  return value;
}

/**
 * Parse a generation request's `references` array — shared by every
 * generation route (asset generate/edit, panel preview, scene/batch
 * generate, audio generate, timeline score) so the shape rules and the role
 * vocabulary are identical everywhere. There is no count cap: D-0008
 * decision 5 replaced the old 15-item limit with a warn-and-allow rule (a
 * reference pack may carry more references than the limit).
 */
export function parseReferenceInputs(
  value: unknown,
): AssetReferenceInput[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw badRequest("references must be an array");
  return value.map((entry, index) => {
    if (typeof entry !== "object" || entry === null) {
      throw badRequest(`references[${index}] must be an object`);
    }
    const ref = entry as Record<string, unknown>;
    const assetId = typeof ref.asset_id === "string" ? ref.asset_id.trim() : "";
    if (!assetId) throw badRequest(`references[${index}].asset_id is required`);
    let versionNumber: number | undefined;
    if (ref.version_number !== undefined && ref.version_number !== null) {
      if (
        typeof ref.version_number !== "number" ||
        !Number.isInteger(ref.version_number) || ref.version_number < 1
      ) {
        throw badRequest(
          `references[${index}].version_number must be a positive integer`,
        );
      }
      versionNumber = ref.version_number;
    }
    let role: string | null = null;
    if (ref.role !== undefined && ref.role !== null) {
      role = normalizeReferenceRole(ref.role, `references[${index}].role`);
    }
    // `alias` is deliberately not read: the picker's alias rides the
    // payload as forward-compat for the #220 label manifest (D-0018);
    // today the roles-map key resolves from the registry alias / slug.
    return { asset_id: assetId, version_number: versionNumber, role };
  });
}

/**
 * Resolve the asset type for a generated asset: defaults to the kind name,
 * and an explicit type must be compatible with the kind (character /
 * location / prop / image for images; video for videos).
 */
export function assetTypeForKind(
  kind: AssetGenerationKind,
  assetType: string | undefined,
): string {
  if (!assetType) return kind;
  const compatible = kind === "image"
    ? IMAGE_ASSET_TYPES.has(assetType)
    : VIDEO_ASSET_TYPES.has(assetType);
  if (!compatible) {
    throw badRequest(
      `asset_type '${assetType}' is not compatible with kind '${kind}'`,
    );
  }
  return assetType;
}

export function mediaKindForMime(
  mime: string | null | undefined,
): "image" | "video" | null {
  if (!mime) return null;
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  return null;
}

/** A reference resolved to a concrete asset version, with its role (D-0011). */
export interface ResolvedReference {
  asset_id: string;
  version_number: number;
  role: string | null;
}

function resolveReference(
  userId: number,
  reference: AssetReferenceInput,
): ResolvedReference {
  const assetId = typeof reference?.asset_id === "string"
    ? reference.asset_id
    : "";
  if (!assetId) throw badRequest("references[].asset_id is required");
  const role = reference.role == null
    ? null
    : normalizeReferenceRole(reference.role, "references[].role");
  const asset = getAssetAccessible(assetId, userId, "read");
  if (!asset) throw notFound(`Reference asset not found: ${assetId}`);

  let versionNumber = reference.version_number;
  if (versionNumber === undefined && asset.active_version_id) {
    versionNumber = getAssetVersion(asset.active_version_id)?.version_number;
  }
  if (versionNumber === undefined) {
    throw badRequest(
      `Reference asset '${asset.unique_slug}' has no active version`,
    );
  }
  const version = getAssetVersionByNumber(asset.id, versionNumber);
  if (!version) {
    throw badRequest(
      `Reference asset '${asset.unique_slug}' has no version ${versionNumber}`,
    );
  }
  if (!version.file_path) {
    throw badRequest(
      `Reference version ${asset.unique_slug} v${versionNumber} has no stored file`,
    );
  }
  const kind = mediaKindForMime(version.mime_type);
  if (
    kind === null &&
    !(version.mime_type ?? "").toLowerCase().startsWith("audio/")
  ) {
    throw badRequest(
      `Reference '${asset.unique_slug}' v${versionNumber} is not an image, video, or audio file`,
    );
  }
  return { asset_id: asset.id, version_number: version.version_number, role };
}

/**
 * Head-input exclusion for reference composition (D-0011): with
 * `version_number` only that exact version is skipped (include_current's
 * version on an edit job); without it the whole asset is skipped (the panel
 * preview a scene keeps at index 0 — the historical append dedupe).
 */
export interface ReferenceSkip {
  asset_id: string;
  version_number?: number;
}

function isSkippedReference(
  skip: ReferenceSkip | null | undefined,
  assetId: string,
  versionNumber: number,
): boolean {
  return !!skip && skip.asset_id === assetId &&
    (skip.version_number === undefined ||
      skip.version_number === versionNumber);
}

function resolveReferences(
  userId: number,
  references: AssetReferenceInput[] | undefined,
  skip: ReferenceSkip | null,
): ResolvedReference[] {
  const inputs: ResolvedReference[] = [];
  const seen = new Set<string>();
  for (const reference of references ?? []) {
    const input = resolveReference(userId, reference);
    const key = `${input.asset_id}:${input.version_number}`;
    if (isSkippedReference(skip, input.asset_id, input.version_number)) {
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    inputs.push(input);
  }
  return inputs;
}

/** One reference-pack item expanded into a generation job's inputs (D-0011). */
export interface PackReferenceExpansion {
  asset_id: string;
  version_number: number;
  slug: string;
  /** Registry alias (alias priority) or slug fallback — the roles-map key. */
  alias: string;
  role: string | null;
  media_kind: "image" | "video" | "audio" | null;
  pack_id: string;
  position: number;
}

/**
 * Expand reference packs into role-tagged generation inputs. Items resolve
 * through their CURRENT active version (never a stored job snapshot —
 * D-0010); dangling items (asset deleted/missing, no active version, or a
 * non-media file) are skipped with a warning, while an item whose asset the
 * caller may not read is a 404 — fail fast, matching resolveReference for
 * explicit references.
 */
export function expandReferencePacks(
  userId: number,
  packIds: (string | null | undefined)[],
): { inputs: PackReferenceExpansion[]; warnings: string[] } {
  const inputs: PackReferenceExpansion[] = [];
  const warnings: string[] = [];
  const seenPacks = new Set<string>();
  for (const rawPackId of packIds) {
    const packId = typeof rawPackId === "string" ? rawPackId.trim() : "";
    if (!packId || seenPacks.has(packId)) continue;
    seenPacks.add(packId);
    const pack = getPackById(packId);
    if (!pack) throw notFound(`Reference pack not found: ${rawPackId}`);
    for (const item of resolvePackReferences(packId)) {
      const asset = getAssetById(item.asset_id);
      if (!asset || asset.status === "deleted") {
        warnings.push(
          `Reference pack '${pack.unique_slug}' item '${item.asset_slug}' points at a ` +
            "deleted or missing asset and was skipped",
        );
        continue;
      }
      if (!getAssetAccessible(asset.id, userId, "read")) {
        throw notFound(`Reference asset not found: ${item.asset_id}`);
      }
      if (item.version_number === null) {
        warnings.push(
          `Reference pack '${pack.unique_slug}' item '${item.asset_slug}' has no ` +
            "active version and was skipped",
        );
        continue;
      }
      const version = getAssetVersionByNumber(asset.id, item.version_number);
      if (!version || !version.file_path) {
        warnings.push(
          `Reference pack '${pack.unique_slug}' item '${item.asset_slug}' version ` +
            `${item.version_number} is missing or has no stored file and was skipped`,
        );
        continue;
      }
      const kind = mediaKindForMime(version.mime_type);
      const isAudio = (version.mime_type ?? "").toLowerCase().startsWith(
        "audio/",
      );
      if (kind === null && !isAudio) {
        warnings.push(
          `Reference pack '${pack.unique_slug}' item '${item.asset_slug}' ` +
            `v${version.version_number} is not an image, video, or audio file and was skipped`,
        );
        continue;
      }
      const aliases = listAliases(asset.id);
      inputs.push({
        asset_id: asset.id,
        version_number: version.version_number,
        slug: asset.unique_slug,
        // Alias priority: the pack item's own alias (the prompt-facing tag,
        // D-0008 decision 6), then the registry alias, then the slug.
        alias: item.alias ?? aliases[0] ?? asset.unique_slug,
        role: item.role,
        media_kind: kind ?? "audio",
        pack_id: pack.id,
        position: item.position,
      });
    }
  }
  return { inputs, warnings };
}

/** A reference input on its way into a generation job (D-0011). */
export interface ComposedReference {
  asset_id: string;
  version_number: number;
  slug: string;
  /** Registry alias (alias priority) or slug fallback — the roles-map key. */
  alias: string;
  role: string | null;
  media_kind: "image" | "video" | "audio" | null;
  /** Null for explicit references; the pack an item came from otherwise. */
  pack_id: string | null;
  position: number | null;
}

export interface ComposeReferenceOptions {
  /** Prompt-derived @references, already resolved, in their stored order. */
  promptReferences?: ResolvedReference[];
  /** Body-level explicit references (resolved + role-validated here). */
  references?: AssetReferenceInput[];
  /** Reference packs to expand, in attachment order (D-0011). */
  packIds?: (string | null | undefined)[];
  /** Head input to exclude (include_current's version, or the panel preview
   * a scene keeps at index 0). */
  skip?: ReferenceSkip | null;
}

/**
 * Compose the reference inputs of a generation job (D-0011): prompt-derived
 * @references keep their stored order, then body-level explicit references in
 * their given order, then pack items in attachment order; dedupe by asset id,
 * first occurrence wins. Pack items resolve through their current active
 * versions (resolvePackReferences), never a stored snapshot.
 */
export function composeGenerationReferences(
  userId: number,
  options: ComposeReferenceOptions = {},
): { inputs: ComposedReference[]; warnings: string[] } {
  const skip = options.skip ?? null;
  const resolved: ResolvedReference[] = [
    ...(options.promptReferences ?? []),
    ...resolveReferences(userId, options.references, skip),
  ];
  const packs = expandReferencePacks(userId, options.packIds ?? []);

  const inputs: ComposedReference[] = [];
  const seenAssets = new Set<string>();
  for (const reference of resolved) {
    if (
      isSkippedReference(skip, reference.asset_id, reference.version_number)
    ) continue;
    if (seenAssets.has(reference.asset_id)) continue;
    const asset = getAssetById(reference.asset_id);
    // Resolution verified the asset + version; only a concurrent change can
    // make them missing here.
    if (!asset || asset.status === "deleted") continue;
    const version = getAssetVersionByNumber(asset.id, reference.version_number);
    if (!version) continue;
    const kind = mediaKindForMime(version.mime_type);
    const isAudio = (version.mime_type ?? "").toLowerCase().startsWith(
      "audio/",
    );
    const aliases = listAliases(asset.id);
    seenAssets.add(asset.id);
    inputs.push({
      asset_id: asset.id,
      version_number: version.version_number,
      slug: asset.unique_slug,
      alias: aliases[0] ?? asset.unique_slug,
      role: reference.role,
      media_kind: kind ?? (isAudio ? "audio" : null),
      pack_id: null,
      position: null,
    });
  }
  for (const item of packs.inputs) {
    if (seenAssets.has(item.asset_id)) continue;
    if (isSkippedReference(skip, item.asset_id, item.version_number)) continue;
    seenAssets.add(item.asset_id);
    inputs.push({ ...item });
  }
  // Deterministic role-group ordering (issue #218 work item 7, D-0011): job
  // inputs are ordered image → video → audio before slot assignment (the H3
  // presentation order), stable within a group — references keep their
  // composed order (body references first, then pack items by position).
  // Non-media references sort last. Callers that own a first-frame slot (the
  // i2v contract, index 0) prepend it around this function's output, so the
  // slot is never reordered.
  inputs.sort((a, b) => roleGroupRank(a) - roleGroupRank(b));
  return { inputs, warnings: packs.warnings };
}

const ROLE_GROUP_RANK: Record<string, number> = {
  image: 0,
  video: 1,
  audio: 2,
};

function roleGroupRank(input: { media_kind: string | null }): number {
  if (!input.media_kind) return 3;
  return ROLE_GROUP_RANK[input.media_kind] ?? 3;
}

/**
 * The job's reference_roles_json (D-0008 decision 2): reference alias —
 * registry alias with slug fallback, the same key @tokens resolve by — to
 * role, for role-tagged references only.
 */
export function buildReferenceRoles(
  inputs: { alias: string; role: string | null }[],
): Record<string, string> {
  const roles: Record<string, string> = {};
  for (const input of inputs) {
    if (!input.role) continue;
    roles[input.alias] = input.role;
  }
  return roles;
}

function enqueueGeneration(
  userId: number,
  kind: AssetGenerationKind,
  prompt: string,
  modelId: string | undefined,
  seed: string | undefined,
  candidates: number,
  inputs: { asset_id: string; version_number: number }[],
  target: { asset_id: string; project_id: string | null },
  device: GenerationDevice | undefined,
  profile: GenerationProfile | undefined,
  aspectRatio: string | undefined,
  resolution: number | undefined,
  referenceRoles?: Record<string, string>,
): Omit<AssetGenerateResult, "warnings"> {
  const taskType = inputs.length > 0
    ? KIND_TASK_TYPES[kind].input
    : KIND_TASK_TYPES[kind].text;
  const model = pickModel(taskType, modelId, target.project_id);
  // Output size (image kind only): concrete width/height from the aspect ratio
  // + base edge. The runner exposes these to the model (RUNNER_WIDTH/RUNNER_
  // HEIGHT env, {width}/{height} CLI args, {{width}}/{{height}} ComfyUI slots).
  // "auto" (both unset) omits them so the model's own settings decide.
  const size = kind === "image"
    ? computeImageSize(aspectRatio, resolution)
    : undefined;
  const job = createJob(userId, {
    job_type: taskType,
    model_id: model.id,
    asset_id: target.asset_id,
    project_id: target.project_id ?? undefined,
    prompt_text: prompt,
    seed,
    settings: {
      candidates,
      ...(device ? { device } : {}),
      // Quality profile (draft/production): the runner merges the model's
      // matching settings profile over default_settings (under job settings).
      ...(profile ? { profile } : {}),
      // Requested output aspect / resolution (image kind): the raw hints, plus
      // the concrete width/height computed from them when both are present.
      ...(kind === "image" && aspectRatio ? { aspect_ratio: aspectRatio } : {}),
      ...(kind === "image" && resolution !== undefined ? { resolution } : {}),
      ...(size ? { width: size.width, height: size.height } : {}),
      // The model's declared VRAM requirement, so the runner's auto-fallback
      // threshold matches the UI's pre-generation VRAM check (both read
      // vram_requirement_mb). local_cli only — other backends ignore it.
      ...(model.backend === "local_cli" && model.vram_requirement_mb != null
        ? { min_free_vram_mb: model.vram_requirement_mb }
        : {}),
    },
    input_asset_versions: inputs,
    // Role-tagged references only (D-0011): an empty map is not stored.
    ...(referenceRoles && Object.keys(referenceRoles).length > 0
      ? { reference_roles: referenceRoles }
      : {}),
  });
  return {
    job_id: job.id,
    job_type: taskType,
    asset_id: target.asset_id,
    model_id: model.id,
  };
}

/** Create a fresh asset and enqueue a prompt-based generation job for it. */
export function generateNewAsset(
  userId: number,
  options: GenerateNewAssetOptions,
): AssetGenerateResult {
  const kind = requireKind(options.kind);
  const prompt = requirePrompt(options.prompt);
  const slug = typeof options.unique_slug === "string"
    ? options.unique_slug.trim()
    : "";
  if (!SLUG_RE.test(slug)) {
    throw badRequest(
      `unique_slug must match ${SLUG_RE} (lowercase letters, digits, underscore; max 64)`,
    );
  }
  const assetType = assetTypeForKind(kind, options.asset_type);

  const scope = options.library_scope ?? "global";
  if (scope !== "global" && scope !== "project") {
    throw badRequest("library_scope must be 'global' or 'project'");
  }
  let projectId: string | undefined;
  if (scope === "project") {
    if (!options.project_id) {
      throw badRequest(
        "project_id is required when library_scope is 'project'",
      );
    }
    const project = getProjectAccessible(options.project_id, userId, "write");
    if (!project) throw notFound("Project not found");
    projectId = project.id;
  } else if (options.project_id) {
    const project = getProjectAccessible(options.project_id, userId, "write");
    if (!project) throw notFound("Project not found");
    projectId = project.id;
  }

  const composition = composeGenerationReferences(userId, {
    references: options.references,
    packIds: [options.pack_id],
  });
  const candidates = resolveCandidateCount(options.candidates);

  const asset = createAsset(
    {
      unique_slug: slug,
      display_name: options.display_name?.trim() || slug,
      asset_type: assetType,
      library_scope: projectId ? "project" : "global",
      project_id: projectId,
      description: null,
    },
    userId,
  );
  return {
    ...enqueueGeneration(
      userId,
      kind,
      prompt,
      options.model_id,
      options.seed,
      candidates,
      composition.inputs.map(({ asset_id, version_number }) => ({
        asset_id,
        version_number,
      })),
      { asset_id: asset.id, project_id: projectId ?? null },
      resolveDevice(options.device),
      resolveProfile(options.profile),
      resolveAspectRatio(options.aspect_ratio),
      resolveResolution(options.resolution),
      buildReferenceRoles(composition.inputs),
    ),
    warnings: composition.warnings,
  };
}

/** Enqueue a generation/edit job that stores new versions on an existing asset. */
export function generateIntoAsset(
  userId: number,
  assetId: string,
  options: GenerateIntoAssetOptions,
): AssetGenerateResult {
  const kind = requireKind(options.kind);
  const prompt = requirePrompt(options.prompt);

  const asset = getAssetAccessible(assetId, userId, "write");
  if (!asset) throw notFound("Asset not found");

  const activeVersion = asset.active_version_id
    ? getAssetVersion(asset.active_version_id)
    : undefined;
  const typeCompatible = kind === "image"
    ? IMAGE_ASSET_TYPES.has(asset.asset_type)
    : VIDEO_ASSET_TYPES.has(asset.asset_type);
  const activeKind = activeVersion
    ? mediaKindForMime(activeVersion.mime_type)
    : null;
  if (!typeCompatible && activeKind !== kind) {
    throw badRequest(
      `kind '${kind}' is not compatible with asset type '${asset.asset_type}'`,
    );
  }

  let current: { asset_id: string; version_number: number } | null = null;
  if (options.include_current) {
    if (!activeVersion) {
      throw badRequest("Asset has no active version to use as a reference");
    }
    if (activeKind === null) {
      throw badRequest("The active version is not an image or video");
    }
    if (!activeVersion.file_path) {
      throw badRequest("The active version has no stored file");
    }
    current = {
      asset_id: asset.id,
      version_number: activeVersion.version_number,
    };
  }
  // The current version stays at index 0 (the i2v/i2i source input); the
  // composed references follow, with the current version itself skipped.
  const composition = composeGenerationReferences(userId, {
    references: options.references,
    packIds: [options.pack_id],
    skip: current,
  });
  const inputs: { asset_id: string; version_number: number }[] = current
    ? [
      current,
      ...composition.inputs.map(({ asset_id, version_number }) => ({
        asset_id,
        version_number,
      })),
    ]
    : composition.inputs.map(({ asset_id, version_number }) => ({
      asset_id,
      version_number,
    }));

  const candidates = resolveCandidateCount(options.candidates);
  return {
    ...enqueueGeneration(
      userId,
      kind,
      prompt,
      options.model_id,
      options.seed,
      candidates,
      inputs,
      { asset_id: asset.id, project_id: asset.project_id },
      resolveDevice(options.device),
      resolveProfile(options.profile),
      resolveAspectRatio(options.aspect_ratio),
      resolveResolution(options.resolution),
      buildReferenceRoles(composition.inputs),
    ),
    warnings: composition.warnings,
  };
}

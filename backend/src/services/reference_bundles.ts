import { creativePromptFor, getScene, getShot } from "../db/scenes.ts";
import { listReferencesForSource } from "../db/references.ts";
import {
  createPackWithItems,
  listPackItemDetails,
  type ReferencePack,
  type ReferencePackInput,
  type ReferencePackItemDetail,
  slugInUse,
} from "../db/reference_packs.ts";
import { badRequest, notFound } from "../errors.ts";
import { type ComposedReference, composeGenerationReferences } from "./asset_generation.ts";
import { promptReferenceInputs } from "./creative_generation.ts";

/**
 * Reference bundles (issue #221 work item 2; DECISIONS/D-0008 decision 2):
 * a bundle IS a reference_packs row — "save current references as bundle"
 * snapshots an object's resolved role-tagged reference set into a new named
 * pack, and bulk apply attaches that pack across a scene's shots.
 *
 * The snapshot source is the same composition the generation paths use
 * (`composeGenerationReferences`, D-0011): the object's effective packs plus
 * its latest prompt's @references, deduped, registry-alias-prioritised and
 * role-group ordered. Pack items carry role + alias + position; a composed
 * entry with no role (a prompt reference tagged without one) defaults to the
 * generic `reference` role, since pack items require a role.
 *
 * Scope gating mirrors D-0008 decision 1: a bundle saved from a project scene
 * is project-scoped unless the caller explicitly asks for global.
 */

export interface ReferenceBundleSnapshotOptions {
  /** Required; the pack's display name. */
  display_name: string;
  /** Optional; derived from display_name when absent (D-0035). */
  unique_slug?: string;
  /** "project" (default) or "global" — D-0008 decision 1. The service is the
   * single source for the vocabulary and validates whatever arrives (D-0036):
   * the route passes the body's string through untouched. */
  scope?: string;
  description?: string | null;
}

export interface ReferenceBundleSnapshot {
  pack: ReferencePack;
  items: ReferencePackItemDetail[];
  /** Composition warnings (e.g. a dangling pack item), carried through. */
  warnings: string[];
}

/** Pack aliases are unique per pack case-insensitively (D-0008 decision 6):
 * a snapshot whose composed aliases collide suffixes deterministically. */
function uniqueSnapshotAlias(base: string, used: Set<string>): string {
  if (!used.has(base.toLowerCase())) {
    used.add(base.toLowerCase());
    return base;
  }
  for (let n = 2;; n += 1) {
    const candidate = `${base}-${n}`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
}

/** Derived slug for a display name: slugify, truncate, suffix collisions.
 * The suffix uses an underscore — SLUG_RE allows no hyphen, so the pack
 * route's slug rules apply here too. Returns undefined when the name yields
 * no usable slug; the caller then refuses rather than storing an invalid one. */
function deriveSlug(displayName: string): string | undefined {
  const base = displayName.toLowerCase().replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
  if (!base) return undefined;
  if (!slugInUse(base)) return base;
  // Collision suffixes start at 2, matching the snapshot alias convention
  // (-2, -3): the base name is the first candidate, 2 the first suffix.
  for (let n = 2;; n += 1) {
    const candidate = `${base}_${n}`;
    if (!slugInUse(candidate)) return candidate;
  }
}

function resolveSnapshotSlug(
  options: ReferenceBundleSnapshotOptions,
  displayName: string,
): string {
  if (options.unique_slug !== undefined) {
    // createPack validates format + uniqueness; pass the explicit slug through.
    return options.unique_slug;
  }
  const derived = deriveSlug(displayName);
  if (!derived) {
    throw badRequest(
      "unique_slug could not be derived from display_name; provide unique_slug explicitly",
    );
  }
  return derived;
}

/** Validate the snapshot options and build the pack input — no write yet
 * (D-0037): pack + items go in together inside the repository's transaction,
 * so an options failure never opens one. */
function snapshotPackInput(
  options: ReferenceBundleSnapshotOptions,
  projectId: string | null,
): ReferencePackInput {
  const displayName = options.display_name?.trim() ?? "";
  if (!displayName) throw badRequest("display_name is required");
  const scope = options.scope ?? "project";
  if (scope !== "project" && scope !== "global") {
    throw badRequest("scope must be one of: project, global");
  }
  return {
    unique_slug: resolveSnapshotSlug(options, displayName),
    display_name: displayName,
    description: options.description ?? null,
    // D-0008 decision 1: project scenes snapshot project-scoped unless the
    // caller explicitly saves global.
    project_id: scope === "global" ? null : projectId,
  };
}

/** Snapshot from a resolved composition: refuse empty, validate the pack
 * input, build the item list, then write pack + items in one transaction
 * (D-0037) — a mid-loop failure rolls the whole snapshot back instead of
 * leaving a partially populated pack behind. */
function snapshotFromComposition(
  userId: number,
  composition: { inputs: ComposedReference[]; warnings: string[] },
  options: ReferenceBundleSnapshotOptions,
  projectId: string | null,
): ReferenceBundleSnapshot {
  if (composition.inputs.length === 0) {
    throw badRequest("Nothing to snapshot: the object has no resolved references");
  }
  const packInput = snapshotPackInput(options, projectId);
  const used = new Set<string>();
  const items = composition.inputs.map((input) => ({
    asset_id: input.asset_id,
    // Pack items require a role; a role-less composed entry (a prompt
    // reference tagged without one) defaults to the generic role.
    role: input.role ?? "reference",
    alias: uniqueSnapshotAlias(input.alias, used),
  }));
  const pack = createPackWithItems(packInput, userId, items);
  return {
    pack,
    items: listPackItemDetails(pack.id),
    warnings: composition.warnings,
  };
}

/** Snapshot a scene's resolved reference set into a new named pack. */
export function snapshotSceneReferences(
  userId: number,
  sceneId: string,
  options: ReferenceBundleSnapshotOptions,
): ReferenceBundleSnapshot {
  const scene = getScene(sceneId, userId, "write");
  if (!scene) throw notFound("Scene not found");
  const prompt = creativePromptFor("scene", sceneId, userId);
  const composition = composeGenerationReferences(userId, {
    promptReferences: prompt
      ? promptReferenceInputs(listReferencesForSource("scene", prompt.version_id))
      : [],
    packIds: scene.reference_pack_ids,
  });
  return snapshotFromComposition(userId, composition, options, scene.project_id);
}

/** Snapshot a shot's effective reference set into a new named pack. The
 * effective set is the shot's own prompt references + packs when it has
 * them, otherwise the scene's (the generation inheritance rule). The shot
 * must live in `sceneId`: the caller's URL names both, and a shot that is
 * not in the named scene answers the same 404 as a missing shot — the
 * parent in the URL is part of the resource's identity (D-0036). */
export function snapshotShotReferences(
  userId: number,
  sceneId: string,
  shotId: string,
  options: ReferenceBundleSnapshotOptions,
): ReferenceBundleSnapshot {
  const shot = getShot(shotId, userId, "write");
  if (!shot) throw notFound("Shot not found");
  if (shot.scene_id !== sceneId) throw notFound("Shot not found");
  const shotPrompt = creativePromptFor("shot", shotId, userId);
  const scene = getScene(shot.scene_id, userId, "write");
  if (!scene) throw notFound("Scene not found");
  const scenePrompt = shotPrompt ? null : creativePromptFor("scene", shot.scene_id, userId);
  const prompt = shotPrompt ?? scenePrompt;
  const composition = composeGenerationReferences(userId, {
    promptReferences: prompt
      ? promptReferenceInputs(
        listReferencesForSource(shotPrompt ? "shot" : "scene", prompt.version_id),
      )
      : [],
    packIds: shot.reference_pack_ids.length > 0
      ? shot.reference_pack_ids
      : scene.reference_pack_ids,
  });
  return snapshotFromComposition(userId, composition, options, scene.project_id);
}

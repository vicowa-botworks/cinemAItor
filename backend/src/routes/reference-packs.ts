import { Router } from "@oak/oak/router";
import type { Context } from "@oak/oak";
import { type AuthedContext, authMiddleware } from "@cinemaItor/middleware/auth.ts";
import {
  addPackItem,
  createPack,
  deletePack,
  getPackAccessible,
  hasPackPermission,
  listPackItemDetails,
  listPacks,
  type ReferencePack,
  removePackItem,
  reorderPackItem,
  updatePack,
} from "@cinemaItor/db/reference_packs.ts";
import { badRequest, forbidden, notFound, unauthorized } from "@cinemaItor/errors.ts";
import type { OperationMeta } from "@cinemaItor/openapi/types.ts";
import { errorResponses, ref } from "@cinemaItor/openapi/types.ts";

/**
 * Reference packs (issue #218, refpacks Phase 1a; DECISIONS/D-0008).
 *
 * Permission model mirrors assets (D-0008 decision 1): global packs are
 * readable by any authenticated user and mutable by their creator or an
 * admin; project packs follow the project permission rank (read / write /
 * admin), mutations split write (update, items) vs admin (delete).
 *
 * Route-level error pattern mirrors routes/assets.ts: 404 when the pack is
 * missing or not readable, 403 when it exists but the caller lacks the rank
 * for the mutation.
 */

async function readJsonBody(ctx: Context): Promise<Record<string, unknown>> {
  const body = ctx.request.body;
  if (body.type() !== "json") {
    throw badRequest("Request body must be JSON");
  }
  return await body.json() as Record<string, unknown>;
}

function requireUserId(ctx: Context): number {
  const userId = (ctx as AuthedContext).userId;
  if (!userId) throw unauthorized("Authentication required");
  return userId;
}

interface ParamContext extends AuthedContext {
  params: { id?: string; itemId?: string };
}

/** Readable-pack gate: 404 when missing or not readable (assets pattern). */
function requirePack(ctx: ParamContext): ReferencePack {
  const userId = requireUserId(ctx);
  const pack = getPackAccessible(ctx.params.id ?? "", userId, "read");
  if (!pack) throw notFound("Reference pack not found");
  return pack;
}

function requireWritable(ctx: ParamContext, pack: ReferencePack): void {
  const userId = requireUserId(ctx);
  if (!hasPackPermission(userId, pack.id, "write")) throw forbidden();
}

function requirePackAdmin(ctx: ParamContext, pack: ReferencePack): void {
  const userId = requireUserId(ctx);
  if (!hasPackPermission(userId, pack.id, "admin")) throw forbidden();
}

function packView(pack: ReferencePack): Record<string, unknown> {
  return { ...pack };
}

function validatePackCreate(body: Record<string, unknown>): {
  unique_slug: string;
  display_name: string;
  description?: string | null;
  project_id?: string | null;
} {
  const unique_slug = body.unique_slug;
  if (typeof unique_slug !== "string" || !unique_slug) {
    throw badRequest("unique_slug is required");
  }
  const display_name = body.display_name;
  if (typeof display_name !== "string" || !display_name.trim()) {
    throw badRequest("display_name is required");
  }
  let description: string | null | undefined;
  if (body.description !== undefined) {
    if (body.description !== null && typeof body.description !== "string") {
      throw badRequest("description must be a string");
    }
    description = body.description as string | null;
  }
  let project_id: string | null | undefined;
  if (body.project_id !== undefined) {
    if (body.project_id !== null && typeof body.project_id !== "string") {
      throw badRequest("project_id must be a string");
    }
    project_id = body.project_id as string | null;
  }
  return { unique_slug, display_name, description, project_id };
}

function validatePackUpdate(body: Record<string, unknown>): {
  display_name?: string;
  description?: string | null;
} {
  const updates: { display_name?: string; description?: string | null } = {};
  if (body.display_name !== undefined) {
    if (typeof body.display_name !== "string" || !body.display_name.trim()) {
      throw badRequest("display_name cannot be empty");
    }
    updates.display_name = body.display_name;
  }
  if (body.description !== undefined) {
    if (body.description !== null && typeof body.description !== "string") {
      throw badRequest("description must be a string");
    }
    updates.description = body.description as string | null;
  }
  if (updates.display_name === undefined && updates.description === undefined) {
    throw badRequest("nothing to update: provide display_name or description");
  }
  return updates;
}

function validateItemCreate(body: Record<string, unknown>): {
  asset_id: string;
  role: unknown;
  alias?: unknown;
} {
  const asset_id = body.asset_id;
  if (typeof asset_id !== "string" || !asset_id) {
    throw badRequest("asset_id is required");
  }
  if (body.role === undefined) throw badRequest("role is required");
  let alias: unknown;
  if (body.alias !== undefined && body.alias !== null) {
    alias = body.alias;
  }
  return { asset_id, role: body.role, alias };
}

export const referencePackRouter = new Router()
  .get("/api/v1/reference-packs", authMiddleware, (ctx, _next) => {
    const userId = requireUserId(ctx);
    const search = ctx.request.url as unknown as URL;
    const projectId = search.searchParams.get("project") ?? undefined;
    ctx.response.body = listPacks(userId, { project_id: projectId });
  })
  .post("/api/v1/reference-packs", authMiddleware, async (ctx, _next) => {
    const userId = requireUserId(ctx);
    const input = validatePackCreate(await readJsonBody(ctx));
    const pack = createPack(input, userId);
    ctx.response.status = 201;
    ctx.response.body = packView(pack);
  })
  .get("/api/v1/reference-packs/:id", authMiddleware, (ctx, _next) => {
    const pack = requirePack(ctx);
    ctx.response.body = {
      ...packView(pack),
      items: listPackItemDetails(pack.id),
    };
  })
  .patch("/api/v1/reference-packs/:id", authMiddleware, async (ctx, _next) => {
    const pack = requirePack(ctx);
    requireWritable(ctx, pack);
    const updates = validatePackUpdate(await readJsonBody(ctx));
    const updated = updatePack(requireUserId(ctx), pack.id, updates);
    if (!updated) throw notFound("Reference pack not found");
    ctx.response.body = packView(updated);
  })
  .delete("/api/v1/reference-packs/:id", authMiddleware, (ctx, _next) => {
    const pack = requirePack(ctx);
    requirePackAdmin(ctx, pack);
    deletePack(requireUserId(ctx), pack.id);
    ctx.response.body = { message: "Reference pack deleted" };
  })
  .post("/api/v1/reference-packs/:id/items", authMiddleware, async (ctx, _next) => {
    const pack = requirePack(ctx);
    requireWritable(ctx, pack);
    const input = validateItemCreate(await readJsonBody(ctx));
    const item = addPackItem(requireUserId(ctx), pack.id, input);
    ctx.response.status = 201;
    ctx.response.body = item;
  })
  .patch("/api/v1/reference-packs/:id/items/:itemId", authMiddleware, async (ctx, _next) => {
    const pack = requirePack(ctx);
    requireWritable(ctx, pack);
    const body = await readJsonBody(ctx);
    const position = body.position;
    if (typeof position !== "number" || !Number.isInteger(position) || position < 1) {
      throw badRequest("position must be a positive integer");
    }
    const items = reorderPackItem(
      requireUserId(ctx),
      pack.id,
      (ctx as ParamContext).params.itemId ?? "",
      position,
    );
    ctx.response.body = items;
  })
  .delete("/api/v1/reference-packs/:id/items/:itemId", authMiddleware, (ctx, _next) => {
    const pack = requirePack(ctx);
    requireWritable(ctx, pack);
    removePackItem(
      requireUserId(ctx),
      pack.id,
      (ctx as ParamContext).params.itemId ?? "",
    );
    ctx.response.body = { message: "Pack item removed" };
  });

export const openApiOps: Record<string, OperationMeta> = {
  "GET /api/v1/reference-packs": {
    summary: "List reference packs",
    description: "Lists the reference packs the caller can read: global packs " +
      "always, project packs of projects the caller can read. With ?project= " +
      "the list is restricted to that project's packs plus the global ones.",
    parameters: {
      project: {
        schema: { type: "string" },
        description: "Only this project's packs (global packs are always included)",
      },
    },
    responses: {
      200: {
        description: "The accessible reference packs",
        schema: { type: "array", items: ref("ReferencePack") },
      },
      ...errorResponses(401),
    },
  },
  "POST /api/v1/reference-packs": {
    summary: "Create a reference pack",
    description: "Creates a pack. Without project_id the pack is global " +
      "(anyone reads it; the creator or an admin mutates it); with project_id " +
      "it belongs to that project (permission-gated like the project's " +
      "assets). The slug must be unique across all packs.",
    requestBody: { schema: ref("ReferencePackCreateRequest") },
    responses: {
      201: {
        description: "The created pack",
        schema: ref("ReferencePack"),
      },
      ...errorResponses(400, 401, 403, 404, 409),
    },
  },
  "GET /api/v1/reference-packs/{id}": {
    summary: "One reference pack with its items",
    responses: {
      200: {
        description: "The pack with its ordered items (each with asset identity)",
        schema: ref("ReferencePackDetail"),
      },
      ...errorResponses(401, 404),
    },
  },
  "PATCH /api/v1/reference-packs/{id}": {
    summary: "Update a reference pack's name or description",
    description: "The slug is immutable. Requires write permission (project " +
      "write for project packs; creator or admin for global packs).",
    requestBody: { schema: ref("ReferencePackUpdateRequest") },
    responses: {
      200: {
        description: "The updated pack",
        schema: ref("ReferencePack"),
      },
      ...errorResponses(400, 401, 403, 404),
    },
  },
  "DELETE /api/v1/reference-packs/{id}": {
    summary: "Delete a reference pack",
    description: "Requires admin rank: project admin for project packs, " +
      "creator or admin for global packs. Its items are removed with it, and " +
      "every scene, shot, and storyboard panel that attaches the pack is " +
      "detached from it in the same transaction (issue #226) — no dangling " +
      "attachment ids are left behind.",
    responses: {
      200: {
        description: "Deletion confirmation",
        schema: {
          type: "object",
          properties: { message: { type: "string" } },
        },
      },
      ...errorResponses(401, 403, 404),
    },
  },
  "POST /api/v1/reference-packs/{id}/items": {
    summary: "Add an asset to a pack",
    description: "Adds the caller-readable asset as a role-tagged pack item " +
      "at the next position. The role must be one of the canonical " +
      "vocabulary (subject, character, item, outfit, location, style, " +
      "reference, motion, video, audio); the alias is optional, unique per " +
      "pack case-insensitively, and 409s on clash.",
    requestBody: { schema: ref("ReferencePackItemCreateRequest") },
    responses: {
      201: {
        description: "The created item",
        schema: ref("ReferencePackItem"),
      },
      ...errorResponses(400, 401, 403, 404, 409),
    },
  },
  "PATCH /api/v1/reference-packs/{id}/items/{itemId}": {
    summary: "Reorder a pack item",
    description: "Moves the item to the given 1-based position with swap " +
      "semantics: the item currently at the target position moves back to " +
      "this item's position (the track reorder pattern). Returns the full " +
      "ordered item list.",
    requestBody: { schema: ref("ReferencePackItemUpdateRequest") },
    responses: {
      200: {
        description: "The pack's items in their new order",
        schema: { type: "array", items: ref("ReferencePackItem") },
      },
      ...errorResponses(400, 401, 403, 404),
    },
  },
  "DELETE /api/v1/reference-packs/{id}/items/{itemId}": {
    summary: "Remove an item from a pack",
    responses: {
      200: {
        description: "Removal confirmation",
        schema: {
          type: "object",
          properties: { message: { type: "string" } },
        },
      },
      ...errorResponses(401, 403, 404),
    },
  },
};

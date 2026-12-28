import { Router } from "@oak/oak/router";
import type { Context } from "@oak/oak";
import {
  getLlmSettingsView,
  isLlmConfigured,
  updateLlmSettings,
} from "@cinemaItor/db/llm_settings.ts";
import { type AuthedContext, authMiddleware } from "@cinemaItor/middleware/auth.ts";
import { getUserById } from "@cinemaItor/db/schema.ts";
import {
  AppError,
  badRequest,
  ERROR_CODES,
  forbidden,
  notFound,
  unauthorized,
} from "@cinemaItor/errors.ts";
import { chatLlm, type LlmMessage, testLlmConnection } from "@cinemaItor/services/llm_client.ts";
import {
  type AgentProposal,
  type AgentStep,
  agentToolDefs,
  approveProposal,
  listProposals,
  mcpAgentTools,
  mcpToolDefs,
  rejectProposal,
  runAgent,
} from "@cinemaItor/services/llm_agent.ts";
import {
  ASSIST_PURPOSES,
  type AssistPurpose,
  buildAssistMessages,
  ensureRefsPreserved,
} from "@cinemaItor/services/llm_assist.ts";
import { getModel } from "@cinemaItor/db/models.ts";
import { getSkill } from "@cinemaItor/db/skills.ts";
import { composeGenerationReferences } from "@cinemaItor/services/asset_generation.ts";
import { compileReferenceManifest } from "@cinemaItor/services/reference_compilation.ts";
import {
  deleteConversation,
  getConversation,
  listConversations,
  logAgentTurn,
  logProposalEvent,
} from "@cinemaItor/db/llm_conversations.ts";
import { logAudit } from "@cinemaItor/services/audit.ts";
import type { OperationMeta } from "@cinemaItor/openapi/types.ts";
import { errorResponses, ref } from "@cinemaItor/openapi/types.ts";

function requireUserId(ctx: Context): number {
  const userId = (ctx as AuthedContext).userId;
  if (!userId) throw unauthorized("Authentication required");
  return userId;
}

function requireAdmin(ctx: Context): number {
  const userId = requireUserId(ctx);
  const user = getUserById(userId);
  if (!user || user.role !== "admin") {
    throw forbidden("Admin role required for LLM settings");
  }
  return userId;
}

async function readJsonBody(ctx: Context): Promise<Record<string, unknown>> {
  const body = ctx.request.body;
  if (body.type() !== "json") {
    throw badRequest("Request body must be JSON");
  }
  return await body.json() as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function handleGetSettings(ctx: Context): void {
  requireAdmin(ctx);
  ctx.response.body = { ...getLlmSettingsView(), configured: isLlmConfigured() };
}

function handleStatus(ctx: Context): void {
  requireUserId(ctx);
  ctx.response.body = { configured: isLlmConfigured() };
}

function handleUpdateSettings(ctx: Context, body: Record<string, unknown>): void {
  const adminId = requireAdmin(ctx);
  const update: Parameters<typeof updateLlmSettings>[0] = {};
  let touched = false;

  for (const [key, value] of Object.entries(body)) {
    switch (key) {
      case "enabled": {
        if (typeof value !== "boolean") throw badRequest("enabled must be a boolean");
        update.enabled = value;
        touched = true;
        break;
      }
      case "base_url": {
        if (typeof value !== "string" || !value.trim()) {
          throw badRequest("base_url must be a non-empty string");
        }
        let parsed: URL;
        try {
          parsed = new URL(value.trim());
        } catch {
          throw badRequest("base_url is not a valid URL");
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw badRequest("base_url must use http or https");
        }
        update.baseUrl = value;
        touched = true;
        break;
      }
      case "api_key": {
        if (value !== null && typeof value !== "string") {
          throw badRequest("api_key must be a string or null to clear");
        }
        update.apiKey = value;
        touched = true;
        break;
      }
      case "model": {
        if (typeof value !== "string" || !value.trim()) {
          throw badRequest("model must be a non-empty string");
        }
        update.model = value;
        touched = true;
        break;
      }
      case "temperature": {
        if (typeof value !== "string" || !value.trim()) {
          throw badRequest("temperature must be a string");
        }
        const parsed = Number(value);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10) {
          throw badRequest("temperature must be a number between 0 and 10");
        }
        update.temperature = value.trim();
        touched = true;
        break;
      }
      case "max_tokens": {
        if (typeof value !== "string" || !value.trim()) {
          throw badRequest("max_tokens must be a string");
        }
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1_000_000) {
          throw badRequest("max_tokens must be an integer between 1 and 1000000");
        }
        update.maxTokens = value.trim();
        touched = true;
        break;
      }
      case "timeout_seconds": {
        if (
          typeof value !== "number" || !Number.isInteger(value) ||
          value < 1 || value > 3600
        ) {
          throw badRequest("timeout_seconds must be an integer between 1 and 3600");
        }
        update.timeoutSeconds = value;
        touched = true;
        break;
      }
      default:
        throw badRequest(`Unknown LLM setting '${key}'`);
    }
  }
  if (!touched) throw badRequest("No valid fields to update");

  const view = updateLlmSettings(update);
  logAudit(adminId, "llm.settings_update", "setting", Object.keys(update).join(","));
  ctx.response.body = { ...view, configured: isLlmConfigured() };
}

// ---------------------------------------------------------------------------
// Test + chat
// ---------------------------------------------------------------------------

async function handleTest(ctx: Context): Promise<void> {
  requireAdmin(ctx);
  // Probe with the tool set a real copilot turn assembles: the built-in admin
  // defs plus every connected MCP server's schema, passed through unchanged.
  // That pass-through is exactly the material a strict gateway refuses, so
  // probing without it can go green while the copilot still fails.
  const mcpEntries = await mcpAgentTools(true);
  const result = await testLlmConnection([
    ...agentToolDefs(true),
    ...mcpToolDefs(mcpEntries),
  ]);
  if (!result.ok) {
    const { status, code, message, details } = result.error;
    ctx.response.status = status;
    ctx.response.body = { error: { code, message, details, traceId: "" } };
    return;
  }
  ctx.response.body = {
    ok: true,
    latency_ms: result.latencyMs,
    model: result.model,
    content: result.content,
    tools: result.tools,
  };
}

function parseChatBody(body: Record<string, unknown>) {
  const rawMessages = body.messages;
  if (
    !Array.isArray(rawMessages) || rawMessages.length === 0 ||
    rawMessages.length > 32
  ) {
    throw badRequest("messages must be an array of 1 to 32 items");
  }
  const messages: LlmMessage[] = rawMessages.map((raw, index) => {
    const msg = raw as { role?: unknown; content?: unknown };
    if (
      typeof msg !== "object" || msg === null ||
      (msg.role !== "system" && msg.role !== "user" && msg.role !== "assistant")
    ) {
      throw badRequest(`messages[${index}].role must be system, user or assistant`);
    }
    if (typeof msg.content !== "string") {
      throw badRequest(`messages[${index}].content must be a string`);
    }
    const limit = msg.role === "system" ? 16_000 : 32_000;
    if (msg.content.length > limit) {
      throw badRequest(
        `messages[${index}].content exceeds ${limit} characters`,
      );
    }
    return { role: msg.role, content: msg.content };
  });

  let model: string | undefined;
  if (body.model !== undefined) {
    if (
      typeof body.model !== "string" || !body.model.trim() ||
      body.model.trim().length > 200
    ) {
      throw badRequest("model must be a non-empty string of at most 200 chars");
    }
    model = body.model.trim();
  }
  let temperature: number | undefined;
  if (body.temperature !== undefined) {
    if (
      typeof body.temperature !== "number" || !Number.isFinite(body.temperature) ||
      body.temperature < 0 || body.temperature > 10
    ) {
      throw badRequest("temperature must be a number between 0 and 10");
    }
    temperature = body.temperature;
  }
  let maxTokens: number | undefined;
  if (body.max_tokens !== undefined) {
    if (
      typeof body.max_tokens !== "number" ||
      !Number.isInteger(body.max_tokens) || body.max_tokens < 1 ||
      body.max_tokens > 1_000_000
    ) {
      throw badRequest("max_tokens must be an integer between 1 and 1000000");
    }
    maxTokens = body.max_tokens;
  }
  return { messages, model, temperature, maxTokens };
}

async function handleChat(ctx: Context): Promise<void> {
  requireUserId(ctx);
  const body = await readJsonBody(ctx);
  const { messages, model, temperature, maxTokens } = parseChatBody(body);
  const result = await chatLlm({ messages, model, temperature, maxTokens });
  ctx.response.body = {
    content: result.content,
    model: result.model,
    usage: result.usage,
  };
}

// ---------------------------------------------------------------------------
// Assist
// ---------------------------------------------------------------------------

/**
 * One entry of the assist request's `references` field (issue #220): the
 * picker's role-tagged selection, carried for the label manifest (D-0020).
 * The alias is the D-0018 forward-compat carry the generation routes drop —
 * it names the manifest entry here, taking precedence over the registry alias.
 */
interface AssistReferenceInput {
  asset_id: string;
  role?: string;
  alias?: string;
  version_number?: number;
}

/**
 * Seeded reference-guide skills whose label taxonomy the manifest implements
 * (D-0020). A new seeded guide joins this registry when it is added.
 */
const REFERENCE_GUIDE_SKILL_IDS = ["sys-minimax-h3-reference"];

/** True when an enabled reference-guide skill is scoped to the model. */
function modelHasReferenceGuide(modelId: string): boolean {
  return REFERENCE_GUIDE_SKILL_IDS.some((id) => {
    const skill = getSkill(id);
    return !!skill?.enabled &&
      (skill.definition.assistant?.model_ids ?? []).includes(modelId);
  });
}

/**
 * The deterministic label manifest for an enhance_prompt assist (issue #220,
 * D-0020): null unless the request carries role-tagged references and the
 * target model carries a seeded reference-guide skill. Resolution reuses the
 * #218 generation composition, so the manifest's ordering and dedupe are
 * identical to the job-input ordering; the request's per-entry alias takes
 * precedence over the registry alias.
 */
function compileAssistManifest(
  userId: number,
  purpose: AssistPurpose,
  references: AssistReferenceInput[] | undefined,
  model: ReturnType<typeof getModel>,
): string | null {
  if (purpose !== "enhance_prompt" || !references?.length) return null;
  // Resolve once, fail-fast like the generation routes (D-0020): the same
  // references array rides from the picker into the generate call, which 404s
  // on an unreadable asset and 400s on a missing version — surfacing the
  // defect at assist time with the identical message keeps the two paths
  // agreeing instead of silently dropping entries.
  const composition = composeGenerationReferences(userId, { references });
  // The manifest itself is gated on the target model carrying a reference
  // guide; without one the request is unchanged (zero-change criterion).
  if (!model || !modelHasReferenceGuide(model.id)) return null;
  const roleTagged = composition.inputs.filter((input) => input.role);
  if (roleTagged.length === 0) return null;
  const aliasByAsset = new Map<string, string>();
  for (const reference of references) {
    if (reference.alias && !aliasByAsset.has(reference.asset_id)) {
      aliasByAsset.set(reference.asset_id, reference.alias);
    }
  }
  return compileReferenceManifest(
    roleTagged.map((input) => ({
      slug: input.slug,
      alias: aliasByAsset.get(input.asset_id) ?? input.alias,
      role: input.role as string,
      media_kind: input.media_kind,
      version_number: input.version_number,
    })),
  ).text || null;
}

function parseAssistReferences(value: unknown): AssistReferenceInput[] {
  if (!Array.isArray(value)) throw badRequest("references must be an array");
  return value.map((entry, index) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw badRequest(`references[${index}] must be an object`);
    }
    const ref = entry as Record<string, unknown>;
    const assetId = typeof ref.asset_id === "string" ? ref.asset_id.trim() : "";
    if (!assetId) throw badRequest(`references[${index}].asset_id is required`);
    const parsed: AssistReferenceInput = { asset_id: assetId };
    if (typeof ref.role === "string" && ref.role.trim()) {
      parsed.role = ref.role.trim();
    }
    if (typeof ref.alias === "string" && ref.alias.trim()) {
      parsed.alias = ref.alias.trim();
    }
    if (ref.version_number !== undefined && ref.version_number !== null) {
      if (
        typeof ref.version_number !== "number" || !Number.isInteger(
          ref.version_number,
        ) || ref.version_number < 1
      ) {
        throw badRequest(
          `references[${index}].version_number must be a positive integer`,
        );
      }
      parsed.version_number = ref.version_number;
    }
    return parsed;
  });
}

function parseAssistBody(body: Record<string, unknown>) {
  const purpose = body.purpose;
  if (typeof purpose !== "string" || !ASSIST_PURPOSES.includes(purpose as AssistPurpose)) {
    throw badRequest(`purpose must be one of: ${ASSIST_PURPOSES.join(", ")}`);
  }
  const context = body.context;
  if (typeof context !== "string" || context.trim().length === 0) {
    throw badRequest("context must be a non-empty string");
  }
  if (context.length > 32_000) {
    throw badRequest("context exceeds 32000 characters");
  }
  let modelId: string | undefined;
  if (body.model_id !== undefined) {
    if (typeof body.model_id !== "string" || !body.model_id.trim()) {
      throw badRequest("model_id must be a non-empty string");
    }
    modelId = body.model_id.trim();
  }
  let skillId: string | undefined;
  if (body.skill_id !== undefined) {
    if (typeof body.skill_id !== "string" || !body.skill_id.trim()) {
      throw badRequest("skill_id must be a non-empty string");
    }
    skillId = body.skill_id.trim();
  }
  let maxTokens: number | undefined;
  if (body.max_tokens !== undefined) {
    if (
      typeof body.max_tokens !== "number" ||
      !Number.isInteger(body.max_tokens) || body.max_tokens < 1 ||
      body.max_tokens > 1_000_000
    ) {
      throw badRequest("max_tokens must be an integer between 1 and 1000000");
    }
    maxTokens = body.max_tokens;
  }
  let references: AssistReferenceInput[] | undefined;
  if (body.references !== undefined) {
    references = parseAssistReferences(body.references);
  }
  return {
    purpose: purpose as AssistPurpose,
    context,
    modelId,
    skillId,
    maxTokens,
    references,
  };
}

async function handleAssist(ctx: Context): Promise<void> {
  const userId = requireUserId(ctx);
  const body = await readJsonBody(ctx);
  const { purpose, context, modelId, skillId, maxTokens, references } = parseAssistBody(body);

  if (purpose !== "enhance_prompt" && (modelId || skillId || references)) {
    throw badRequest(
      "model_id, skill_id and references are only supported for purpose 'enhance_prompt'",
    );
  }

  let model = undefined as ReturnType<typeof getModel> | undefined;
  if (modelId) {
    model = getModel(modelId);
    if (!model) throw badRequest(`Unknown model_id '${modelId}'`);
    if (!model.enabled) throw badRequest(`Model '${model.id}' is not enabled`);
  }

  let skill: ReturnType<typeof getSkill> | undefined;
  if (skillId) {
    skill = getSkill(skillId);
    if (!skill) throw badRequest(`Unknown skill_id '${skillId}'`);
    if (!skill.definition.assistant) {
      throw badRequest(`Skill '${skill.id}' has no assistant block`);
    }
  }

  if (model && skill) {
    const assistant = skill.definition.assistant!;
    const modelIds = assistant.model_ids ?? [];
    if (modelIds.length > 0) {
      // Model-scoped guide: it applies only to the listed models.
      if (!modelIds.includes(model.id)) {
        throw badRequest(
          `Skill '${skill.id}' applies to model(s) [${modelIds.join(", ")}] but the ` +
            `target model is '${model.id}'`,
        );
      }
    } else {
      const skillTypes = assistant.model_task_types;
      const overlap = model.task_types.filter((t) => skillTypes.includes(t));
      if (skillTypes.length > 0 && overlap.length === 0) {
        throw badRequest(
          `Skill '${skill.id}' targets task types [${skillTypes.join(", ")}] which do not ` +
            `overlap the task types of model '${model.id}' [${model.task_types.join(", ")}]`,
        );
      }
    }
  }

  const manifest = compileAssistManifest(userId, purpose, references, model);
  const result = await chatLlm({
    messages: buildAssistMessages(purpose, context, { model, skill, manifest }),
    maxTokens,
  });
  if (result.content === null) {
    throw new AppError(
      ERROR_CODES.LLM_BAD_RESPONSE,
      "The LLM endpoint returned an unexpected response: the response has no content",
      { status: 502 },
    );
  }
  const content = purpose === "enhance_prompt"
    ? ensureRefsPreserved(result.content, context)
    : result.content;
  ctx.response.body = { purpose, content };
}

// ---------------------------------------------------------------------------
// Agent (model copilot)
// ---------------------------------------------------------------------------

function isAdminUser(userId: number): boolean {
  const user = getUserById(userId);
  return user !== undefined && user.role === "admin";
}

interface ProposalParamContext extends AuthedContext {
  params: { id?: string };
}

function proposalParam(ctx: Context): string {
  const id = (ctx as ProposalParamContext).params?.id ?? "";
  if (!id) throw notFound("Proposal not found");
  return id;
}

function optionalConversationId(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw badRequest("conversation_id must be a string");
  const id = value.trim();
  if (id.length === 0 || id.length > 128) {
    throw badRequest("conversation_id must be 1-128 characters");
  }
  return id;
}

/** The last user message of the raw history (the turn just answered), with
 *  the client's synthetic flag (auto-continue follow-ups) when present. */
function lastUserTurn(
  body: Record<string, unknown>,
): { content: string; synthetic: boolean } | null {
  const raw = Array.isArray(body.history) ? body.history : null;
  if (!raw) return null;
  for (let i = raw.length - 1; i >= 0; i--) {
    const m = raw[i] as Record<string, unknown> | null;
    if (m && m.role === "user" && typeof m.content === "string") {
      return { content: m.content, synthetic: m.synthetic === true };
    }
  }
  return null;
}

/** First user message of the conversation, trimmed to a title. */
function conversationTitle(body: Record<string, unknown>): string {
  const raw = Array.isArray(body.history) ? body.history : [];
  for (const entry of raw) {
    const m = entry as Record<string, unknown> | null;
    if (m && m.role === "user" && typeof m.content === "string") {
      return m.content.replace(/\s+/g, " ").trim().slice(0, 80);
    }
  }
  return "";
}

function logTurnSafe(
  userId: number,
  isAdmin: boolean,
  body: Record<string, unknown>,
  conversationId: string | undefined,
  model: string,
  reply: string,
  steps: AgentStep[],
  proposals: AgentProposal[],
): void {
  if (!conversationId) return;
  const userTurn = lastUserTurn(body);
  try {
    logAgentTurn({
      conversationId,
      userId,
      isAdmin,
      title: conversationTitle(body),
      model: model || null,
      userMessage: {
        content: (userTurn?.content ?? "").slice(0, 20000),
        synthetic: userTurn?.synthetic ?? false,
      },
      assistantMessage: {
        content: reply.slice(0, 20000),
        steps,
        proposals,
      },
    });
  } catch (err) {
    // Conversation logging is best-effort: a storage failure must not fail the turn.
    console.warn("[llm] failed to log copilot conversation turn:", err);
  }
}

async function handleAgent(ctx: Context): Promise<void> {
  const userId = requireUserId(ctx);
  const body = await readJsonBody(ctx);
  let model: string | undefined;
  if (body.model !== undefined) {
    if (typeof body.model !== "string" || !body.model.trim()) {
      throw badRequest("model must be a non-empty string");
    }
    model = body.model.trim();
  }
  const conversationId = optionalConversationId(body.conversation_id);
  const result = await runAgent({
    history: body.history,
    userId,
    isAdmin: isAdminUser(userId),
    model,
    conversationId,
  });
  logAudit(
    userId,
    "llm.agent_run",
    "llm",
    "agent",
    {
      iterations: result.iterations,
      truncated: result.truncated,
      tools: result.steps.map((s) => s.tool),
    },
  );
  logTurnSafe(
    userId,
    isAdminUser(userId),
    body,
    conversationId,
    result.model,
    result.reply,
    result.steps,
    result.proposals,
  );
  ctx.response.body = {
    reply: result.reply,
    model: result.model,
    iterations: result.iterations,
    truncated: result.truncated,
    steps: result.steps,
    proposals: result.proposals,
    approval_dead_end: result.approval_dead_end,
  };
}

function logProposalOutcomeSafe(
  proposal: { id: string; conversation_id?: string },
  userId: number,
  isAdmin: boolean,
  outcome: "approved" | "rejected",
): void {
  const conversationId = proposal.conversation_id;
  if (!conversationId) return;
  try {
    logProposalEvent(conversationId, userId, isAdmin, proposal.id, outcome);
  } catch (err) {
    // Best-effort: the outcome still applies, only the log row is lost.
    console.warn("[llm] failed to log proposal outcome:", err);
  }
}

async function handleApproveProposal(ctx: Context): Promise<void> {
  const userId = requireUserId(ctx);
  const id = proposalParam(ctx);
  const { proposal, result } = await approveProposal(id, userId, isAdminUser(userId));
  logAudit(userId, "llm.proposal_approve", proposal.tool, proposal.id);
  logProposalOutcomeSafe(proposal, userId, isAdminUser(userId), "approved");
  ctx.response.body = { proposal, result };
}

function handleRejectProposal(ctx: Context): void {
  const userId = requireUserId(ctx);
  const id = proposalParam(ctx);
  const proposal = rejectProposal(id, isAdminUser(userId));
  logAudit(userId, "llm.proposal_reject", proposal.tool, proposal.id);
  logProposalOutcomeSafe(proposal, userId, isAdminUser(userId), "rejected");
  ctx.response.body = { proposal };
}

function handleListProposals(ctx: Context): void {
  const userId = requireUserId(ctx);
  ctx.response.body = { proposals: listProposals(userId, isAdminUser(userId)) };
}

// ---------------------------------------------------------------------------
// Conversation log
// ---------------------------------------------------------------------------

interface ConversationParamContext extends AuthedContext {
  params: { id?: string };
}

function conversationParam(ctx: Context): string {
  const id = (ctx as ConversationParamContext).params?.id ?? "";
  if (!id) throw notFound("Conversation not found");
  return id;
}

function handleListConversations(ctx: Context): void {
  const userId = requireUserId(ctx);
  ctx.response.body = { conversations: listConversations(userId, isAdminUser(userId)) };
}

function handleGetConversation(ctx: Context): void {
  const userId = requireUserId(ctx);
  ctx.response.body = {
    conversation: getConversation(conversationParam(ctx), userId, isAdminUser(userId)),
  };
}

function handleDeleteConversation(ctx: Context): void {
  const userId = requireUserId(ctx);
  const id = conversationParam(ctx);
  deleteConversation(id, userId, isAdminUser(userId));
  logAudit(userId, "llm.conversation_delete", "conversation", id);
  ctx.response.status = 204;
}

// ---------------------------------------------------------------------------
// Router + OpenAPI metadata
// ---------------------------------------------------------------------------

export const router = new Router()
  .get("/api/v1/llm/settings", authMiddleware, handleGetSettings)
  .put("/api/v1/llm/settings", authMiddleware, async (ctx: Context) => {
    await handleUpdateSettings(ctx, await readJsonBody(ctx));
  })
  .get("/api/v1/llm/status", authMiddleware, handleStatus)
  .post("/api/v1/llm/test", authMiddleware, handleTest)
  .post("/api/v1/llm/chat", authMiddleware, handleChat)
  .post("/api/v1/llm/assist", authMiddleware, handleAssist)
  .post("/api/v1/llm/agent", authMiddleware, handleAgent)
  .get("/api/v1/llm/proposals", authMiddleware, handleListProposals)
  .post("/api/v1/llm/proposals/:id/approve", authMiddleware, handleApproveProposal)
  .post("/api/v1/llm/proposals/:id/reject", authMiddleware, handleRejectProposal)
  .get("/api/v1/llm/conversations", authMiddleware, handleListConversations)
  .get("/api/v1/llm/conversations/:id", authMiddleware, handleGetConversation)
  .delete("/api/v1/llm/conversations/:id", authMiddleware, handleDeleteConversation);

const LlmSettingsViewSchema = {
  type: "object",
  required: [
    "enabled",
    "baseUrl",
    "apiKeySet",
    "model",
    "temperature",
    "maxTokens",
    "timeoutSeconds",
  ],
  properties: {
    enabled: { type: "boolean" },
    baseUrl: { type: "string" },
    apiKeySet: { type: "boolean" },
    model: { type: "string" },
    temperature: { type: "string" },
    maxTokens: { type: "string" },
    timeoutSeconds: { type: "integer" },
  },
} as const;

export const openApiOps: Record<string, OperationMeta> = {
  "GET /api/v1/llm/settings": {
    summary: "Get LLM endpoint settings (API key masked)",
    adminOnly: true,
    responses: {
      200: {
        description: "Current settings; the API key is only reported as a boolean",
        schema: {
          ...LlmSettingsViewSchema,
          required: [
            "enabled",
            "baseUrl",
            "apiKeySet",
            "model",
            "temperature",
            "maxTokens",
            "timeoutSeconds",
            "configured",
          ],
          properties: {
            ...LlmSettingsViewSchema.properties,
            configured: { type: "boolean" },
          },
        },
      },
      ...errorResponses(401, 403),
    },
  },
  "PUT /api/v1/llm/settings": {
    summary: "Update LLM endpoint settings (partial)",
    adminOnly: true,
    description: "Partial update of the OpenAI-compatible LLM endpoint. api_key accepts a " +
      "string (set/replace) or null (clear).",
    requestBody: {
      description: "Any subset of the settings fields",
      schema: {
        type: "object",
        properties: {
          enabled: { type: "boolean" },
          base_url: { type: "string" },
          api_key: { type: ["string", "null"] },
          model: { type: "string" },
          temperature: { type: "string" },
          max_tokens: { type: "string" },
          timeout_seconds: { type: "integer" },
        },
      },
    },
    responses: {
      200: { description: "Updated settings", schema: ref("LlmSettings") },
      ...errorResponses(400, 401, 403),
    },
  },
  "GET /api/v1/llm/status": {
    summary: "Coarse LLM status for creative UIs",
    responses: {
      200: {
        description: "Whether an LLM is enabled and fully configured",
        schema: {
          type: "object",
          required: ["configured"],
          properties: { configured: { type: "boolean" } },
        },
      },
      ...errorResponses(401),
    },
  },
  "POST /api/v1/llm/test": {
    summary: "Test the LLM connection with a real-shaped completion",
    description: "Sends a completion using the configured max_tokens (so an oversized " +
      "cap fails here rather than on the first real prompt), then makes a second advisory " +
      "request carrying the tool set a real Model Copilot turn assembles (built-in admin " +
      "definitions plus every connected MCP server's schema) on its own bounded timeout. " +
      "Only a refused request counts as unsupported; a timeout is inconclusive. Only the " +
      "first request decides the result.",
    adminOnly: true,
    responses: {
      200: {
        description: "Connection succeeded",
        schema: {
          type: "object",
          required: ["ok", "latency_ms", "model", "content", "tools"],
          properties: {
            ok: { type: "boolean", enum: [true] },
            latency_ms: { type: "integer" },
            model: { type: "string" },
            content: { type: "string" },
            tools: {
              type: "object",
              description: "Advisory tool-calling probe; the copilot needs it, chat does not",
              required: ["supported"],
              properties: {
                supported: { type: "boolean" },
                inconclusive: {
                  type: "boolean",
                  description: "Probe could not reach a verdict (timeout, unreachable, auth)",
                },
                error: { type: "string" },
              },
            },
          },
        },
      },
      ...errorResponses(401, 403, 502, 503, 504),
    },
  },
  "POST /api/v1/llm/chat": {
    summary: "One-shot chat against the configured LLM",
    description: "Sends the messages to the configured OpenAI-compatible endpoint and " +
      "returns the completion. Synchronous; bounded by the configured timeout.",
    requestBody: {
      description: "Chat messages plus optional sampling overrides",
      schema: {
        type: "object",
        required: ["messages"],
        properties: {
          messages: {
            type: "array",
            minItems: 1,
            maxItems: 32,
            items: {
              type: "object",
              required: ["role", "content"],
              properties: {
                role: { type: "string", enum: ["system", "user", "assistant"] },
                content: { type: "string" },
              },
            },
          },
          model: { type: "string" },
          temperature: { type: "number" },
          max_tokens: { type: "integer" },
        },
      },
    },
    responses: {
      200: {
        description: "The completion",
        schema: {
          type: "object",
          required: ["content", "model"],
          properties: {
            content: { type: ["string", "null"] },
            model: { type: "string" },
            usage: {
              type: "object",
              properties: {
                prompt_tokens: { type: "integer" },
                completion_tokens: { type: "integer" },
                total_tokens: { type: "integer" },
              },
            },
          },
        },
      },
      ...errorResponses(400, 401, 502, 503, 504),
    },
  },
  "POST /api/v1/llm/assist": {
    summary: "Purpose-specific LLM assistance (script, scene design, prompt enhancement)",
    description:
      "Sends the purpose's system prompt plus the caller's context to the configured LLM. " +
      "For enhance_prompt, model_id injects the model's metadata and skill_id the skill's " +
      "assistant block into the system prompt; references carry the picker's role-tagged " +
      "selection and — when the target model carries a seeded reference-guide skill — the " +
      "system prompt gains the deterministic label manifest (issue #220); @reference tokens " +
      "in the context are re-appended if the model drops them. Synchronous; bounded by the " +
      "configured timeout.",
    requestBody: {
      description: "The assist request",
      schema: {
        type: "object",
        required: ["purpose", "context"],
        properties: {
          purpose: { type: "string", enum: [...ASSIST_PURPOSES] },
          context: { type: "string", maxLength: 32000 },
          model_id: { type: "string" },
          skill_id: { type: "string" },
          max_tokens: { type: "integer" },
          references: {
            type: "array",
            description: "The role-tagged reference selection (enhance_prompt only), resolved " +
              "through the generation composition: an unreadable asset 404s and an " +
              "invalid version 400s, matching the generation routes. The per-entry " +
              "alias names the manifest entry when the model carries a " +
              "reference-guide skill.",
            items: {
              type: "object",
              required: ["asset_id"],
              properties: {
                asset_id: { type: "string" },
                version_number: { type: "integer" },
                role: { type: "string" },
                alias: { type: "string" },
              },
            },
          },
        },
      },
    },
    responses: {
      200: {
        description: "The generated content for the purpose",
        schema: {
          type: "object",
          required: ["purpose", "content"],
          properties: {
            purpose: { type: "string", enum: [...ASSIST_PURPOSES] },
            content: { type: "string" },
          },
        },
      },
      ...errorResponses(400, 401, 404, 502, 503, 504),
    },
  },
  "POST /api/v1/llm/agent": {
    summary: "Model copilot turn: bounded tool-calling loop",
    description:
      "Runs the cinemaItor model copilot against the configured LLM with its tool set, " +
      "including connected MCP servers' tools (mcp__<server>__<tool>, see /api/v1/mcp). " +
      "Read-only tools auto-execute; mutating tools create proposals that await explicit " +
      "approval (POST /api/v1/llm/proposals/{id}/approve). Admin callers get the mutating " +
      "tools; other callers only the read-only schema (MCP: only tools the server marks " +
      "read-only).",
    requestBody: {
      description: "Conversation history (user/assistant turns)",
      schema: {
        type: "object",
        required: ["history"],
        properties: {
          history: {
            type: "array",
            minItems: 1,
            maxItems: 32,
            items: {
              type: "object",
              required: ["role", "content"],
              properties: {
                role: { type: "string", enum: ["user", "assistant"] },
                content: { type: "string" },
                synthetic: {
                  type: "boolean",
                  description: "True for auto-generated follow-up turns (outcome reports)",
                },
              },
            },
          },
          model: { type: "string" },
          conversation_id: {
            type: "string",
            maxLength: 128,
            description: "Client-chosen conversation id. When present, the turn (and later " +
              "proposal outcomes) are persisted under /api/v1/llm/conversations.",
          },
        },
      },
    },
    responses: {
      200: {
        description: "The copilot reply + tool steps + any proposals created",
        schema: {
          type: "object",
          required: [
            "reply",
            "model",
            "iterations",
            "truncated",
            "steps",
            "proposals",
            "approval_dead_end",
          ],
          properties: {
            reply: { type: "string" },
            model: { type: "string" },
            iterations: { type: "integer" },
            truncated: { type: "boolean" },
            steps: {
              type: "array",
              items: {
                type: "object",
                required: ["tool", "args", "status", "summary"],
                properties: {
                  tool: { type: "string" },
                  args: { type: "object" },
                  status: { type: "string", enum: ["ok", "error", "proposal"] },
                  summary: { type: "string" },
                  proposal_id: { type: "string" },
                },
              },
            },
            proposals: { type: "array", items: ref("LlmProposal") },
            approval_dead_end: {
              type: ["string", "null"],
              description: "Set when the turn dead-ended on an approval claim: the reply asked " +
                "the user to approve something, the claim-verification guard refuted it up to " +
                "the nudge limit, and the final reply still carried no tool call and no proposal. " +
                "Human-readable explanation — the turn has no approval card to request.",
            },
          },
        },
      },
      ...errorResponses(400, 401, 502, 503, 504),
    },
  },
  "POST /api/v1/llm/proposals/{id}/approve": {
    summary: "Approve a pending copilot proposal (admin)",
    description: "Re-checks admin role and re-runs validation by executing the stored tool call. " +
      "A validation failure propagates and leaves the proposal pending.",
    responses: {
      200: {
        description: "The executed proposal",
        schema: {
          type: "object",
          required: ["proposal", "result"],
          properties: {
            proposal: ref("LlmProposal"),
            result: { type: "object" },
          },
        },
      },
      ...errorResponses(400, 401, 403, 404, 409, 502),
    },
  },
  "POST /api/v1/llm/proposals/{id}/reject": {
    summary: "Reject a pending copilot proposal (admin)",
    responses: {
      200: {
        description: "The closed proposal",
        schema: {
          type: "object",
          required: ["proposal"],
          properties: { proposal: ref("LlmProposal") },
        },
      },
      ...errorResponses(401, 403, 404, 409),
    },
  },
  "GET /api/v1/llm/conversations": {
    summary: "List logged copilot conversations (the caller's own; admins see all)",
    responses: {
      200: {
        description: "Conversations, most recently updated first",
        schema: {
          type: "object",
          required: ["conversations"],
          properties: {
            conversations: { type: "array", items: ref("LlmConversation") },
          },
        },
      },
      ...errorResponses(401),
    },
  },
  "GET /api/v1/llm/conversations/{id}": {
    summary: "Fetch one logged copilot conversation with its full message log",
    description: "Includes user and assistant rows (with tool steps + proposals) and " +
      "event rows recording each proposal's approval/rejection.",
    responses: {
      200: {
        description: "Conversation metadata + every logged message in order",
        schema: {
          type: "object",
          required: ["conversation"],
          properties: { conversation: ref("LlmConversationDetail") },
        },
      },
      ...errorResponses(401, 404),
    },
  },
  "DELETE /api/v1/llm/conversations/{id}": {
    summary: "Delete a logged copilot conversation and its messages (owner or admin)",
    responses: {
      204: { description: "Conversation and its messages deleted" },
      ...errorResponses(401, 404),
    },
  },
  "GET /api/v1/llm/proposals": {
    summary: "List copilot proposals (the caller's own; admins see all)",
    description: "Returns in-memory proposals with their current status, including " +
      "in_flight (the approved tool call is executing) and started_at. The Model Copilot " +
      "UI re-syncs proposal cards from this endpoint after an approve/reject error, so a " +
      "dropped long-running approval still converges on the server-side state.",
    responses: {
      200: {
        description: "The caller's proposals",
        schema: {
          type: "object",
          required: ["proposals"],
          properties: {
            proposals: { type: "array", items: ref("LlmProposal") },
          },
        },
      },
      ...errorResponses(401),
    },
  },
};

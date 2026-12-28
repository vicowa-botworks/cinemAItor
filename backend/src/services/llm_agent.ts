import { loadConfig } from "../config.ts";
import { BENCHMARK_JOB_TYPE, getJob, listJobEvents, listJobs } from "../db/jobs.ts";
import { logProposalEvent, touchConversation } from "../db/llm_conversations.ts";
import {
  deleteModel,
  getModel,
  listBenchmarkResults,
  listModels,
  type Model,
  MODEL_TASK_TYPES,
  registerModel,
  type RegisterModelInput,
  updateModel,
  type UpdateModelInput,
} from "../db/models.ts";
import { listSkills } from "../db/skills.ts";
import { listSmokeRuns } from "../db/smoke_runs.ts";
import { createMcpServer, type McpServerCreateRequest } from "../db/mcp.ts";
import { getWorkflowDetail, listWorkflows, patchWorkflow } from "../db/workflows.ts";
import { storageLayout } from "../storage/paths.ts";
import { AppError, badRequest, conflict, ERROR_CODES, forbidden, notFound } from "../errors.ts";
import {
  getHuggingFaceRepo,
  registerModelFromHuggingFace,
  searchHuggingFaceModels,
} from "./huggingface.ts";
import { describeHardware, detectHardware } from "./hardware.ts";
import { requestBenchmark } from "./model_benchmark.ts";
import { installModelById, removeModelFiles } from "./model_files.ts";
import {
  runSmokeTest,
  SMOKE_TEST_DEFAULT_TIMEOUT_SECONDS,
  SMOKE_TEST_MAX_TIMEOUT_SECONDS,
} from "./model_smoke.ts";
import { listModelFiles, setupModelVenv, writeModelFile } from "./model_runtime.ts";
import { chatLlm, type LlmMessage, type LlmToolCall, type LlmToolDef } from "./llm_client.ts";
import { mcpCallTool, mcpCatalog, parseQualifiedToolName } from "./mcp.ts";

/** Max mutating/read tool round-trips per agent turn. Each iteration is one
 * LLM call, so this bounds both the cost and the wall time of a turn. The
 * budget is generous enough for an auto-approved fix loop
 * (change -> smoke test -> fix -> smoke test -> benchmark). */
export const AGENT_MAX_TOOL_ITERATIONS = 16;
/** Extra LLM iterations granted for each claim-verification nudge
 * (see claimsProposalReply / fabricatedProposalCitations / verifyApprovalClaim)
 * when a reply asks for approval or promises a proposal that was never created. */
export const AGENT_CLAIM_NUDGE_ITERATIONS = 3;
/** How many times a single turn may be sent back after a verified approval
 * claim (#238). The guard used to nudge once and then accept the next
 * fabrication silently; a reply that still claims a proposal after the final
 * nudge ends the turn with an explicit `approval_dead_end` instead. */
export const AGENT_CLAIM_NUDGE_MAX = 3;
/**
 * Conversation budget for agent requests: the newest 32 messages are the
 * most history sent to the LLM. Longer histories are trimmed (oldest
 * dropped) instead of rejected — a long copilot conversation must not
 * permanently 400 — and a short synthetic note marks the gap.
 */
export const AGENT_MAX_HISTORY = 32;
const PROPOSAL_TTL_MS = 60 * 60 * 1000;
const TOOL_RESULT_MAX_CHARS = 8000;
const COMFYUI_TIMEOUT_MS = 10_000;

export type AgentToolName =
  | "list_models"
  | "model_info"
  | "model_files"
  | "list_skills"
  | "huggingface_search"
  | "huggingface_model_info"
  | "comfyui_status"
  | "list_workflows"
  | "get_workflow"
  | "update_workflow"
  | "register_model"
  | "register_model_from_huggingface"
  | "update_model"
  | "write_model_file"
  | "install_model_deps"
  | "install_model"
  | "remove_model"
  | "run_smoke_test"
  | "run_benchmark"
  | "benchmark_results"
  | "job_errors"
  | "smoke_test_results"
  | "add_mcp_server";

const TASK_TYPES_HELP = `Task types the model covers. Allowed: ${MODEL_TASK_TYPES.join(", ")}`;

const SETTINGS_HELP = {
  type: "object",
  description: "Adapter settings. REQUIRED for local_cli: 'command' (string, the executable run " +
    "per candidate) + 'args' (string[] with {prompt}/{seed}/{output} placeholders, plus " +
    "{input:0}..{input:14} for reference inputs; a bare {input:<i>} token is optional — " +
    "dropped together with a flag token directly before it when the job has no such input, so " +
    "one settings row can serve both text-to-image and image-to-image; {output} is the path " +
    "the command must write the result file to). REQUIRED for comfyui: 'endpoint' (http(s) " +
    "server URL) + 'workflow' (ComfyUI prompt graph with {{prompt}}/{{seed}} placeholders), " +
    "or 'workflow_ref' (id of a saved workflow from list_workflows — its stored graph is " +
    "substituted for 'workflow' at registration, so a large graph never has to be inlined). " +
    "Optional for both: 'timeout_seconds'.",
};

export const READ_ONLY_AGENT_TOOLS: readonly AgentToolName[] = [
  "list_models",
  "model_info",
  "model_files",
  "list_skills",
  "huggingface_search",
  "huggingface_model_info",
  "comfyui_status",
  "list_workflows",
  "get_workflow",
  "benchmark_results",
  "job_errors",
  "smoke_test_results",
] as const;

const MUTATING_AGENT_TOOLS: readonly AgentToolName[] = [
  "register_model",
  "register_model_from_huggingface",
  "update_model",
  "update_workflow",
  "write_model_file",
  "install_model_deps",
  "install_model",
  "remove_model",
  "run_smoke_test",
  "run_benchmark",
  "add_mcp_server",
] as const;

function toolDef(
  name: AgentToolName,
  description: string,
  parameters: Record<string, unknown>,
): LlmToolDef {
  return { type: "function", function: { name, description, parameters } };
}

const stringProperty = (description: string) => ({ type: "string", description });
const stringArrayProperty = (description: string) => ({
  type: "array",
  items: { type: "string" },
  description,
});

/** All tool schemas, in OpenAI function-calling form. */
export const AGENT_TOOL_DEFS: LlmToolDef[] = [
  toolDef("list_models", "List registered generation models (optionally filtered by task type).", {
    type: "object",
    properties: { task_type: stringProperty("Only models covering this task type") },
  }),
  toolDef("model_info", "Full metadata for one registered model.", {
    type: "object",
    required: ["model_id"],
    properties: { model_id: stringProperty("Registered model id") },
  }),
  toolDef(
    "model_files",
    "List the files stored for a registered model (weights, runner scripts, .venv).",
    {
      type: "object",
      required: ["model_id"],
      properties: { model_id: stringProperty("Registered model id") },
    },
  ),
  toolDef("list_skills", "List skills (optionally only those with assistant prompt guidance).", {
    type: "object",
    properties: { assistant_only: { type: "boolean" } },
  }),
  toolDef("huggingface_search", "Search public HuggingFace model repos.", {
    type: "object",
    required: ["query"],
    properties: {
      query: stringProperty("Search text"),
      limit: { type: "integer", minimum: 1, maximum: 50 },
    },
  }),
  toolDef("huggingface_model_info", "Repo metadata + file listing for a HuggingFace repo.", {
    type: "object",
    required: ["repo_id"],
    properties: { repo_id: stringProperty("Repo id, 'owner/name'") },
  }),
  toolDef(
    "comfyui_status",
    "Probe a ComfyUI server's /system_stats (queue, devices, VRAM).",
    {
      type: "object",
      required: ["endpoint"],
      properties: { endpoint: stringProperty("ComfyUI server URL, e.g. http://127.0.0.1:8188") },
    },
  ),
  toolDef(
    "list_workflows",
    "List saved ComfyUI workflows (id, name, size, node_count). Saved workflows are the source " +
      "for a comfyui model's default_settings.workflow_ref — prefer referencing one over " +
      "inlining a large prompt graph. Read-only.",
    { type: "object", properties: {} },
  ),
  toolDef(
    "get_workflow",
    "Get a saved workflow's compact structure (per-node class_type + input previews) so you can " +
      "reason about where {{prompt}}/{{seed}} placeholders belong without the full JSON. " +
      "Read-only.",
    {
      type: "object",
      required: ["workflow_id"],
      properties: { workflow_id: stringProperty("Saved workflow id (wf_…)") },
    },
  ),
  toolDef(
    "update_workflow",
    "Patch a saved workflow's node inputs in place (create or overwrite one input value per " +
      "edit) — e.g. set the prompt node's text to {{prompt}} and the sampler's seed to {{seed}}. " +
      "Target node_id/input from the get_workflow preview; the full graph is never resubmitted. " +
      "Mutating: creates an approval proposal. After it is applied, re-point the model via " +
      "update_model with default_settings.workflow_ref to re-bake the updated graph.",
    {
      type: "object",
      required: ["workflow_id", "patches"],
      properties: {
        workflow_id: stringProperty("Saved workflow id (wf_…)"),
        patches: {
          type: "array",
          items: {
            type: "object",
            required: ["node_id", "input"],
            properties: {
              node_id: stringProperty("Node id in the prompt graph"),
              input: stringProperty("Input name to set on the node"),
              value: {
                description:
                  "New input value (JSON). String placeholders like {{prompt}}/{{seed}} are typical.",
              },
            },
          },
          description: "Node-level input edits to apply",
        },
      },
    },
  ),
  toolDef("register_model", "Register a generation model row (no download).", {
    type: "object",
    required: ["name", "backend", "task_types"],
    properties: {
      name: stringProperty("Display name"),
      model_id: stringProperty("Explicit model id (lowercase, default: generated)"),
      backend: stringProperty("mock | local_cli | comfyui | local_http"),
      task_types: stringArrayProperty(TASK_TYPES_HELP),
      file_url: stringProperty("Direct download URL for the weights (source: url)"),
      repository_url: stringProperty("Download URL for the weights (source: url)"),
      version: stringProperty("Version string"),
      min_vram_mb: { type: "integer" },
      dependencies: stringArrayProperty("Required binaries"),
      known_limitations: stringArrayProperty("Known limitations"),
      default_settings: SETTINGS_HELP,
    },
  }),
  toolDef("register_model_from_huggingface", "Register a model straight from a HuggingFace repo.", {
    type: "object",
    required: ["repo_id"],
    properties: {
      repo_id: stringProperty("Repo id, 'owner/name'"),
      file: stringProperty("Weight file (default: largest .safetensors/.gguf/.ckpt/.bin)"),
      backend: stringProperty("mock | local_cli | comfyui | local_http (default: local_cli)"),
      task_types: stringArrayProperty(TASK_TYPES_HELP),
      name: stringProperty("Display name (default: repo id)"),
      version: stringProperty("Version string (default: 1.0)"),
      default_settings: SETTINGS_HELP,
    },
  }),
  toolDef(
    "update_model",
    "Update a registered model's editable fields (task_types, default_settings, enabled). " +
      "Use to fix or complete a model's adapter settings without re-registering.",
    {
      type: "object",
      required: ["model_id"],
      properties: {
        model_id: stringProperty("Registered model id"),
        task_types: stringArrayProperty(TASK_TYPES_HELP),
        default_settings: SETTINGS_HELP,
        enabled: { type: "boolean" },
      },
    },
  ),
  toolDef(
    "write_model_file",
    "Write a text file (e.g. a Python runner script or requirements notes) into a model's " +
      "storage directory so a local_cli command can reference it by absolute path.",
    {
      type: "object",
      required: ["model_id", "filename", "content"],
      properties: {
        model_id: stringProperty("Registered model id"),
        filename: stringProperty(
          "Basename only, e.g. 'runner.py' (no slashes; 'model.bin*' and '.venv' are reserved)",
        ),
        content: stringProperty("Full file content (UTF-8, max 256 KB)"),
      },
    },
  ),
  toolDef(
    "install_model_deps",
    "Create a Python virtualenv inside the model's directory and pip-install the given " +
      "packages into it (multi-GB downloads are normal). Returns the venv python path to use " +
      "as the local_cli 'command'.",
    {
      type: "object",
      required: ["model_id", "packages"],
      properties: {
        model_id: stringProperty("Registered model id"),
        packages: stringArrayProperty(
          "pip requirements, e.g. ['torch', 'diffusers'] (name + optional version spec)",
        ),
      },
    },
  ),
  toolDef("install_model", "Download + store a model's weights (consent is the user's approval).", {
    type: "object",
    required: ["model_id"],
    properties: { model_id: stringProperty("Registered model id") },
  }),
  toolDef("remove_model", "Remove a registered model and its stored files.", {
    type: "object",
    required: ["model_id"],
    properties: { model_id: stringProperty("Registered model id") },
  }),
  toolDef(
    "run_smoke_test",
    "Run the model's local_cli command ONCE with a minimal prompt and a short timeout (default 60s, max 180s). " +
      "Returns the exit code and the exact stderr tail on failure — the error to fix. Use it to validate every " +
      "change in a fix loop instead of asking the user to run the model and paste the error back. A 'started_ok' " +
      "status means the process ran the full timeout without failing (startup healthy — not a quality or speed " +
      "measurement; use run_benchmark for that).",
    {
      type: "object",
      required: ["model_id"],
      properties: {
        model_id: stringProperty("Registered model id"),
        timeout_seconds: {
          type: "integer",
          minimum: 1,
          maximum: SMOKE_TEST_MAX_TIMEOUT_SECONDS,
          description: `Bounded run in seconds (default ${SMOKE_TEST_DEFAULT_TIMEOUT_SECONDS})`,
        },
      },
    },
  ),
  toolDef(
    "run_benchmark",
    "Enqueue a deterministic benchmark job (fixed prompts, 2 candidates per benchmarkable task type). Runs " +
      "asynchronously in the job queue — a full run can take hours on CPU. Returns the job id immediately; check " +
      "status and measurement rows with benchmark_results. Only benchmark once run_smoke_test passes.",
    {
      type: "object",
      required: ["model_id"],
      properties: { model_id: stringProperty("Registered model id") },
    },
  ),
  toolDef(
    "benchmark_results",
    "Read a model's benchmark measurement rows (duration_ms, candidate_count, output_bytes per task) and the " +
      "status of its most recent benchmark jobs. Read-only.",
    {
      type: "object",
      required: ["model_id"],
      properties: { model_id: stringProperty("Registered model id") },
    },
  ),
  toolDef(
    "job_errors",
    "Read the error output of generation jobs — ANY runner invocation recorded in the job queue " +
      "(generation, benchmark, audio cleanup, transcription). Pass job_id for one job's full detail " +
      "(error_text — the runner's error output — plus its event log), or model_id for the model's most " +
      "recent jobs as summaries. Use it when a queued run failed and you need the runner's error " +
      "instead of asking the user to run the runner and paste the error. Read-only.",
    {
      type: "object",
      properties: {
        job_id: stringProperty("Job id (deep read: error text + event log)"),
        model_id: stringProperty("Registered model id (list its most recent jobs)"),
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 10,
          description: "With model_id: how many recent jobs to return (default 3)",
        },
      },
    },
  ),
  toolDef(
    "smoke_test_results",
    "Read back a model's most recent run_smoke_test runs (status, exit code, duration, error tail) from " +
      "the persisted log — use it when a smoke test's output scrolled out of the conversation, or to " +
      "re-read a past run's error. Read-only.",
    {
      type: "object",
      required: ["model_id"],
      properties: {
        model_id: stringProperty("Registered model id"),
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 10,
          description: "How many runs to return (default 5)",
        },
      },
    },
  ),
  toolDef(
    "add_mcp_server",
    "Register a new external MCP server so its tools join the copilot as mcp__<server>__<tool>. Use this when " +
      "the user wants to add/install an MCP server (most MCP servers are 'installed' by registering their " +
      "stdio command or HTTP endpoint here — no separate install step). stdio servers need 'command' (the " +
      "executable, e.g. 'npx' or 'uvx') + optional 'args' (string[]) and optional 'env' (string map, e.g. API " +
      "tokens); http servers need 'url' + optional 'headers' (string map). The name becomes the slug used in " +
      "qualified tool names. Mutating — requires admin approval. A connection test after approval is the " +
      "reliable way to confirm the command/endpoint actually serves tools.",
    {
      type: "object",
      required: ["name", "transport"],
      properties: {
        name: stringProperty("Display name; slugified to the server id (no underscores)"),
        description: stringProperty("What this server provides"),
        transport: { type: "string", enum: ["stdio", "http"], description: "Transport type" },
        command: stringProperty("Executable for a stdio server (e.g. 'npx', 'uvx', a venv python)"),
        args: {
          type: "array",
          items: { type: "string" },
          description: "Arguments for a stdio server (JSON array of strings)",
        },
        env: {
          type: "object",
          additionalProperties: { type: "string" },
          description:
            "Environment variables for a stdio server (string map; secrets are stored, never returned)",
        },
        url: stringProperty("Endpoint for an http (Streamable HTTP) server (http:// or https://)"),
        headers: {
          type: "object",
          additionalProperties: { type: "string" },
          description:
            "HTTP headers for an http server (string map; secrets are stored, never returned)",
        },
        timeout_seconds: {
          type: "integer",
          minimum: 5,
          maximum: 3600,
          description: "Per-call timeout in seconds (default 120)",
        },
        enabled: { type: "boolean", description: "Enabled on creation (default true)" },
        auto_approve: {
          type: "boolean",
          description:
            "Auto-approve every tool of this server without approval — trusted servers only (default false)",
        },
      },
    },
  ),
];

/** Tools a caller may use: mutating tools are admin-only (schema level). */
export function agentToolDefs(isAdmin: boolean): LlmToolDef[] {
  if (isAdmin) return AGENT_TOOL_DEFS;
  const allowed = new Set(READ_ONLY_AGENT_TOOLS);
  return AGENT_TOOL_DEFS.filter((t) => allowed.has(t.function.name as AgentToolName));
}

export function isMutatingAgentTool(name: string): boolean {
  return (MUTATING_AGENT_TOOLS as readonly string[]).includes(name);
}

// ---------------------------------------------------------------------------
// MCP tool integration (Workstream 17): external MCP servers' tools join the
// copilot tool set as mcp__<server>__<tool>, with the server's JSON Schema
// passed through unchanged.
// ---------------------------------------------------------------------------

/** How an MCP tool is gated in the agent loop: read_only auto-executes;
 * auto_approve (a tool on an auto-approve server) executes in-loop after a
 * proposal is created; mutating awaits manual approval. */
export type McpToolGating = "read_only" | "auto_approve" | "mutating";

export interface McpToolEntry {
  /** Qualified tool name exposed to the LLM: mcp__<server>__<tool>. */
  name: string;
  serverId: string;
  /** The raw tool name as declared by the MCP server. */
  tool: string;
  description: string;
  inputSchema: Record<string, unknown>;
  gating: McpToolGating;
}

/**
 * Live MCP tool entries for the agent, filtered by role: non-admins only get
 * read-only tools (side effects need the admin role, mirroring the built-in
 * tool split). A server that is unreachable or exposes no tools simply
 * contributes none — the copilot keeps working with what is reachable.
 */
export async function mcpAgentTools(isAdmin: boolean): Promise<McpToolEntry[]> {
  const catalog = await mcpCatalog();
  const entries: McpToolEntry[] = [];
  for (const entry of catalog) {
    for (const tool of entry.tools) {
      entries.push({
        name: tool.name,
        serverId: entry.server.id,
        tool: tool.tool,
        description: tool.description,
        inputSchema: tool.input_schema,
        gating: tool.read_only_hint
          ? "read_only"
          : entry.server.auto_approve
          ? "auto_approve"
          : "mutating",
      });
    }
  }
  return isAdmin ? entries : entries.filter((entry) => entry.gating === "read_only");
}

/** MCP tool entries in OpenAI function-calling form (schema passthrough). */
export function mcpToolDefs(entries: McpToolEntry[]): LlmToolDef[] {
  return entries.map((entry) => ({
    type: "function",
    function: {
      name: entry.name,
      description: entry.description,
      parameters: entry.inputSchema,
    },
  }));
}

// ---------------------------------------------------------------------------
// Proposals (in-memory, 1 h TTL, never persisted)
// ---------------------------------------------------------------------------

export interface AgentProposal {
  id: string;
  /** Built-in tool name or a qualified MCP tool name (mcp__<server>__<tool>). */
  tool: string;
  args: Record<string, unknown>;
  status: "pending" | "approved" | "rejected";
  created_at: string;
  expires_at: string;
  /** User who created the proposal (via an agent turn). */
  user_id: number;
  /** True while the approved tool call is executing (status is still "pending"). */
  in_flight?: boolean;
  /** Set when the approved tool call started executing. */
  started_at?: string;
  /** Conversation that created the proposal (client conversation id). */
  conversation_id?: string;
  result?: Record<string, unknown> | null;
}

const proposals = new Map<string, AgentProposal>();

function nowIso(): string {
  return new Date().toISOString();
}

function pruneProposals(now = Date.now()): void {
  for (const [id, p] of proposals) {
    if (now > Date.parse(p.expires_at)) proposals.delete(id);
  }
}

/** Test-only: drop all in-memory proposals (the map outlives individual tests). */
export function resetProposals(): void {
  proposals.clear();
}

export interface CreateProposalResult {
  proposal: AgentProposal;
  /**
   * True when a pending proposal with the same tool and identical
   * (canonicalized) arguments already exists in this conversation — the
   * existing proposal is returned and no new one is created, so a looping
   * model cannot stack duplicate approval cards for the same step.
   */
  duplicate: boolean;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function proposalArgsKey(tool: string, args: Record<string, unknown>): string {
  return `${tool}\u0000${JSON.stringify(canonicalize(args))}`;
}

export function createProposal(
  tool: string,
  args: Record<string, unknown>,
  userId: number,
  conversationId?: string,
): CreateProposalResult {
  pruneProposals();
  const scope = conversationId ?? `user:${userId}`;
  const key = proposalArgsKey(tool, args);
  for (const existing of proposals.values()) {
    if (
      existing.status === "pending" &&
      (existing.conversation_id ?? `user:${existing.user_id}`) === scope &&
      proposalArgsKey(existing.tool, existing.args) === key
    ) {
      return { proposal: existing, duplicate: true };
    }
  }
  const proposal: AgentProposal = {
    id: crypto.randomUUID(),
    tool,
    args,
    status: "pending",
    created_at: nowIso(),
    expires_at: new Date(Date.now() + PROPOSAL_TTL_MS).toISOString(),
    user_id: userId,
  };
  if (conversationId) proposal.conversation_id = conversationId;
  proposals.set(proposal.id, proposal);
  return { proposal, duplicate: false };
}

function findPendingProposal(id: string): AgentProposal {
  pruneProposals();
  const proposal = proposals.get(id);
  if (!proposal) throw notFound("Proposal not found or expired");
  if (proposal.in_flight) {
    throw conflict("Proposal is already in progress");
  }
  if (proposal.status !== "pending") {
    throw conflict(`Proposal is already ${proposal.status}`);
  }
  return proposal;
}

/**
 * Approve a proposal: re-check admin + re-run validation by executing the
 * stored call (a validation failure propagates and leaves the proposal
 * pending, so it can be retried or rejected).
 */
export async function approveProposal(
  id: string,
  userId: number,
  isAdmin: boolean,
): Promise<{ proposal: AgentProposal; result: Record<string, unknown> | null }> {
  const proposal = findPendingProposal(id);
  if (!isAdmin) throw forbidden("Admin role required to approve proposals");
  // Mark in-flight BEFORE executing so a duplicate approve (double-click,
  // second tab, client retry) fails fast with 409 instead of starting a
  // second concurrent execution of the same tool call.
  proposal.in_flight = true;
  proposal.started_at = nowIso();
  let result: Record<string, unknown> | null;
  try {
    result = (await runTool(proposal.tool, proposal.args, { userId, isAdmin })) as
      | Record<string, unknown>
      | null;
  } catch (err) {
    proposal.in_flight = false;
    throw err;
  }
  proposal.in_flight = false;
  proposal.status = "approved";
  proposal.result = result;
  return { proposal, result };
}

export function rejectProposal(
  id: string,
  isAdmin: boolean,
): AgentProposal {
  const proposal = findPendingProposal(id);
  if (!isAdmin) throw forbidden("Admin role required to reject proposals");
  proposal.status = "rejected";
  return proposal;
}

export function listPendingProposals(): AgentProposal[] {
  pruneProposals();
  return [...proposals.values()].filter((p) => p.status === "pending");
}

/** Proposals visible to a user: their own, plus everything for admins. */
export function listProposals(userId: number, isAdmin: boolean): AgentProposal[] {
  pruneProposals();
  return [...proposals.values()].filter((p) => isAdmin || p.user_id === userId);
}

/** Model-scoped mutating tools that may auto-approve under a model's
 * agent_auto_approve flag. Non-scoped tools (register, install, remove,
 * settings) always need a human approval. */
const AUTO_APPROVABLE_TOOLS: ReadonlySet<string> = new Set([
  "update_model",
  "write_model_file",
  "install_model_deps",
  "run_smoke_test",
  "run_benchmark",
]);

/** The target model when the call is model-scoped, that model has
 * agent_auto_approve, and the tool is auto-approvable — else undefined. */
function autoApproveModelFor(
  tool: string,
  args: Record<string, unknown>,
): Model | undefined {
  if (!AUTO_APPROVABLE_TOOLS.has(tool)) return undefined;
  const modelId = args.model_id;
  if (typeof modelId !== "string" || modelId === "") return undefined;
  const model = getModel(modelId);
  return model && model.agent_auto_approve ? model : undefined;
}

// ---------------------------------------------------------------------------
// Tool execution
// ---------------------------------------------------------------------------

interface ToolContext {
  userId: number;
  isAdmin: boolean;
}

function argString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value === "") return undefined;
  return value;
}

function argStringRequired(args: Record<string, unknown>, key: string): string {
  const value = argString(args, key);
  if (value === undefined) throw badRequest(`${key} is required`, key);
  return value;
}

function argInt(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw badRequest(`${key} must be an integer`, key);
  }
  return value;
}

function argStringArray(args: Record<string, unknown>, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
    throw badRequest(`${key} must be an array of strings`, key);
  }
  return value as string[];
}

function argBool(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw badRequest(`${key} must be a boolean`, key);
  return value;
}

function argObject(
  args: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (
    typeof value !== "object" || Array.isArray(value) || Object.keys(value).length === 0
  ) {
    throw badRequest(`${key} must be a non-empty JSON object`, key);
  }
  return value as Record<string, unknown>;
}

async function comfyuiStatus(endpoint: string): Promise<Record<string, unknown>> {
  let parsed: URL;
  try {
    parsed = new URL(endpoint.trim());
  } catch {
    throw badRequest("endpoint must be a URL like http://127.0.0.1:8188", "endpoint");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw badRequest("endpoint must use http or https", "endpoint");
  }
  let res: Response;
  try {
    res = await fetch(`${parsed.origin}/system_stats`, {
      signal: AbortSignal.timeout(COMFYUI_TIMEOUT_MS),
    });
  } catch (err) {
    throw new AppError(
      ERROR_CODES.LLM_UNREACHABLE,
      `Cannot reach ComfyUI at ${parsed.origin}: ${
        err instanceof Error ? err.message : String(err)
      }`,
      { status: 502 },
    );
  }
  if (!res.ok) {
    throw new AppError(
      ERROR_CODES.LLM_BAD_RESPONSE,
      `ComfyUI at ${parsed.origin} answered HTTP ${res.status}`,
      { status: 502, details: `HTTP ${res.status}` },
    );
  }
  const data = (await res.json()) as Record<string, unknown>;
  const devices = Array.isArray(data.devices) ? data.devices : [];
  return {
    reachable: true,
    queue: {
      running: Array.isArray(data.queue_running) ? data.queue_running.length : 0,
      pending: Array.isArray(data.queue_pending) ? data.queue_pending.length : 0,
    },
    devices: (devices as Array<Record<string, unknown>>).map((d) => ({
      name: d.name,
      vram_total_mb: d.vram_total !== undefined ? Math.round(Number(d.vram_total) / 1048576) : null,
      vram_free_mb: d.vram_free !== undefined ? Math.round(Number(d.vram_free) / 1048576) : null,
    })),
  };
}

function buildRegisterInput(
  args: Record<string, unknown>,
): RegisterModelInput {
  const name = argStringRequired(args, "name");
  const backend = argStringRequired(args, "backend");
  const taskTypes = argStringArray(args, "task_types");
  const repositoryUrl = argString(args, "repository_url") ?? argString(args, "file_url");
  const input: RegisterModelInput = {
    name,
    version: argString(args, "version") ?? "1.0",
    backend: backend as RegisterModelInput["backend"],
    task_types: taskTypes,
    vram_requirement_mb: argInt(args, "min_vram_mb"),
    dependencies: argStringArray(args, "dependencies"),
    known_limitations: argStringArray(args, "known_limitations"),
    default_settings: argObject(args, "default_settings"),
  };
  const explicitId = argString(args, "model_id");
  if (explicitId) input.id = explicitId;
  if (repositoryUrl) {
    input.source = "url";
    input.repository_url = repositoryUrl;
  }
  return input;
}

export async function runTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<unknown> {
  if (parseQualifiedToolName(name)) {
    // MCP tool: transport failures throw (MCP_UNREACHABLE/MCP_TIMEOUT) and a
    // tool-level isError is treated as an execution failure, so an approved
    // proposal whose tool call errored stays pending for a manual retry.
    const result = await mcpCallTool(name, args);
    if (result.is_error) {
      const text = typeof result.result === "string"
        ? result.result
        : JSON.stringify(result.result);
      throw badRequest(`MCP tool '${name}' reported an error: ${text}`, name);
    }
    return result.result;
  }
  switch (name) {
    case "list_models": {
      const taskType = argString(args, "task_type");
      const models = listModels(taskType ? { task_type: taskType } : {});
      return models.map((m) => ({
        id: m.id,
        name: m.name,
        version: m.version,
        backend: m.backend,
        task_types: m.task_types,
        enabled: m.enabled,
        installed: m.installed_at !== null,
        license: m.license,
      }));
    }
    case "model_info": {
      const id = argStringRequired(args, "model_id");
      const model = getModel(id);
      if (!model) throw notFound(`Unknown model id '${id}'`);
      return model;
    }
    case "model_files": {
      const id = argStringRequired(args, "model_id");
      return listModelFiles(id);
    }
    case "list_skills": {
      const assistantOnly = argBool(args, "assistant_only") ?? false;
      return listSkills(assistantOnly).map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        version: s.version,
        enabled: s.enabled,
        is_system: s.is_system,
        assistant: s.definition.assistant !== undefined,
      }));
    }
    case "huggingface_search": {
      const query = argStringRequired(args, "query");
      const limit = argInt(args, "limit");
      const results = await searchHuggingFaceModels(query, null, limit ?? 12);
      return results.map((r) => ({
        id: r.id,
        likes: r.likes,
        downloads: r.downloads,
        pipeline_tag: r.pipeline_tag,
        license: r.license,
      }));
    }
    case "huggingface_model_info": {
      const repoId = argStringRequired(args, "repo_id");
      const info = await getHuggingFaceRepo(repoId);
      return { repo: info.repo, files: info.files };
    }
    case "comfyui_status": {
      const endpoint = argStringRequired(args, "endpoint");
      return await comfyuiStatus(endpoint);
    }
    case "list_workflows": {
      return listWorkflows();
    }
    case "get_workflow": {
      const workflowId = argStringRequired(args, "workflow_id");
      return getWorkflowDetail(workflowId);
    }
    case "update_workflow": {
      const workflowId = argStringRequired(args, "workflow_id");
      const workflow = patchWorkflow(workflowId, args["patches"]);
      return {
        workflow,
        note: "Saved workflow patched. Re-point the model via update_model with " +
          `default_settings: {"workflow_ref": "${workflowId}"} to re-bake the updated graph.`,
      };
    }
    case "register_model": {
      const input = buildRegisterInput(args);
      const model = registerModel(ctx.userId, input);
      return { model, installed: false, note: "Weights not downloaded — install_model next" };
    }
    case "register_model_from_huggingface": {
      const repoId = argStringRequired(args, "repo_id");
      const result = await registerModelFromHuggingFace(ctx.userId, repoId, {
        file: argString(args, "file"),
        backend: argString(args, "backend"),
        name: argString(args, "name"),
        version: argString(args, "version"),
        task_types: argStringArray(args, "task_types"),
        default_settings: argObject(args, "default_settings"),
      });
      return { ...result, installed: false, note: "Weights not downloaded — install_model next" };
    }
    case "update_model": {
      const id = argStringRequired(args, "model_id");
      const patch: UpdateModelInput = {};
      const taskTypes = argStringArray(args, "task_types");
      if (taskTypes) patch.task_types = taskTypes;
      const settings = argObject(args, "default_settings");
      if (settings) patch.default_settings = settings;
      const enabled = argBool(args, "enabled");
      if (enabled !== undefined) patch.enabled = enabled;
      if (Object.keys(patch).length === 0) {
        throw badRequest(
          "Provide at least one field to update (task_types, default_settings, enabled)",
          "patch",
        );
      }
      const updated = updateModel(ctx.userId, id, patch);
      if (!updated) throw notFound(`Unknown model id '${id}'`);
      return { model: updated };
    }
    case "write_model_file": {
      const id = argStringRequired(args, "model_id");
      if (!getModel(id)) throw notFound(`Unknown model id '${id}'`);
      const filename = argStringRequired(args, "filename");
      const content = args["content"];
      if (typeof content !== "string") throw badRequest("content is required", "content");
      return await writeModelFile(id, filename, content);
    }
    case "install_model_deps": {
      const id = argStringRequired(args, "model_id");
      if (!getModel(id)) throw notFound(`Unknown model id '${id}'`);
      const packages = argStringArray(args, "packages");
      if (!packages || packages.length === 0) {
        throw badRequest("packages is required", "packages");
      }
      return await setupModelVenv(id, packages);
    }
    case "install_model": {
      const id = argStringRequired(args, "model_id");
      // The user's approval of this proposal is the explicit consent (MOD-013).
      return await installModelById(id, { consent: true });
    }
    case "remove_model": {
      const id = argStringRequired(args, "model_id");
      const model = getModel(id);
      if (!model) throw notFound(`Unknown model id '${id}'`);
      deleteModel(ctx.userId, id);
      await removeModelFiles(storageLayout(loadConfig().appDataDir), id);
      return { deleted: true, id };
    }
    case "run_smoke_test": {
      const id = argStringRequired(args, "model_id");
      const timeout = argInt(args, "timeout_seconds");
      return await runSmokeTest(id, timeout);
    }
    case "run_benchmark": {
      const id = argStringRequired(args, "model_id");
      const open = listJobs({ model_id: id, job_type: BENCHMARK_JOB_TYPE }).filter(
        (j) => j.status === "queued" || j.status === "running",
      );
      if (open.length > 0) {
        throw badRequest(
          `A benchmark for this model is already ${open[0].status} (job ${open[0].id}) — ` +
            "check benchmark_results instead of enqueueing another",
          "model_id",
        );
      }
      const job = requestBenchmark(id, ctx.userId);
      return {
        job_id: job.job_id,
        tasks: job.tasks,
        note: "Benchmark enqueued — it runs asynchronously in the job queue and can take hours " +
          "on CPU. Check status and measurement rows with benchmark_results.",
      };
    }
    case "benchmark_results": {
      const id = argStringRequired(args, "model_id");
      if (!getModel(id)) throw notFound(`Unknown model id '${id}'`);
      const recent = listJobs({ model_id: id, job_type: BENCHMARK_JOB_TYPE, limit: 3 }).map(
        (j) => ({
          job_id: j.id,
          status: j.status,
          progress: j.progress,
          created_at: j.created_at,
          finished_at: j.finished_at,
          error: j.error_text,
        }),
      );
      return { results: listBenchmarkResults(id), recent_jobs: recent };
    }
    case "job_errors": {
      const jobId = argString(args, "job_id");
      const modelId = argString(args, "model_id");
      if (jobId) {
        const job = getJob(jobId);
        if (!job) throw notFound(`Unknown job id '${jobId}'`);
        return {
          job: {
            job_id: job.id,
            job_type: job.job_type,
            model_id: job.model_id,
            status: job.status,
            progress: job.progress,
            error_text: job.error_text,
            created_at: job.created_at,
            started_at: job.started_at,
            finished_at: job.finished_at,
          },
          events: listJobEvents(jobId).slice(-50).map((e) => ({
            event_type: e.event_type,
            message: e.message,
            created_at: e.created_at,
          })),
        };
      }
      if (!modelId) {
        throw badRequest("Provide job_id (deep read) or model_id (recent jobs)", "model_id");
      }
      if (!getModel(modelId)) throw notFound(`Unknown model id '${modelId}'`);
      const limit = Math.min(Math.max(argInt(args, "limit") ?? 3, 1), 10);
      const jobs = listJobs({ model_id: modelId, limit }).map((j) => ({
        job_id: j.id,
        job_type: j.job_type,
        status: j.status,
        progress: j.progress,
        error_text: j.error_text,
        created_at: j.created_at,
        finished_at: j.finished_at,
      }));
      return {
        jobs,
        note:
          "Summaries of the model's most recent jobs — read one job's full error + event log with " +
          "job_errors and its job_id.",
      };
    }
    case "smoke_test_results": {
      const id = argStringRequired(args, "model_id");
      if (!getModel(id)) throw notFound(`Unknown model id '${id}'`);
      const limit = Math.min(Math.max(argInt(args, "limit") ?? 5, 1), 10);
      return { runs: listSmokeRuns(id, limit) };
    }
    case "add_mcp_server": {
      // createMcpServer validates the transport fields and throws badRequest /
      // conflict (AppError) on invalid input or a duplicate name, so a bad
      // proposal fails with a clear message instead of registering garbage.
      const req: McpServerCreateRequest = {
        name: args.name,
        description: args.description,
        transport: args.transport,
        command: args.command,
        args: args.args,
        env: args.env,
        url: args.url,
        headers: args.headers,
        timeout_seconds: args.timeout_seconds,
        enabled: args.enabled,
        auto_approve: args.auto_approve,
      };
      const view = createMcpServer(ctx.userId, req);
      return {
        id: view.id,
        name: view.name,
        transport: view.transport,
        enabled: view.enabled,
        auto_approve: view.auto_approve,
        note:
          `Registered MCP server '${view.id}'. Its tools appear as mcp__${view.id}__<tool> on ` +
          "the next agent turn — run a connection test to confirm the command/endpoint " +
          "actually serves tools before relying on it.",
      };
    }
    default:
      throw badRequest(`Unknown tool '${name}'`, "tool");
  }
}

// ---------------------------------------------------------------------------
// The bounded tool-calling loop
// ---------------------------------------------------------------------------

export interface AgentHistoryMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AgentStep {
  tool: string;
  args: Record<string, unknown>;
  status: "ok" | "error" | "proposal";
  summary: string;
  proposal_id?: string;
}

export interface AgentRunResult {
  reply: string;
  model: string;
  iterations: number;
  truncated: boolean;
  steps: AgentStep[];
  proposals: AgentProposal[];
  /**
   * Set when the turn dead-ended on an approval claim (#238): the reply asked
   * the user to approve something, the claim-verification guard sent the
   * copilot back up to AGENT_CLAIM_NUDGE_MAX times, and the final reply still
   * carried no tool call and no proposal. Human-readable explanation for the
   * UI — the turn must NOT be presented as having a card to request.
   */
  approval_dead_end: string | null;
}

export function validateAgentHistory(raw: unknown): LlmMessage[] {
  if (!Array.isArray(raw)) throw badRequest("history must be an array");
  if (raw.length === 0) throw badRequest("history must contain at least one message");
  let entries: unknown[] = raw;
  let trimmed = false;
  if (entries.length > AGENT_MAX_HISTORY) {
    // Keep the newest window, never reject: the conversation log keeps the
    // full history, and re-sending a growing transcript to the LLM every
    // turn is what the budget is for.
    entries = entries.slice(-AGENT_MAX_HISTORY);
    trimmed = true;
    // Start the window at a user turn so the conversation sent to the LLM
    // does not begin with an orphaned assistant reply.
    const firstUser = entries.findIndex((entry) =>
      typeof entry === "object" && entry !== null && (entry as { role?: unknown }).role === "user"
    );
    if (firstUser > 0) entries = entries.slice(firstUser);
  }
  const offset = raw.length - entries.length;
  const messages = entries.map((entry, i) => {
    if (typeof entry !== "object" || entry === null) {
      throw badRequest(`history[${offset + i}] must be an object`);
    }
    const { role, content } = entry as { role?: unknown; content?: unknown };
    if (role !== "user" && role !== "assistant") {
      throw badRequest(`history[${offset + i}].role must be 'user' or 'assistant'`);
    }
    if (typeof content !== "string" || content.trim() === "") {
      throw badRequest(`history[${offset + i}].content must be a non-empty string`);
    }
    return { role: role as "user" | "assistant", content: content.slice(0, 20000) };
  });
  if (trimmed) {
    messages.unshift({
      role: "user",
      content:
        "Note: the earliest turns of this conversation were omitted to stay within the context budget. Rely only on the turns shown below.",
    });
  }
  return messages;
}

/**
 * Live context so the copilot knows what is already registered and which
 * proposals are still awaiting approval (live from the proposal store), so
 * it can propose corrected replacements for broken pending steps instead of
 * re-proposing them or staying silent.
 */
export async function copilotSystemPrompt(userId: number, isAdmin: boolean): Promise<string> {
  const models = listModels();
  const taskTypes = [...new Set(models.flatMap((m) => m.task_types))].sort();
  const assistantSkills = listSkills(true);
  const hardware = await detectHardware();
  const pending = listProposals(userId, isAdmin).filter((p) => p.status === "pending");
  const pendingSection = pending.length === 0
    ? "No proposals are currently pending."
    : "Pending proposals awaiting the user's decision (created earlier, not yet executed):\n" +
      pending
        .map((p, i) => {
          const args = JSON.stringify(p.args);
          const summary = args.length > 200 ? `${args.slice(0, 200)}…` : args;
          const flight = p.in_flight ? " (currently executing)" : "";
          return `${i + 1}. ${p.tool} — ${summary}${flight}`;
        })
        .join("\n");
  const autoModels = isAdmin ? models.filter((m) => m.agent_auto_approve) : [];
  const autoApproveSection = autoModels.length === 0 ? "" : "Agent auto-approval is ON for: " +
    autoModels.map((m) => `${m.id} (${m.name})`).join("; ") +
    ". Mutating tools scoped to one of these models (update_model, write_model_file, " +
    "install_model_deps, run_smoke_test, run_benchmark) auto-execute the moment you call " +
    "them — the result comes back in the SAME turn, so drive a broken or freshly-set-up " +
    "model to a working state end-to-end: make the change, run_smoke_test it, read the " +
    "error, fix the ROOT CAUSE, and repeat. Non-scoped tools (register_model, install_model, " +
    "remove_model) still need manual approval.";
  const mcpEntries = await mcpAgentTools(isAdmin);
  const mcpSection = mcpEntries.length === 0
    ? ""
    : "External MCP tool servers are connected; their tools are callable by their qualified names: " +
      mcpEntries.map((t) =>
        `${t.name} — ${
          t.gating === "read_only"
            ? "read-only, auto-executes"
            : t.gating === "auto_approve"
            ? "auto-approved in-loop (its server has auto-approval on)"
            : "side-effecting, requires the user's approval"
        }`
      ).join("; ") +
      ". Call them exactly like the built-in tools: side-effecting MCP tools create proposals " +
      "through the same approval flow. Tools of a server that is unreachable or exposes nothing " +
      "are simply absent from your tool set.";
  const mcpAddSection = isAdmin
    ? "Adding MCP servers: when the user wants to add, install, or connect an external MCP server, " +
      "use add_mcp_server. Most MCP servers are 'installed' purely by registering them here — a " +
      "stdio server needs its 'command' (the executable, e.g. 'npx' or 'uvx') plus its 'args' " +
      "(and any 'env' tokens it needs), an http server its 'url' (and optional 'headers'). Work " +
      "out the exact command/package/endpoint and credentials from what the user tells you (or " +
      "from its docs) and propose the registration; it is mutating (approval-gated). After " +
      "approval the server's tools appear as mcp__<server>__<tool> on the next turn — tell the " +
      "user to run a connection test to confirm it actually serves tools."
    : "";
  return [
    "You are the model copilot of cinemaItor, a local-first AI movie studio.",
    "You help the user choose, register, and install local generation models, and connect runtimes such as ComfyUI.",
    "Current state: " +
    `${models.length} model(s) registered` +
    (models.length > 0 ? ` covering task types: ${taskTypes.join(", ")}` : "") +
    `; ${assistantSkills.length} skill(s) carry prompt-creation guidance.`,
    `This server runs on: ${describeHardware(hardware)}.`,
    "Use that hardware as the ground truth when judging whether a model fits: compare the model's weight/VRAM needs against the free VRAM (or RAM for CPU-only), and only warn about it not fitting when the numbers actually say so — prefer quantized or smaller variants when it genuinely would not fit.",
    "Use the tools to look things up before answering. When the user asks you to register or install a model, call the matching tool — the action is only executed after the user explicitly approves your proposal (or automatically, when the model's auto-approval is on — see below).",
    "Setting up a local_cli model: it only works when its default_settings 'command' is an existing executable and every file its 'args' reference exists. When the user wants to set up (or repair) a local_cli model, propose these steps in order: " +
    "(1) huggingface_model_info and/or model_files to see what the repo/weights actually are; " +
    "(2) write_model_file a small runner script (e.g. 'runner.py') that loads the weights, takes --prompt/--seed and an OPTIONAL --image (absent = text-to-image, present = image-to-image) and writes the result to the --output path — keep it minimal and standard (a diffusers pipeline script for diffusers-format repos). --seed arrives VERBATIM as a string (benchmark jobs pass 'bench-<model-id>', candidate i gets '<seed>:<i>'), so accept any string and map it to the runtime's integer RNG seed (numeric strings pass through; otherwise hash deterministically, e.g. int.from_bytes(hashlib.sha256(s.encode()).digest()[:4], 'big') — FNV-1a is NOT in Python's stdlib, so do NOT call hashlib.fnv1a, it raises AttributeError) — a type=int argparse on --seed breaks benchmarks. If the model is HuggingFace-origin, any hub downloads the script needs at run time (VAE / text encoder / tokenizer) are authenticated for you: the app injects the configured HF token into the runner environment as HF_TOKEN, so rely on that (huggingface_hub picks it up automatically) and NEVER hardcode a token into the script; " +
    "(3) install_model_deps to build a .venv with the packages the script needs — its result carries the venv python path; " +
    "(4) register_model / register_model_from_huggingface (or update_model for an existing row) with default_settings.command set to that venv python path and args referencing the runner script by its path in the model dir — both are RELATIVE to the server's working directory EXACTLY as the tools returned them (install_model_deps → venv_python, write_model_file → the model dir + basename); do NOT add a leading slash or otherwise convert them to a rooted path (a command like '/app_data/...' fails to spawn because the app's data dir is relative to the server's cwd, not at the filesystem root), then the {prompt}/{seed}/{output} placeholders and a BARE '{input:0}' token (as its own args entry, after its flag) for the reference image — the app drops it when a job has no references, so dual t2i/i2i models work from one settings row — plus a device flag matching this server's hardware (cuda when a GPU with sufficient free VRAM is detected, cpu otherwise). " +
    "Never leave a local_cli model whose command or referenced script is missing — if you are unsure what the runtime needs, propose the setup steps instead of guessing.",
    "ComfyUI workflows: a comfyui model's default_settings needs its prompt graph as 'workflow'. For a LARGE workflow (tens of KB of JSON), do NOT inline it into the conversation — the user uploads it once via the Model Copilot panel (it becomes a saved workflow, listed by list_workflows) and you reference it by id: set default_settings.workflow_ref to that workflow id (plus 'endpoint'). The stored graph is substituted for 'workflow' at registration/update, so the full JSON never has to pass through the LLM. To inspect a saved workflow's shape (which node carries the text prompt, which the seed), use get_workflow — it returns a compact per-node preview (class_type + input previews), not the full graph. To EDIT a saved workflow (e.g. add the {{prompt}}/{{seed}} placeholders it is missing), do NOT ask the user to edit it externally — use update_workflow with node-level patches: first get_workflow to find the target node ids/inputs (the text node's 'text' input, the sampler's 'seed' input), then update_workflow with patches like [{node_id, input:'text', value:'{{prompt}}'}, {node_id, input:'seed', value:'{{seed}}'}] — each patch creates/overwrites just that one input, so the full graph never passes through you. update_workflow is mutating (approval-gated). A registered model holds a BAKED-IN copy of the graph, so after the patch is applied, re-point the model via update_model with default_settings: {workflow_ref: '<that workflow id>'} to re-bake the updated graph. {{seed}} is always rendered as an INT by the app (numeric seeds pass through; non-numeric ones such as the benchmark seed bench-<model-id> hash deterministically), so INT inputs like noise_seed never reject the app's seeds. Reference slots use '{{input:<i>}}' (the app uploads each reference via /upload/image keeping its extension and substitutes the returned filename); an image-load node still hardcoded to a fixed filename will NOT use the app's references. Slots are TYPED by their loader node's class name — a class containing 'audio' (e.g. LoadAudio, media input 'audio') is an audio slot, one containing 'video' (e.g. VHS_LoadVideo, media input 'video'; its frame and audio outputs can feed a video slot AND a soundtrack slot at once) is a video slot, 'image' or unknown classes are image slots — and job references (images, videos, audio) are routed to slots of their own kind, picker order kept within a kind, so a video reference can never land in an image slot. A job carrying references of a kind the workflow has no slot for, or more of a kind than the workflow has slots for, fails with a clear error naming the kind. Slots are OPTIONAL: when the job has fewer references than the workflow's highest index, the adapter drops the placeholder node(s) and unwires their consumers via the server's /object_info defaults (incl. autogrow-group members like ref_images.ref_image_0), so one workflow can serve 0-N references per kind — wire the placeholder as the ENTIRE value of a single media input (a patch like {node_id, input:'image', value:'{{input:0}}'}), never embedded in a larger string. If the user pastes a large workflow inline, tell them to upload it via the panel instead, then reference it.",
    'GGUF weights (a single .gguf file, e.g. city96-style FLUX/SD3.5/Wan/LTX/HiDream/Qwen quants): diffusers has a native GGUF loader, but it is BACKBONE-ONLY and the backbone must be a DiT/transformer — UNet models (SD 1.5/SDXL) CANNOT be loaded from GGUF in diffusers (4-D conv weights are not representable; third-party SDXL GGUFs store convs as flat 2-D matrices and the loader rejects them — for those models use the full-precision checkpoint or ComfyUI). `Pipeline.from_pretrained("....gguf")` is also NOT supported, and a failure there does NOT mean the GGUF is unsupported; do not conclude \'diffusers has no GGUF support\' from it. Recipe: add `gguf>=0.10`, `accelerate` (and `transformers` for the pipeline classes) to the venv; load the backbone with `backbone = <TransformerClass>.from_single_file(gguf_path, quantization_config=GGUFQuantizationConfig(compute_dtype=...))`, passing `config="<diffusers-format repo>", subfolder="transformer"` explicitly for diffusers-format GGUFs (the shape heuristic misidentifies the base model otherwise); original-layout (city96) files embed their source repo and load without it. Then build the pipeline from the diffusers-format base repo, injecting the backbone, and load the text encoder(s)/VAE/tokenizer(s) as usual (their .safetensors also work via from_single_file). Supported quants: BF16, Q4_0/Q4_1, Q5_0/Q5_1, Q8_0, Q2_K–Q6_K. Weights stay uint8 and dequantize per forward pass, so a quantized model needs far less RAM/VRAM than its full-precision size and runs on CPU. The app sets two env vars on the runner: RUNNER_DEVICE (cpu|cuda — the user\'s explicit device choice from the pre-generation VRAM dialog; honour it when set) and RUNNER_MIN_FREE_VRAM_MB (the model\'s declared VRAM requirement in MB — use it as the auto-fallback threshold when set, else a conservative default). Workstations often share the GPU with other processes (LLM servers, other pipelines): when deciding the device yourself (no RUNNER_DEVICE), check `torch.cuda.mem_get_info()` before moving the pipeline to cuda and fall back to cpu when free VRAM is below the threshold — a .to(`cuda`) on a saturated GPU dies with an OOM mid-move. Once the device is decided, print a flushed machine-readable line `RUNNER_STATUS {"device": "cuda" or "cpu"}` (optionally with free_vram_gib) to stdout — the app forwards it to the job card as a runner.log event, so a multi-hour run tells the user which device it is actually using.',
    "Fixing a model: validate EVERY change (settings, runner script, venv) with run_smoke_test instead of asking the user to run the model and paste the error back — when auto-approval is on the test runs in the same turn, so chain change -> smoke test -> fix -> smoke test; otherwise propose the smoke test and continue once it is approved. On a smoke-test failure, read its error_tail, fix the ROOT CAUSE (wrong path, missing module, bad flag — never a workaround), and smoke-test again. Smoke-test results persist per model: re-read a past run's error with smoke_test_results instead of asking the user to re-run it, and when a queued run (a generation or benchmark job) fails, read the runner's error output with job_errors (job_id for the full event log, model_id for the model's recent jobs) — never ask the user to run the runner and paste the error. 'No such file or directory' for the command means the venv python path in default_settings is wrong (usually a rooted path that should be relative) — fix it with update_model to the exact relative venv_python from install_model_deps; do NOT reinstall the deps, that recreates the same path and does not fix the command. Run a full run_benchmark only once the smoke test passes — benchmarks are slow (hours on CPU) and async: report the job id and check benchmark_results when asked.",
    "If you ask the user to approve something, you must have called the matching mutating tool in this same turn. Never end a turn asking for approval of a proposal you did not create; if you cannot create the proposal because information is missing, say exactly what is missing instead of asking for approval. Never write 'I've proposed ...' / 'I've created a proposal ...' unless the mutating tool call has actually been made in this turn and returned — describe what you intend to do instead. The proposal card IS the approval request — there is no separate 'ask for approval' step: if you catch yourself writing 'please approve', 'ready for your approval', or 'should I proceed' without having called the mutating tool in this turn, stop and make the call instead. A turn that ends asking for approval while carrying no proposal card leaves the user nothing to click. Never cite a proposal id (e.g. \"Proposal `a11373a3`\") unless you received that id from an actual tool result in this turn — an id that did not come from a tool response does not exist for the user either, and citing a fabricated id is detected and treated as a failed approval claim.",
    "The user approves each proposal AFTER your turn ends — the outcome reaches you as a new message. When it does, continue the plan and propose the next steps; never assume an approval already happened within the current turn. Do not re-propose a pending step with identical arguments — it already awaits the user's decision. But if a pending step is wrong (the user reports an error, or it failed or was rejected), propose the CORRECTED version as a new proposal: a replacement for a broken pending step is expected, not a duplicate. When the user explicitly asks you to create an approval request, call the mutating tool — the pending list below tells you what is already open.",
    pendingSection,
    autoApproveSection,
    mcpSection,
    mcpAddSection,
    "Be concise and practical; explain trade-offs (VRAM, backend) in one or two lines.",
  ].filter((part) => part !== "").join("\n");
}

function toolMessage(call: LlmToolCall, content: string): LlmMessage {
  return {
    role: "tool",
    tool_call_id: call.id,
    name: call.function.name,
    content,
  };
}

function summarizeStep(name: string, result: unknown): string {
  if (Array.isArray(result)) return `${result.length} result(s)`;
  if (typeof result === "object" && result !== null) {
    const r = result as Record<string, unknown>;
    if (r.deleted) return "model removed";
    if (
      typeof r.status === "string" &&
      (r.status === "ok" || r.status === "failed" || r.status === "started_ok") &&
      typeof r.duration_ms === "number"
    ) {
      const secs = (r.duration_ms / 1000).toFixed(1);
      if (r.status === "failed") {
        const tail = String(r.error_tail ?? "").slice(0, 200);
        return `smoke test failed (exit ${String(r.exit_code)} in ${secs}s) — ${tail}`;
      }
      if (r.status === "started_ok") {
        return `smoke test: process ran the full ${secs}s timeout without failing (startup healthy)`;
      }
      return `smoke test passed in ${secs}s`;
    }
    if (r.job_id && Array.isArray(r.tasks)) {
      return `benchmark enqueued (job ${String(r.job_id)}, tasks: ${r.tasks.join(", ")})`;
    }
    if (r.job && typeof r.job === "object") {
      const job = r.job as Record<string, unknown>;
      return `job ${String(job.job_id)}: ${String(job.status)}` +
        (job.error_text ? ` — ${String(job.error_text).slice(0, 200)}` : "");
    }
    if (Array.isArray(r.jobs)) {
      return `${r.jobs.length} recent job(s)`;
    }
    if (Array.isArray(r.runs)) {
      return `${r.runs.length} smoke run(s) read back`;
    }
    if (r.reachable) {
      const q = r.queue as { running: number; pending: number } | undefined;
      return q
        ? `ComfyUI reachable (queue: ${q.running} running, ${q.pending} pending)`
        : "ComfyUI reachable";
    }
    if (r.id && r.transport) {
      return `MCP server '${String(r.id)}' registered (${String(r.transport)})`;
    }
    if (r.model) return `model '${(r.model as Record<string, unknown>).name}'`;
    if (r.repo) return `repo ${(r.repo as Record<string, unknown>).id}`;
    if (r.file) return `weight file: ${r.file}`;
  }
  return `${name}: ok`;
}

export interface AgentRunOptions {
  history: unknown;
  userId: number;
  isAdmin: boolean;
  model?: string;
  /** Client conversation id — stamped on created proposals so the
   *  conversation log can record approval/rejection outcomes. */
  conversationId?: string;
}

/**
 * Run one copilot turn: a bounded tool-calling loop
 * (max AGENT_MAX_TOOL_ITERATIONS tool round-trips). Read-only tools
 * auto-execute; mutating tools create proposals that await explicit user
 * approval (approveProposal/rejectProposal) — except model-scoped calls under
 * a model's agent_auto_approve flag, which execute in-loop and log an
 * "auto_approved" outcome.
 */
/** First user message, whitespace-normalized, 80 chars — the conversation
 * title convention (mirrors the route's conversationTitle). */
function historyTitle(history: LlmMessage[]): string {
  for (const m of history) {
    if (m.role === "user" && m.content) {
      return m.content.replace(/\s+/g, " ").trim().slice(0, 80);
    }
  }
  return "";
}

const CLAIM_PROPOSAL_PATTERNS: RegExp[] = [
  /i'?ve (?:proposed|created)/i,
  /\bi (?:have |just )?proposed\b/i,
  /\bproposed (?:running|installing|writing|updating|adding|removing|creating|registering|that|a |an |the)\b/i,
  /\bproposals? (?:is|are) (?:\w+ )?(?:ready|pending|awaiting|submitted)\b/i,
  /approval request (?:is|was)/i,
];

/**
 * True when an assistant reply claims a proposal was made ("I've proposed
 * running a smoke test") — the claim that must be backed by an actual tool
 * call. Used by runAgent's one-shot verification nudge when the turn
 * created zero proposals, and by tests.
 */
export function claimsProposalReply(content: string): boolean {
  if (typeof content !== "string" || content.trim() === "") return false;
  return CLAIM_PROPOSAL_PATTERNS.some((re) => re.test(content));
}

/**
 * Proposal-id citation extraction (#238). A reply that cites an id-shaped
 * token — a proposal UUID or an 8-40 char hex run, the shape the UI shows as
 * a short prefix — inside a proposal/card context, while the turn created no
 * proposals, is provably fabricating: the only ids the copilot can legitimately
 * cite are ones it received from an actual tool result this turn or ones that
 * exist in the live proposal store. The context requirement (proposal/card
 * vocabulary near the token) keeps incidental hex — model-file checksums, git
 * SHAs — from being read as citations when they merely sit near approval
 * words elsewhere in the reply.
 */
const PROPOSAL_ID_TOKEN = /\b([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{8,40})\b/gi;
const PROPOSAL_CONTEXT_PATTERN = /\b(?:proposal|card)\b/i;
const CITATION_CONTEXT_BEFORE = 60;
const CITATION_CONTEXT_AFTER = 20;

/**
 * The fabricated proposal-id citations in `content`: id-shaped tokens in a
 * proposal context that match no known proposal id (prefix or exact, case-
 * insensitive — a reply cites the 8-char prefix the UI shows). Empty when the
 * reply cites no ids or every citation is real.
 */
export function fabricatedProposalCitations(content: string, knownIds: string[]): string[] {
  if (typeof content !== "string" || content.trim() === "") return [];
  const known = knownIds.filter((id) => typeof id === "string" && id.length >= 8)
    .map((id) => id.toLowerCase());
  const fabricated: string[] = [];
  const seen = new Set<string>();
  for (const match of content.matchAll(PROPOSAL_ID_TOKEN)) {
    const token = match[1];
    const at = match.index ?? 0;
    const window = content.slice(
      Math.max(0, at - CITATION_CONTEXT_BEFORE),
      at + token.length + CITATION_CONTEXT_AFTER,
    );
    if (!PROPOSAL_CONTEXT_PATTERN.test(window)) continue;
    const lower = token.toLowerCase();
    if (known.some((id) => id.startsWith(lower))) continue;
    if (!seen.has(lower)) {
      seen.add(lower);
      fabricated.push(token);
    }
  }
  return fabricated;
}

function formatCitedIds(ids: string[]): string {
  return ids.map((id) => `\`${id}\``).join(", ");
}

/**
 * The escalating refutation sent back after a verified approval claim (#238).
 * Attempt 1 mirrors the original #212 nudge; later attempts (or any attempt
 * carrying fabricated id citations) say plainly that the cited ids do not
 * exist and that describing a tool call is not making one. The final allowed
 * attempt warns about the dead end.
 */
export function approvalNudgeMessage(nudgeCount: number, fabricatedIds: string[]): string {
  const fabricated = fabricatedIds.length > 0
    ? `The proposal id${fabricatedIds.length > 1 ? "s" : ""} you cited (${
      formatCitedIds(fabricatedIds)
    }) ${fabricatedIds.length > 1 ? "do" : "does"} not exist: you made no mutating tool call ` +
      "this turn, and no proposal from any earlier turn matches " +
      `${fabricatedIds.length > 1 ? "them" : "it"}. `
    : "";
  const attempt = nudgeCount > 1
    ? `This is attempt ${nudgeCount} of ${AGENT_CLAIM_NUDGE_MAX}. `
    : "";
  const terminal = nudgeCount >= AGENT_CLAIM_NUDGE_MAX
    ? " If you end this turn again without a tool call, it will be closed with an explicit " +
      "dead-end notice to the user."
    : "";
  return "You asked the user to approve something, but no proposal was created this turn — " +
    "there is nothing for me to approve. " + attempt + fabricated +
    "Describing a tool call is not making one; only an actual mutating tool call creates a " +
    "card the user can approve. Call the matching mutating tool now, or state exactly what " +
    "information is missing that prevents you from creating it." + terminal;
}

/**
 * The terminal message for a turn that dead-ended on an approval claim (#238):
 * the copilot asked for approval, was refuted up to AGENT_CLAIM_NUDGE_MAX
 * times, and still produced no tool call. Rendered by the UI in place of the
 * "Request the proposal" nudge button — there is no card to request.
 */
export function approvalDeadEndMessage(attempts: number, fabricatedIds: string[]): string {
  const fabricated = fabricatedIds.length > 0
    ? ` It cited proposal id${fabricatedIds.length > 1 ? "s" : ""} (${
      formatCitedIds(fabricatedIds)
    }) that ${fabricatedIds.length > 1 ? "do" : "does"} not exist.`
    : "";
  return "The Model Copilot asked you to approve something but never called the mutating " +
    `tool — after ${attempts} attempt${attempts === 1 ? "" : "s"}, no approval card exists.` +
    fabricated +
    " There is nothing to approve and no card to request; this is not a UI problem. Ask the " +
    "copilot to make the tool call directly, or switch to a model with reliable tool-calling " +
    "and start the step again.";
}

/**
 * Broad lexical gate (#212) for the claim verification: a reply that mentions
 * approval-ish language may be asking the user to approve something even when
 * it uses none of the exact phrasings `CLAIM_PROPOSAL_PATTERNS` matches. The
 * gate only decides WHETHER the cheap one-shot verifier call
 * (`verifyApprovalClaim`) runs — the verifier decides what the language means,
 * so the gate errs toward inclusion: a false positive costs one small
 * classification call, a false negative is the dead end the issue reports.
 * Resolved past-tense forms ("approved", "confirmed") are not gated — they
 * describe history, not a pending approval request.
 */
export const APPROVAL_LANGUAGE_PATTERN =
  /\b(?:approv(?:e|es|al|als|ing)|consent|confirm(?:s|ing|ation)?|sign[-\s]?offs?|go[-\s]ahead|okay to|ok to proceed|propos\w*|permissions?|awaiting your|pending your|over to you|your call|need you to|ready for your|ready to (?:proceed|go ahead|continue)|(?:should|can|shall|may) i (?:proceed|go ahead|continue)|want me to)\b/i;

/**
 * Second-stage claim verification (#212): decide what the approval language in
 * a zero-proposal turn's reply means. One small classification call (no tools,
 * temperature 0) against the configured LLM: does the reply ask the user to
 * approve, confirm, authorize, or sign off on a specific action — or claim an
 * approval request/proposal already exists? Any failure (LLM not configured,
 * unreachable, unparseable answer) returns false: the nudge is a best-effort
 * guard, and a dead end that still slips through has the frontend's
 * auto-nudge/nudge button as the last safety net.
 */
export async function verifyApprovalClaim(content: string, model?: string): Promise<boolean> {
  if (typeof content !== "string" || content.trim() === "") return false;
  try {
    const result = await chatLlm({
      model,
      temperature: 0,
      messages: [
        {
          role: "system",
          content: "You verify ONE assistant message from an AI copilot that can only act " +
            "through approval-gated proposals. Answer with exactly one word: YES or NO. " +
            "Answer YES when the message asks the user to approve, confirm, authorize, " +
            "or sign off on a specific action the copilot would take, or claims that an " +
            "approval request/proposal for it already exists or is ready. Answer NO when " +
            "the message only mentions approval in passing (a past approval, a policy, a " +
            "definition), asks an open question that does not request approval for a " +
            "pending action, or reports that something finished. When unsure, answer NO.",
        },
        { role: "user", content: content.slice(0, 8000) },
      ],
    });
    return (result.content ?? "").trim().toUpperCase().startsWith("YES");
  } catch (err) {
    console.warn("[llm_agent] approval-claim verification failed; skipping nudge:", err);
    return false;
  }
}

export async function runAgent(opts: AgentRunOptions): Promise<AgentRunResult> {
  const history = validateAgentHistory(opts.history);
  if (opts.conversationId) {
    // Proposal events log mid-loop; the row must exist before the first write
    // (logAgentTurn only creates it after the turn completes).
    touchConversation(opts.conversationId, opts.userId, opts.isAdmin, historyTitle(history));
  }
  // Fetch the MCP catalog before the system prompt is built: both use the
  // same 60 s TTL cache, so exactly one live refresh happens per turn.
  const mcpEntries = await mcpAgentTools(opts.isAdmin);
  const mcpByName = new Map(mcpEntries.map((entry) => [entry.name, entry]));
  const messages: LlmMessage[] = [
    { role: "system", content: await copilotSystemPrompt(opts.userId, opts.isAdmin) },
    ...history,
  ];
  const tools = [...agentToolDefs(opts.isAdmin), ...mcpToolDefs(mcpEntries)];
  const steps: AgentStep[] = [];
  const created: AgentProposal[] = [];
  let reply = "";
  let model = "";
  let iterations = 0;
  let lastHadToolCalls = false;
  let budget = AGENT_MAX_TOOL_ITERATIONS;
  let claimNudges = 0;
  let approvalDeadEnd: string | null = null;

  /** Execute a tool inline (read-only built-ins + read-only MCP tools). */
  const runToolInline = async (
    step: AgentStep,
    call: LlmToolCall,
    name: string,
    args: Record<string, unknown>,
  ): Promise<void> => {
    try {
      const result = await runTool(name, args, { userId: opts.userId, isAdmin: opts.isAdmin });
      step.status = "ok";
      step.summary = summarizeStep(name, result);
      messages.push(toolMessage(call, JSON.stringify(result).slice(0, TOOL_RESULT_MAX_CHARS)));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      step.summary = `Error: ${message}`;
      messages.push(toolMessage(call, JSON.stringify({ error: message })));
    }
  };

  /** Create a proposal for a mutating tool call; when autoReason is set the
   * proposal executes immediately through the same single-flight path as a
   * manual approval, so an auto-approving fix loop runs inside this turn.
   * On failure the proposal stays pending for a manual retry. */
  const createToolProposal = async (
    step: AgentStep,
    call: LlmToolCall,
    name: string,
    args: Record<string, unknown>,
    autoReason: string | undefined,
  ): Promise<void> => {
    const { proposal, duplicate } = createProposal(name, args, opts.userId, opts.conversationId);
    if (duplicate) {
      // The identical step already awaits the user's decision — do not
      // stack duplicate cards, and tell the model to stop re-proposing.
      step.status = "proposal";
      step.proposal_id = proposal.id;
      step.summary = `Duplicate — an identical ${name} proposal is already pending`;
      messages.push(
        toolMessage(
          call,
          JSON.stringify({
            status: "already_pending",
            proposal_id: proposal.id,
            tool: proposal.tool,
            note:
              "An identical proposal is already awaiting approval. Do not re-propose it — the user will approve or reject the existing one.",
          }),
        ),
      );
      return;
    }
    created.push(proposal);
    step.proposal_id = proposal.id;
    if (!autoReason) {
      step.status = "proposal";
      step.summary = "Proposal created — awaiting user approval";
      messages.push(
        toolMessage(
          call,
          JSON.stringify({
            status: "pending_approval",
            proposal_id: proposal.id,
            tool: proposal.tool,
          }),
        ),
      );
      return;
    }
    try {
      const { result } = await approveProposal(proposal.id, opts.userId, opts.isAdmin);
      step.status = "ok";
      step.summary = `auto-approved (${autoReason}) — ${summarizeStep(name, result)}`;
      if (opts.conversationId) {
        // Best-effort: a storage failure must not fail the turn.
        try {
          logProposalEvent(
            opts.conversationId,
            opts.userId,
            opts.isAdmin,
            proposal.id,
            "auto_approved",
          );
        } catch (err) {
          console.warn("[llm_agent] failed to log auto-approval event:", err);
        }
      }
      messages.push(toolMessage(call, JSON.stringify(result).slice(0, TOOL_RESULT_MAX_CHARS)));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      step.status = "error";
      step.summary = `auto-approval failed: ${message}`;
      messages.push(
        toolMessage(
          call,
          JSON.stringify({
            error: message,
            proposal_id: proposal.id,
            status: "auto_approval_failed",
            note: "The proposal is still pending; the user can approve it manually.",
          }),
        ),
      );
    }
  };

  for (let i = 0; i < budget; i++) {
    iterations++;
    const result = await chatLlm({ messages, model: opts.model, tools });
    model = result.model;
    if (result.content) reply = result.content;

    const assistantMessage: LlmMessage = {
      role: "assistant",
      content: result.content,
    };
    if (result.toolCalls.length > 0) assistantMessage.tool_calls = result.toolCalls;
    messages.push(assistantMessage);

    lastHadToolCalls = result.toolCalls.length > 0;
    if (!lastHadToolCalls) {
      // Claim-verification guard (#212, strengthened by #238): the reply asks
      // the user to approve something — or claims a proposal was created — but
      // the turn produced no proposals. Detection is layered, cheapest and most
      // deterministic first: a fabricated proposal-id citation (the reply cites
      // an id that matches no real proposal — proof, no classifier needed), the
      // lexical claim patterns, then — when the reply merely MENTIONS approval
      // language — one small classification call (verifyApprovalClaim). A turn
      // that pointed at a real card (created this turn, or an already_pending
      // duplicate) never nudges. Verified claims are sent back with an
      // escalating refutation up to AGENT_CLAIM_NUDGE_MAX times; a reply that
      // still fabricates after the final nudge ends the turn with an explicit
      // dead end instead of a card that does not exist (the frontend renders it
      // in place of the "Request the proposal" button).
      const content = result.content ?? "";
      const hadProposalStep = steps.some((s) => s.proposal_id);
      if (!hadProposalStep && created.length === 0 && content !== "") {
        const fabricated = fabricatedProposalCitations(content, [
          ...created.map((p) => p.id),
          ...listProposals(opts.userId, opts.isAdmin).map((p) => p.id),
        ]);
        const verified = fabricated.length > 0 ||
          claimsProposalReply(content) ||
          (APPROVAL_LANGUAGE_PATTERN.test(content)
            ? await verifyApprovalClaim(content, opts.model)
            : false);
        if (verified) {
          if (claimNudges < AGENT_CLAIM_NUDGE_MAX) {
            claimNudges++;
            budget += AGENT_CLAIM_NUDGE_ITERATIONS;
            messages.push({
              role: "user",
              content: approvalNudgeMessage(claimNudges, fabricated),
            });
            continue;
          }
          approvalDeadEnd = approvalDeadEndMessage(claimNudges, fabricated);
        }
      }
      break;
    }

    for (const call of result.toolCalls) {
      const name = call.function.name;
      let args: Record<string, unknown>;
      try {
        args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
        if (typeof args !== "object" || args === null || Array.isArray(args)) args = {};
      } catch {
        args = {};
      }
      const step: AgentStep = { tool: name, args, status: "error", summary: "" };
      const mcpEntry = mcpByName.get(name);
      if (mcpEntry && mcpEntry.gating === "read_only") {
        await runToolInline(step, call, name, args);
      } else if (mcpEntry && !opts.isAdmin) {
        // The non-admin tool set excludes these, but a tool name from an
        // earlier turn can still arrive via the replayed history.
        step.summary = "MCP tools with side effects require the admin role";
        messages.push(toolMessage(call, JSON.stringify({ error: step.summary })));
      } else if (mcpEntry) {
        await createToolProposal(
          step,
          call,
          name,
          args,
          mcpEntry.gating === "auto_approve" ? `mcp:${mcpEntry.serverId}` : undefined,
        );
      } else if (!AGENT_TOOL_DEFS.some((t) => t.function.name === name)) {
        step.summary = `Unknown tool '${name}'`;
        messages.push(toolMessage(call, JSON.stringify({ error: step.summary })));
      } else if (isMutatingAgentTool(name) && !opts.isAdmin) {
        step.summary = "Mutating tools require the admin role";
        messages.push(toolMessage(call, JSON.stringify({ error: step.summary })));
      } else if (isMutatingAgentTool(name)) {
        await createToolProposal(
          step,
          call,
          name,
          args,
          autoApproveModelFor(name, args)?.id,
        );
      } else {
        await runToolInline(step, call, name, args);
      }
      steps.push(step);
    }
  }

  let truncated = false;
  if (lastHadToolCalls) {
    truncated = true;
    const note = `(stopped after ${iterations} tool iterations)`;
    reply = reply ? `${reply}\n\n${note}` : note;
  }

  return {
    reply,
    model,
    iterations,
    truncated,
    steps,
    proposals: created,
    approval_dead_end: approvalDeadEnd,
  };
}

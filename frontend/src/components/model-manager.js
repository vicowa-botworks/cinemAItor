import { css, html, LitElement } from "lit";
import { ref } from "lit/directives/ref.js";
import { api } from "../api.js";
import {
  agentHistory,
  collectPendingTools,
  followUpMessage,
  needsProposalNudge,
  registryChangeForTool,
  registryChangeForTurn,
} from "../copilot-followup.js";
import {
  clearCopilotChat,
  loadCopilotChat,
  saveCopilotChat,
  turnsFromConversationLog,
} from "../copilot-chat.js";
import { formatHardwareWarning } from "../hardware-warnings.js";
import { installProgressLabel, installProgressPercent } from "../install-progress.js";
import {
  defaultTaskTypesFor,
  invalidateModelDefaults,
  loadModelDefaults,
} from "../model-defaults.js";
import { vramHoldersMeasurable } from "./asset-generation.js";
import "./confirm-dialog.js";

const TASK_TYPES = [
  "text_to_image",
  "image_to_image",
  "image_to_video",
  "text_to_video",
  "audio",
  "music",
  "voice",
  "transcribe",
];

const BACKENDS = ["mock", "local_cli", "comfyui", "local_http"];

/** Task types the v1 benchmark can run without a source asset (must mirror
 * BENCHMARKABLE_TASKS in backend/src/services/model_benchmark.ts). */
const BENCHMARKABLE_TASKS = [
  "text_to_image",
  "text_to_video",
  "audio",
  "music",
  "voice",
];

const HF_FILTERS = [
  ["", "All"],
  ["text-to-image", "Text to image"],
  ["image-to-video", "Image to video"],
  ["text-to-video", "Text to video"],
  ["text-to-speech", "Text to speech"],
  ["text-to-audio", "Text to audio"],
  ["any-to-any", "Any to any"],
];

const EMPTY_HF_FORM = {
  name: "",
  version: "",
  backend: "local_cli",
  file: "",
  tasks: [],
  vram_requirement_mb: "",
  default_settings: "",
};

const EMPTY_MCP_FORM = {
  name: "",
  description: "",
  transport: "stdio",
  command: "",
  args: "",
  env: "",
  url: "",
  headers: "",
  timeout_seconds: 60,
  enabled: true,
  auto_approve: false,
};

const SOURCES = ["local", "url", "mock"];

const EMPTY_REG_FORM = {
  name: "",
  version: "",
  backend: "mock",
  tasks: [],
  source: "",
  repository_url: "",
  source_path: "",
  license: "",
  vram_requirement_mb: "",
  ram_requirement_mb: "",
  dependencies: "",
  default_settings: "",
  enabled: true,
};

export class ModelManager extends LitElement {
  static styles = css`
    .model-manager {
      display: flex;
      flex-direction: column;
      gap: 20px;
    }

    .list-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }

    .list-header-actions {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }

    .list-title {
      font-size: 22px;
      font-weight: 600;
    }

    .btn {
      padding: 9px 18px;
      border: none;
      border-radius: var(--radius);
      font-size: 14px;
      cursor: pointer;
      font-weight: 500;
      background-color: var(--color-primary);
      color: white;
    }

    .btn:hover {
      background-color: var(--color-primary-hover);
    }

    .btn-secondary {
      background-color: var(--color-surface-hover);
      color: var(--color-text);
      border: 1px solid var(--color-border);
    }

    .btn-danger {
      background-color: transparent;
      color: var(--color-error);
      border: 1px solid var(--color-error);
    }

    .btn-small {
      padding: 4px 10px;
      font-size: 12px;
      background-color: var(--color-surface-hover);
      color: var(--color-text);
      border: 1px solid var(--color-border);
    }

    .btn-small:hover {
      color: var(--color-primary);
      border-color: var(--color-primary);
    }

    .btn:disabled,
    .btn-small:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    .panel {
      background-color: var(--color-surface);
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      padding: 20px;
    }

    .panel h3 {
      margin: 0 0 12px;
      font-size: 14px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--color-text-muted);
    }

    .hw-summary {
      font-size: 14px;
      display: flex;
      gap: 18px;
      flex-wrap: wrap;
    }

    .hw-item {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .hw-item span:first-child {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--color-text-muted);
    }

    .hw-warning {
      margin-top: 10px;
      font-size: 12px;
      color: #b45309;
    }

    .filters {
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
      align-items: flex-end;
    }

    .filter-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .filter-field label {
      font-size: 11px;
      color: var(--color-text-muted);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    .filters input,
    .filters select {
      padding: 7px 10px;
      background-color: var(--color-surface);
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      color: var(--color-text);
      font-size: 13px;
    }

    .filters input {
      min-width: 200px;
    }

    .model-list {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .model-row {
      background-color: var(--color-surface);
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      padding: 16px 20px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .model-top {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }

    .model-name {
      font-size: 16px;
      font-weight: 600;
    }

    .model-version {
      color: var(--color-text-muted);
      font-size: 13px;
    }

    .chip {
      font-size: 11px;
      font-weight: 600;
      padding: 2px 10px;
      border-radius: 999px;
      background-color: var(--color-surface-hover);
      color: var(--color-text-muted);
      border: 1px solid var(--color-border);
    }

    .chip.enabled {
      background-color: rgba(34, 197, 94, 0.15);
      color: #15803d;
      border-color: transparent;
    }

    .chip.disabled {
      opacity: 0.7;
    }

    .chip.default {
      background-color: rgba(59, 130, 246, 0.15);
      color: #1d4ed8;
      border-color: transparent;
    }

    .chip.health-ok {
      background-color: rgba(34, 197, 94, 0.15);
      color: #15803d;
      border-color: transparent;
    }

    .chip.health-error {
      background-color: rgba(239, 68, 68, 0.15);
      color: #b91c1c;
      border-color: transparent;
    }

    .chip.health-unknown {
      opacity: 0.7;
    }

    .model-meta {
      display: flex;
      gap: 18px;
      flex-wrap: wrap;
      font-size: 12px;
      color: var(--color-text-muted);
    }

    .model-meta .tasks {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      align-items: center;
    }

    .model-settings {
      max-width: 260px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-family: monospace;
    }

    .model-actions {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      align-items: center;
    }

    .error {
      color: var(--color-error);
      font-size: 13px;
    }

    .notice {
      font-size: 13px;
      padding: 8px 12px;
      border-radius: var(--radius);
    }

    .notice.ok {
      background-color: rgba(34, 197, 94, 0.12);
      color: #15803d;
    }

    .notice.err {
      background-color: rgba(239, 68, 68, 0.12);
      color: #b91c1c;
    }

    .notice.warn {
      background-color: rgba(245, 158, 11, 0.14);
      color: #b45309;
    }

    .empty {
      background-color: var(--color-surface);
      border: 1px dashed var(--color-border);
      border-radius: var(--radius);
      padding: 48px 24px;
      text-align: center;
      color: var(--color-text-muted);
      font-size: 14px;
    }

    .admin-note {
      font-size: 12px;
      color: var(--color-text-muted);
    }

    .task-defaults {
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin-top: 10px;
    }

    .default-row {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }

    .default-row .default-task {
      min-width: 140px;
      font-size: 12px;
      color: var(--color-text-muted);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    .default-row select {
      padding: 7px 10px;
      background-color: var(--color-surface);
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      color: var(--color-text);
      font-size: 13px;
      min-width: 240px;
    }

    .default-row .default-hint {
      font-size: 12px;
      color: var(--color-text-muted);
    }

    .bench-wrap {
      margin-top: 8px;
      font-size: 12px;
    }

    .bench-head {
      display: flex;
      align-items: center;
      gap: 8px;
      color: var(--color-text-muted);
    }

    .bench-table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 4px;
    }

    .bench-table th,
    .bench-table td {
      text-align: left;
      padding: 3px 10px 3px 0;
      border-bottom: 1px solid var(--color-border);
      white-space: nowrap;
    }

    .bench-table th {
      color: var(--color-text-muted);
      font-weight: 500;
    }

    .llm-head {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 4px;
    }

    .llm-head h3 {
      margin: 0;
    }

    .llm-form {
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin-top: 12px;
      max-width: 640px;
    }

    .llm-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }

    .llm-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .reg-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
      gap: 12px 16px;
      margin-top: 12px;
    }

    .reg-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .llm-field.wide {
      grid-column: 1 / -1;
    }

    .llm-field label {
      font-size: 11px;
      color: var(--color-text-muted);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    .llm-field input[type="text"],
    .llm-field input[type="password"],
    .llm-field input[type="number"] {
      padding: 8px 10px;
      background-color: var(--color-surface);
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      color: var(--color-text);
      font-size: 13px;
    }

    .llm-check {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
    }

    .llm-check input {
      accent-color: var(--color-primary);
    }

    .mcp-row {
      max-width: 720px;
    }

    .mcp-form {
      border-top: 1px solid var(--color-border);
      padding-top: 14px;
    }

    .mcp-form select {
      padding: 8px 10px;
      background-color: var(--color-surface);
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      color: var(--color-text);
      font-size: 13px;
    }

    .mcp-tools {
      display: flex;
      flex-direction: column;
      gap: 4px;
      max-width: 720px;
    }

    .mcp-tool {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
    }

    .mcp-tool-desc {
      color: var(--color-text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mcp-badge {
      background-color: rgba(59, 130, 246, 0.15);
      color: #1d4ed8;
      border-color: transparent;
    }

    .copilot-chat {
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin-top: 12px;
      max-height: 420px;
      overflow-y: auto;
      padding: 10px;
      background-color: var(--color-surface);
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
    }

    .copilot-empty {
      color: var(--color-text-muted);
      font-size: 13px;
      margin: 0;
    }

    .copilot-msg {
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-width: 92%;
    }

    .copilot-msg.user {
      align-self: flex-end;
      align-items: flex-end;
    }

    .copilot-msg.assistant {
      align-self: flex-start;
    }

    .copilot-bubble {
      padding: 8px 12px;
      border-radius: var(--radius);
      font-size: 13px;
      line-height: 1.45;
      white-space: pre-wrap;
      word-break: break-word;
      color: var(--color-text);
    }

    .copilot-msg.user .copilot-bubble {
      background-color: var(--color-primary);
      color: #fff;
    }

    .copilot-msg.assistant .copilot-bubble {
      background-color: var(--color-surface-hover);
      border: 1px solid var(--color-border);
    }

    .copilot-msg.user .copilot-bubble.synthetic {
      background-color: var(--color-surface);
      border: 1px dashed var(--color-border);
      color: var(--color-text-muted);
      font-size: 12px;
    }

    .copilot-auto-label {
      font-size: 10px;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--color-text-muted);
      opacity: 0.7;
    }

    .copilot-nudge {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 6px;
      padding: 6px 10px;
      border: 1px dashed rgba(251, 191, 36, 0.5);
      border-radius: 8px;
      font-size: 12px;
      color: #fbbf24;
    }

    .copilot-dead-end {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin-top: 6px;
      padding: 8px 10px;
      border: 1px solid rgba(248, 113, 113, 0.6);
      border-radius: 8px;
      background: rgba(248, 113, 113, 0.08);
      font-size: 12px;
      color: #fca5a5;
    }

    .copilot-dead-end strong {
      color: #f87171;
    }

    .copilot-steps {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .copilot-step {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: var(--color-text-muted);
    }

    .copilot-step .chip {
      font-size: 11px;
    }

    .copilot-step.ok .chip {
      background-color: rgba(74, 222, 128, 0.15);
      color: #4ade80;
    }

    .copilot-step.error .chip {
      background-color: rgba(248, 113, 113, 0.15);
      color: #f87171;
    }

    .copilot-step.proposal .chip {
      background-color: rgba(251, 191, 36, 0.15);
      color: #fbbf24;
    }

    .copilot-proposal {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding: 8px 10px;
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      font-size: 12px;
    }

    .copilot-proposal .tool {
      font-weight: 600;
      color: var(--color-text);
    }

    .copilot-proposal .args {
      color: var(--color-text-muted);
      font-family: monospace;
      font-size: 11px;
      max-width: 420px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .copilot-proposal.done {
      opacity: 0.7;
    }

    .copilot-input {
      display: flex;
      gap: 8px;
      margin-top: 10px;
    }

    .copilot-input textarea {
      flex: 1;
      resize: vertical;
      min-height: 40px;
      max-height: 160px;
      padding: 8px 10px;
      background-color: var(--color-surface);
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      color: var(--color-text);
      font-size: 13px;
      font-family: inherit;
    }

    .copilot-history-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 420px;
      overflow-y: auto;
    }

    .copilot-history-item {
      display: flex;
      align-items: center;
      gap: 8px;
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      padding: 6px 10px;
    }

    .copilot-history-open {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 2px;
      background: none;
      border: none;
      color: var(--color-text);
      cursor: pointer;
      text-align: left;
      font: inherit;
      padding: 2px 0;
    }

    .copilot-history-open:hover .copilot-history-title {
      text-decoration: underline;
    }

    .copilot-history-title {
      font-weight: 600;
      font-size: 13px;
    }

    .copilot-history-sub {
      font-size: 11px;
      color: var(--color-text-muted);
    }

    .copilot-history-detail {
      display: flex;
      flex-direction: column;
      gap: 8px;
      max-height: 480px;
      overflow-y: auto;
      padding: 4px 2px;
    }

    .copilot-history-detail-head {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      padding-bottom: 6px;
      border-bottom: 1px solid var(--color-border);
    }

    .copilot-history-msg {
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      padding: 8px 10px;
    }

    .copilot-history-msg.user {
      background: var(--color-surface);
    }

    .copilot-history-msg.assistant {
      background: transparent;
    }

    .copilot-history-msg.event {
      display: flex;
      align-items: center;
      gap: 8px;
      background: transparent;
    }

    .copilot-history-meta {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 4px;
      font-size: 12px;
    }

    .copilot-history-time {
      margin-left: auto;
      font-size: 11px;
      color: var(--color-text-muted);
    }

    .copilot-history-body {
      font-size: 13px;
      white-space: pre-wrap;
      word-break: break-word;
    }

    .copilot-history-steps {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-top: 6px;
    }

    .copilot-workflows {
      margin-top: 10px;
      padding: 10px;
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      background: var(--color-surface);
    }

    .copilot-wf-toggle {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      padding: 4px 0;
      background: none;
      border: none;
      cursor: pointer;
      font-size: 13px;
      font-weight: 600;
      color: var(--color-text);
      text-align: left;
    }

    .copilot-wf-toggle .chip {
      margin-left: auto;
    }

    .copilot-wf-upload.busy {
      pointer-events: none;
      opacity: 0.6;
    }

    .copilot-wf-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-top: 8px;
    }

    .copilot-wf-row {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      padding: 6px 8px;
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
    }

    .copilot-wf-row .btn-small {
      margin-left: 0;
    }

    .copilot-wf-info {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
      flex: 1;
    }

    .copilot-wf-name {
      font-size: 13px;
      font-weight: 600;
      color: var(--color-text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .copilot-wf-meta {
      font-size: 11px;
      color: var(--color-text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .reg-field label {
      font-size: 12px;
      color: var(--color-text-muted);
    }

    .reg-field label .req {
      color: var(--color-error);
    }

    .reg-field input,
    .reg-field select,
    .reg-field textarea {
      padding: 7px 10px;
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      background: var(--color-surface);
      color: var(--color-text);
      font-size: 13px;
      font-family: inherit;
      width: 100%;
      box-sizing: border-box;
    }

    .reg-field textarea {
      font-family: var(--font-mono, monospace);
      resize: vertical;
      min-height: 64px;
    }

    .reg-tasks {
      display: flex;
      flex-wrap: wrap;
      gap: 8px 14px;
      margin-top: 12px;
      align-items: center;
    }

    .reg-tasks .reg-tasks-label {
      font-size: 12px;
      color: var(--color-text-muted);
    }

    .reg-tasks label {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 13px;
      cursor: pointer;
    }

    .task-editor {
      margin: 10px 0 2px;
      padding: 10px 12px;
      border: 1px solid var(--color-border, rgba(128, 128, 128, 0.25));
      border-radius: 6px;
      background: rgba(128, 128, 128, 0.07);
    }

    .task-edit-btn {
      margin-left: 4px;
      padding: 1px 8px;
      font-size: 11px;
      color: var(--color-text-muted);
      background: transparent;
      border: 1px solid var(--color-border, rgba(128, 128, 128, 0.35));
      border-radius: 4px;
      cursor: pointer;
    }

    .task-editor-actions {
      margin-left: auto;
      display: inline-flex;
      gap: 8px;
    }

    .settings-editor-input {
      flex-basis: 100%;
      box-sizing: border-box;
      font-family: var(--font-mono, monospace);
      font-size: 12px;
      min-height: 96px;
      resize: vertical;
      padding: 8px;
      background: rgba(0, 0, 0, 0.25);
      color: inherit;
      border: 1px solid var(--color-border, rgba(128, 128, 128, 0.35));
      border-radius: 4px;
    }

    .btn-quiet {
      color: var(--color-text-muted);
      background: transparent;
    }

    .reg-advanced {
      margin-top: 14px;
      font-size: 13px;
    }

    .reg-advanced summary {
      cursor: pointer;
      color: var(--color-text-muted);
      font-weight: 500;
    }

    .reg-actions {
      display: flex;
      gap: 10px;
      margin-top: 16px;
    }

    .reg-actions .btn {
      padding: 8px 16px;
    }

    .btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }

    .hf-search {
      display: flex;
      gap: 10px;
      margin: 12px 0;
      flex-wrap: wrap;
    }

    .hf-search input[type="search"] {
      flex: 1;
      min-width: 200px;
      padding: 8px 10px;
      background: var(--color-input-bg, #1e1e28);
      color: var(--color-text, #e5e5ef);
      border: 1px solid var(--color-border, #34344a);
      border-radius: 6px;
    }

    .hf-search select {
      padding: 8px 10px;
      background: var(--color-input-bg, #1e1e28);
      color: var(--color-text, #e5e5ef);
      border: 1px solid var(--color-border, #34344a);
      border-radius: 6px;
    }

    .hf-results {
      display: flex;
      flex-direction: column;
      gap: 4px;
      max-height: 300px;
      overflow-y: auto;
      margin: 10px 0;
    }

    .hf-row {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      border: 1px solid var(--color-border, #34344a);
      border-radius: 6px;
      cursor: pointer;
      font-size: 13px;
    }

    .hf-row:hover {
      border-color: var(--color-accent, #7c6cf0);
    }

    .hf-row.active {
      border-color: var(--color-accent, #7c6cf0);
      background: rgba(124, 108, 240, 0.08);
    }

    .hf-row-id {
      font-weight: 500;
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .hf-row-meta {
      color: var(--color-text-muted, #9a9ab0);
      font-size: 12px;
      white-space: nowrap;
    }

    .hf-repo {
      margin-top: 16px;
      border-top: 1px solid var(--color-border, #34344a);
      padding-top: 12px;
    }

    .hf-repo h4 {
      margin: 0 0 10px;
      font-size: 15px;
    }

    .hf-files {
      display: flex;
      flex-direction: column;
      gap: 2px;
      max-height: 220px;
      overflow-y: auto;
      margin-bottom: 12px;
      border: 1px solid var(--color-border, #34344a);
      border-radius: 6px;
      padding: 6px;
    }

    .hf-file {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 4px 6px;
      border-radius: 4px;
      cursor: pointer;
      font-size: 13px;
    }

    .hf-file.active {
      background: rgba(124, 108, 240, 0.12);
    }

    .hf-file-path {
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-family: monospace;
    }

    .hf-file-size {
      color: var(--color-text-muted, #9a9ab0);
      font-size: 12px;
    }

    .hf-tasks {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 12px;
    }

    .hf-task {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 13px;
      cursor: pointer;
    }

    .hf-settings-input {
      width: 100%;
      box-sizing: border-box;
      margin-top: 6px;
      font-family: monospace;
      font-size: 12px;
      resize: vertical;
      padding: 8px;
      background: rgba(0, 0, 0, 0.25);
      color: inherit;
      border: 1px solid rgba(128, 128, 128, 0.35);
      border-radius: 4px;
    }

    .hf-token {
      margin: 10px 0;
      padding: 8px 12px;
      border: 1px solid var(--border, #d0d0d0);
      border-radius: 8px;
    }

    .hf-token summary {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
      cursor: pointer;
    }

    .hf-token-form {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 10px;
      align-items: center;
    }

    .hf-token-form input {
      flex: 1;
      min-width: 220px;
    }

    .hf-readme {
      margin-top: 8px;
    }

    .hf-readme pre {
      margin-top: 8px;
      max-height: 280px;
      overflow: auto;
      padding: 10px;
      font-size: 12px;
      white-space: pre-wrap;
      word-break: break-word;
      background: var(--code-bg, rgba(0, 0, 0, 0.04));
      border-radius: 6px;
    }

    .vram-svc-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin: 8px 0;
    }

    .vram-svc {
      border: 1px solid var(--color-border, rgba(0, 0, 0, 0.12));
      border-radius: 8px;
      padding: 10px 12px;
    }

    .vram-svc-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 6px;
    }

    .vram-svc-endpoint {
      font-family: var(--font-mono, monospace);
      font-size: 12px;
      color: var(--color-text-muted);
    }

    .vram-actions {
      display: flex;
      gap: 8px;
      margin-top: 8px;
    }

    .vram-free-result {
      display: flex;
      flex-direction: column;
      gap: 2px;
      margin-top: 8px;
      font-size: 12px;
    }

    .vram-free-result .ok {
      color: var(--color-success, #2e7d32);
    }

    .vram-free-result .err {
      color: var(--color-danger, #c62828);
    }

    .admin-note.warn {
      color: var(--color-warning, #b26a00);
    }
  `;

  // Live copilot conversation id (server-logged). A private field so the
  // _copilotConversationId() getter never resolves the method itself.
  #copilotConversationId = null;

  // The signed-in user's id (GET /auth/me), namespace for the persisted
  // conversation (#208). Null until the identity resolves — nothing is saved
  // or restored while it is unknown, so accounts sharing a browser never see
  // each other's chats.
  #copilotUserId = null;

  static properties = {
    models: { state: true },
    hardware: { state: true },
    hwWarnings: { state: true },
    isAdmin: { state: true },
    loading: { state: true },
    busyId: { state: true },
    error: { state: true },
    notice: { state: true },
    enabledFilter: { state: true },
    taskFilter: { state: true },
    query: { state: true },
    benchmarks: { state: true },
    benchBusyId: { state: true },
    taskEditorId: { state: true },
    taskDraft: { state: true },
    settingsEditorId: { state: true },
    settingsDraft: { state: true },
    profileEditorId: { state: true },
    profileDrafts: { state: true },
    llm: { state: true },
    llmConfigured: { state: true },
    llmDraft: { state: true },
    llmBusy: { state: true },
    llmNotice: { state: true },
    llmError: { state: true },
    copilot: { state: true },
    copilotInput: { state: true },
    copilotBusy: { state: true },
    copilotError: { state: true },
    copilotBusyProposals: { state: true },
    copilotBusySince: { state: true },
    copilotHistoryOpen: { state: true },
    copilotHistory: { state: true },
    copilotHistoryDetail: { state: true },
    copilotHistoryBusy: { state: true },
    copilotHistoryError: { state: true },
    copilotWorkflowsOpen: { state: true },
    copilotWorkflows: { state: true },
    copilotWorkflowBusy: { state: true },
    copilotWorkflowError: { state: true },
    showRegister: { state: true },
    regBusy: { state: true },
    regForm: { state: true },
    hfQuery: { state: true },
    hfFilter: { state: true },
    hfResults: { state: true },
    hfSearching: { state: true },
    hfError: { state: true },
    hfRepo: { state: true },
    hfLoadingRepo: { state: true },
    hfForm: { state: true },
    hfBusy: { state: true },
    hfNotice: { state: true },
    hfToken: { state: true },
    hfTokenInput: { state: true },
    hfTokenBusy: { state: true },
    hfTokenMsg: { state: true },
    mcpServers: { state: true },
    mcpBusy: { state: true },
    mcpTestBusyId: { state: true },
    mcpNotice: { state: true },
    mcpError: { state: true },
    mcpFormOpen: { state: true },
    mcpEditingId: { state: true },
    mcpForm: { state: true },
    mcpToolsOpenId: { state: true },
    mcpTools: { state: true },
    confirmState: { state: true },
    confirmBusy: { state: true },
    confirmProgress: { state: true },
    vramSettings: { state: true },
    vramServices: { state: true },
    vramFreeBusy: { state: true },
    vramFreeResult: { state: true },
    taskDefaults: { state: true },
    defaultCandidates: { state: true },
    defaultsBusy: { state: true },
    defaultsError: { state: true },
  };

  constructor() {
    super();
    this.models = [];
    this.hardware = null;
    this.hwWarnings = [];
    this.vramSettings = null;
    this.vramServices = null;
    this.vramFreeBusy = false;
    this.vramFreeResult = null;
    this.taskDefaults = {};
    this.defaultCandidates = [];
    this.defaultsBusy = null;
    this.defaultsError = "";
    this.isAdmin = false;
    this.loading = false;
    this.busyId = null;
    this.error = "";
    this.notice = null;
    this.enabledFilter = "";
    this.taskFilter = "";
    this.query = "";
    this.benchmarks = {};
    this.benchBusyId = null;
    this.taskEditorId = null;
    this.taskDraft = [];
    this.taskSeed = "";
    this.settingsEditorId = null;
    this.settingsDraft = "";
    this.settingsSeed = "";
    this.profileEditorId = null;
    this.profileDrafts = { draft: "", production: "" };
    this.profileSeed = { draft: "", production: "" };
    this.llm = null;
    this.llmConfigured = false;
    this.llmDraft = null;
    this.llmBusy = null;
    this.llmNotice = null;
    this.llmError = "";
    this.copilot = [];
    this.copilotInput = "";
    this.copilotBusy = false;
    this._copilotChatEl = null;
    this._copilotFollow = false;
    this.copilotError = "";
    this.copilotBusyProposals = [];
    this.copilotBusySince = {};
    this.copilotHistoryOpen = false;
    this.copilotHistory = [];
    this.copilotHistoryDetail = null;
    this.copilotHistoryBusy = false;
    this.copilotHistoryError = "";
    this.copilotWorkflowsOpen = false;
    this.copilotWorkflows = [];
    this.copilotWorkflowBusy = false;
    this.copilotWorkflowError = "";
    this.showRegister = false;
    this.regBusy = false;
    this.regForm = { ...EMPTY_REG_FORM };
    this.hfQuery = "";
    this.hfFilter = "";
    this.hfResults = null;
    this.hfSearching = false;
    this.hfError = "";
    this.hfRepo = null;
    this.hfLoadingRepo = false;
    this.hfForm = { ...EMPTY_HF_FORM };
    this.hfBusy = false;
    this.hfNotice = null;
    this.hfToken = null;
    this.hfTokenInput = "";
    this.hfTokenBusy = false;
    this.hfTokenMsg = null;
    this.mcpServers = [];
    this.mcpBusy = null;
    this.mcpTestBusyId = null;
    this.mcpNotice = null;
    this.mcpError = "";
    this.mcpFormOpen = false;
    this.mcpEditingId = null;
    this.mcpForm = { ...EMPTY_MCP_FORM };
    this.mcpToolsOpenId = null;
    this.mcpTools = {};
    this.confirmState = null;
    this.confirmBusy = false;
    this.confirmProgress = null;
    this._queryTimer = null;
    this._installProgressTimer = null;
  }

  _setCopilotChatRef = (el) => {
    this._copilotChatEl = el;
    if (el && !el._copilotScrollWired) {
      el._copilotScrollWired = true;
      el.addEventListener("scroll", this._onCopilotChatScroll);
    }
  };

  disconnectedCallback() {
    super.disconnectedCallback?.();
    if (this._queryTimer) clearTimeout(this._queryTimer);
    this._stopInstallProgressPoll();
  }

  updated(changed) {
    if (
      changed.has("copilot") ||
      changed.has("copilotBusy") ||
      changed.has("copilotBusyProposals")
    ) {
      this._copilotAutoScroll();
    }
  }

  /**
   * Keep the copilot chat on the latest output: after any copilot update,
   * pin the scroll to the bottom if the user is following the current turn
   * (armed in _runCopilotTurn and sticky until they scroll up) or is
   * already near the bottom.
   */
  _copilotAutoScroll() {
    const el = this._copilotChatEl;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    if (this._copilotFollow || nearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }

  /**
   * The user scrolled the chat up away from the bottom on their own — stop
   * following so new output doesn't yank them back down.
   */
  _onCopilotChatScroll = () => {
    const el = this._copilotChatEl;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight > 60) {
      this._copilotFollow = false;
    }
  };

  async connectedCallback() {
    super.connectedCallback?.();
    try {
      const me = await api.getMe();
      this.isAdmin = me?.role === "admin";
      this.#copilotUserId = me?.id ?? null;
      this._restoreCopilotChat();
    } catch {
      this.isAdmin = false;
    }
    this._loadAll().then(() => this._reattachInstallProgress());
  }

  render() {
    return html`
      <div class="model-manager">
        <div class="list-header">
          <div class="list-title">Models</div>
          <div class="list-header-actions">
            ${this.isAdmin
              ? html`
                <button
                  class="btn"
                  @click=${() => (this.showRegister = !this.showRegister)}>
                  ${this.showRegister ? "Hide registration" : "Register model"}
                </button>
              `
              : null}
            <button class="btn btn-secondary" @click=${this._loadAll}>
              ${this.loading ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        </div>

        ${this.isAdmin && this.showRegister ? this._renderRegisterForm() : null}

        ${this.error ? html`<div class="error">${this.error}</div>` : null}
        ${this.notice
          ? html`<div class="notice ${this.notice.kind}">${this.notice.text}</div>`
          : null}

        <div class="panel">
          <h3>Hardware</h3>
          ${this.hardware
            ? html`
              <div class="hw-summary">
                <div class="hw-item">
                  <span>Platform</span>
                  <span>${this.hardware.platform}/${this.hardware.arch}</span>
                </div>
                <div class="hw-item">
                  <span>CPU</span>
                  <span>${this.hardware.cpu_count} cores</span>
                </div>
                <div class="hw-item">
                  <span>RAM</span>
                  <span>${this._fmtMb(this.hardware.mem_total_mb)}</span>
                </div>
                <div class="hw-item">
                  <span>GPU</span>
                  <span>${this.hardware.gpu
                    ? `${this.hardware.gpu.model} (${this._fmtMb(this.hardware.gpu.vram_mb)})`
                    : "none detected"}</span>
                </div>
              </div>
              ${this.hwWarnings.map(
                (w) => html`<div class="hw-warning">⚠ ${formatHardwareWarning(w)}</div>`,
              )}
            `
            : html`<div class="empty">No hardware report available.</div>`}
        </div>

        ${this._renderVramUnloadPanel()}

        <div class="panel">
          <div class="llm-head">
            <h3>LLM Assistant</h3>
            <span class="chip ${this.llmConfigured ? "enabled" : "disabled"}">
              ${this.llmConfigured ? "configured" : "not configured"}
            </span>
          </div>
          <p class="admin-note">
            Point this at an OpenAI-compatible endpoint (llama.cpp server, Ollama
            <code>/v1</code>, LM Studio, ...). The endpoint powers the writing
            assistant and the Model Copilot.
          </p>
          ${this.isAdmin && this.llm
            ? html`
              <div class="llm-form">
                <label class="llm-check">
                  <input
                    type="checkbox"
                    .checked=${this.llmDraft.enabled}
                    @change=${(e) => this._llmSetField("enabled", e.target.checked)} />
                  Enable the LLM assistant
                </label>
                <div class="llm-grid">
                  <div class="llm-field wide">
                    <label for="llm-base-url">Base URL</label>
                    <input
                      id="llm-base-url"
                      type="text"
                      placeholder="http://localhost:8080/v1"
                      .value=${this.llmDraft.base_url}
                      @input=${(e) => this._llmSetField("base_url", e.target.value)} />
                  </div>
                  <div class="llm-field">
                    <label for="llm-model">Model</label>
                    <input
                      id="llm-model"
                      type="text"
                      placeholder="qwen3:8b"
                      .value=${this.llmDraft.model}
                      @input=${(e) => this._llmSetField("model", e.target.value)} />
                  </div>
                  <div class="llm-field">
                    <label for="llm-api-key">API key</label>
                    <input
                      id="llm-api-key"
                      type="password"
                      placeholder=${this.llm.apiKeySet
                        ? "set — leave empty to keep"
                        : "none (most local runners need no key)"}
                      .value=${this.llmDraft.api_key}
                      @input=${(e) => this._llmSetField("api_key", e.target.value)} />
                  </div>
                  <div class="llm-field">
                    <label for="llm-temperature">Temperature</label>
                    <input
                      id="llm-temperature"
                      type="text"
                      placeholder="0.7 (default)"
                      .value=${this.llmDraft.temperature}
                      @input=${(e) => this._llmSetField("temperature", e.target.value)} />
                  </div>
                  <div class="llm-field">
                    <label for="llm-max-tokens">Max tokens</label>
                    <input
                      id="llm-max-tokens"
                      type="text"
                      placeholder="server default"
                      .value=${this.llmDraft.max_tokens}
                      @input=${(e) => this._llmSetField("max_tokens", e.target.value)} />
                  </div>
                  <div class="llm-field">
                    <label for="llm-timeout">Timeout (s)</label>
                    <input
                      id="llm-timeout"
                      type="number"
                      min="1"
                      max="3600"
                      .value=${this.llmDraft.timeout_seconds}
                      @input=${(e) => this._llmSetField("timeout_seconds", e.target.value)} />
                  </div>
                </div>
                <div class="model-actions">
                  <button
                    class="btn-small"
                    ?disabled=${this.llmBusy !== null}
                    @click=${() => this._testLlm()}>
                    ${this.llmBusy === "test" ? "Testing..." : "Test connection"}
                  </button>
                  <button
                    class="btn-small"
                    ?disabled=${this.llmBusy !== null}
                    @click=${() => this._saveLlm()}>
                    ${this.llmBusy === "save" ? "Saving..." : "Save settings"}
                  </button>
                </div>
                ${this.llmNotice
                  ? html`<div class="notice ${this.llmNotice.kind}">${this.llmNotice.text}</div>`
                  : null}
                ${this.llmError ? html`<div class="error">${this.llmError}</div>` : null}
              </div>
            `
            : !this.isAdmin
            ? html`<p class="admin-note">Only admins can change the LLM settings.</p>`
            : null}
        </div>

        ${this._renderMcpPanel()}

        ${this._renderCopilotPanel()}

        ${this._renderHfPanel()}

        ${this._renderTaskDefaultsPanel()}

        <div class="panel">
          <div class="filters">
            <div class="filter-field">
              <label for="filter-enabled">Enabled</label>
              <select
                id="filter-enabled"
                .value=${this.enabledFilter}
                @change=${(e) => {
                  this.enabledFilter = e.target.value;
                  this._loadModels();
                }}>
                <option value="">all</option>
                <option value="true">enabled</option>
                <option value="false">disabled</option>
              </select>
            </div>
            <div class="filter-field">
              <label for="filter-task">Task type</label>
              <select
                id="filter-task"
                .value=${this.taskFilter}
                @change=${(e) => {
                  this.taskFilter = e.target.value;
                  this._loadModels();
                }}>
                <option value="">all</option>
                ${TASK_TYPES.map(
                  (t) => html`<option value=${t}>${t}</option>`,
                )}
              </select>
            </div>
            <div class="filter-field" style="flex:1;">
              <label for="filter-query">Search</label>
              <input
                id="filter-query"
                type="text"
                placeholder="name or version..."
                .value=${this.query}
                @input=${this._onQueryInput} />
            </div>
          </div>
        </div>

        ${this.models.length === 0
          ? html`<div class="empty">
              ${this.loading ? "Loading models..." : "No models registered."}
            </div>`
          : html`
            <div class="model-list">
              ${this.models.map((m) => this._renderModel(m))}
            </div>
          `}

        ${!this.isAdmin
          ? html`
            <p class="admin-note">
              Install, enable/disable, and remove require the admin role.
              Health checks and verification are available to all users.
            </p>
          `
          : null}

        ${this.confirmState
          ? html`
            <confirm-dialog
              ?open=${true}
              title=${this._confirmSpec().title}
              message=${this._confirmSpec().message}
              confirmLabel=${this._confirmSpec().confirmLabel}
              cancelLabel="Cancel"
              tone=${this._confirmSpec().tone}
              ?busy=${this.confirmBusy}
              busyLabel=${this._confirmSpec().busyLabel}
              progress=${this.confirmState?.kind === "install" ? this.confirmProgress : null}
              @confirm=${() => this._confirmAccept()}
              @cancel=${() => this._confirmDismiss()}
            ></confirm-dialog>
          `
          : null}
      </div>
    `;
  }

  _renderRegisterForm() {
    const f = this.regForm;
    const set = (key) => (e) => {
      const value = e.target.type === "checkbox" ? e.target.checked : e.target.value;
      this.regForm = { ...this.regForm, [key]: value };
    };
    const toggleTask = (task) => () => {
      const tasks = f.tasks.includes(task) ? f.tasks.filter((t) => t !== task) : [...f.tasks, task];
      this.regForm = { ...this.regForm, tasks };
    };
    return html`
      <div class="panel">
        <h3>Register model</h3>
        <form @submit=${this._registerSubmit} @reset=${this._registerReset}>
          <div class="reg-grid">
            <div class="reg-field">
              <label for="reg-name">Name <span class="req">*</span></label>
              <input
                id="reg-name"
                type="text"
                required
                placeholder="e.g. SDXL Turbo"
                .value=${f.name}
                @input=${set("name")} />
            </div>
            <div class="reg-field">
              <label for="reg-version">Version <span class="req">*</span></label>
              <input
                id="reg-version"
                type="text"
                required
                placeholder="e.g. 1.0"
                .value=${f.version}
                @input=${set("version")} />
            </div>
            <div class="reg-field">
              <label for="reg-backend">Backend <span class="req">*</span></label>
              <select
                id="reg-backend"
                .value=${f.backend}
                @change=${set("backend")}>
                ${BACKENDS.map(
                  (b) => html`<option value=${b}>${b}</option>`,
                )}
              </select>
            </div>
            <div class="reg-field">
              <label for="reg-source">Source</label>
              <select
                id="reg-source"
                .value=${f.source}
                @change=${set("source")}>
                <option value="">—</option>
                ${SOURCES.map(
                  (s) => html`<option value=${s}>${s}</option>`,
                )}
              </select>
            </div>
            ${f.source === "url"
              ? html`
                <div class="reg-field">
                  <label for="reg-repo-url">Repository URL</label>
                  <input
                    id="reg-repo-url"
                    type="text"
                    placeholder="https://..."
                    .value=${f.repository_url}
                    @input=${set("repository_url")} />
                </div>
              `
              : null}
            ${f.source === "local"
              ? html`
                <div class="reg-field">
                  <label for="reg-source-path">Source path</label>
                  <input
                    id="reg-source-path"
                    type="text"
                    placeholder="/path/on/server"
                    .value=${f.source_path}
                    @input=${set("source_path")} />
                </div>
              `
              : null}
            <div class="reg-field">
              <label for="reg-license">License</label>
              <input
                id="reg-license"
                type="text"
                placeholder="e.g. Apache-2.0"
                .value=${f.license}
                @input=${set("license")} />
            </div>
            <div class="reg-field">
              <label for="reg-vram">VRAM requirement (MB)</label>
              <input
                id="reg-vram"
                type="number"
                min="0"
                placeholder="e.g. 8192"
                .value=${f.vram_requirement_mb}
                @input=${set("vram_requirement_mb")} />
            </div>
            <div class="reg-field">
              <label for="reg-ram">RAM requirement (MB)</label>
              <input
                id="reg-ram"
                type="number"
                min="0"
                placeholder="e.g. 16384"
                .value=${f.ram_requirement_mb}
                @input=${set("ram_requirement_mb")} />
            </div>
          </div>

          <div class="reg-tasks">
            <span class="reg-tasks-label">Task types:</span>
            ${TASK_TYPES.map(
              (t) =>
                html`
                  <label>
                    <input
                      type="checkbox"
                      .checked=${f.tasks.includes(t)}
                      @change=${toggleTask(t)} />
                    ${t}
                  </label>
                `,
            )}
          </div>

          <details class="reg-advanced">
            <summary>Advanced options</summary>
            <div class="reg-grid">
              <div class="reg-field">
                <label for="reg-deps">
                  Dependencies (comma-separated)
                </label>
                <input
                  id="reg-deps"
                  type="text"
                  placeholder="e.g. ffmpeg, python3"
                  .value=${f.dependencies}
                  @input=${set("dependencies")} />
              </div>
              <div class="reg-field">
                <label for="reg-settings">
                  Default settings (JSON)
                </label>
                <textarea
                  id="reg-settings"
                  placeholder='{"command": "/usr/local/bin/sdxl", "args": ["--prompt", "{prompt}", "--seed", "{seed}", "--out", "{output}"]}'
                  .value=${f.default_settings}
                  @input=${set("default_settings")}></textarea>
              </div>
              <div class="reg-field">
                <label>
                  <input
                    type="checkbox"
                    .checked=${f.enabled}
                    @change=${set("enabled")} />
                  Enabled on registration
                </label>
              </div>
            </div>
          </details>

          <div class="reg-actions">
            <button
              type="submit"
              class="btn"
              ?disabled=${this.regBusy}>
              ${this.regBusy ? "Registering..." : "Register"}
            </button>
            <button type="reset" class="btn btn-secondary">Clear</button>
          </div>
        </form>
      </div>
    `;
  }

  _renderCopilotPanel() {
    if (!this.llmConfigured) {
      return html`
        <div class="panel">
          <div class="llm-head">
            <h3>Model Copilot</h3>
            <span class="chip disabled">not configured</span>
          </div>
          <p class="admin-note">
            Configure the LLM assistant above to use the Model Copilot.
          </p>
        </div>
      `;
    }
    return html`
      <div class="panel">
        <div class="llm-head">
          <h3>${this.copilotHistoryOpen ? "Copilot history" : "Model Copilot"}</h3>
          <span class="chip enabled">tool harness</span>
          <button class="btn btn-secondary btn-small" @click=${() =>
            this.copilotHistoryOpen ? this._closeCopilotHistory() : this._openCopilotHistory()}>
            ${this.copilotHistoryOpen ? "Back to chat" : "History"}
          </button>
        </div>
        <p class="admin-note">
          Ask about models, registry state, or HuggingFace repos. Read-only tools
          run directly; mutating tools create a proposal that you must approve
          explicitly — except under a model's "Auto-approve" toggle, where its
          model-scoped tools (update, write file, install deps, smoke test,
          benchmark) run automatically so the copilot can drive a broken model
          to a working state end-to-end (register, install, remove always need
          your approval).
          ${!this.isAdmin ? "You are not an admin, so mutating tools are not available." : ""}
        </p>
        ${this.isAdmin && !this.copilotHistoryOpen ? this._renderCopilotWorkflows() : null}
        ${this.copilotHistoryOpen ? this._renderCopilotHistory() : html`
          ${this.copilot.length > 0
            ? html`
              <button class="btn btn-secondary btn-small" @click=${() => this._copilotClear()}>
                Clear conversation
              </button>
            `
            : null}
          ${this.copilot.length > 0
            ? html`
              <div
                class="copilot-chat"
                ref=${ref(this._setCopilotChatRef)}>
                ${this.copilot.map((turn) => this._renderCopilotTurn(turn))}
                ${this.copilotBusy
                  ? html`
                    <div class="copilot-msg assistant">
                      <div class="copilot-bubble">
                          Thinking...</div>
                    </div>
                  `
                  : null}
              </div>
            `
            : null}
          ${this.copilotError ? html`<div class="error">${this.copilotError}</div>` : null}
          <form
            class="copilot-input"
            @submit=${(e) => {
              e.preventDefault();
              this._sendCopilot();
            }}>
            <textarea
              placeholder="e.g. Which video models are installed and healthy? (Ctrl+Enter to send)"
              .value=${this.copilotInput}
              @input=${(e) => (this.copilotInput = e.target.value)}
              @keydown=${(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  this._sendCopilot();
                }
              }}></textarea>
            <button
              class="btn"
              type="submit"
              ?disabled=${this.copilotBusy || this.copilotInput.trim() === ""}>
              ${this.copilotBusy ? "Working..." : "Ask"}
            </button>
          </form>
        `}
      </div>
    `;
  }

  _renderCopilotTurn(turn) {
    const steps = (turn.steps ?? [])
      .filter((s) => s.status !== "proposal")
      .map(
        (s) =>
          html`
            <div class="copilot-step ${s.status}">
              <span class="chip">${s.status === "ok" ? s.tool : "error"}</span>
              ${this._mcpBadge(s.tool)}
              <span>${s.summary}</span>
            </div>
          `,
      );
    const proposals = (turn.proposals ?? []).map((p) => this._renderProposal(p));
    // Terminal dead-end notice (#238): the backend refuted this reply's
    // approval claim up to the nudge limit and the turn still ended with no
    // tool call — say plainly that no card exists, instead of offering a
    // "Request the proposal" button that restarts the fabrication loop.
    const deadEnd = turn.role === "assistant" && !turn.synthetic && turn.approval_dead_end
      ? turn.approval_dead_end
      : null;
    // "Promise without a proposal": the reply asks the user to approve
    // something, but the turn created no proposals — there is nothing to
    // approve. Offer a nudge that sends the copilot back to create the
    // missing proposal (the backend prompt rule now forbids this, but a
    // dead-ended reply can still reach the UI).
    const nudge = !deadEnd && turn.role === "assistant" &&
      !turn.synthetic &&
      (turn.proposals ?? []).length === 0 &&
      needsProposalNudge(turn.content);
    return html`
      <div class="copilot-msg ${turn.role}">
        ${turn.synthetic ? html`<div class="copilot-auto-label">auto-continue</div>` : null}
        ${turn.content
          ? html`<div class="copilot-bubble ${
            turn.synthetic ? "synthetic" : ""
          }">${turn.content}</div>`
          : null}
        ${steps.length > 0 ? html`<div class="copilot-steps">${steps}</div>` : null}
        ${proposals.length > 0 ? html`<div class="copilot-steps">${proposals}</div>` : null}
        ${deadEnd
          ? html`
            <div class="copilot-dead-end">
              <strong>No approval card exists.</strong>
              <span>${deadEnd}</span>
            </div>
          `
          : null}
        ${nudge
          ? html`
            <div class="copilot-nudge">
              <span>This reply asks for approval but created no proposal.</span>
              <button
                class="btn btn-secondary btn-small"
                ?disabled=${this.copilotBusy}
                @click=${() => this._copilotNudge()}>
                Request the proposal
              </button>
            </div>
          `
          : null}
      </div>
    `;
  }

  _proposalArgsDisplay(args) {
    // Truncate long string values (e.g. a full runner script in a
    // write_model_file proposal) so the card stays readable.
    const display = {};
    for (const [key, value] of Object.entries(args)) {
      display[key] = typeof value === "string" && value.length > 240
        ? `${value.slice(0, 240)} … (${value.length} chars)`
        : value;
    }
    return JSON.stringify(display);
  }

  _mcpServerOf(tool) {
    if (typeof tool !== "string" || !tool.startsWith("mcp__")) return null;
    const rest = tool.slice("mcp__".length);
    const idx = rest.indexOf("__");
    return idx === -1 ? rest : rest.slice(0, idx);
  }

  _mcpBadge(tool) {
    const serverId = this._mcpServerOf(tool);
    if (!serverId) return null;
    const name = this.mcpServers.find((s) => s.id === serverId)?.name ?? serverId;
    return html`<span class="chip mcp-badge" title=${`MCP server: ${serverId}`}>
      MCP: ${name}
    </span>`;
  }

  _renderProposal(p) {
    const isPending = p.status === "pending";
    // Busy = a local approve/reject call is in flight, or the server reports
    // the approved tool call is executing (survives reloads / re-syncs).
    const busy = this.copilotBusyProposals.includes(p.id) || p.in_flight === true;
    const since = this._proposalSinceLabel(p);
    const busyLabel = busy ? (since ? `Running… since ${since}` : "Running…") : "Approve";
    const argsDisplay = this._proposalArgsDisplay(p.args ?? {});
    return html`
      <div class="copilot-proposal ${isPending ? "" : "done"}">
        <span class="tool">${p.tool}</span>
        ${this._mcpBadge(p.tool)}
        <span class="args" title=${argsDisplay}>
          ${argsDisplay}
        </span>
        ${isPending && this.isAdmin
          ? html`
            <button
              class="btn btn-small"
              ?disabled=${busy}
              @click=${() => this._copilotApprove(p)}>
                  ${busyLabel}
                </button>
            <button
              class="btn btn-secondary btn-small"
              ?disabled=${busy}
              @click=${() => this._copilotReject(p)}>
              Reject
            </button>
          `
          : html`<span class="chip">${p.status}${busy ? "..." : ""}</span>`}
        ${p.status === "approved" && p.result
          ? html`<span class="args">${this._copilotResultSummary(p.tool, p.result)}</span>`
          : null}
      </div>
    `;
  }

  _copilotResultSummary(tool, result) {
    if (tool === "register_model" || tool === "register_model_from_huggingface") {
      return `registered "${result.model?.name ?? "?"}"`;
    }
    if (tool === "install_model") return "install job enqueued";
    if (tool === "remove_model") return "model removed";
    if (tool === "update_model") {
      return `updated "${result.model?.name ?? result.model?.id ?? "?"}"`;
    }
    if (tool === "write_model_file") return `wrote ${result.path ?? "file"}`;
    if (tool === "install_model_deps") {
      return `venv ready (${(result.packages ?? []).length} package(s))`;
    }
    if (tool === "run_smoke_test") {
      const secs = typeof result.duration_ms === "number"
        ? `${(result.duration_ms / 1000).toFixed(1)}s`
        : "";
      if (result.status === "failed") {
        return `smoke test failed (exit ${result.exit_code ?? "?"} in ${secs})`;
      }
      if (result.status === "started_ok") {
        return `smoke test: started OK (ran the full ${secs} timeout)`;
      }
      return `smoke test passed in ${secs}`;
    }
    if (tool === "run_benchmark") {
      return `benchmark enqueued (job ${result.job_id ?? "?"}, ${
        (result.tasks ?? []).length
      } task(s))`;
    }
    return "";
  }

  _copilotHistory() {
    return agentHistory(this.copilot);
  }

  /**
   * Stable id for the live copilot conversation, created on the first turn.
   * A new id means "start a new conversation" server-side; a known id appends
   * to it. Reset by _copilotClear so "Clear conversation" starts fresh.
   */
  _copilotConversationId() {
    if (!this.#copilotConversationId) {
      this.#copilotConversationId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `conv_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    }
    return this.#copilotConversationId;
  }

  /**
   * Restore the saved copilot conversation for this user (#208). Hash routing
   * destroys this component when the user leaves the Models page, so without
   * the saved copy the chat would start empty on every visit. A missing or
   * malformed record leaves the chat empty; an unknown user (#copilotUserId
   * still null because getMe failed) restores nothing rather than mixing
   * conversations across accounts.
   */
  _restoreCopilotChat() {
    const saved = loadCopilotChat(window.localStorage, this.#copilotUserId);
    if (!saved) return;
    this.#copilotConversationId = saved.conversationId;
    this.copilot = saved.turns;
    this._copilotFollow = true;
    // Proposal states in the saved copy can be stale (approved elsewhere, or
    // expired — proposals live in memory for 1 h); converge on the server's
    // live list once. Best-effort: the stored states stand on error.
    void this._resyncPendingProposals();
  }

  /**
   * Persist the live conversation after every settle point (#208): a finished
   * turn, a proposal status update, a resumed conversation. Mid-turn state
   * (the in-flight placeholder, the busy flags) is never saved — the server
   * log holds the finished turn even if this client never settles it.
   */
  _persistCopilotChat() {
    // A record without a conversation id could never be resumed into the
    // same server-side conversation, so there is nothing worth saving.
    if (!this.#copilotConversationId) return;
    saveCopilotChat(
      window.localStorage,
      this.#copilotUserId,
      this.#copilotConversationId,
      this.copilot,
    );
  }

  async _sendCopilot() {
    const text = this.copilotInput.trim();
    if (!text || this.copilotBusy) return;
    this.copilotInput = "";
    await this._runCopilotTurn(text);
  }

  async _runCopilotTurn(text, { synthetic = false } = {}) {
    if (!text || this.copilotBusy) return;
    // A new turn is always user-triggered (send, or an approve/reject click
    // on a proposal) — follow its output to the bottom even if the user was
    // scrolled up. Follow is sticky: it must survive every render of the
    // in-flight reply, not just the first one.
    this._copilotFollow = true;
    this.copilotError = "";
    this.copilot = [
      ...this.copilot,
      { role: "user", content: text, synthetic },
      { role: "assistant", content: "", steps: [], proposals: [] },
    ];
    this.copilotBusy = true;
    let change = null;
    try {
      const result = await api.llmAgent(
        this._copilotHistory(),
        undefined,
        this._copilotConversationId(),
      );
      this.copilot = [
        ...this.copilot.slice(0, -1),
        {
          role: "assistant",
          content: result.reply,
          steps: result.steps ?? [],
          proposals: result.proposals ?? [],
          // Terminal dead-end notice (#238): the turn asked for approval but
          // never produced a card. Rendered in place of the nudge button.
          approval_dead_end: result.approval_dead_end ?? null,
        },
      ];
      // Settle point (#208): the finished turn is what the saved copy holds.
      this._persistCopilotChat();
      // A turn can change the registry without ever showing a card: under a
      // model's auto-approve flag (or an auto-approve MCP server) the tools
      // execute in-loop, so this turn's steps are the only signal the page
      // gets. Without this the copilot reports "updated" while the cards and
      // settings still show the old state.
      change = registryChangeForTurn(result.steps ?? []);
    } catch (err) {
      // Drop the empty placeholder assistant turn and surface the error.
      this.copilot = [...this.copilot.slice(0, -2), { role: "user", content: text, synthetic }];
      // Keep the typed message in the saved copy so a reload does not eat it
      // (#208) — the user can retry it against the restored conversation.
      this._persistCopilotChat();
      this.copilotError = err.message || "The Model Copilot request failed.";
    } finally {
      this.copilotBusy = false;
      if (change?.changed) await this._refreshRegistry(change);
    }
  }

  /**
   * Nudge for the "promise without a proposal" dead end: the last assistant
   * reply asked for approval but created no proposals, so there was nothing
   * to approve. Send a synthetic turn that points out the gap and demands
   * the mutating tool call (mirrors the backend prompt rule).
   */
  async _copilotNudge() {
    if (this.copilotBusy) return;
    await this._runCopilotTurn(
      "Your previous reply asked me to approve something, but it did not create any proposal, so there was nothing to approve. " +
        "Call the matching mutating tool now so the approval request exists — or state exactly what information is missing that prevents you from creating it.",
      { synthetic: true },
    );
  }

  /**
   * After a proposal resolves, send one follow-up turn so a multi-step plan
   * (runner script -> venv -> adapter update) continues without the user
   * having to type "continue". The message reports the outcome and which
   * steps are still pending, so the copilot proposes the next action (or
   * confirms the plan is complete).
   */
  async _copilotFollowUp(tool, verb, summary) {
    const pending = collectPendingTools(this.copilot);
    await this._runCopilotTurn(followUpMessage(tool, verb, summary, pending), {
      synthetic: true,
    });
  }

  _setProposal(proposal) {
    this.copilot = this.copilot.map((turn) => {
      if (!turn.proposals) return turn;
      return {
        ...turn,
        proposals: turn.proposals.map((p) => (p.id === proposal.id ? proposal : p)),
      };
    });
    // A resolved proposal changes the saved copy too (#208).
    this._persistCopilotChat();
  }

  _markProposalBusy(id) {
    this.copilotBusyProposals = [...this.copilotBusyProposals, id];
    this.copilotBusySince = { ...this.copilotBusySince, [id]: new Date().toISOString() };
  }

  _clearProposalBusy(id) {
    if (!this.copilotBusyProposals.includes(id)) return;
    this.copilotBusyProposals = this.copilotBusyProposals.filter((x) => x !== id);
    const since = { ...this.copilotBusySince };
    delete since[id];
    this.copilotBusySince = since;
  }

  /** Local start time, falling back to the server's started_at. */
  _proposalSinceLabel(p) {
    const iso = this.copilotBusySince[p.id] || p.started_at;
    if (!iso) return "";
    const t = new Date(iso);
    return Number.isNaN(t.getTime()) ? "" : t.toLocaleTimeString();
  }

  /**
   * Re-sync proposal cards from the server after an approve/reject error: a
   * long-running approval may have completed (or still be executing) even
   * though this client's request failed or a duplicate landed. Returns the
   * error message to show (empty when the server state already settles it).
   */
  async _syncProposalError(id, err, fallback) {
    let list = null;
    try {
      list = (await api.llmListProposals()).proposals;
    } catch {
      list = null;
    }
    if (Array.isArray(list)) {
      for (const p of list) this._setProposal(p);
      const p = list.find((x) => x.id === id);
      if (p && (p.status !== "pending" || p.in_flight)) return "";
    }
    return err.message || fallback;
  }

  async _copilotApprove(proposal) {
    const id = proposal.id;
    this._markProposalBusy(id);
    this.copilotError = "";
    try {
      const { proposal: updated, result } = await api.llmApproveProposal(id);
      this._setProposal({ ...updated, result: result ?? updated.result });
      // The approved tool has executed by now, so refresh what it touched:
      // the registry (register / install / remove / update), the MCP server
      // list (add_mcp_server, or any qualified MCP tool), the workflow list.
      await this._refreshRegistry(
        registryChangeForTool(proposal.tool, proposal.args, result ?? updated.result),
      );
      // Continue a multi-step plan: the copilot's turn ended when it created
      // the proposal, so the remaining steps need this follow-up turn.
      void this._copilotFollowUp(
        proposal.tool,
        "approved",
        this._copilotResultSummary(proposal.tool, result ?? updated.result),
      );
    } catch (err) {
      const message = await this._syncProposalError(id, err, "Approval failed.");
      this.copilotError = message;
      // Report the failure to the copilot so it can propose a corrected
      // replacement. _syncProposalError returns "" only when the server
      // state already settled the proposal (approved / still executing),
      // in which case there is no failure to report.
      if (message) void this._copilotFollowUp(proposal.tool, "failed", message);
    } finally {
      this._clearProposalBusy(id);
    }
  }

  async _copilotReject(proposal) {
    const id = proposal.id;
    this._markProposalBusy(id);
    this.copilotError = "";
    try {
      const { proposal: updated } = await api.llmRejectProposal(id);
      this._setProposal(updated);
      // Let the copilot adapt the plan (or confirm it is done) instead of
      // stranding the remaining steps.
      void this._copilotFollowUp(proposal.tool, "rejected");
    } catch (err) {
      this.copilotError = await this._syncProposalError(id, err, "Rejecting the proposal failed.");
    } finally {
      this._clearProposalBusy(id);
    }
  }

  _copilotClear() {
    this.copilot = [];
    this.copilotError = "";
    this.copilotBusyProposals = [];
    this.copilotBusySince = {};
    // A cleared conversation is a new one: the next turn mints a fresh id.
    this.#copilotConversationId = null;
    this._copilotFollow = false;
    // "Clear" must also drop the saved copy (#208), or the next visit would
    // restore exactly what the user cleared.
    clearCopilotChat(window.localStorage, this.#copilotUserId);
  }

  // --- Saved workflows (data the copilot references by id, not context) ---

  async _toggleCopilotWorkflows() {
    this.copilotWorkflowsOpen = !this.copilotWorkflowsOpen;
    if (this.copilotWorkflowsOpen && this.copilotWorkflows.length === 0) {
      await this._loadCopilotWorkflows();
    }
  }

  async _loadCopilotWorkflows() {
    this.copilotWorkflowBusy = true;
    this.copilotWorkflowError = "";
    try {
      this.copilotWorkflows = await api.listWorkflows();
    } catch (err) {
      this.copilotWorkflowError = err.message || "Failed to load workflows.";
    } finally {
      this.copilotWorkflowBusy = false;
    }
  }

  async _onCopilotWorkflowFile(e) {
    const input = e.target;
    const file = input.files && input.files[0];
    input.value = ""; // allow re-selecting the same file
    if (!file) return;
    this.copilotWorkflowBusy = true;
    this.copilotWorkflowError = "";
    try {
      const content = await file.text();
      await api.uploadWorkflow({ filename: file.name, content });
      await this._loadCopilotWorkflows();
    } catch (err) {
      this.copilotWorkflowError = err.message || "Failed to save the workflow.";
    } finally {
      this.copilotWorkflowBusy = false;
    }
  }

  async _deleteCopilotWorkflow(id) {
    if (!window.confirm("Delete this saved workflow? Models referencing it keep a copy.")) {
      return;
    }
    this.copilotWorkflowBusy = true;
    this.copilotWorkflowError = "";
    try {
      await api.deleteWorkflow(id);
      await this._loadCopilotWorkflows();
    } catch (err) {
      this.copilotWorkflowError = err.message || "Failed to delete the workflow.";
    } finally {
      this.copilotWorkflowBusy = false;
    }
  }

  async _downloadCopilotWorkflow(wf) {
    this.copilotWorkflowError = "";
    try {
      const content = await api.getWorkflowRaw(wf.id);
      const text = typeof content === "string" ? content : JSON.stringify(content, null, 2);
      const blob = new Blob([text], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const base = (wf.filename || wf.name || wf.id).replace(/\.json$/i, "");
      a.download = `${base}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      this.copilotWorkflowError = err.message || "Failed to download the workflow.";
    }
  }

  _askCopilotAboutWorkflow(wf) {
    const lines = [
      `Help me edit the saved workflow "${wf.name}" (${wf.id}).`,
      "Use get_workflow to see its nodes, then update_workflow to set the node inputs I need — for example the prompt node's text to {{prompt}} and the sampler's seed to {{seed}}.",
      "After patching, re-point the comfyui model that references it via update_model's workflow_ref so it picks up the change.",
    ];
    this.copilotInput = lines.join("\n");
    this.updateComplete.then(() => {
      this.shadowRoot?.querySelector(".copilot-input textarea")?.focus();
    });
  }

  _renderCopilotWorkflows() {
    const open = this.copilotWorkflowsOpen;
    const list = this.copilotWorkflows;
    const busy = this.copilotWorkflowBusy;
    const rows = list.map((wf) => {
      const size = wf.size >= 1048576
        ? `${(wf.size / 1048576).toFixed(1)} MB`
        : `${Math.max(1, Math.ceil(wf.size / 1024))} KB`;
      return html`
        <div class="copilot-wf-row">
          <div class="copilot-wf-info">
            <span class="copilot-wf-name">${wf.name}</span>
            <span class="copilot-wf-meta" title="${wf.id}">
              ${wf.id} · ${wf.node_count} nodes · ${size}
            </span>
          </div>
          <button class="btn btn-secondary btn-small" ?disabled=${busy}
            @click=${() => this._askCopilotAboutWorkflow(wf)}>Ask copilot</button>
          <button class="btn btn-secondary btn-small" ?disabled=${busy}
            @click=${() => this._downloadCopilotWorkflow(wf)}>Download</button>
          <button class="btn btn-secondary btn-small" ?disabled=${busy}
            @click=${() => this._deleteCopilotWorkflow(wf.id)}>Delete</button>
        </div>
      `;
    });
    return html`
      <div class="copilot-workflows">
        <button class="copilot-wf-toggle" type="button" @click=${() =>
          this._toggleCopilotWorkflows()}>
          <span>${open ? "▾" : "▸"} Workflows</span>
          <span class="chip">${list.length}</span>
        </button>
        ${open
          ? html`
            <p class="admin-note">
              Upload a ComfyUI workflow (API format) once; the copilot references it by id
              (as workflow_ref in a model's settings) instead of inlining the full JSON, so
              large graphs (30k–100k+ chars) are not truncated.
            </p>
            <label class="btn btn-secondary btn-small copilot-wf-upload ${busy ? "busy" : ""}">
              ${busy ? "Saving..." : "Upload .json"}
              <input type="file" accept=".json,application/json" hidden
                @change=${(e) => this._onCopilotWorkflowFile(e)}>
            </label>
            ${this.copilotWorkflowError
              ? html`<div class="error">${this.copilotWorkflowError}</div>`
              : null}
            ${list.length === 0 && !busy
              ? html`<p class="admin-note">No saved workflows yet.</p>`
              : html`<div class="copilot-wf-list">${rows}</div>`}
          `
          : null}
      </div>
    `;
  }

  // --- Copilot conversation history (server-logged) ---

  async _openCopilotHistory() {
    this.copilotHistoryOpen = true;
    this.copilotHistoryError = "";
    this.copilotHistoryDetail = null;
    await this._loadCopilotHistory();
  }

  _closeCopilotHistory() {
    this.copilotHistoryOpen = false;
    this.copilotHistoryDetail = null;
    this.copilotHistoryError = "";
  }

  async _loadCopilotHistory() {
    this.copilotHistoryBusy = true;
    try {
      const res = await api.listLlmConversations();
      this.copilotHistory = res.conversations ?? [];
    } catch (err) {
      this.copilotHistoryError = err.message || "Failed to load copilot history.";
    } finally {
      this.copilotHistoryBusy = false;
    }
  }

  async _openCopilotConversation(id) {
    this.copilotHistoryError = "";
    this.copilotHistoryBusy = true;
    try {
      const res = await api.getLlmConversation(id);
      this.copilotHistoryDetail = res.conversation ?? null;
    } catch (err) {
      this.copilotHistoryError = err.message || "Failed to open this conversation.";
    } finally {
      this.copilotHistoryBusy = false;
    }
  }

  async _deleteCopilotConversation(id) {
    if (!window.confirm("Delete this conversation log? This cannot be undone.")) return;
    try {
      await api.deleteLlmConversation(id);
      if (this.copilotHistoryDetail?.id === id) this.copilotHistoryDetail = null;
      await this._loadCopilotHistory();
    } catch (err) {
      this.copilotHistoryError = err.message || "Failed to delete the conversation.";
    }
  }

  /**
   * Resume a logged conversation as the live chat (#208): map its messages
   * back into turns and reuse the conversation id, so the next turn appends
   * to the same server-side log instead of forking it. The History detail
   * offers the button only for the viewer's own conversations; this method
   * refuses a log with nothing resumable in it, and confirms before
   * replacing a non-empty live chat.
   */
  _resumeCopilotConversation(detail) {
    if (this.copilotBusy || !detail) return;
    const turns = turnsFromConversationLog(detail.messages);
    if (turns.length === 0) {
      this.copilotHistoryError = "This conversation has no resumable messages.";
      return;
    }
    if (this.copilot.length > 0) {
      const ok = window.confirm(
        `Replace the current chat with "${detail.title || "Untitled conversation"}"? ` +
          "The current conversation stays in History.",
      );
      if (!ok) return;
    }
    this.copilotHistoryOpen = false;
    this.copilotHistoryError = "";
    this.#copilotConversationId = detail.id;
    this.copilot = turns;
    this.copilotError = "";
    this.copilotBusyProposals = [];
    this.copilotBusySince = {};
    this._copilotFollow = true;
    this._persistCopilotChat();
    // Pending cards from the log can be stale (approved elsewhere, or
    // expired); converge on the server's live proposal list.
    void this._resyncPendingProposals();
  }

  /**
   * Converge the pending proposal cards on the server's live list (#208):
   * proposal states in a restored or resumed copy can be stale. Best-effort —
   * on error the stored states stand, and a stale approve click still
   * converges through the existing proposal-status sync path.
   */
  async _resyncPendingProposals() {
    const hasPending = this.copilot.some(
      (turn) =>
        Array.isArray(turn.proposals) &&
        turn.proposals.some((p) => p && p.status === "pending"),
    );
    if (!hasPending) return;
    try {
      const live = await api.llmListProposals();
      for (const proposal of live) this._setProposal(proposal);
    } catch {
      // keep the stored states
    }
  }

  _renderCopilotHistoryMessage(msg) {
    const time = msg.created_at ? new Date(msg.created_at).toLocaleString() : "";
    if (msg.role === "event") {
      const label = msg.content === "approved" ? "Proposal approved" : "Proposal rejected";
      return html`
        <div class="copilot-history-msg event">
          <span class="chip">${label}</span>
          <span class="copilot-history-time">${time}</span>
        </div>
      `;
    }
    const isUser = msg.role === "user";
    return html`
      <div class="copilot-history-msg ${isUser ? "user" : "assistant"}">
        <div class="copilot-history-meta">
          <strong>${isUser ? (msg.synthetic ? "You (auto-continue)" : "You") : "Copilot"}</strong>
          <span class="copilot-history-time">${time}</span>
        </div>
        <div class="copilot-history-body">${msg.content}</div>
        ${!isUser && msg.steps?.length
          ? html`
            <div class="copilot-history-steps">
              ${msg.steps.map(
                (s) => {
                  const mcpServer = this._mcpServerOf(s.tool);
                  const toolLabel = mcpServer
                    ? `MCP: ${
                      this.mcpServers.find((x) => x.id === mcpServer)?.name ?? mcpServer
                    } · ${s.tool}`
                    : (s.tool ?? "?");
                  return html`<span class="chip">
                    ${toolLabel}${s.summary ? ` — ${s.summary}` : ""}
                  </span>`;
                },
              )}
            </div>
          `
          : null}
      </div>
    `;
  }

  _renderCopilotHistory() {
    const detail = this.copilotHistoryDetail;
    return html`
      ${this.copilotHistoryError
        ? html`<div class="error">${this.copilotHistoryError}</div>`
        : null}
      ${detail
        ? html`
          <div class="copilot-history-detail">
            <div class="copilot-history-detail-head">
              <strong>${detail.title || "Untitled conversation"}</strong>
              <span class="chip">${detail.model ?? "unknown model"}</span>
              <span class="chip">${detail.messages.length} messages</span>
              ${// Owner-only (#208): logged messages carry no per-message
              // author, so appending another user's turns under this id
              // would mix authors. Disabled while a turn is in flight —
              // the response would land in the replaced turn list.
              detail.user_id === this.#copilotUserId
                ? html`
                  <button
                    class="btn btn-secondary btn-small"
                    ?disabled=${this.copilotBusy}
                    title="Continue this conversation as the live chat"
                    @click=${() => this._resumeCopilotConversation(detail)}
                  >
                                        Resume conversation
                                      </button>
                `
                : ""}
            </div>
            ${detail.messages.map((m) => this._renderCopilotHistoryMessage(m))}
          </div>
        `
        : html`
          ${this.copilotHistoryBusy && this.copilotHistory.length === 0
            ? html`<p class="admin-note">Loading…</p>`
            : null}
          ${this.copilotHistory.length === 0
            ? html`<p class="admin-note">No logged conversations yet.</p>`
            : html`
              <ul class="copilot-history-list">
                ${this.copilotHistory.map((c) => {
                  const updated = c.updated_at ? new Date(c.updated_at).toLocaleString() : "";
                  return html`
                    <li class="copilot-history-item">
                      <button
                        class="copilot-history-open"
                        @click=${() => this._openCopilotConversation(c.id)}>
                        <span class="copilot-history-title">${c.title || "Untitled"}</span>
                        <span class="copilot-history-sub">
                          ${c.message_count} messages · ${c.model ?? "?"} · ${updated}
                        </span>
                      </button>
                      <button
                        class="btn btn-danger btn-small"
                        @click=${() => this._deleteCopilotConversation(c.id)}>
                        Delete
                      </button>
                    </li>
                  `;
                })}
              </ul>
            `}
        `}
    `;
  }

  /**
   * Default model per task type (docs/model_defaults.md). Only task types with
   * at least one enabled model are listed — a default for a task nothing
   * serves is not actionable.
   */
  _renderTaskDefaultsPanel() {
    const rows = TASK_TYPES.filter(
      (t) => this._defaultCandidatesFor(t).length > 0 || this.taskDefaults[t],
    );
    return html`
      <div class="panel">
        <h3>Task defaults</h3>
        <p class="admin-note">
          The model used when a generation does not pick one. A project can
          override these for its own assets in its settings.
        </p>
        ${this.defaultsError ? html`<div class="error">${this.defaultsError}</div>` : null}
        ${rows.length === 0
          ? html`<p class="admin-note">
              No enabled models yet — a task type appears here once a model
              supports it.
            </p>`
          : html`
            <div class="task-defaults">
              ${rows.map((taskType) => {
                const candidates = this._defaultCandidatesFor(taskType);
                const current = this.taskDefaults[taskType] ?? "";
                const known = candidates.some((m) => m.id === current);
                const busy = this.defaultsBusy === taskType;
                return html`
                  <div class="default-row">
                    <span class="default-task">${taskType}</span>
                    <select
                      .value=${current}
                      ?disabled=${!this.isAdmin || busy}
                      @change=${(e) => this._onDefaultChange(taskType, e.target.value)}>
                      <option value="">No default — first enabled</option>
                      ${known || current === ""
                        ? null
                        : html`<option value=${current}>${current} (unavailable)</option>`}
                      ${candidates.map(
                        (m) =>
                          html`<option value=${m.id}>${m.name}${
                            m.version ? ` ${m.version}` : ""
                          }</option>`,
                      )}
                    </select>
                    <span class="default-hint">
                      ${busy
                        ? "Saving…"
                        : candidates.length === 1
                        ? "only enabled model for this task"
                        : `${candidates.length} models available`}
                    </span>
                  </div>
                `;
              })}
            </div>
          `}
        ${!this.isAdmin
          ? html`<p class="admin-note">Only admins can change the defaults.</p>`
          : null}
      </div>
    `;
  }

  _renderVramUnloadPanel() {
    const settings = this.vramSettings;
    const services = this.vramServices?.services ?? [];
    const enabled = !!settings?.enabled;
    return html`
      <div class="panel">
        <div class="llm-head">
          <h3>VRAM auto-unload</h3>
          ${settings
            ? html`<span class="chip ${enabled ? "enabled" : "disabled"}">
              ${enabled ? "enabled" : "disabled"}
            </span>`
            : null}
        </div>
        ${this._renderVramHolders()}
        ${this.isAdmin
          ? html`
            <p>
              When enabled, before a local GPU generation starts, CinemAItor frees
              VRAM held by the local GPU services below (ComfyUI and the llama
              router) so the model fits — no manual unloading. Endpoints are
              auto-detected from the running processes; remote LLM endpoints are
              never touched.
            </p>
            ${services.length
              ? html`
                <label class="llm-check">
                  <input
                    type="checkbox"
                    .checked=${enabled}
                    @change=${this._onVramMasterToggle} />
                  Enable auto-unload before generation
                </label>
                <div class="vram-svc-list">
                  ${services.map((s) => this._renderVramService(s))}
                </div>
              `
              : this.vramServices && !vramHoldersMeasurable(this.vramServices)
              ? html`
                <div class="empty">
                  GPU service detection needs nvidia-smi (NVML) and it is
                  unavailable on this host — the GPU was detected without it,
                  but running GPU services cannot be identified, so auto-unload
                  has no targets to free here (issue #253).
                </div>
              `
              : html`
                <div class="empty">
                  No local GPU services detected (ComfyUI / llama router) —
                  there's nothing to free on this machine.
                </div>
              `}
            <div class="vram-actions">
              <button class="btn btn-secondary btn-small" @click=${this._onVramRefresh}>
                Refresh detection
              </button>
              ${services.length
                ? html`
                  <button
                    class="btn btn-secondary btn-small"
                    ?disabled=${this.vramFreeBusy}
                    @click=${this._onVramFree}>
                    ${this.vramFreeBusy ? "Freeing…" : "Free VRAM now"}
                  </button>
                `
                : null}
            </div>
            ${this.vramFreeResult?.length
              ? html`
                <div class="vram-free-result">
                  ${this.vramFreeResult.map(
                    (r) => html`<div class="${r.ok ? "ok" : "err"}">${r.label}</div>`,
                  )}
                </div>
              `
              : null}
          `
          : html`
            <p class="admin-note">
              ${enabled
                ? "Auto-unload is enabled — local GPU services are freed before generation. "
                : "Auto-unload is disabled. "}Manage it on this page as an admin.
            </p>
          `}
      </div>
    `;
  }

  /**
   * Read-only VRAM-holder breakdown for the panel: who is holding GPU VRAM right
   * now — this app's in-flight generation jobs, ComfyUI, the llama router, or
   * other apps — plus the free/total. Answers "is VRAM in use by the app or by
   * something else?" without leaving the model manager.
   */
  _renderVramHolders() {
    const report = this.vramServices;
    if (!report) return null;
    const gpu = report.gpu;
    const holders = (report.holders ?? []).filter((h) => (h.vram_mb ?? 0) > 0);
    if (!gpu?.model && holders.length === 0) return null;
    const freeMb = Math.max(0, Math.round((gpu?.total_mb ?? 0) - (gpu?.used_mb ?? 0)));
    // Issue #253 / D-0049: an empty holder list on an NVML-dead host means
    // "unmeasurable", not "none" — attribution needs nvidia-smi.
    const measurable = vramHoldersMeasurable(report);
    return html`
      <div class="vram-svc">
        ${gpu?.model
          ? html`<p class="admin-note">
              ${gpu.model} — free ${this._fmtMb(freeMb)} of
              ${this._fmtMb(Math.round(gpu.total_mb ?? 0))} VRAM
            </p>`
          : null}
        <p class="admin-note">
          In use:
          ${holders.length
            ? holders
              .map(
                (h) =>
                  html`
                    <span class="chip"
                    >${h.kind === "cinemaitor" ? "this app" : h.kind} ${this._fmtMb(
                      Math.round(h.vram_mb),
                    )}</span>
                  `,
              )
              .join("")
            : measurable
            ? "none"
            : "unmeasurable (nvidia-smi unavailable)"}
        </p>
      </div>
    `;
  }

  _renderVramService(s) {
    const key = s.kind === "comfyui" ? "comfyui" : "llama";
    const targetEnabled = this.vramSettings?.targets?.[key];
    const title = s.kind === "comfyui" ? "ComfyUI" : "llama router";
    const vram = s.vram_bytes ? ` · ${this._fmtMb(Math.round(s.vram_bytes / 1048576))} VRAM` : "";
    return html`
      <div class="vram-svc">
        <div class="vram-svc-head">
          <strong>${title}</strong>
          <span class="vram-svc-endpoint">${s.endpoint}</span>
        </div>
        <label class="llm-check">
          <input
            type="checkbox"
            data-key=${key}
            .checked=${targetEnabled !== false}
            @change=${this._onVramTargetToggle} />
          Free this service${vram}
        </label>
        ${s.loadedModels?.length
          ? html`
            <p class="admin-note">
              Loaded: ${s.loadedModels.map((m) => m.name).join(", ")}
              ${s.unloadable ? "" : ` (${s.unloadError || "not unloadable"})`}
            </p>
          `
          : s.unloadError
          ? html`<p class="admin-note warn">${s.unloadError}</p>`
          : null}
      </div>
    `;
  }

  _renderMcpPanel() {
    const enabledCount = this.mcpServers.filter((s) => s.enabled).length;
    return html`
      <div class="panel">
        <div class="llm-head">
          <h3>MCP Servers</h3>
          <span class="chip ${this.mcpServers.length > 0 ? "enabled" : "disabled"}">
            ${enabledCount} enabled / ${this.mcpServers.length}
          </span>
          ${this.isAdmin && this.mcpFormOpen && this.mcpEditingId === null
            ? html`
              <button
                class="btn btn-secondary btn-small"
                @click=${() => this._mcpCloseForm()}>
                            Close form
                          </button>
            `
            : html`
              <button
                class="btn btn-secondary btn-small"
                @click=${() => this._mcpOpenForm()}>
                            ${this.mcpFormOpen && this.mcpEditingId === null
                              ? "Close form"
                              : "Add server"}
                          </button>
            `}
          ${this.isAdmin
            ? html`
              <button
                class="btn btn-secondary btn-small"
                ?disabled=${this.copilotBusy}
                @click=${() => this._mcpAskCopilot()}>
                Ask Model Copilot
              </button>
            `
            : null}
        </div>
        <p class="admin-note">
          External Model Context Protocol (MCP) tool servers for the Model Copilot.
          The copilot calls their tools by qualified name (mcp__server__tool) —
          tools the server declares read-only run directly, everything else needs
          your approval unless the server has auto-approve on. stdio servers run
          as a spawned process on this host.
          ${!this.isAdmin ? "Only admins can manage MCP servers." : ""}
        </p>
        ${this.isAdmin && this.mcpServers.length === 0 && !this.mcpFormOpen
          ? html`<div class="empty">No MCP servers registered.</div>`
          : null}
        ${this.mcpServers.map((s) => this._renderMcpServer(s))}
        ${this.isAdmin && this.mcpFormOpen ? this._renderMcpForm() : null}
        ${this.mcpNotice
          ? html`<div class="notice ${this.mcpNotice.kind}">${this.mcpNotice.text}</div>`
          : null}
        ${this.mcpError ? html`<div class="error">${this.mcpError}</div>` : null}
      </div>
    `;
  }

  _renderMcpServer(s) {
    const st = s.status ?? {};
    const stateChip = !s.enabled
      ? html`
        <span
          class="chip disabled"
          title="disabled — not exposed to the copilot">
                disabled
              </span>
      `
      : st.state === "connected"
      ? html`<span class="chip health-ok">connected</span>`
      : st.state === "error"
      ? html`<span class="chip health-error" title=${st.last_error ?? ""}>error</span>`
      : html`<span class="chip">idle</span>`;
    const formOpenHere = this.mcpFormOpen && this.mcpEditingId === s.id;
    return html`
      <div class="model-row mcp-row">
        <div class="model-top">
          <span class="model-name">${s.name}</span>
          <span class="chip">${s.transport}</span>
          ${stateChip}
          ${s.enabled ? html`<span class="chip">${st.tool_count ?? 0} tool(s)</span>` : null}
          ${s.auto_approve
            ? html`
              <span
                class="chip health-error"
                title="all tools of this server execute without approval">
                            auto-approve
                          </span>
            `
            : null}
        </div>
        ${s.description ? html`<div class="model-meta"><span>${s.description}</span></div>` : null}
        <div class="model-meta">
          ${s.transport === "stdio"
            ? html`<span class="model-settings">
              ${s.command ?? ""} ${(s.args ?? []).join(" ")}
            </span>`
            : html`<span class="model-settings">${s.url ?? ""}</span>`}
          <span>timeout ${s.timeout_seconds}s</span>
          ${s.env_set || s.headers_set
            ? html`<span>${s.env_set ? "env set" : ""}${s.env_set && s.headers_set ? " · " : ""}${
              s.headers_set ? `headers set (${(s.header_names ?? []).join(", ")})` : ""
            }</span>`
            : null}
        </div>
        ${st.state === "error" && st.last_error
          ? html`<div class="error">${st.last_error}</div>`
          : null}
        <div class="model-actions">
          <button
            class="btn-small"
            ?disabled=${this.mcpTestBusyId !== null || this.mcpBusy !== null}
            @click=${() => this._mcpTest(s)}>
            ${this.mcpTestBusyId === s.id ? "Testing…" : "Test connection"}
          </button>
          <button
            class="btn-small"
            ?disabled=${this.mcpBusy !== null}
            @click=${() => this._mcpOpenForm(s)}>
            ${formOpenHere ? "Close form" : "Edit"}
          </button>
          <button
            class="btn-small"
            ?disabled=${this.mcpBusy !== null}
            @click=${() => this._mcpToggleEnabled(s)}>
            ${s.enabled ? "Disable" : "Enable"}
          </button>
          <button
            class="btn-small"
            ?disabled=${this.mcpBusy !== null}
            @click=${() => this._mcpDelete(s)}>
            Delete
          </button>
          <button
            class="btn-small"
            @click=${() => this._mcpToggleTools(s)}>
            ${this.mcpToolsOpenId === s.id ? "Hide tools" : "Tools"}
          </button>
        </div>
        ${this.mcpToolsOpenId === s.id ? this._renderMcpTools(s) : null}
      </div>
    `;
  }

  _renderMcpTools(s) {
    const tools = this.mcpTools[s.id];
    if (tools === undefined) {
      return html`<div class="mcp-tools"><span class="admin-note">Loading tools…</span></div>`;
    }
    if (tools.length === 0) {
      return html`
        <div class="mcp-tools">
          <span class="admin-note">No tools (the server may be unreachable).</span>
        </div>
      `;
    }
    return html`
      <div class="mcp-tools">
        ${tools.map(
          (t) =>
            html`
              <div class="mcp-tool">
                <span class="chip">${t.tool}</span>
                ${t.read_only_hint
                  ? html`<span class="chip enabled">read-only</span>`
                  : html`<span class="chip">needs approval</span>`}
                <span class="mcp-tool-desc" title=${t.description ?? ""}>
                  ${t.description ?? ""}
                </span>
              </div>
            `,
        )}
      </div>
    `;
  }

  _renderMcpForm() {
    const f = this.mcpForm;
    const editing = this.mcpEditingId !== null;
    const server = editing ? this.mcpServers.find((s) => s.id === this.mcpEditingId) : null;
    const set = (key) => (e) => {
      const value = e.target.type === "checkbox" ? e.target.checked : e.target.value;
      this.mcpForm = { ...this.mcpForm, [key]: value };
    };
    return html`
      <form
        class="llm-form mcp-form"
        @submit=${(e) => {
          e.preventDefault();
          this._mcpSubmit();
        }}>
        <div class="llm-grid">
          <div class="llm-field">
            <label for="mcp-name">Name</label>
            <input
              id="mcp-name"
              type="text"
              placeholder="github"
              .value=${f.name}
              @input=${set("name")}
              required />
          </div>
          <div class="llm-field">
            <label for="mcp-transport">Transport</label>
            <select
              id="mcp-transport"
              .value=${f.transport}
              @change=${set("transport")}>
              <option value="stdio">stdio (spawned command)</option>
              <option value="http">http (Streamable HTTP)</option>
            </select>
          </div>
          <div class="llm-field wide">
            <label for="mcp-description">Description</label>
            <input
              id="mcp-description"
              type="text"
              placeholder="what this server provides"
              .value=${f.description}
              @input=${set("description")} />
          </div>
          ${f.transport === "stdio"
            ? html`
              <div class="llm-field wide">
                <label for="mcp-command">Command</label>
                <input
                  id="mcp-command"
                  type="text"
                  placeholder="npx"
                  .value=${f.command}
                  @input=${set("command")} />
              </div>
              <div class="llm-field wide">
                <label for="mcp-args">Arguments (JSON array of strings)</label>
                <input
                  id="mcp-args"
                  type="text"
                  placeholder=${server?.args?.length
                    ? "set — edit to change"
                    : '["-y", "@modelcontextprotocol/server-github"]'}
                  .value=${f.args}
                  @input=${set("args")} />
              </div>
              <div class="llm-field wide">
                <label for="mcp-env">Env (JSON object, string values)</label>
                <input
                  id="mcp-env"
                  type="text"
                  placeholder=${server?.env_set
                    ? "set — leave empty to keep"
                    : '{"GITHUB_TOKEN": "ghp_…"}'}
                  .value=${f.env}
                  @input=${set("env")} />
              </div>
            `
            : html`
              <div class="llm-field wide">
                <label for="mcp-url">URL</label>
                <input
                  id="mcp-url"
                  type="text"
                  placeholder="https://mcp.example.com/mcp"
                  .value=${f.url}
                  @input=${set("url")} />
              </div>
              <div class="llm-field wide">
                <label for="mcp-headers">Headers (JSON object, string values)</label>
                <input
                  id="mcp-headers"
                  type="text"
                  placeholder=${server?.headers_set
                    ? `set (${(server.header_names ?? []).join(", ")}) — leave empty to keep`
                    : '{"Authorization": "Bearer …"}'}
                  .value=${f.headers}
                  @input=${set("headers")} />
              </div>
            `}
          <div class="llm-field">
            <label for="mcp-timeout">Timeout (s)</label>
            <input
              id="mcp-timeout"
              type="number"
              min="5"
              max="3600"
              .value=${f.timeout_seconds}
              @input=${set("timeout_seconds")} />
          </div>
        </div>
        <label class="llm-check">
          <input
            type="checkbox"
            .checked=${f.enabled}
            @change=${set("enabled")} />
          Enabled
        </label>
        <label class="llm-check">
          <input
            type="checkbox"
            .checked=${f.auto_approve}
            @change=${set("auto_approve")} />
          Auto-approve
        </label>
        ${f.auto_approve
          ? html`<div class="error">
            Auto-approve: every tool of this server executes without approval —
            only for trusted servers.
          </div>`
          : null}
        <div class="model-actions">
          <button
            class="btn"
            type="submit"
            ?disabled=${this.mcpBusy !== null}>
            ${this.mcpBusy === "save" ? "Saving…" : editing ? "Save changes" : "Add server"}
          </button>
          <button
            class="btn btn-secondary"
            type="button"
            ?disabled=${this.mcpBusy !== null}
            @click=${() => this._mcpCloseForm()}>
            Cancel
          </button>
        </div>
      </form>
    `;
  }

  _renderHfPanel() {
    const form = this.hfForm;
    const setForm = (key) => (e) => {
      const value = e.target.type === "checkbox" ? e.target.checked : e.target.value;
      this.hfForm = { ...this.hfForm, [key]: value };
    };
    const toggleHfTask = (task) => () => {
      const tasks = form.tasks.includes(task)
        ? form.tasks.filter((t) => t !== task)
        : [...form.tasks, task];
      this.hfForm = { ...this.hfForm, tasks };
    };
    return html`
      <div class="panel">
        <div class="llm-head">
          <h3>Browse HuggingFace</h3>
          <span class="chip">catalog</span>
        </div>
        <p class="admin-note">
          Search the public HuggingFace model catalog, inspect a repo's files and
          register it straight into the registry. Registration only creates the
          model row — weights are downloaded later by the (consent-gated) install
          action.
        </p>
        ${this._renderHfTokenPanel()}
        <form
          class="hf-search"
          @submit=${(e) => {
            e.preventDefault();
            this._hfSearch();
          }}>
          <input
            type="search"
            placeholder="Search models, e.g. sdxl, wan, flux..."
            .value=${this.hfQuery}
            @input=${(e) => (this.hfQuery = e.target.value)} />
          <select
            .value=${this.hfFilter}
            @change=${(e) => (this.hfFilter = e.target.value)}>
            ${HF_FILTERS.map(
              ([value, label]) => html`<option value=${value}>${label}</option>`,
            )}
          </select>
          <button
            type="submit"
            class="btn"
            ?disabled=${this.hfSearching}>
            ${this.hfSearching ? "Searching..." : "Search"}
          </button>
        </form>
        ${this.hfError ? html`<div class="error">${this.hfError}</div>` : null}
        ${this.hfNotice
          ? html`<div class="notice ${this.hfNotice.kind}">${this.hfNotice.text}</div>`
          : null}

        ${this.hfResults
          ? html`
            <div class="hf-results">
              ${this.hfResults.map(
                (r) =>
                  html`
                    <div
                      class="hf-row ${this.hfRepo?.repo.id === r.id ? "active" : ""}"
                      @click=${() => this._hfSelectRepo(r.id)}>
                      <span class="hf-row-id">${r.id}</span>
                      ${r.pipeline_tag ? html`<span class="chip">${r.pipeline_tag}</span>` : null}
                      <span class="hf-row-meta">
                        ♥ ${r.likes} · ↓ ${r.downloads.toLocaleString()}
                        ${r.license ? html`· ${r.license}` : ""}
                      </span>
                    </div>
                  `,
              )}
            </div>
          `
          : null}

        ${this.hfLoadingRepo ? html`<div class="empty">Loading repo...</div>` : null}
        ${this.hfRepo
          ? html`
            <div class="hf-repo">
              <h4>${this.hfRepo.repo.id}</h4>
              ${(this.hfRepo.repo.tags ?? [])
                .filter((t) => !t.startsWith("license:"))
                .slice(0, 6)
                .map((t) => html`<span class="chip">${t}</span>`)}
              ${this.hfRepo.readme
                ? html`
                  <details class="hf-readme">
                    <summary>README (usage examples)</summary>
                    <pre>${this.hfRepo.readme}</pre>
                  </details>
                `
                : null}
              <div class="hf-files">
                ${this.hfRepo.files.map(
                  (f) =>
                    html`
                      <label class="hf-file ${form.file === f.path ? "active" : ""}">
                        <input
                          type="radio"
                          name="hf-file"
                          value=${f.path}
                          .checked=${form.file === f.path}
                          @change=${() => {
                            this.hfForm = { ...this.hfForm, file: f.path };
                          }} />
                        <span class="hf-file-path">${f.path}</span>
                        <span class="hf-file-size">${this._fmtBytes(f.size)}</span>
                      </label>
                    `,
                )}
              </div>
              ${this.hfRepo.filesTruncated
                ? html`<div class="notice">
                  File listing is capped — weight files are always kept.
                </div>`
                : null}
              <div class="reg-grid">
                <div class="reg-field">
                  <label for="hf-name">Name</label>
                  <input
                    id="hf-name"
                    type="text"
                    placeholder=${this.hfRepo.repo.id}
                    .value=${form.name}
                    @input=${setForm("name")} />
                </div>
                <div class="reg-field">
                  <label for="hf-version">Version</label>
                  <input
                    id="hf-version"
                    type="text"
                    placeholder="1.0"
                    .value=${form.version}
                    @input=${setForm("version")} />
                </div>
                <div class="reg-field">
                  <label for="hf-backend">Backend</label>
                  <select
                    id="hf-backend"
                    .value=${form.backend}
                    @change=${setForm("backend")}>
                    ${BACKENDS.map(
                      (b) => html`<option value=${b}>${b}</option>`,
                    )}
                  </select>
                </div>
                <div class="reg-field">
                  <label for="hf-vram">Min VRAM (MB)</label>
                  <input
                    id="hf-vram"
                    type="number"
                    min="0"
                    placeholder="optional"
                    .value=${form.vram_requirement_mb}
                    @input=${setForm("vram_requirement_mb")} />
                </div>
              </div>
              ${form.backend === "local_cli" || form.backend === "comfyui"
                ? html`
                  <div class="reg-field">
                    <label for="hf-settings">
                      default_settings (JSON, required for ${form.backend})
                    </label>
                    <textarea
                      id="hf-settings"
                      class="hf-settings-input"
                      rows="3"
                      spellcheck="false"
                      placeholder=${form.backend === "local_cli"
                        ? '{"command": "/path/to/runner", "args": ["--prompt", "{prompt}", "--out", "{output}"]}'
                        : '{"endpoint": "http://127.0.0.1:8188", "workflow": { ... }}'}
                      .value=${form.default_settings}
                      @input=${setForm("default_settings")}></textarea>
                  </div>
                `
                : null}
              <div class="hf-tasks">
                ${TASK_TYPES.map(
                  (t) =>
                    html`
                      <label class="hf-task">
                        <input
                          type="checkbox"
                          .checked=${form.tasks.includes(t)}
                          @change=${toggleHfTask(t)} />
                        ${t}
                      </label>
                    `,
                )}
              </div>
              <div class="reg-actions">
                ${this.isAdmin
                  ? html`
                    <button
                      class="btn"
                      ?disabled=${this.hfBusy || !form.file}
                      @click=${this._hfRegister}>
                      ${this.hfBusy ? "Registering..." : "Register model"}
                    </button>
                  `
                  : html`
                    <span class="admin-note" title="Only admins can register models">
                      Register is admin-only
                    </span>
                  `}
                <button
                  class="btn btn-secondary"
                  ?disabled=${this.hfBusy}
                  @click=${() => this._hfAskCopilot()}>
                  Ask Model Copilot
                </button>
              </div>
            </div>
          `
          : null}
      </div>
    `;
  }

  async _hfSearch() {
    this.hfSearching = true;
    this.hfError = "";
    this.hfNotice = null;
    try {
      const res = await api.searchHuggingFace({
        q: this.hfQuery.trim(),
        filter: this.hfFilter,
        limit: 12,
      });
      this.hfResults = res.results ?? [];
      this.hfRepo = null;
      if (this.hfResults.length === 0) {
        this.hfNotice = { kind: "ok", text: "No repos matched." };
      }
    } catch (err) {
      this.hfError = err?.message ?? "HuggingFace search failed";
    } finally {
      this.hfSearching = false;
    }
  }

  async _hfSelectRepo(repoId) {
    if (this.hfRepo?.repo.id === repoId) return;
    this.hfLoadingRepo = true;
    this.hfError = "";
    this.hfNotice = null;
    try {
      const res = await api.getHuggingFaceRepo(repoId);
      this.hfRepo = res;
      const weight = res.files.find((f) => /\.(safetensors|gguf|ckpt|bin)$/i.test(f.path));
      const tag = (res.repo.pipeline_tag ?? "").replace(/-/g, "_");
      this.hfForm = {
        ...EMPTY_HF_FORM,
        file: weight ? weight.path : "",
        name: res.repo.id,
        tasks: TASK_TYPES.includes(tag) ? [tag] : [],
      };
    } catch (err) {
      this.hfError = err?.message ?? "Could not load the repo";
    } finally {
      this.hfLoadingRepo = false;
    }
  }

  _hfAskCopilot() {
    const repo = this.hfRepo;
    if (!repo) return;
    const lines = [`Help me register this HuggingFace repo: ${repo.repo.id}`];
    if (repo.repo.pipeline_tag) lines.push(`Pipeline: ${repo.repo.pipeline_tag}`);
    lines.push(`Weight file: ${this.hfForm.file || "auto (largest weight file)"}`);
    lines.push(`Backend: ${this.hfForm.backend}`);
    if (this.hfForm.default_settings.trim()) {
      lines.push(`default_settings: ${this.hfForm.default_settings.trim()}`);
    }
    if (repo.readme) lines.push(`README excerpt: ${repo.readme.slice(0, 600)}`);
    this.copilotInput = lines.join("\n");
    this.updateComplete.then(() => {
      this.shadowRoot?.querySelector(".copilot-input textarea")?.focus();
    });
  }

  _renderHfTokenPanel() {
    if (!this.isAdmin) return null;
    const status = this.hfToken ?? { tokenSet: false, tokenSource: "none" };
    const hasToken = status.tokenSet || status.tokenSource === "env";
    const source = status.tokenSource === "settings"
      ? "stored token"
      : status.tokenSource === "env"
      ? "HF_TOKEN env"
      : "not set";
    return html`
      <details class="hf-token">
        <summary>
          HuggingFace token
          <span class="chip ${hasToken ? "enabled" : "disabled"}">${source}</span>
        </summary>
        <p class="admin-note">
          Optional. Forwarded to HuggingFace as a Bearer credential — needed when a
          repo (or its API) restricts anonymous access. A stored token takes
          precedence over the HF_TOKEN env variable.
        </p>
        <form
          class="hf-token-form"
          @submit=${(e) => {
            e.preventDefault();
            this._hfTokenSave();
          }}>
          <input
            type="password"
            placeholder="hf_..."
            autocomplete="new-password"
            .value=${this.hfTokenInput}
            @input=${(e) => (this.hfTokenInput = e.target.value)} />
          <button
            class="btn btn-small"
            type="submit"
            ?disabled=${this.hfTokenBusy || this.hfTokenInput === ""}>
            ${this.hfTokenBusy ? "Saving..." : "Save token"}
          </button>
          <button
            class="btn btn-secondary btn-small"
            type="button"
            ?disabled=${this.hfTokenBusy || !status.tokenSet}
            @click=${() => this._hfTokenClear()}>
            Clear
          </button>
          <button
            class="btn btn-secondary btn-small"
            type="button"
            ?disabled=${this.hfTokenBusy || !hasToken}
            @click=${() => this._hfTokenTest()}>
            Test
          </button>
        </form>
        ${this.hfTokenMsg
          ? html`<div class="notice ${this.hfTokenMsg.kind}">${this.hfTokenMsg.text}</div>`
          : null}
      </details>
    `;
  }

  async _hfTokenSave() {
    this.hfTokenBusy = true;
    this.hfTokenMsg = null;
    try {
      this.hfToken = await api.updateHuggingFaceToken(this.hfTokenInput.trim());
      this.hfTokenInput = "";
      this.hfTokenMsg = { kind: "ok", text: "Token saved." };
    } catch (err) {
      this.hfTokenMsg = { kind: "error", text: err?.message ?? "Failed to save the token" };
    } finally {
      this.hfTokenBusy = false;
    }
  }

  async _hfTokenClear() {
    this.hfTokenBusy = true;
    this.hfTokenMsg = null;
    try {
      this.hfToken = await api.updateHuggingFaceToken(null);
      this.hfTokenMsg = { kind: "ok", text: "Stored token cleared." };
    } catch (err) {
      this.hfTokenMsg = { kind: "error", text: err?.message ?? "Failed to clear the token" };
    } finally {
      this.hfTokenBusy = false;
    }
  }

  async _hfTokenTest() {
    this.hfTokenBusy = true;
    this.hfTokenMsg = null;
    try {
      const res = await api.testHuggingFaceToken();
      this.hfToken = await api.getHuggingFaceSettings();
      this.hfTokenMsg = {
        kind: "ok",
        text: `Token accepted — authenticated as ${res.name}.`,
      };
    } catch (err) {
      this.hfTokenMsg = { kind: "error", text: err?.message ?? "Token test failed" };
    } finally {
      this.hfTokenBusy = false;
    }
  }

  async _hfRegister() {
    const form = this.hfForm;
    if (!this.hfRepo || !form.file) return;
    this.hfBusy = true;
    this.hfError = "";
    this.hfNotice = null;
    const payload = {
      repo_id: this.hfRepo.repo.id,
      file: form.file,
      backend: form.backend,
    };
    if (form.name.trim()) payload.name = form.name.trim();
    if (form.version.trim()) payload.version = form.version.trim();
    if (form.tasks.length > 0) payload.task_types = form.tasks;
    if (form.vram_requirement_mb !== "") {
      payload.min_vram_mb = Number(form.vram_requirement_mb);
    }
    if (form.default_settings.trim()) {
      try {
        const parsed = JSON.parse(form.default_settings);
        if (
          typeof parsed !== "object" || parsed === null || Array.isArray(parsed)
        ) {
          throw new Error("must be a JSON object");
        }
        payload.default_settings = parsed;
      } catch (err) {
        this.hfError = `default_settings is not valid JSON: ${err.message}`;
        this.hfBusy = false;
        return;
      }
    }
    try {
      const res = await api.registerModelFromHuggingFace(payload);
      this.hfNotice = {
        kind: "ok",
        text: `Registered "${res.model.name}" (id: ${res.model.id}, file: ${res.file}). ` +
          "Use its Install action to download the weights.",
      };
      await this._refreshRegistry({ added: true, addedModelId: res.model.id });
    } catch (err) {
      this.hfError = err?.message ?? "Registration failed";
    } finally {
      this.hfBusy = false;
    }
  }

  _renderModel(m) {
    const busy = this.busyId === m.id;
    const needsConsent = m.repository_url &&
      (m.source === "url" || m.source === null || m.source === undefined);
    return html`
      <div class="model-row">
        <div class="model-top">
          <span class="model-name">${m.name}</span>
          ${m.version ? html`<span class="model-version">${m.version}</span>` : null}
          <span class="chip">${m.backend}</span>
          <span class="chip ${m.enabled ? "enabled" : "disabled"}">
            ${m.enabled ? "enabled" : "disabled"}
          </span>
          <span
            class="chip ${this._healthClass(m)}"
            title=${m.health_error ?? ""}>${this._healthLabel(m)}</span>
          ${m.installed_at
            ? html`<span class="chip">installed</span>`
            : html`<span class="chip health-unknown">not installed</span>`}
          ${defaultTaskTypesFor(this.taskDefaults, m.id).map(
            (t) =>
              html`
                <span class="chip default" title="Default model for ${t}">
                  default · ${t}
                </span>
              `,
          )}
        </div>

        <div class="model-meta">
          <div class="tasks">
            <span>Tasks:</span>
            ${m.task_types.length > 0
              ? m.task_types.map((t) => html`<span class="chip">${t}</span>`)
              : html`<span>—</span>`}
            ${this.isAdmin
              ? html`
                <button
                  class="btn-small task-edit-btn"
                  ?disabled=${busy || this.busyId === m.id}
                  title="Edit task types"
                  @click=${() => this._openTaskEditor(m)}>
                  ${this.taskEditorId === m.id ? "Close" : "Edit tasks"}
                </button>
                <button
                  class="btn-small task-edit-btn"
                  ?disabled=${busy || this.busyId === m.id}
                  title="Edit default_settings (JSON)"
                  @click=${() => this._openSettingsEditor(m)}>
                  ${this.settingsEditorId === m.id ? "Close" : "Settings"}
                </button>
                <button
                  class="btn-small task-edit-btn"
                  ?disabled=${busy || this.busyId === m.id}
                  title="Edit the draft/production generation profiles (JSON overrides merged over default_settings by the quality profile)"
                  @click=${() => this._openProfileEditor(m)}>
                  ${this.profileEditorId === m.id ? "Close" : "Profiles"}
                </button>
              `
              : null}
          </div>
          ${this.taskEditorId === m.id ? this._renderTaskEditor(m) : null}
          ${this.settingsEditorId === m.id ? this._renderSettingsEditor(m) : null}
          ${this.profileEditorId === m.id ? this._renderProfileEditor(m) : null}
          ${m.vram_requirement_mb !== null
            ? html`<span>VRAM ≥ ${this._fmtMb(m.vram_requirement_mb)}</span>`
            : null}
          ${m.ram_requirement_mb !== null
            ? html`<span>RAM ≥ ${this._fmtMb(m.ram_requirement_mb)}</span>`
            : null}
          ${m.source ? html`<span>source: ${m.source}</span>` : null}
          ${this._renderSettings(m)}
        </div>

        ${m.health_error ? html`<div class="error">${m.health_error}</div>` : null}
        ${m.health_checked_at
          ? html`
            <div class="model-meta">
              <span>
                last health check:
                ${new Date(m.health_checked_at).toLocaleString()}
              </span>
            </div>
          `
          : null}

        ${this._renderBenchmarks(m)}

        <div class="model-actions">
          <button
            class="btn-small"
            ?disabled=${busy}
            @click=${() =>
              this._run(
                m.id,
                (id) => api.healthCheckModel(id),
                (res) =>
                  res.status === "ok"
                    ? `"${m.name}": health OK — ${res.message}`
                    : `"${m.name}": ${res.message}`,
              )}>
            ${busy ? "Checking…" : "Health check"}
          </button>
          <button
            class="btn-small"
            ?disabled=${busy}
            @click=${() =>
              this._run(
                m.id,
                (id) => api.verifyModel(id),
                (res) =>
                  res.valid
                    ? `"${m.name}": ${res.message}`
                    : `"${m.name}": verification failed — ${res.message}`,
              )}>
            ${busy ? "Verifying…" : "Verify checksum"}
          </button>
          <button
            class="btn-small"
            ?disabled=${this.busyId === m.id ||
              this.benchBusyId === m.id ||
              !m.installed_at ||
              !m.enabled ||
              this._benchmarkableTasks(m).length === 0}
            title=${!m.installed_at
              ? "Install the model first"
              : !m.enabled
              ? "Enable the model first"
              : this._benchmarkableTasks(m).length === 0
              ? `No benchmarkable task types (benchmarkable: ${
                BENCHMARKABLE_TASKS.join(", ")
              }; model supports: ${m.task_types.join(", ") || "none"}). Edit tasks to add one.`
              : "Run a deterministic benchmark job for each input-less task type"}
            @click=${() => this._runBenchmark(m)}>
            ${this.benchBusyId === m.id ? "Benchmarking..." : "Benchmark"}
          </button>
          ${this.isAdmin
            ? html`
              <button
                class="btn-small"
                ?disabled=${busy}
                @click=${() => this._setEnabled(m, !m.enabled)}>
                ${m.enabled ? "Disable" : "Enable"}
              </button>
              <button
                class="btn-small"
                ?disabled=${busy}
                @click=${() => this._install(m, needsConsent)}>
                Install
              </button>
              <button
                class="btn-small btn-danger"
                ?disabled=${busy}
                @click=${() => this._remove(m)}>
                Remove
              </button>
              <button
                class="btn-small"
                ?disabled=${busy}
                ?auto=${m.agent_auto_approve}
                title="Auto-approve the copilot's model-scoped tools for this model (update, write file, install deps, smoke test, benchmark) so it can run a fix loop end-to-end. Register/install/remove always need manual approval."
                @click=${() => this._setAutoApprove(m, !m.agent_auto_approve)}>
                ${m.agent_auto_approve ? "Auto-approve: on" : "Auto-approve: off"}
              </button>
            `
            : null}
        </div>
      </div>
    `;
  }

  _renderSettings(m) {
    const s = m.default_settings;
    if (!s || typeof s !== "object" || Object.keys(s).length === 0) return html``;
    const label = typeof s.command === "string" && s.command
      ? `cmd: ${s.command}`
      : typeof s.endpoint === "string" && s.endpoint
      ? `endpoint: ${s.endpoint}`
      : null;
    return label
      ? html`<span class="model-settings" title=${JSON.stringify(s)}>${label}</span>`
      : html``;
  }

  _renderTaskEditor(m) {
    const draft = this.taskDraft;
    return html`
      <div class="reg-tasks task-editor">
        <span class="reg-tasks-label">Task types:</span>
        ${TASK_TYPES.map(
          (t) =>
            html`
              <label>
                <input
                  type="checkbox"
                  .checked=${draft.includes(t)}
                  @change=${() => this._toggleTaskDraft(t)} />
                ${t}
              </label>
            `,
        )}
        <span class="task-editor-actions">
          <button
            class="btn-small"
            ?disabled=${this.busyId === m.id}
            @click=${() => this._saveTaskTypes(m)}>
            ${this.busyId === m.id ? "Saving…" : "Save tasks"}
          </button>
          <button class="btn-small btn-quiet" @click=${() => this._closeTaskEditor()}>
            Cancel
          </button>
        </span>
      </div>
    `;
  }

  _renderSettingsEditor(m) {
    const hint = m.backend === "local_cli"
      ? 'local_cli: {"command": "/path/to/runner", "args": ["--prompt", "{prompt}", "--seed", "{seed}", "--out", "{output}"], "timeout_seconds": 600} — placeholders: {prompt} {seed} {candidate} {count} {output} {input:<i>}'
      : m.backend === "comfyui"
      ? 'comfyui: {"endpoint": "http://127.0.0.1:8188", "workflow": {…ComfyUI prompt graph…}} — string placeholders: {{prompt}} {{seed}} {{input:<i>}}'
      : "Free-form JSON object merged into the model's default settings.";
    return html`
      <div class="task-editor">
        <span class="reg-tasks-label">default_settings (JSON):</span>
        <textarea
          class="settings-editor-input"
          spellcheck="false"
          .value=${this.settingsDraft}
          @input=${(e) => (this.settingsDraft = e.target.value)}></textarea>
        <span class="reg-tasks-label">${hint}</span>
        <span class="task-editor-actions">
          <button
            class="btn-small"
            ?disabled=${this.busyId === m.id}
            @click=${() => this._saveSettings(m)}>
            ${this.busyId === m.id ? "Saving…" : "Save settings"}
          </button>
          <button class="btn-small btn-quiet" @click=${() => this._closeSettingsEditor()}>
            Cancel
          </button>
        </span>
      </div>
    `;
  }

  _openTaskEditor(m) {
    if (this.taskEditorId === m.id) {
      this._closeTaskEditor();
      return;
    }
    this._closeSettingsEditor();
    this.taskEditorId = m.id;
    this.taskDraft = [...(m.task_types || [])];
    this.taskSeed = this.taskDraft.join(",");
  }

  _closeTaskEditor() {
    this.taskEditorId = null;
    this.taskDraft = [];
    this.taskSeed = "";
  }

  /** The JSON text the settings editor shows for a model. */
  _settingsText(m) {
    return JSON.stringify(
      m.default_settings && Object.keys(m.default_settings).length > 0 ? m.default_settings : {},
      null,
      2,
    );
  }

  _openSettingsEditor(m) {
    if (this.settingsEditorId === m.id) {
      this._closeSettingsEditor();
      return;
    }
    this._closeTaskEditor();
    this.settingsEditorId = m.id;
    this.settingsDraft = this._settingsText(m);
    this.settingsSeed = this.settingsDraft;
  }

  _closeSettingsEditor() {
    this.settingsEditorId = null;
    this.settingsDraft = "";
    this.settingsSeed = "";
  }

  async _saveSettings(m) {
    let settings;
    try {
      const parsed = JSON.parse(this.settingsDraft || "{}");
      if (
        typeof parsed !== "object" || parsed === null ||
        Array.isArray(parsed)
      ) {
        throw new Error("must be a JSON object");
      }
      settings = parsed;
    } catch (err) {
      this.error = `Default settings is not valid JSON: ${err.message}`;
      return;
    }
    this.busyId = m.id;
    this.error = "";
    try {
      await api.updateModel(m.id, { default_settings: settings });
      this._closeSettingsEditor();
      this.notice = {
        kind: "ok",
        text: `"${m.name}" settings updated.`,
      };
      await this._refreshRegistry();
    } catch (err) {
      this.error = err.message || "Failed to update settings.";
    } finally {
      this.busyId = null;
    }
  }

  _renderProfileEditor(m) {
    const drafts = this.profileDrafts;
    return html`
      <div class="task-editor">
        <span class="reg-tasks-label">
          Generation profiles (JSON overrides, merged over default_settings — empty {}
          = use the defaults):
        </span>
        <span class="reg-tasks-label">draft (fast, speed-first):</span>
        <textarea
          class="settings-editor-input"
          spellcheck="false"
          .value=${drafts.draft}
          @input=${(e) => (this.profileDrafts = { ...drafts, draft: e.target.value })}></textarea>
        <span class="reg-tasks-label">production (quality-first):</span>
        <textarea
          class="settings-editor-input"
          spellcheck="false"
          .value=${drafts.production}
          @input=${(
            e,
          ) => (this.profileDrafts = { ...drafts, production: e.target.value })}></textarea>
        <span class="reg-tasks-label">
          Jobs pick a profile via the generate form's "Quality profile" (draft/production).
          Job settings always win over the profile.
        </span>
        <span class="task-editor-actions">
          <button
            class="btn-small"
            ?disabled=${this.busyId === m.id}
            @click=${() => this._saveProfiles(m)}>
            ${this.busyId === m.id ? "Saving…" : "Save profiles"}
          </button>
          <button class="btn-small btn-quiet" @click=${() => this._closeProfileEditor()}>
            Cancel
          </button>
        </span>
      </div>
    `;
  }

  _openProfileEditor(m) {
    if (this.profileEditorId === m.id) {
      this._closeProfileEditor();
      return;
    }
    this._closeTaskEditor();
    this._closeSettingsEditor();
    const draft = JSON.stringify(m.draft_settings || {}, null, 2);
    const production = JSON.stringify(m.production_settings || {}, null, 2);
    this.profileEditorId = m.id;
    this.profileDrafts = { draft, production };
    this.profileSeed = { draft, production };
  }

  _closeProfileEditor() {
    this.profileEditorId = null;
    this.profileDrafts = { draft: "", production: "" };
    this.profileSeed = { draft: "", production: "" };
  }

  async _saveProfiles(m) {
    const payload = {};
    for (const key of ["draft_settings", "production_settings"]) {
      const raw = this.profileDrafts[key === "draft_settings" ? "draft" : "production"];
      let parsed;
      try {
        parsed = JSON.parse(raw || "{}");
        if (
          typeof parsed !== "object" || parsed === null || Array.isArray(parsed)
        ) {
          throw new Error("must be a JSON object");
        }
      } catch (err) {
        this.error = `${key} is not valid JSON: ${err.message}`;
        return;
      }
      payload[key] = parsed;
    }
    this.busyId = m.id;
    this.error = "";
    try {
      await api.updateModel(m.id, payload);
      this._closeProfileEditor();
      this.notice = {
        kind: "ok",
        text: `"${m.name}" generation profiles updated.`,
      };
      await this._refreshRegistry();
    } catch (err) {
      this.error = err.message || "Failed to update profiles.";
    } finally {
      this.busyId = null;
    }
  }

  _toggleTaskDraft(t) {
    const set = new Set(this.taskDraft);
    if (set.has(t)) set.delete(t);
    else set.add(t);
    this.taskDraft = TASK_TYPES.filter((x) => set.has(x));
  }

  async _saveTaskTypes(m) {
    this.busyId = m.id;
    this.error = "";
    try {
      await api.updateModel(m.id, { task_types: this.taskDraft });
      this._closeTaskEditor();
      this.notice = {
        kind: "ok",
        text: `"${m.name}" task types updated.`,
      };
      // Task types decide which defaults picker offers the model.
      await this._refreshRegistry();
    } catch (err) {
      this.error = err.message || "Failed to update task types.";
    } finally {
      this.busyId = null;
    }
  }

  _onQueryInput(e) {
    this.query = e.target.value;
    if (this._queryTimer) clearTimeout(this._queryTimer);
    this._queryTimer = setTimeout(() => this._loadModels(), 300);
  }

  async _loadAll() {
    this.loading = true;
    this.error = "";
    this.notice = null;
    try {
      await this._loadModels();
      await this._loadHardware();
      await this._loadTaskDefaults();
      await this._loadVramUnload();
      await this._loadBenchmarks();
      await this._loadLlm();
      await this._loadHfToken();
      await this._loadMcp();
    } finally {
      this.loading = false;
    }
  }

  /**
   * Re-read everything a model-registry change invalidates, so the page shows
   * what just happened without a reload. Every path that mutates the registry
   * goes through here — a form save, an install/remove, and both copilot paths
   * (an approved proposal and a tool the copilot auto-executed in-loop, which
   * has no card whose click could carry the refresh).
   *
   * Alongside the cards this refreshes the hardware warnings the registry
   * feeds and the Task-defaults panel; `loadModelDefaults({refresh: true})`
   * also re-seeds the module-level defaults cache every other page's model
   * picker reads, so a model added or retasked here is picked up there.
   *
   * @param {object} [change] What changed (see `registryChangeForTool`); an
   * empty one means "something did". The read is always wholesale — what is
   * passed only decides what else has to be re-read and what has to end up
   * visible.
   * @param {boolean} [change.added] A new row was created.
   * @param {string|null} [change.addedModelId] That row's id, when known.
   * @param {boolean} [change.mcp] The MCP server list may have changed.
   * @param {boolean} [change.benchmarks] A benchmark ran.
   * @param {boolean} [change.workflows] A saved workflow was edited.
   */
  async _refreshRegistry(change = {}) {
    const {
      added = false,
      addedModelId = null,
      mcp = false,
      benchmarks = false,
      workflows = false,
    } = change;
    const parallel = [this._loadModels(), this._loadHardware(), this._loadTaskDefaults()];
    if (mcp) parallel.push(this._loadMcp());
    // The workflow list is only on screen once the user opens it; refresh it
    // just then, otherwise the next open reads it fresh anyway.
    if (workflows && this.copilotWorkflowsOpen) parallel.push(this._loadCopilotWorkflows());
    await Promise.all(parallel);
    this._reseedOpenEditors();
    // Benchmarks are per model, so they need the re-read list first.
    if (benchmarks) await this._loadBenchmarks();
    // The row to reveal is the one that was ADDED, never "the last model this
    // change touched" — a turn that registered one model and updated another
    // would otherwise go looking for the one that was already on screen.
    if (added) await this._revealModel(addedModelId);
  }

  /**
   * An open editor holds the model as it was when the box was opened. When the
   * registry changes underneath a box the user has not typed in — the copilot
   * fixing that model's settings is exactly this — re-seed it from the fresh
   * row so the change shows up where they are already looking. A box with
   * unsaved edits is never touched.
   */
  _reseedOpenEditors() {
    const row = (id) => this.models.find((m) => m.id === id);
    // A change can also take the model an editor is open on out of the registry
    // (the copilot removed it). Leaving the box up would show a model that no
    // longer exists, with a Save that can only 404.
    if (this.settingsEditorId && !row(this.settingsEditorId)) this._closeSettingsEditor();
    if (this.taskEditorId && !row(this.taskEditorId)) this._closeTaskEditor();
    if (this.profileEditorId && !row(this.profileEditorId)) this._closeProfileEditor();
    if (this.settingsEditorId) {
      const m = row(this.settingsEditorId);
      if (m && this.settingsDraft === this.settingsSeed) {
        this.settingsDraft = this._settingsText(m);
        this.settingsSeed = this.settingsDraft;
      }
    }
    if (this.taskEditorId) {
      const m = row(this.taskEditorId);
      const tasks = m ? [...(m.task_types || [])] : null;
      if (tasks && tasks.join(",") === this.taskSeed) {
        this.taskDraft = tasks;
        this.taskSeed = tasks.join(",");
      }
    }
    if (this.profileEditorId) {
      const m = row(this.profileEditorId);
      const untouched = this.profileDrafts.draft === this.profileSeed.draft &&
        this.profileDrafts.production === this.profileSeed.production;
      if (m && untouched) {
        const drafts = {
          draft: JSON.stringify(m.draft_settings || {}, null, 2),
          production: JSON.stringify(m.production_settings || {}, null, 2),
        };
        this.profileDrafts = drafts;
        this.profileSeed = drafts;
      }
    }
  }

  /**
   * A model the page just created has to be visible. When a leftover filter
   * hides it — a search from earlier, an "Enabled only" filter on a model
   * registered disabled — the change looks like nothing happened, so drop the
   * filters, re-read, and say what was done.
   */
  async _revealModel(modelId) {
    // A register whose id never reached us (a turn step carries arguments, not
    // a result) has nothing to target; the approval path always has the id.
    if (!modelId) return;
    if (this.models.some((m) => m.id === modelId)) return;
    if (!this.enabledFilter && !this.taskFilter && !this.query) return;
    this.enabledFilter = "";
    this.taskFilter = "";
    this.query = "";
    await this._loadModels();
    if (!this.models.some((m) => m.id === modelId)) return;
    const shown = this.models.find((m) => m.id === modelId)?.name ?? modelId;
    this.notice = {
      // Keep an earlier notice's own tone: re-styling an error as a success
      // because a sentence was appended to it would be a lie of its own.
      kind: this.notice?.kind ?? "ok",
      text: `${this.notice?.text ? this.notice.text + " " : ""}` +
        `Filters were hiding "${shown}", so they were cleared.`,
    };
  }

  /**
   * Default model per task type, plus an unfiltered list of enabled models to
   * offer as candidates (this.models follows the list filters, so it can't
   * back the pickers).
   */
  async _loadTaskDefaults() {
    const view = await loadModelDefaults(api, { refresh: true });
    this.taskDefaults = view.defaults;
    try {
      this.defaultCandidates = await api.listModels({ enabled: "true" });
    } catch {
      this.defaultCandidates = [];
    }
  }

  /** Enabled models that can serve a task type, in the server's order. */
  _defaultCandidatesFor(taskType) {
    return this.defaultCandidates.filter(
      (m) => m.enabled && (m.task_types ?? []).includes(taskType),
    );
  }

  async _onDefaultChange(taskType, modelId) {
    this.defaultsBusy = taskType;
    this.defaultsError = "";
    try {
      await api.setModelDefault(taskType, modelId === "" ? null : modelId);
      // Pickers elsewhere cache the defaults for the page — make them re-read.
      invalidateModelDefaults();
      await this._loadTaskDefaults();
      this.notice = {
        kind: "ok",
        text: modelId
          ? `Default for ${taskType} set to ${
            this.defaultCandidates.find((m) => m.id === modelId)?.name ?? modelId
          }.`
          : `Default for ${taskType} cleared — the first enabled model is used.`,
      };
    } catch (err) {
      this.defaultsError = err?.message ?? "Could not save the default.";
    } finally {
      this.defaultsBusy = null;
    }
  }

  async _loadHfToken() {
    if (!this.isAdmin) {
      this.hfToken = null;
      return;
    }
    try {
      this.hfToken = await api.getHuggingFaceSettings();
    } catch {
      this.hfToken = null;
    }
  }

  /**
   * Load the VRAM auto-unload settings (any authenticated user — the guard
   * reads them) and, for admins, the detected local GPU services.
   */
  async _loadVramUnload() {
    try {
      this.vramSettings = await api.getVramUnloadSettings();
    } catch {
      this.vramSettings = null;
    }
    if (!this.isAdmin) {
      this.vramServices = null;
      return;
    }
    try {
      this.vramServices = await api.getVramUnloadServices();
    } catch {
      this.vramServices = null;
    }
  }

  async _onVramRefresh() {
    if (!this.isAdmin) return;
    try {
      this.vramServices = await api.getVramUnloadServices({ refresh: true });
    } catch {
      this.vramServices = null;
    }
  }

  async _onVramMasterToggle(e) {
    if (!this.isAdmin) return;
    const enabled = e.target.checked;
    try {
      this.vramSettings = await api.saveVramUnloadSettings({ enabled });
    } catch (err) {
      this.error = String(err?.message || err);
      this.requestUpdate();
    }
  }

  async _onVramTargetToggle(e) {
    if (!this.isAdmin) return;
    const key = e.currentTarget.dataset.key; // "comfyui" | "llama"
    const value = e.target.checked;
    try {
      this.vramSettings = await api.saveVramUnloadSettings({ [key]: value });
    } catch (err) {
      this.error = String(err?.message || err);
      this.requestUpdate();
    }
  }

  async _onVramFree() {
    if (!this.isAdmin || this.vramFreeBusy) return;
    this.vramFreeBusy = true;
    this.vramFreeResult = null;
    this.requestUpdate();
    try {
      const { results } = await api.freeVramUnload();
      this.vramFreeResult = results;
      // Reflect the newly-freed state in the service rows.
      try {
        this.vramServices = await api.getVramUnloadServices({ refresh: true });
      } catch {
        /* keep the pre-free rows on a re-detect failure */
      }
    } catch (err) {
      this.error = String(err?.message || err);
    } finally {
      this.vramFreeBusy = false;
      this.requestUpdate();
    }
  }

  async _loadBenchmarks() {
    if (this.models.length === 0) {
      this.benchmarks = {};
      return;
    }
    const settled = await Promise.all(
      this.models.map(async (m) => {
        try {
          const { benchmarks } = await api.getModelBenchmarks(m.id);
          return [m.id, benchmarks];
        } catch {
          return [m.id, []];
        }
      }),
    );
    this.benchmarks = Object.fromEntries(settled);
  }

  async _loadModels() {
    try {
      this.models = await api.listModels({
        enabled: this.enabledFilter,
        task_type: this.taskFilter,
        query: this.query,
      });
      this.error = "";
    } catch (err) {
      this.error = err.message || "Failed to load models.";
    }
  }

  async _loadHardware() {
    try {
      const result = await api.getModelsHardware();
      this.hardware = result.hardware;
      this.hwWarnings = result.warnings ?? [];
    } catch {
      this.hardware = null;
      this.hwWarnings = [];
    }
  }

  async _loadLlm() {
    try {
      if (this.isAdmin) {
        this.llm = await api.getLlmSettings();
        this.llmConfigured = this.llm.configured;
        this.llmDraft = {
          enabled: this.llm.enabled,
          base_url: this.llm.baseUrl,
          api_key: "",
          model: this.llm.model,
          temperature: this.llm.temperature,
          max_tokens: this.llm.maxTokens,
          timeout_seconds: this.llm.timeoutSeconds,
        };
      } else {
        const status = await api.getLlmStatus();
        this.llmConfigured = status.configured;
      }
    } catch {
      this.llm = null;
      this.llmConfigured = false;
    }
  }

  _llmSetField(key, value) {
    this.llmDraft = { ...this.llmDraft, [key]: value };
  }

  async _saveLlm() {
    this.llmBusy = "save";
    this.llmNotice = null;
    this.llmError = "";
    try {
      await this._persistLlmDraft();
      this.llmNotice = {
        kind: "ok",
        text: this.llmConfigured
          ? "LLM settings saved and the assistant is configured."
          : "LLM settings saved. Enable the assistant and set a URL + model to activate it.",
      };
    } catch (err) {
      this.llmError = err.message || "Failed to save LLM settings.";
    } finally {
      this.llmBusy = null;
    }
  }

  async _testLlm() {
    this.llmBusy = "test";
    this.llmNotice = null;
    this.llmError = "";
    try {
      // The test endpoint probes the saved settings, so persist the draft
      // first — testing the form is the point of the button.
      await this._persistLlmDraft();
      const result = await api.testLlm();
      const tools = result.tools;
      const answered = `Connection OK — "${result.model}" answered in ${result.latency_ms} ms`;
      // Advisory: chat and prompt-enhance work without tool calling, the Model
      // Copilot does not — so this warns instead of failing the test. Only a
      // refusal reaches the UI; an inconclusive probe (timeout, unreachable)
      // says nothing about tool support and the gate already reported those.
      // The endpoint's own reason is quoted rather than restated as "no tool
      // calling", because a refusal can have causes besides that.
      this.llmNotice = tools && tools.supported === false
        ? {
          kind: "warn",
          text: `${answered}, but it refused a request carrying tool definitions, so the ` +
            `Model Copilot may not work with this model${tools.error ? `: ${tools.error}` : "."}`,
        }
        : { kind: "ok", text: `${answered}.` };
    } catch (err) {
      this.llmError = err.message || "Connection test failed.";
    } finally {
      this.llmBusy = null;
    }
  }

  async _persistLlmDraft() {
    const d = this.llmDraft;
    const update = {
      enabled: d.enabled,
      base_url: d.base_url.trim(),
      model: d.model.trim(),
      temperature: d.temperature.trim(),
      max_tokens: d.max_tokens.trim(),
      timeout_seconds: Number(d.timeout_seconds) || 300,
    };
    if (d.api_key.trim() !== "") update.api_key = d.api_key.trim();
    this.llm = await api.updateLlmSettings(update);
    this.llmConfigured = this.llm.configured;
    this.llmDraft = { ...this.llmDraft, api_key: "" };
  }

  async _loadMcp() {
    if (!this.isAdmin) {
      this.mcpServers = [];
      return;
    }
    try {
      this.mcpServers = await api.listMcpServers();
    } catch {
      this.mcpServers = [];
    }
  }

  _mcpOpenForm(server = null) {
    if (server) {
      this.mcpEditingId = server.id;
      this.mcpForm = {
        name: server.name,
        description: server.description ?? "",
        transport: server.transport,
        command: server.command ?? "",
        args: server.args?.length ? JSON.stringify(server.args) : "",
        env: "",
        url: server.url ?? "",
        headers: "",
        timeout_seconds: server.timeout_seconds,
        enabled: server.enabled,
        auto_approve: server.auto_approve,
      };
    } else {
      this.mcpEditingId = null;
      this.mcpForm = { ...EMPTY_MCP_FORM };
    }
    this.mcpFormOpen = true;
    this.mcpNotice = null;
    this.mcpError = "";
  }

  _mcpCloseForm() {
    this.mcpFormOpen = false;
    this.mcpEditingId = null;
    this.mcpForm = { ...EMPTY_MCP_FORM };
  }

  _mcpAskCopilot() {
    const lines = [
      "Help me register a new MCP server for the Model Copilot.",
      "Tell me what details you need and I'll provide them — for a stdio server: the command (executable, e.g. 'npx' or 'uvx'), its args, and any env vars/tokens; for an http server: the url and any headers.",
      "Most MCP servers are 'installed' purely by registering them here, so gather those details and propose the registration.",
    ];
    this.copilotInput = lines.join("\n");
    this.updateComplete.then(() => {
      this.shadowRoot?.querySelector(".copilot-input textarea")?.focus();
    });
  }

  _mcpParseStringArray(text, label) {
    const t = text.trim();
    if (t === "") return { ok: true, value: null };
    let parsed;
    try {
      parsed = JSON.parse(t);
    } catch (err) {
      return { ok: false, error: `${label} is not valid JSON: ${err.message}` };
    }
    if (!Array.isArray(parsed) || !parsed.every((x) => typeof x === "string")) {
      return { ok: false, error: `${label} must be a JSON array of strings.` };
    }
    return { ok: true, value: parsed };
  }

  _mcpParseStringMap(text, label) {
    const t = text.trim();
    if (t === "") return { ok: true, value: null };
    let parsed;
    try {
      parsed = JSON.parse(t);
    } catch (err) {
      return { ok: false, error: `${label} is not valid JSON: ${err.message}` };
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: `${label} must be a JSON object.` };
    }
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value !== "string") {
        return { ok: false, error: `${label} values must be strings (${key}).` };
      }
    }
    return { ok: true, value: parsed };
  }

  async _mcpSubmit() {
    const f = this.mcpForm;
    this.mcpError = "";
    this.mcpNotice = null;
    const name = f.name.trim();
    if (name === "") {
      this.mcpError = "Name is required.";
      return;
    }
    const timeout = Number(f.timeout_seconds);
    if (!Number.isFinite(timeout) || timeout < 5 || timeout > 3600) {
      this.mcpError = "Timeout must be between 5 and 3600 seconds.";
      return;
    }
    const payload = {
      name,
      description: f.description.trim(),
      transport: f.transport,
      timeout_seconds: timeout,
      enabled: f.enabled,
      auto_approve: f.auto_approve,
    };
    if (f.transport === "stdio") {
      if (f.command.trim() === "") {
        this.mcpError = "Command is required for a stdio server.";
        return;
      }
      payload.command = f.command.trim();
      const args = this._mcpParseStringArray(f.args, "Arguments");
      if (!args.ok) {
        this.mcpError = args.error;
        return;
      }
      if (args.value !== null) payload.args = args.value;
      const env = this._mcpParseStringMap(f.env, "Env");
      if (!env.ok) {
        this.mcpError = env.error;
        return;
      }
      if (env.value !== null) payload.env = env.value;
    } else {
      const url = f.url.trim();
      if (url === "") {
        this.mcpError = "URL is required for an http server.";
        return;
      }
      if (!/^https?:\/\//.test(url)) {
        this.mcpError = "URL must start with http:// or https://.";
        return;
      }
      payload.url = url;
      const headers = this._mcpParseStringMap(f.headers, "Headers");
      if (!headers.ok) {
        this.mcpError = headers.error;
        return;
      }
      if (headers.value !== null) payload.headers = headers.value;
    }
    this.mcpBusy = "save";
    try {
      if (this.mcpEditingId === null) {
        await api.createMcpServer(payload);
        this.mcpNotice = { kind: "ok", text: `MCP server "${name}" registered.` };
      } else {
        await api.updateMcpServer(this.mcpEditingId, payload);
        this.mcpNotice = { kind: "ok", text: `MCP server "${name}" saved.` };
      }
      this.mcpFormOpen = false;
      this.mcpEditingId = null;
      this.mcpForm = { ...EMPTY_MCP_FORM };
      await this._loadMcp();
    } catch (err) {
      this.mcpError = err.message || "Failed to save the MCP server.";
    } finally {
      this.mcpBusy = null;
    }
  }

  async _mcpTest(s) {
    this.mcpNotice = null;
    this.mcpError = "";
    // The test endpoint probes the SAVED server, so if this row's form is
    // open, persist the draft first — testing what you just edited is the
    // point of the button (the established settings pattern).
    if (this.mcpFormOpen && this.mcpEditingId === s.id) {
      await this._mcpSubmit();
      if (this.mcpError) return;
    }
    this.mcpTestBusyId = s.id;
    try {
      const result = await api.testMcpServer(s.id);
      const count = (result.tools ?? []).length;
      this.mcpNotice = {
        kind: "ok",
        text: `Connection OK — "${s.name}" exposes ${count} tool(s).`,
      };
      if (this.mcpToolsOpenId === s.id) {
        this.mcpTools = { ...this.mcpTools, [s.id]: result.tools ?? [] };
      }
      await this._loadMcp();
    } catch (err) {
      this.mcpError = err.message || "Connection test failed.";
    } finally {
      this.mcpTestBusyId = null;
    }
  }

  async _mcpToggleEnabled(s) {
    this.mcpBusy = "save";
    this.mcpError = "";
    this.mcpNotice = null;
    try {
      await api.updateMcpServer(s.id, { enabled: !s.enabled });
      await this._loadMcp();
    } catch (err) {
      this.mcpError = err.message || "Failed to update the MCP server.";
    } finally {
      this.mcpBusy = null;
    }
  }

  _mcpDelete(s) {
    this._runConfirm({ kind: "mcp-delete", server: s });
  }

  async _doMcpDelete(s) {
    this.mcpNotice = null;
    this.mcpError = "";
    try {
      await api.deleteMcpServer(s.id);
      this.mcpNotice = { kind: "ok", text: `MCP server "${s.name}" deleted.` };
      if (this.mcpToolsOpenId === s.id) {
        const rest = { ...this.mcpTools };
        delete rest[s.id];
        this.mcpTools = rest;
        this.mcpToolsOpenId = null;
      }
      if (this.mcpEditingId === s.id) this._mcpCloseForm();
      await this._loadMcp();
    } catch (err) {
      this.mcpError = err.message || "Failed to delete the MCP server.";
    }
  }

  async _mcpToggleTools(s) {
    if (this.mcpToolsOpenId === s.id) {
      this.mcpToolsOpenId = null;
      return;
    }
    this.mcpToolsOpenId = s.id;
    if (this.mcpTools[s.id] === undefined) {
      try {
        const result = await api.getMcpServerTools(s.id);
        this.mcpTools = { ...this.mcpTools, [s.id]: result.tools ?? [] };
      } catch (err) {
        this.mcpError = err.message || "Failed to list the server's tools.";
        this.mcpToolsOpenId = null;
      }
    }
  }

  _registerReset() {
    this.regForm = { ...EMPTY_REG_FORM };
  }

  async _registerSubmit(e) {
    e.preventDefault();
    const f = this.regForm;
    if (!f.name.trim() || !f.version.trim()) {
      this.error = "Name and version are required.";
      return;
    }
    let settings = {};
    if (f.default_settings.trim()) {
      try {
        const parsed = JSON.parse(f.default_settings);
        if (
          typeof parsed !== "object" || parsed === null ||
          Array.isArray(parsed)
        ) {
          throw new Error("must be a JSON object");
        }
        settings = parsed;
      } catch (err) {
        this.error = `Default settings is not valid JSON: ${err.message}`;
        return;
      }
    }
    const payload = {
      name: f.name.trim(),
      version: f.version.trim(),
      backend: f.backend,
      task_types: f.tasks,
      enabled: f.enabled,
    };
    if (f.source) payload.source = f.source;
    if (f.source === "url" && f.repository_url.trim()) {
      payload.repository_url = f.repository_url.trim();
    }
    if (f.source === "local" && f.source_path.trim()) {
      payload.source_path = f.source_path.trim();
    }
    if (f.license.trim()) payload.license = f.license.trim();
    const vram = Number(f.vram_requirement_mb);
    if (f.vram_requirement_mb !== "" && Number.isFinite(vram)) {
      payload.vram_requirement_mb = vram;
    }
    const ram = Number(f.ram_requirement_mb);
    if (f.ram_requirement_mb !== "" && Number.isFinite(ram)) {
      payload.ram_requirement_mb = ram;
    }
    const deps = f.dependencies
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (deps.length > 0) payload.dependencies = deps;
    if (f.default_settings.trim()) payload.default_settings = settings;

    this.regBusy = true;
    this.error = "";
    this.notice = null;
    try {
      const model = await api.registerModel(payload);
      this.notice = {
        kind: "ok",
        text: `"${payload.name}" registered.`,
      };
      this.showRegister = false;
      this._registerReset();
      await this._refreshRegistry({ added: true, addedModelId: model.id });
    } catch (err) {
      this.error = err.message || "Failed to register model.";
    } finally {
      this.regBusy = false;
    }
  }

  async _run(id, fn, noticeFn) {
    this.busyId = id;
    this.notice = null;
    this.error = "";
    try {
      const result = await fn(id);
      this.notice = { kind: "ok", text: noticeFn(result) };
      // Health check and verify both write to the row the card shows.
      await this._refreshRegistry();
    } catch (err) {
      this.error = err.message || "Operation failed.";
    } finally {
      this.busyId = null;
    }
  }

  async _setEnabled(m, enabled) {
    this.busyId = m.id;
    this.notice = null;
    this.error = "";
    try {
      await api.updateModel(m.id, { enabled });
      this.notice = {
        kind: "ok",
        text: `"${m.name}" ${enabled ? "enabled" : "disabled"}.`,
      };
      // Enabled models are what the task-type default pickers offer.
      await this._refreshRegistry();
    } catch (err) {
      this.error = err.message || "Failed to update model.";
    } finally {
      this.busyId = null;
    }
  }

  async _setAutoApprove(m, value) {
    this.busyId = m.id;
    this.notice = null;
    this.error = "";
    try {
      await api.updateModel(m.id, { agent_auto_approve: value });
      this.notice = {
        kind: "ok",
        text: value
          ? `"${m.name}": auto-approval ON — the copilot's model-scoped tools run without asking.`
          : `"${m.name}": auto-approval OFF — every tool call needs your approval again.`,
      };
      await this._refreshRegistry();
    } catch (err) {
      this.error = err.message || "Failed to update model.";
    } finally {
      this.busyId = null;
    }
  }

  _install(m, needsConsent) {
    this._runConfirm({ kind: "install", model: m, needsConsent });
  }

  _remove(m) {
    this._runConfirm({ kind: "remove", model: m });
  }

  _runConfirm(state) {
    this.confirmState = state;
    this.confirmBusy = false;
  }

  _confirmSpec() {
    const st = this.confirmState;
    if (!st) return null;
    if (st.kind === "install") {
      if (st.reattach) {
        return {
          title: "Model installing",
          message:
            `The download of "${st.model.name}" is running on the server. You can keep watching here, or close this tab — the install keeps running and you can pick the progress back up on the next visit.`,
          confirmLabel: "Close",
          tone: "default",
          busyLabel: "Installing…",
        };
      }
      return {
        title: "Install model",
        message: st.needsConsent
          ? `Download "${st.model.name}" from ${st.model.repository_url}?\n\nThe weights are downloaded from the network. Large models can take a long time — the download runs until it finishes.`
          : `Install "${st.model.name}"?`,
        confirmLabel: "Install",
        tone: "default",
        busyLabel: "Installing…",
      };
    }
    if (st.kind === "mcp-delete") {
      return {
        title: "Delete MCP server",
        message: `Delete "${st.server.name}"? The copilot loses its tools immediately.`,
        confirmLabel: "Delete",
        tone: "danger",
        busyLabel: "Deleting…",
      };
    }
    return {
      title: "Remove model",
      message: `Remove "${st.model.name}" and its installed files?`,
      confirmLabel: "Remove",
      tone: "danger",
      busyLabel: "Removing…",
    };
  }

  async _confirmAccept() {
    const st = this.confirmState;
    if (!st) return;
    if (st.reattach) {
      // Watching only — the install runs on the server (another tab or an
      // earlier visit). Closing stops the progress poll and dismisses the
      // dialog; the install itself keeps running.
      this._closeInstallWatch();
      this.confirmState = null;
      return;
    }
    this.confirmBusy = true;
    try {
      if (st.kind === "install") {
        await this._doInstall(st.model, st.needsConsent);
      } else if (st.kind === "mcp-delete") {
        await this._doMcpDelete(st.server);
      } else {
        await this._doRemove(st.model);
      }
      this.confirmState = null;
    } finally {
      this.confirmBusy = false;
    }
  }

  _confirmDismiss() {
    if (this.confirmBusy) return;
    this._closeInstallWatch();
    this.confirmState = null;
  }

  _closeInstallWatch() {
    this._stopInstallProgressPoll();
    this.confirmProgress = null;
  }

  async _doInstall(m, needsConsent) {
    this.busyId = m.id;
    this.notice = null;
    this.error = "";
    this.confirmProgress = { percent: null, label: "Starting…" };
    this._startInstallProgressPoll(m.id);
    try {
      const result = await api.installModel(m.id, {
        consent: needsConsent ? true : undefined,
      });
      this.notice = {
        kind: "ok",
        text: `"${m.name}" installed (file ${this._fmtBytes(result.install?.fileBytes)}).`,
      };
      await this._refreshRegistry();
    } catch (err) {
      this.error = err.message || "Failed to install model.";
    } finally {
      this._stopInstallProgressPoll();
      this.confirmProgress = null;
      this.busyId = null;
    }
  }

  _startInstallProgressPoll(modelId) {
    this._stopInstallProgressPoll();
    const tick = async () => {
      const st = this.confirmState;
      if (!st || st.kind !== "install" || st.model.id !== modelId) {
        this._stopInstallProgressPoll();
        return;
      }
      let data;
      try {
        data = await api.getModelInstallProgress(modelId);
      } catch {
        return; // transient failure — the next tick retries
      }
      if (!data?.in_progress) {
        this._stopInstallProgressPoll();
        this.confirmProgress = null;
        if (st.reattach) {
          this.confirmState = null;
          this.confirmBusy = false;
          this.notice = {
            kind: "ok",
            text: `"${st.model.name}" install finished.`,
          };
          this._refreshRegistry();
        }
        return;
      }
      this.confirmProgress = {
        percent: installProgressPercent(data),
        label: installProgressLabel(data),
      };
    };
    tick();
    this._installProgressTimer = setInterval(tick, 1000);
  }

  _stopInstallProgressPoll() {
    if (this._installProgressTimer) {
      clearInterval(this._installProgressTimer);
      this._installProgressTimer = null;
    }
  }

  async _reattachInstallProgress() {
    let entries;
    try {
      entries = (await api.listModelInstallProgress()).installs ?? [];
    } catch {
      return;
    }
    const entry = entries[0];
    if (!entry) return;
    const model = this.models.find((m) => m.id === entry.model_id);
    if (!model) return;
    this.confirmState = { kind: "install", model, needsConsent: false, reattach: true };
    this.confirmBusy = false;
    this.confirmProgress = {
      percent: installProgressPercent(entry),
      label: installProgressLabel(entry),
    };
    this._startInstallProgressPoll(model.id);
  }

  async _doRemove(m) {
    this.busyId = m.id;
    this.notice = null;
    this.error = "";
    try {
      await api.deleteModel(m.id);
      this.notice = { kind: "ok", text: `"${m.name}" removed.` };
      await this._refreshRegistry();
    } catch (err) {
      this.error = err.message || "Failed to remove model.";
    } finally {
      this.busyId = null;
    }
  }

  _renderBenchmarks(m) {
    const rows = this.benchmarks[m.id];
    if (!rows || rows.length === 0) return null;
    return html`
      <div class="bench-wrap">
        <div class="bench-head">
          <span>Benchmarks (latest runs first)</span>
        </div>
        <table class="bench-table">
          <thead>
            <tr>
              <th>Task</th>
              <th>Duration</th>
              <th>Candidates</th>
              <th>Output</th>
              <th>When</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map((r) =>
              html`
                <tr>
                  <td>${r.task_type}</td>
                  <td>${this._fmtMs(r.duration_ms)}</td>
                  <td>${r.candidate_count}</td>
                  <td>${this._fmtBytes(r.output_bytes)}</td>
                  <td>${new Date(r.benchmarked_at).toLocaleString()}</td>
                </tr>
              `
            )}
          </tbody>
        </table>
      </div>
    `;
  }

  async _runBenchmark(m) {
    this.benchBusyId = m.id;
    this.notice = null;
    this.error = "";
    try {
      const { job_id, tasks } = await api.requestModelBenchmark(m.id);
      const job = await this._waitJob(job_id);
      await this._refreshRegistry({ benchmarks: true });
      if (job.status === "succeeded") {
        this.notice = {
          kind: "ok",
          text: `"${m.name}" benchmark finished: ${tasks.length} task(s), ` +
            `${job.candidate_count} candidate(s).`,
        };
      } else {
        this.error = `"${m.name}" benchmark ${job.status}: ` +
          `${job.error_text || "unknown error"}`;
      }
    } catch (err) {
      this.error = err.message || "Failed to run benchmark.";
    } finally {
      this.benchBusyId = null;
    }
  }

  async _waitJob(jobId) {
    const start = Date.now();
    for (;;) {
      const job = await api.getJob(jobId);
      if (["succeeded", "failed", "cancelled"].includes(job.status)) {
        return job;
      }
      if (Date.now() - start > 10 * 60 * 1000) {
        throw new Error("benchmark timed out");
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  _benchmarkableTasks(m) {
    return BENCHMARKABLE_TASKS.filter((t) => (m.task_types || []).includes(t));
  }

  _healthLabel(m) {
    if (!m.health_checked_at) return "never checked";
    return m.health_status === "ok" ? "healthy" : "unhealthy";
  }

  _healthClass(m) {
    if (!m.health_checked_at) return "health-unknown";
    return m.health_status === "ok" ? "health-ok" : "health-error";
  }

  _fmtMb(mb) {
    if (mb === null || mb === undefined) return "unknown";
    return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`;
  }

  _fmtBytes(bytes) {
    if (bytes === null || bytes === undefined) return "unknown size";
    if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    return `${Math.ceil(bytes / 1024)} KB`;
  }

  _fmtMs(ms) {
    if (ms >= 60000) return `${(ms / 60000).toFixed(1)} min`;
    if (ms >= 1000) return `${(ms / 1000).toFixed(1)} s`;
    return `${ms} ms`;
  }
}

customElements.define("model-manager", ModelManager);

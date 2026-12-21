import { css, html, LitElement } from "lit";
import { api } from "../api.js";

/**
 * reference-pack-select — one-shot pack selection for the generation
 * surfaces that have no reference picker to expand packs into (issue #219
 * work item 5, D-0014): scene/shot generate + batch, storyboard panel
 * preview, audio dialog. The chosen pack rides the next generate call as
 * `pack_id`; the server expands it (dedupe, roles, ordering — D-0008),
 * and packs attached to the object flow separately through
 * reference-pack-attach.
 *
 * Controlled: the host owns the selection ("" = none) and only adds
 * `pack_id` to its payload when set, so the empty state is byte-for-byte
 * the pre-pack request (the issue's zero-behavior-change criterion).
 *
 * Events: "pack-select" → detail = { packId: string | null }
 */
export class ReferencePackSelect extends LitElement {
  static styles = css`
    .select-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .select-field label {
      font-size: 12px;
      color: var(--color-text-muted);
    }

    select {
      padding: 7px 10px;
      background-color: var(--color-surface);
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      color: var(--color-text);
      font-size: 13px;
      font-family: inherit;
      max-width: 340px;
    }

    .hint {
      font-size: 11px;
      color: var(--color-text-muted);
    }

    .error {
      font-size: 12px;
      color: var(--color-error);
    }
  `;

  static properties = {
    projectId: {},
    value: {},
    busy: {},
    label: {},
    packs: { state: true },
    loading: { state: true },
    error: { state: true },
  };

  constructor() {
    super();
    this.projectId = null;
    this.value = "";
    this.busy = false;
    this.label = "Reference pack for this run";
    this.packs = [];
    this.loading = false;
    this.error = "";
    this._loadedFor = Symbol("unloaded");
  }

  firstUpdated() {
    this._load();
  }

  willUpdate(changed) {
    if (changed.has("projectId") && this.projectId !== this._loadedFor) {
      this._load();
    }
  }

  async _load() {
    this._loadedFor = this.projectId;
    this.loading = true;
    this.error = "";
    try {
      // ?project= includes the project's packs + global (D-0008 decision 1).
      this.packs = await api.listReferencePacks(
        this.projectId ? { project: this.projectId } : {},
      );
    } catch (err) {
      this.error = err.message || "Could not load reference packs";
      this.packs = [];
    } finally {
      this.loading = false;
    }
  }

  _onChange(e) {
    const packId = e.target.value;
    this.dispatchEvent(
      new CustomEvent("pack-select", {
        detail: { packId: packId === "" ? null : packId },
        bubbles: true,
      }),
    );
  }

  render() {
    return html`
      <div class="select-field">
        <label>${this.label}</label>
        <select ?disabled=${this.busy || this.loading} .value=${this.value ?? ""}
          @change=${this._onChange}>
          <option value="">None (attached packs only)</option>
          ${this.packs.map(
            (pack) =>
              html`
                <option value=${pack.id}>
                  ${pack.display_name} (@${pack.unique_slug}${pack.project_id
                    ? " · project"
                    : " · global"})
                </option>
              `,
          )}
        </select>
        <span class="hint">
          Expands into this run only; attached packs apply to every run.
        </span>
        ${this.error ? html`<div class="error">${this.error}</div>` : ""}
      </div>
    `;
  }
}

customElements.define("reference-pack-select", ReferencePackSelect);

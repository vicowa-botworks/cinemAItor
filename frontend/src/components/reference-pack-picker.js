import { css, html, LitElement } from "lit";
import { api } from "../api.js";

/**
 * reference-pack-picker — the pack list on a generation surface (issue
 * #219 work item 2). Lists the reference packs readable in the current
 * scope (the `?project=` filter includes the project's packs + global —
 * D-0008 decision 1). "Use" fetches the pack's items and hands them to
 * the host, which merges them into its reference selection: the picker
 * itself never touches the selection and never enforces the reference
 * cap — expansion dedupes by asset id and the over-cap warning belongs
 * to the selection UI (D-0008 decisions 3/5).
 *
 * Events: "pack-expand" → detail = { pack, items } — items are the
 * backend pack-item details in position order.
 */
export class ReferencePackPicker extends LitElement {
  static styles = css`
    .pack-picker {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin-bottom: 12px;
    }

    .pack-picker label {
      font-size: 12px;
      color: var(--color-text-muted);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    .pack-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      padding: 6px 10px;
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      background-color: var(--color-surface);
    }

    .pack-name {
      font-size: 13px;
      font-weight: 500;
      color: var(--color-text);
    }

    .pack-slug {
      font-size: 11px;
      color: var(--color-text-muted);
    }

    .chip {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 10px;
      background-color: var(--color-surface-hover);
      color: var(--color-text-muted);
    }

    .btn-small {
      margin-left: auto;
      padding: 4px 12px;
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      background-color: var(--color-surface-hover);
      color: var(--color-text);
      font-size: 12px;
      cursor: pointer;
    }

    .btn-small:hover {
      border-color: var(--color-primary);
    }

    .btn-small:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    .hint {
      font-size: 12px;
      color: var(--color-text-muted);
    }

    .error {
      font-size: 12px;
      color: var(--color-error);
    }
  `;

  static properties = {
    projectId: {},
    packs: { state: true },
    loading: { state: true },
    error: { state: true },
    busyPackId: { state: true },
  };

  constructor() {
    super();
    this.projectId = null;
    this.packs = [];
    this.loading = false;
    this.error = "";
    this.busyPackId = null;
    this._loadedFor = Symbol("unloaded");
  }

  firstUpdated() {
    this._load();
  }

  willUpdate(changed) {
    // The host's scope choice can change while the picker stays mounted
    // (global page: scope global ↔ project); reload the readable set.
    if (changed.has("projectId") && this.projectId !== this._loadedFor) {
      this._load();
    }
  }

  async _load() {
    this._loadedFor = this.projectId;
    this.loading = true;
    this.error = "";
    try {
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

  async _expand(pack) {
    this.busyPackId = pack.id;
    this.error = "";
    try {
      const detail = await api.getReferencePack(pack.id);
      this.dispatchEvent(
        new CustomEvent("pack-expand", {
          detail: { pack, items: detail?.items ?? [] },
          bubbles: true,
        }),
      );
    } catch (err) {
      this.error = err.message || "Could not expand the pack";
    } finally {
      this.busyPackId = null;
    }
  }

  render() {
    return html`
      <div class="pack-picker">
        <label>Reference packs</label>
        ${this.loading
          ? html`<div class="hint">Loading packs...</div>`
          : this.packs.length === 0
          ? html`
            <div class="hint">
              No reference packs available — create one on the Assets page
              (Reference packs).
            </div>
          `
          : this.packs.map(
            (p) =>
              html`
                <div class="pack-row">
                  <span class="pack-name">${p.display_name}</span>
                  <span class="pack-slug">@${p.unique_slug}</span>
                  <span class="chip">${p.project_id ? "project" : "global"}</span>
                  <button
                    type="button"
                    class="btn-small"
                    ?disabled=${this.busyPackId !== null}
                    @click=${() => this._expand(p)}>
                    ${this.busyPackId === p.id ? "Adding..." : "Use"}
                  </button>
                </div>
              `,
          )}
        ${this.error ? html`<div class="error">${this.error}</div>` : ""}
      </div>
    `;
  }
}

customElements.define("reference-pack-picker", ReferencePackPicker);

import { css, html, LitElement } from "lit";
import { api } from "../api.js";

/**
 * reference-pack-attach — chips for the currently attached packs plus a
 * toggle list of every pack readable in the host's scope (issue #219 work
 * item 5; D-0008). Shared by the three creative-object attach surfaces:
 * scene-detail (scenes + shots) and storyboard-detail (panels).
 *
 * Controlled: the host owns the attached ids (the backend view field
 * `reference_pack_ids`) and persists them through its own update
 * endpoint; every toggle emits "packs-change" with the complete new id
 * list. Chips derive from the `attached` property, so a failed host save
 * (keep the old property) reverts the chips automatically — the component
 * never persists anything itself.
 *
 * Events: "packs-change" → detail = { packIds, changed: { pack, attached } }
 */
export class ReferencePackAttach extends LitElement {
  static styles = css`
    .attach {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .attach-label {
      font-size: 11px;
      color: var(--color-text-muted);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    .chips {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }

    .chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      padding: 3px 10px;
      border-radius: 12px;
      background-color: var(--color-surface-hover);
      border: 1px solid var(--color-border);
      color: var(--color-text);
    }

    .chip button {
      border: none;
      background: none;
      color: var(--color-text-muted);
      cursor: pointer;
      font-size: 13px;
      line-height: 1;
      padding: 0;
    }

    .chip button:hover {
      color: var(--color-error);
    }

    .pack-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      padding: 5px 10px;
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      background-color: var(--color-surface);
      font-size: 13px;
    }

    .pack-name {
      font-weight: 500;
      color: var(--color-text);
    }

    .pack-slug {
      font-size: 11px;
      color: var(--color-text-muted);
    }

    .scope-chip {
      font-size: 10px;
      padding: 1px 7px;
      border-radius: 9px;
      background-color: var(--color-surface-hover);
      color: var(--color-text-muted);
    }

    .btn-small {
      margin-left: auto;
      padding: 3px 10px;
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      background-color: var(--color-surface-hover);
      color: var(--color-text);
      font-size: 12px;
      cursor: pointer;
    }

    .btn-small:hover:not(:disabled) {
      border-color: var(--color-primary);
    }

    .btn-small:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    .btn-attached {
      border-color: var(--color-primary);
      color: var(--color-primary);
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
    // Host-owned attached pack ids (observed so the host's re-render
    // after a save — or a revert after a failure — updates the chips).
    attached: {},
    busy: {},
    label: {},
    packs: { state: true },
    loading: { state: true },
    error: { state: true },
  };

  constructor() {
    super();
    this.projectId = null;
    this.attached = [];
    this.busy = false;
    this.label = "Reference packs";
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
      // The ?project= filter includes the project's packs + global
      // (D-0008 decision 1).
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

  _packById(id) {
    return this.packs.find((p) => p.id === id);
  }

  _togglePack(pack) {
    const isAttached = (this.attached ?? []).includes(pack.id);
    const packIds = isAttached
      ? this.attached.filter((id) => id !== pack.id)
      : [...this.attached, pack.id];
    this.dispatchEvent(
      new CustomEvent("packs-change", {
        detail: { packIds, changed: { pack, attached: !isAttached } },
        bubbles: true,
      }),
    );
  }

  render() {
    const attached = this.attached ?? [];
    return html`
      <div class="attach">
        <div class="attach-label">${this.label}</div>
        ${attached.length > 0
          ? html`
            <div class="chips">
              ${attached.map(
                (id) => {
                  const pack = this._packById(id);
                  return html`
                    <span class="chip">
                      ${pack ? `@${pack.unique_slug}` : id}
                      <button type="button" title="Detach"
                        ?disabled=${this.busy}
                        @click=${() => pack && this._togglePack(pack)}>×</button>
                    </span>
                  `;
                },
              )}
            </div>
          `
          : ""}
        ${this.loading
          ? html`<div class="hint">Loading packs...</div>`
          : this.packs.length === 0
          ? html`
            <div class="hint">
              No reference packs available in this scope.
            </div>
          `
          : this.packs.map(
            (pack) => {
              const isAttached = attached.includes(pack.id);
              return html`
                <div class="pack-row">
                  <span class="pack-name">${pack.display_name}</span>
                  <span class="pack-slug">@${pack.unique_slug}</span>
                  <span class="scope-chip">${pack.project_id ? "project" : "global"}</span>
                  <button type="button" class="btn-small ${isAttached ? "btn-attached" : ""}"
                    ?disabled=${this.busy}
                    @click=${() => this._togglePack(pack)}>
                    ${isAttached ? "Detach" : "Attach"}
                  </button>
                </div>
              `;
            },
          )}
        ${this.error ? html`<div class="error">${this.error}</div>` : ""}
      </div>
    `;
  }
}

customElements.define("reference-pack-attach", ReferencePackAttach);

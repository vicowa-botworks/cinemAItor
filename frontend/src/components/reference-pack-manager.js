import { css, html, LitElement } from "lit";
import { api } from "../api.js";
import "./confirm-dialog.js";
import "./asset-reference-picker.js";
import { isImageAssetType } from "./asset-generation.js";

/**
 * reference-pack-manager — the reference-pack management UI hosted as a
 * panel on the Assets page (issue #219 work item 3; D-0008/D-0013). Lists
 * every pack readable by the caller, creates global or project packs,
 * edits name/description, and manages items (add with role + alias through
 * the shared asset-reference-picker, reorder, remove, lazy image
 * thumbnails) inside the expanded pack.
 *
 * Mutation gating follows the assets pattern (measured precedent:
 * asset-detail gates nothing client-side and surfaces backend errors):
 * controls show for every readable pack and refusals (403 rank, 409
 * slug/alias conflicts) render inline — the client cannot know project
 * permission ranks anyway. One rule is pre-validated locally because the
 * backend contract is unambiguous: pack items require a role
 * (POST /reference-packs/:id/items 400s without one), so "Add to pack"
 * refuses until every draft entry carries one. Alias uniqueness stays
 * server-enforced (D-0008 decision 6) and surfaces as the backend's
 * message.
 */
export class ReferencePackManager extends LitElement {
  static styles = css`
    .manager {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .manager-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }

    .manager-count {
      font-size: 13px;
      color: var(--color-text-muted);
    }

    .btn {
      padding: 8px 16px;
      border: none;
      border-radius: var(--radius);
      font-size: 13px;
      cursor: pointer;
      font-weight: 500;
      background-color: var(--color-primary);
      color: white;
    }

    .btn:hover {
      background-color: var(--color-primary-hover);
    }

    .btn:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    .btn-secondary {
      background-color: var(--color-surface-hover);
      color: var(--color-text);
      border: 1px solid var(--color-border);
    }

    .btn-small {
      padding: 4px 10px;
      font-size: 12px;
    }

    .btn-danger {
      background-color: var(--color-error);
    }

    .form {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 14px;
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      background-color: var(--color-surface-hover);
    }

    .form label {
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 12px;
      color: var(--color-text-muted);
    }

    .form input,
    .form select,
    .form textarea {
      padding: 7px 10px;
      background-color: var(--color-surface);
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      color: var(--color-text);
      font-size: 13px;
      font-family: inherit;
    }

    .form-row {
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
    }

    .form-row label {
      flex: 1;
      min-width: 180px;
    }

    .form-actions {
      display: flex;
      gap: 10px;
    }

    .pack-row {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      padding: 10px 12px;
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      background-color: var(--color-surface);
    }

    .pack-name {
      font-size: 14px;
      font-weight: 600;
      color: var(--color-text);
    }

    .pack-slug {
      font-size: 12px;
      color: var(--color-text-muted);
    }

    .chip {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 10px;
      background-color: var(--color-surface-hover);
      color: var(--color-text-muted);
    }

    .pack-desc {
      font-size: 12px;
      color: var(--color-text-muted);
      flex-basis: 100%;
    }

    .pack-actions {
      margin-left: auto;
      display: flex;
      gap: 6px;
    }

    .detail {
      padding: 12px;
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      background-color: var(--color-surface-hover);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .item-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      padding: 6px 8px;
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      background-color: var(--color-surface);
      font-size: 13px;
    }

    .item-pos {
      font-size: 11px;
      color: var(--color-text-muted);
      min-width: 20px;
    }

    .item-thumb {
      width: 34px;
      height: 34px;
      border-radius: 4px;
      overflow: hidden;
      background-color: var(--color-surface-hover);
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }

    .item-thumb img {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }

    .item-role {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 10px;
      background-color: var(--color-surface-hover);
      color: var(--color-text-muted);
    }

    .item-alias {
      font-size: 12px;
      color: var(--color-text);
    }

    .hint {
      font-size: 12px;
      color: var(--color-text-muted);
    }

    .error {
      color: var(--color-error);
      font-size: 13px;
    }

    .empty {
      border: 1px dashed var(--color-border);
      border-radius: var(--radius);
      padding: 24px;
      text-align: center;
      color: var(--color-text-muted);
      font-size: 13px;
    }
  `;

  static properties = {
    projectId: {},
    packs: { state: true },
    loading: { state: true },
    error: { state: true },
    creating: { state: true },
    cName: { state: true },
    cSlug: { state: true },
    cDesc: { state: true },
    cProject: { state: true },
    projects: { state: true },
    editingId: { state: true },
    eName: { state: true },
    eDesc: { state: true },
    detailId: { state: true },
    detail: { state: true },
    detailLoading: { state: true },
    itemDraft: { state: true },
    addingItems: { state: true },
    busy: { state: true },
    deleteTarget: { state: true },
  };

  constructor() {
    super();
    this.projectId = null;
    this.packs = [];
    this.loading = false;
    this.error = "";
    this.creating = false;
    this.cName = "";
    this.cSlug = "";
    this.cDesc = "";
    this.cProject = "";
    this.projects = [];
    this.editingId = null;
    this.eName = "";
    this.eDesc = "";
    this.detailId = null;
    this.detail = null;
    this.detailLoading = false;
    this.itemDraft = [];
    this.addingItems = false;
    this.busy = false;
    this.deleteTarget = null;
    this._thumbs = new Map();
  }

  connectedCallback() {
    super.connectedCallback?.();
    this._load();
  }

  disconnectedCallback() {
    super.disconnectedCallback?.();
    this._revokeThumbs();
  }

  _revokeThumbs() {
    for (const url of this._thumbs.values()) {
      if (url) URL.revokeObjectURL(url);
    }
    this._thumbs = new Map();
  }

  // Lazy blob preview per item, mirroring asset-reference-picker's
  // _ensureThumb (image kinds only, cached, revoked on disconnect).
  async _ensureThumb(asset) {
    if (!asset?.id) return null;
    const cached = this._thumbs.get(asset.id);
    if (cached !== undefined) return cached;
    let url = null;
    if (isImageAssetType(asset.asset_type)) {
      try {
        const media = await api.getAssetPreviewUrl(asset.id);
        url = media.type?.startsWith("image/") ? media.url : null;
      } catch {
        url = null;
      }
    }
    this._thumbs.set(asset.id, url);
    return url;
  }

  async _load() {
    this.loading = true;
    this.error = "";
    try {
      this.packs = await api.listReferencePacks();
    } catch (err) {
      this.error = err.message || "Failed to load reference packs";
      this.packs = [];
    } finally {
      this.loading = false;
    }
  }

  // --- create ---

  async _startCreate() {
    this.creating = true;
    this.error = "";
    this.cName = "";
    this.cSlug = "";
    this.cDesc = "";
    this.cProject = this.projectId ?? "";
    if (this.projects.length === 0) {
      try {
        this.projects = await api.listProjects();
      } catch {
        // The select stays with the global option; the backend still
        // validates the chosen project on submit.
      }
    }
  }

  async _submitCreate() {
    this.busy = true;
    this.error = "";
    try {
      const body = {
        unique_slug: this.cSlug.trim(),
        display_name: this.cName.trim(),
      };
      if (this.cDesc.trim()) body.description = this.cDesc.trim();
      if (this.cProject) body.project_id = this.cProject;
      await api.createReferencePack(body);
      this.creating = false;
      await this._load();
    } catch (err) {
      this.error = err.message || "Could not create the pack";
    } finally {
      this.busy = false;
    }
  }

  // --- edit ---

  _startEdit(pack) {
    this.editingId = pack.id;
    this.eName = pack.display_name;
    this.eDesc = pack.description ?? "";
    this.error = "";
  }

  async _submitEdit(pack) {
    this.busy = true;
    this.error = "";
    try {
      const body = { display_name: this.eName.trim() };
      if (this.eDesc.trim()) {
        body.description = this.eDesc.trim();
      } else {
        body.description = null;
      }
      await api.updateReferencePack(pack.id, body);
      this.editingId = null;
      await this._load();
      if (this.detailId === pack.id) await this._loadDetail(pack.id);
    } catch (err) {
      this.error = err.message || "Could not update the pack";
    } finally {
      this.busy = false;
    }
  }

  // --- delete (confirm-dialog, danger tone) ---

  _requestDelete(pack) {
    this.deleteTarget = pack;
  }

  async _confirmDelete() {
    const pack = this.deleteTarget;
    if (!pack) return;
    this.busy = true;
    this.error = "";
    try {
      await api.deleteReferencePack(pack.id);
      this.deleteTarget = null;
      if (this.detailId === pack.id) {
        this.detailId = null;
        this.detail = null;
      }
      await this._load();
    } catch (err) {
      this.deleteTarget = null;
      this.error = err.message || "Could not delete the pack";
    } finally {
      this.busy = false;
    }
  }

  // --- items ---

  async _toggleDetail(pack) {
    this.error = "";
    if (this.detailId === pack.id) {
      this.detailId = null;
      this.detail = null;
      return;
    }
    this.detailId = pack.id;
    this.itemDraft = [];
    await this._loadDetail(pack.id);
  }

  async _loadDetail(packId) {
    this.detailLoading = true;
    try {
      const detail = await api.getReferencePack(packId);
      if (!this.isConnected || this.detailId !== packId) return;
      // Thumbnails load before the detail renders (the picker's
      // precedent): the thumbs Map is not reactive, and pack item lists
      // are short. Cached across pack switches; revoked on disconnect.
      for (const it of detail.items ?? []) {
        if (!this.isConnected || this.detailId !== packId) return;
        await this._ensureThumb(it.asset);
      }
      this.detail = detail;
    } catch (err) {
      this.error = err.message || "Could not load the pack's items";
      if (this.detailId === packId) {
        this.detailId = null;
        this.detail = null;
      }
    } finally {
      this.detailLoading = false;
    }
  }

  _onItemDraftChange(e) {
    this.itemDraft = e.detail?.references ?? [];
  }

  // Pack items require a role (the backend 400s without one), so the add
  // refuses until every draft entry carries one — the only local gate;
  // alias uniqueness stays server-enforced (D-0008 decision 6).
  get _draftMissingRole() {
    return this.itemDraft.some((ref) => !ref.role);
  }

  async _addItems() {
    const packId = this.detailId;
    if (!packId || this.itemDraft.length === 0) return;
    this.addingItems = true;
    this.error = "";
    try {
      for (const ref of this.itemDraft) {
        const body = { asset_id: ref.asset_id };
        if (ref.role) body.role = ref.role;
        if (ref.alias) body.alias = ref.alias;
        await api.addReferencePackItem(packId, body);
      }
      this.itemDraft = [];
      await this._loadDetail(packId);
    } catch (err) {
      // Partial adds may have landed before the failure (e.g. an alias
      // conflict mid-batch) — refresh so the list shows the real state,
      // then intersect the draft against the refreshed items: the pack
      // carries no unique constraint on (pack_id, asset_id), so a retry
      // must not re-POST entries that already landed. What stays in the
      // draft is exactly the entries that failed or were never attempted.
      this.error = err.message || "Could not add the items";
      try {
        await this._loadDetail(packId);
        const landed = new Set(
          (this.detail?.items ?? []).map((item) => item.asset_id),
        );
        this.itemDraft = this.itemDraft.filter(
          (ref) => !landed.has(ref.asset_id),
        );
      } catch {
        // The refresh itself failed — keep the draft as-is rather than
        // guess what landed.
      }
    } finally {
      this.addingItems = false;
    }
  }

  async _moveItem(item, dir) {
    const items = this.detail?.items ?? [];
    const index = items.findIndex((i) => i.id === item.id);
    const target = items[index + dir];
    if (!target || !this.detail) return;
    this.busy = true;
    this.error = "";
    try {
      // Absolute target position = the neighbour's; the backend swaps on
      // clash, which is exactly an up/down move (gaps in positions are
      // tolerated — we key off the neighbour, not index+1). The reorder
      // response carries bare item rows (no asset join), so it is never
      // rendered: the detail reloads through the same item-details path
      // GET uses, keeping the thumbnails/slugs the rows render from
      // item.asset intact.
      await api.reorderReferencePackItem(
        this.detail.id,
        item.id,
        target.position,
      );
      await this._loadDetail(this.detail.id);
    } catch (err) {
      this.error = err.message || "Could not reorder the item";
    } finally {
      this.busy = false;
    }
  }

  async _removeItem(item) {
    if (!this.detail) return;
    this.busy = true;
    this.error = "";
    try {
      await api.removeReferencePackItem(this.detail.id, item.id);
      await this._loadDetail(this.detail.id);
    } catch (err) {
      this.error = err.message || "Could not remove the item";
    } finally {
      this.busy = false;
    }
  }

  // --- render ---

  _renderCreateForm() {
    return html`
      <div class="form">
        <div class="form-row">
          <label>
            Name
            <input type="text" .value=${this.cName}
              @input=${(e) => {
                this.cName = e.target.value;
              }} placeholder="Hero reference set" />
          </label>
          <label>
            Slug
            <input type="text" .value=${this.cSlug}
              @input=${(e) => {
                this.cSlug = e.target.value;
              }} placeholder="hero_refs" />
            <span class="hint">lowercase letters, digits, underscore</span>
          </label>
        </div>
        <label>
          Description (optional)
          <input type="text" .value=${this.cDesc}
            @input=${(e) => {
              this.cDesc = e.target.value;
            }} />
        </label>
        <label>
          Scope
          <select .value=${this.cProject}
            @change=${(e) => {
              this.cProject = e.target.value;
            }}>
            <option value="">Global (visible to everyone)</option>
            ${this.projects.map(
              (p) => html`<option value=${p.id}>${p.display_name}</option>`,
            )}
          </select>
        </label>
        <div class="form-actions">
          <button class="btn" ?disabled=${this.busy}
            @click=${this._submitCreate}>Create pack</button>
          <button class="btn btn-secondary" ?disabled=${this.busy}
            @click=${() => {
              this.creating = false;
            }}>Cancel</button>
        </div>
      </div>
    `;
  }

  _renderEditForm(pack) {
    return html`
      <div class="form">
        <div class="form-row">
          <label>
            Name
            <input type="text" .value=${this.eName}
              @input=${(e) => {
                this.eName = e.target.value;
              }} />
          </label>
          <label>
            Description
            <input type="text" .value=${this.eDesc}
              @input=${(e) => {
                this.eDesc = e.target.value;
              }} />
          </label>
        </div>
        <div class="form-actions">
          <button class="btn" ?disabled=${this.busy}
            @click=${() => this._submitEdit(pack)}>Save</button>
          <button class="btn btn-secondary" ?disabled=${this.busy}
            @click=${() => {
              this.editingId = null;
            }}>Cancel</button>
        </div>
      </div>
    `;
  }

  _renderDetail() {
    if (this.detailLoading) {
      return html`<div class="detail"><span class="hint">Loading items...</span></div>`;
    }
    if (!this.detail) return html``;
    const items = this.detail.items ?? [];
    return html`
      <div class="detail">
        <strong class="pack-name">Items in @${this.detail.unique_slug}</strong>
        ${this.error ? html`<div class="error">${this.error}</div>` : ""}
        ${items.length === 0
          ? html`<div class="hint">No items yet — add assets below.</div>`
          : items.map((item, index) => {
            const asset = item.asset ?? {};
            return html`
              <div class="item-row">
                <span class="item-pos">${index + 1}.</span>
                <span class="item-thumb">
                  ${this._thumbs.get(asset.id)
                    ? html`
                      <img src=${this._thumbs.get(asset.id)}
                        alt=${asset.display_name ?? ""} />
                    `
                    : ""}
                </span>
                <span>@${asset.unique_slug ?? item.asset_id}</span>
                <span class="hint">${asset.display_name ?? ""}</span>
                <span class="item-role">${item.role}</span>
                ${item.alias
                  ? html`<span class="item-alias">alias: ${item.alias}</span>`
                  : ""}
                <span class="pack-actions">
                  <button class="btn btn-secondary btn-small" title="Move up"
                    ?disabled=${this.busy || index === 0}
                    @click=${() => this._moveItem(item, -1)}>↑</button>
                  <button class="btn btn-secondary btn-small" title="Move down"
                    ?disabled=${this.busy || index === items.length - 1}
                    @click=${() => this._moveItem(item, 1)}>↓</button>
                  <button class="btn btn-secondary btn-small btn-danger" title="Remove"
                    ?disabled=${this.busy}
                    @click=${() => this._removeItem(item)}>Remove</button>
                </span>
              </div>
            `;
          })}
        <asset-reference-picker .selected=${this.itemDraft}
          @change=${this._onItemDraftChange}></asset-reference-picker>
        <div class="form-actions">
          <button class="btn"
            ?disabled=${this.addingItems || this.itemDraft.length === 0}
            title=${this._draftMissingRole
              ? "Set a role for every asset — pack items require one"
              : ""}
            @click=${this._addItems}>
            ${this.addingItems
              ? "Adding..."
              : `Add ${this.itemDraft.length} to pack`}
          </button>
        </div>
        ${this._draftMissingRole && this.itemDraft.length > 0
          ? html`
            <div class="hint">
              Every asset needs a role before it can join the pack.
            </div>
          `
          : ""}
      </div>
    `;
  }

  render() {
    return html`
      <div class="manager">
        <div class="manager-header">
          <div>
            <span class="manager-count">
              ${this.loading
                ? "Loading packs..."
                : `${this.packs.length} reference pack${
                  this.packs.length === 1 ? "" : "s"
                }`}
            </span>
          </div>
          <button class="btn" @click=${this._startCreate}>New pack</button>
        </div>
        ${this.error ? html`<div class="error">${this.error}</div>` : ""}
        ${this.creating ? this._renderCreateForm() : ""}
        ${!this.loading && this.packs.length === 0 && !this.creating
          ? html`
            <div class="empty">
              No reference packs yet — a pack is a named set of assets with
              roles and aliases, ready to expand into any generation.
            </div>
          `
          : ""}
        ${this.packs.map(
          (pack) =>
            html`
              <div>
                <div class="pack-row">
                  <span class="pack-name">${pack.display_name}</span>
                  <span class="pack-slug">@${pack.unique_slug}</span>
                  <span class="chip">${pack.project_id
                    ? "project"
                    : "global"}</span>
                  ${pack.description
                    ? html`<span class="pack-desc">${pack.description}</span>`
                    : ""}
                  <span class="pack-actions">
                    <button class="btn btn-secondary btn-small"
                      @click=${() => this._toggleDetail(pack)}>
                      ${this.detailId === pack.id ? "Hide items" : "Items"}
                    </button>
                    <button class="btn btn-secondary btn-small"
                      @click=${() => this._startEdit(pack)}>Edit</button>
                    <button class="btn btn-secondary btn-small btn-danger"
                      @click=${() => this._requestDelete(pack)}>Delete</button>
                  </span>
                </div>
                ${this.editingId === pack.id ? this._renderEditForm(pack) : ""}
              </div>
            `,
        )}
        ${this.detailId &&
            (this.detailLoading || this.detail?.id === this.detailId)
          ? this._renderDetail()
          : ""}
        <confirm-dialog
          .open=${this.deleteTarget !== null}
          .busy=${this.busy}
          tone="danger"
          title="Delete reference pack"
          .message=${this.deleteTarget
            ? `Delete "@${this.deleteTarget.unique_slug}"? Assets stay in the library; only the pack and its item rows go away. Scenes, shots and panels that attach it keep the reference until it is detached there — their chips then show as unavailable.`
            : ""}
          confirmLabel="Delete"
          busyLabel="Deleting…"
          @confirm=${this._confirmDelete}
          @cancel=${() => {
            this.deleteTarget = null;
          }}></confirm-dialog>
      </div>
    `;
  }
}

customElements.define("reference-pack-manager", ReferencePackManager);

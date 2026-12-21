import { css, html, LitElement } from "lit";
import { api } from "../api.js";
import {
  MAX_REFERENCES,
  overflowWarning,
  REFERENCE_ROLES,
} from "../reference-packs.js";
import {
  AUDIO_ASSET_TYPES,
  IMAGE_ASSET_TYPES,
  isImageAssetType,
  VIDEO_ASSET_TYPES,
} from "./asset-generation.js";

/**
 * Pick existing image/video/audio assets to attach as generation references.
 * Audio assets are offered only for video-kind generation (the models that
 * accept audio references, e.g. MiniMax H3's ref_audios). Selections use the
 * ACTIVE version of each asset (the backend default).
 *
 * Each selection carries an optional role + alias (D-0008): the chip shows
 * the asset with a role picker and an alias field, both forwarded with the
 * reference. The alias persists as the pack item's alias when this picker
 * feeds the pack manager (D-0008 decision 6); on generate surfaces the
 * payload carries it forward but the routes' parser does not read it yet —
 * deliberate forward-compat with the #220 label manifest, not a defect
 * (D-0018). Above MAX_REFERENCES the picker warns but never blocks
 * (D-0008 decision 5 / D-0012 — warn-and-allow).
 *
 * Events: "change" → detail.references = [{ asset_id, role?, alias? }]
 */
export class AssetReferencePicker extends LitElement {
  static styles = css`
    .picker {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }

    .chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      padding: 3px 10px;
      border-radius: 12px;
      background-color: var(--color-surface-hover);
      color: var(--color-text);
      border: 1px solid var(--color-border);
    }

    .chip button {
      border: none;
      background: none;
      color: var(--color-text-muted);
      cursor: pointer;
      font-size: 14px;
      line-height: 1;
      padding: 0;
    }

    .chip button:hover {
      color: var(--color-error);
    }

    .chip select,
    .chip input {
      font-size: 11px;
      padding: 1px 4px;
      border: 1px solid var(--color-border);
      border-radius: 4px;
      background-color: var(--color-surface);
      color: var(--color-text);
      max-width: 130px;
    }

    .chip input {
      width: 80px;
    }

    .list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
      gap: 10px;
      max-height: 300px;
      overflow-y: auto;
    }

    .row {
      display: flex;
      gap: 8px;
      align-items: center;
      padding: 6px;
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      background-color: var(--color-surface);
      cursor: pointer;
    }

    .row:hover {
      border-color: var(--color-primary);
    }

    .row.selected {
      border-color: var(--color-primary);
      background-color: var(--color-surface-hover);
    }

    .thumb {
      width: 42px;
      height: 42px;
      flex: none;
      border-radius: calc(var(--radius) - 2px);
      overflow: hidden;
      background: var(--color-surface-hover);
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--color-text-muted);
    }

    .thumb img {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }

    .thumb svg {
      width: 20px;
      height: 20px;
      opacity: 0.5;
    }

    .row-info {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }

    .row-name {
      font-size: 13px;
      font-weight: 500;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .row-slug {
      font-size: 11px;
      color: var(--color-text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .hint {
      font-size: 12px;
      color: var(--color-text-muted);
    }

    .error {
      color: var(--color-error);
      font-size: 13px;
    }

    .warning {
      color: var(--color-warning);
      font-size: 12px;
    }
  `;

  static properties = {
    kind: {},
    excludeAssetId: {},
    selected: { state: true },
    loading: { state: true },
    error: { state: true },
    _candidates: { state: true },
  };

  constructor() {
    super();
    this.kind = null; // "image" | "video" | null (any media)
    this.excludeAssetId = null;
    this.selected = [];
    this.loading = false;
    this.error = "";
    this._candidates = [];
    this._thumbs = new Map();
    // Labels for selected assets that are not in the candidate list (e.g.
    // injected by a reference-pack expansion): id → "@slug".
    this._labels = new Map();
    this._labelRequests = new Set();
  }

  disconnectedCallback() {
    super.disconnectedCallback?.();
    for (const url of this._thumbs.values()) {
      if (url) URL.revokeObjectURL(url);
    }
    this._thumbs = new Map();
  }

  firstUpdated() {
    this._load();
  }

  _candidateTypes() {
    if (this.kind === "image") return IMAGE_ASSET_TYPES;
    if (this.kind === "video") {
      return [...IMAGE_ASSET_TYPES, ...VIDEO_ASSET_TYPES, ...AUDIO_ASSET_TYPES];
    }
    return [
      ...IMAGE_ASSET_TYPES,
      ...VIDEO_ASSET_TYPES,
      ...AUDIO_ASSET_TYPES,
    ];
  }

  async _load() {
    this.loading = true;
    this.error = "";
    try {
      const assets = await api.listAssets({ limit: 200 });
      const types = this._candidateTypes();
      this._candidates = (assets ?? []).filter(
        (a) =>
          types.includes(a.asset_type) &&
          a.active_version_id &&
          a.id !== this.excludeAssetId,
      );
      for (const a of this._candidates) {
        if (!this.isConnected) break;
        await this._ensureThumb(a);
      }
    } catch (err) {
      this.error = err.message || "Could not load assets";
    } finally {
      this.loading = false;
    }
  }

  _isSelected(assetId) {
    return this.selected.some((r) => r.asset_id === assetId);
  }

  async _ensureThumb(asset) {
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

  _toggle(asset) {
    if (this._isSelected(asset.id)) {
      this.selected = this.selected.filter((r) => r.asset_id !== asset.id);
    } else {
      // No cap block above MAX_REFERENCES — warn-and-allow (D-0012).
      this.selected = [...this.selected, { asset_id: asset.id }];
    }
    this._emit();
  }

  // Role/alias edits on an existing selection. Empty role/alias drop the key
  // so the emitted entry stays minimal (the backend treats absent and ""
  // alike, but a clean payload keeps the dedupe/emit contract obvious).
  _updateEntry(index, patch) {
    this.selected = this.selected.map((ref, i) => {
      if (i !== index) return ref;
      const next = { ...ref, ...patch };
      if (!next.role) delete next.role;
      if (!next.alias) delete next.alias;
      return next;
    });
    this._emit();
  }

  _removeSelected(assetId) {
    this.selected = this.selected.filter((r) => r.asset_id !== assetId);
    this._emit();
  }

  // Selected assets outside the candidate list (pack-injected references)
  // still need a readable chip label — fetch the asset once and cache.
  updated(changed) {
    super.updated?.(changed);
    if (!changed.has("selected")) return;
    for (const ref of this.selected) {
      const id = ref?.asset_id;
      if (!id || this._candidates.some((c) => c.id === id)) continue;
      if (this._labels.has(id) || this._labelRequests.has(id)) continue;
      this._labelRequests.add(id);
      api.getAsset(id).then((asset) => {
        this._labels.set(id, asset?.unique_slug ? `@${asset.unique_slug}` : id);
      }).catch(() => {
        this._labels.set(id, id);
      }).finally(() => {
        this._labelRequests.delete(id);
        if (this.isConnected) this.requestUpdate();
      });
    }
  }

  _emit() {
    this.dispatchEvent(
      new CustomEvent("change", {
        detail: { references: this.selected },
        bubbles: true,
      }),
    );
  }

  _icon() {
    return html`
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
        <path
          d="M4 5a1 1 0 011-1h14a1 1 0 011 1v14a1 1 0 01-1 1H5a1 1 0 01-1-1V5zm4-1v3m8-3v3M4 9h16M9 21v-3m6 3v-3" />
      </svg>
    `;
  }

  _renderRows() {
    if (!this.isConnected) return html``;
    if (this._candidates.length === 0) {
      return html`<div class="hint">
        No media assets with an active version yet.
      </div>`;
    }
    return html`
      <div class="list">
        ${this._candidates.map(
          (a) => {
            const selected = this._isSelected(a.id);
            return html`
              <div class="row ${selected ? "selected" : ""}"
                role="button"
                aria-pressed=${selected ? "true" : "false"}
                @click=${() => this._toggle(a)}>
                <div class="thumb">
                  ${this._thumbs.get(a.id)
                    ? html`
                      <img
                        src=${this._thumbs.get(a.id)}
                        alt=${a.display_name} />
                    `
                    : this._icon()}
                </div>
                <div class="row-info">
                  <span class="row-name">${a.display_name}</span>
                  <span class="row-slug">@${a.unique_slug}</span>
                </div>
              </div>
            `;
          },
        )}
      </div>
    `;
  }

  _chipLabel(ref) {
    const asset = this._candidates.find((c) => c.id === ref.asset_id);
    if (asset) return `@${asset.unique_slug}`;
    return this._labels.get(ref.asset_id) ?? ref.asset_id;
  }

  render() {
    const warning = overflowWarning(this.selected.length);
    return html`
      <div class="picker">
        ${this.selected.length
          ? html`
            <div class="chips">
              ${this.selected.map((ref, index) => {
                // The alias input below: in the pack-manager context it
                // persists as the pack item's alias (D-0008 decision 6); on
                // generate surfaces the payload carries it forward but the
                // routes' parser does not read it yet — deliberate
                // forward-compat with #220's label manifest (D-0018).
                return html`
                  <span class="chip" key=${ref.asset_id}>
                    ${this._chipLabel(ref)}
                    <select title="Reference role"
                      .value=${ref.role ?? ""}
                      @change=${(e) =>
                        this._updateEntry(index, { role: e.target.value })}>
                      <option value="">(no role)</option>
                      ${REFERENCE_ROLES.map(
                        (role) => html`<option value=${role}>${role}</option>`,
                      )}
                    </select>
                    <input type="text" title="Reference alias" placeholder="alias"
                      .value=${ref.alias ?? ""}
                      @input=${(e) =>
                        this._updateEntry(index, { alias: e.target.value })} />
                    <button type="button" title="Remove reference"
                      @click=${(e) => {
                        e.stopPropagation();
                        this._removeSelected(ref.asset_id);
                      }}>&times;</button>
                  </span>
                `;
              })}
            </div>
          `
          : ""}
        ${warning ? html`<div class="warning">${warning}</div>` : ""}
        ${this.error ? html`<div class="error">${this.error}</div>` : ""}
        ${this.loading
          ? html`<div class="hint">Loading assets...</div>`
          : html`${this._renderRows()}`}
        <div class="hint">
          The active version of each asset is used. Above ${MAX_REFERENCES}
          references you'll be warned, but generation still runs.
          ${this.kind === "video"
            ? " Images, videos and audio are all accepted."
            : ""}
        </div>
      </div>
    `;
  }
}

customElements.define("asset-reference-picker", AssetReferencePicker);

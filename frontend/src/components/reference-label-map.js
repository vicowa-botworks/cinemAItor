import { css, html, LitElement } from "lit";
import { api } from "../api.js";
import { chipTagFor, compileReferenceLabelMap } from "../reference-manifest.js";

/**
 * reference-label-map — the read-only "picture map" beside the prompt on the
 * generation surfaces (issue #220, work item 3, D-0021): the deterministic
 * <Role n> labels + media slots the label manifest assigns to the current
 * role-tagged reference selection.
 *
 * The map mirrors the backend compilation (D-0019, reference_compilation.ts)
 * client-side (frontend/src/reference-manifest.js); the server manifest stays
 * authoritative for the assist injection (D-0020). Read-only by contract
 * (issue #220 decision 4): the chip controls stay in the reference picker —
 * role tags and aliases are edited there, never here.
 *
 * Host-owned: `.references` receives the picker's change payload
 * ([{ asset_id, role?, alias?, version_number? }]). Asset metadata (slug +
 * type family) is resolved lazily via api.getAsset and cached; the map stays
 * hidden while no reference carries a role (untagged entries are not part of
 * the manifest, D-0020) and shows a hint until every tagged asset resolves.
 */
export class ReferenceLabelMap extends LitElement {
  static properties = {
    references: { state: true },
    _resolved: { state: true },
  };

  static styles = css`
    .map {
      border: 1px solid var(--line, #2c2c2c);
      border-radius: 6px;
      padding: 10px;
      margin-top: 8px;
      background: var(--bg-soft, #1b1b1b);
    }
    .map-title {
      font-size: 12px;
      font-weight: 600;
      margin-bottom: 6px;
      color: var(--text-dim, #b8b8b8);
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
      border: 1px solid var(--line, #2c2c2c);
      border-radius: 999px;
      padding: 3px 10px;
      font-size: 12px;
      color: var(--text, #e8e8e8);
      background: var(--bg, #141414);
    }
    .tag {
      font-weight: 600;
      color: var(--accent, #9ecbff);
    }
    .tag-unresolved {
      color: var(--color-warning, #d9a441);
    }
    .slug {
      font-family: var(--mono, monospace);
      color: var(--text-dim, #b8b8b8);
    }
    .alias {
      color: var(--text-dim, #b8b8b8);
    }
    .role {
      font-size: 11px;
      color: var(--text-dim, #b8b8b8);
    }
    .hint {
      font-size: 12px;
      color: var(--text-dim, #b8b8b8);
      margin-top: 6px;
    }
  `;

  constructor() {
    super();
    /** @type {Array<{ asset_id?: string, role?: string, alias?: string, version_number?: number }>} */
    this.references = [];
    /** @type {Map<string, { unique_slug?: string, asset_type?: string } | null>} */
    this._resolved = new Map();
    /** Asset ids whose metadata fetch is in flight (not reactive). */
    this._inflight = new Set();
  }

  updated(changed) {
    super.updated(changed);
    if (changed.has("references")) this._resolveMissing();
  }

  /** Tagged entries only — untagged references are not part of the manifest. */
  _tagged() {
    return (Array.isArray(this.references) ? this.references : []).filter(
      (ref) => ref && ref.asset_id && ref.role,
    );
  }

  /** Kick off metadata fetches for tagged assets not resolved yet. */
  _resolveMissing() {
    for (const ref of this._tagged()) {
      const id = ref.asset_id;
      if (this._resolved.has(id) || this._inflight.has(id)) continue;
      this._inflight.add(id);
      api
        .getAsset(id)
        .then((asset) => {
          this._resolved = new Map(this._resolved).set(id, asset ?? null);
        })
        .catch(() => {
          this._resolved = new Map(this._resolved).set(id, null);
        })
        .finally(() => {
          this._inflight.delete(id);
          this.requestUpdate();
        });
    }
  }

  render() {
    const tagged = this._tagged();
    // Hidden while no reference carries a role (the map has nothing to say).
    if (tagged.length === 0) return html``;

    const unresolved = tagged.some((ref) => !this._resolved.has(ref.asset_id));
    if (unresolved) {
      return html`
        <div class="map">
          <div class="map-title">Reference label map</div>
          <div class="hint">Compiling labels…</div>
        </div>
      `;
    }

    const { entries } = compileReferenceLabelMap(
      this.references,
      this._resolved,
    );
    if (entries.length === 0) return html``;

    return html`
      <div class="map">
        <div class="map-title">Reference label map</div>
        <div class="chips">
          ${entries.map((entry) => {
            const chipTag = chipTagFor(entry);
            return html`
              <span class="chip" title="position ${entry
                .position} · role ${entry.role}">
                ${chipTag.unresolved
                  ? html`
                    <span
                      class="tag tag-unresolved"
                      title="asset metadata could not be resolved (deleted or fetch failed)"
                    >${chipTag.text}</span>
                  `
                  : html`<span class="tag">${chipTag.text}</span>`}
                <span class="slug"
                  >@${entry.slug}${entry.version_number !== null
                    ? `:v${entry.version_number}`
                    : ""}</span
                >
                ${entry.alias ? html`<span class="alias">(alias “${entry.alias}”)</span>` : ""}
                <span class="role">role: ${entry.role}</span>
              </span>
            `;
          })}
        </div>
        <div class="hint">
          Deterministic labels for the references above — the same labels the
          assist manifest assigns. Read-only; edit roles and aliases in the
          reference picker.
        </div>
      </div>
    `;
  }
}

customElements.define("reference-label-map", ReferenceLabelMap);

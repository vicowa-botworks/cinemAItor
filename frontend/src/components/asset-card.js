import { css, html, LitElement } from "lit";
import { api } from "../api.js";
import { formatDurationBadge, previewMediaKind, previewVersionId } from "../asset-preview.js";

export class AssetCard extends LitElement {
  static styles = css`
    .card {
      background-color: var(--color-surface);
      border: 1px solid var(--color-border);
      border-radius: var(--radius);
      overflow: hidden;
      cursor: pointer;
      transition: transform 0.2s, box-shadow 0.2s;
    }

    .card:hover {
      transform: translateY(-4px);
      box-shadow: 0 8px 25px rgba(0, 0, 0, 0.4);
      border-color: var(--color-primary);
    }

    .thumb {
      position: relative;
      width: 100%;
      height: 130px;
      background: linear-gradient(135deg, var(--color-surface-hover),
        var(--color-border));
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--color-text-muted);
      overflow: hidden;
    }

    .thumb svg {
      width: 38px;
      height: 38px;
      opacity: 0.5;
    }

    .thumb img,
    .thumb video {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }

    .duration-badge {
      position: absolute;
      right: 6px;
      bottom: 6px;
      padding: 1px 6px;
      border-radius: 4px;
      background-color: rgba(0, 0, 0, 0.7);
      color: #fff;
      font-size: 11px;
      line-height: 1.4;
      pointer-events: none;
    }

    .card-content {
      padding: 14px 16px 16px;
    }

    .card-title {
      font-size: 15px;
      font-weight: 600;
      margin-bottom: 4px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .card-slug {
      font-size: 12px;
      color: var(--color-primary);
      margin-bottom: 8px;
      word-break: break-all;
    }

    .chips {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }

    .chip {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 10px;
      background-color: var(--color-surface-hover);
      color: var(--color-text-muted);
    }

    .chip.status-approved {
      color: #7bc47f;
    }

    .chip.status-rejected {
      color: var(--color-error);
    }

    .card-updated {
      margin-top: 8px;
      font-size: 12px;
      color: var(--color-text-muted);
    }
  `;

  static properties = {
    asset: { type: Object },
    thumb: { state: true },
    frame: { state: true },
    hoverVideo: { state: true },
  };

  constructor() {
    super();
    this.asset = null;
    this.thumb = null;
    this.frame = null;
    this.hoverVideo = null;
    // Bumped on every hover stop / preview reset so an in-flight hover load
    // that settles after the pointer left is revoked instead of shown.
    this._hoverGeneration = 0;
    this._hoverPending = false;
    this._onMouseEnter = () => this._startHover();
    this._onMouseLeave = () => this._stopHover();
  }

  disconnectedCallback() {
    super.disconnectedCallback?.();
    this._revokeAll();
  }

  updated(changed) {
    // The <video> only exists after the hoverVideo state rendered; force the
    // muted property (the attribute alone can lag the autoplay policy) and
    // start playback.
    if (changed.has("hoverVideo") && this.hoverVideo) {
      const video = this.shadowRoot?.querySelector("video.hover-video");
      if (video) {
        video.muted = true;
        video.play().catch(() => {});
      }
    }
  }

  _revokeAll() {
    this._hoverGeneration++;
    this.shadowRoot?.querySelector("video.hover-video")?.pause();
    if (this.thumb) {
      URL.revokeObjectURL(this.thumb);
      this.thumb = null;
    }
    if (this.frame) {
      URL.revokeObjectURL(this.frame);
      this.frame = null;
    }
    if (this.hoverVideo) {
      URL.revokeObjectURL(this.hoverVideo);
      this.hoverVideo = null;
    }
  }

  async _loadThumb() {
    const asset = this.asset;
    this._revokeAll();
    if (!asset) return;
    const kind = previewMediaKind(asset);
    if (kind === "image") {
      // Image path unchanged: master preview blob for image/* MIME.
      if (!asset.active_version_id) return;
      try {
        const media = await api.getAssetPreviewUrl(asset.id);
        // Bail if the card was recycled to a different asset meanwhile.
        if (!this.isConnected || this.asset !== asset) {
          URL.revokeObjectURL(media.url);
          return;
        }
        this.thumb = media.type?.startsWith("image/") ? media.url : null;
      } catch {
        // No preview available; the placeholder icon stays.
      }
      return;
    }
    if (kind === "video") {
      // Resting state: the server-generated frame thumbnail (disk-cached
      // JPEG) — never the full master. On failure (e.g. no ffmpeg) the
      // placeholder stays and hover playback still works.
      const versionId = previewVersionId(asset);
      if (!versionId) return;
      const width = this.shadowRoot?.querySelector(".thumb")?.clientWidth ||
        320;
      try {
        const media = await api.getAssetThumbnailUrl(
          asset.id,
          versionId,
          0,
          width,
        );
        if (!this.isConnected || this.asset !== asset) {
          URL.revokeObjectURL(media.url);
          return;
        }
        this.frame = media.url;
      } catch {
        // No thumbnail available; the placeholder icon stays.
      }
    }
  }

  async _startHover() {
    const asset = this.asset;
    if (!asset || previewMediaKind(asset) !== "video") return;
    if (this.hoverVideo) {
      this.shadowRoot?.querySelector("video.hover-video")?.play()
        .catch(() => {});
      return;
    }
    if (this._hoverPending) return;
    const versionId = previewVersionId(asset);
    if (!versionId) return;
    this._hoverPending = true;
    const generation = this._hoverGeneration;
    try {
      // Prefer the small proxy stream; fall back to the master preview.
      let media;
      try {
        media = await api.getAssetProxyUrl(asset.id, versionId);
      } catch {
        media = await api.getAssetPreviewUrl(asset.id);
      }
      if (
        generation !== this._hoverGeneration || !this.isConnected ||
        this.asset !== asset
      ) {
        URL.revokeObjectURL(media.url);
        return;
      }
      this.hoverVideo = media.url;
    } catch {
      // Neither stream available; the frame/placeholder stays.
    } finally {
      this._hoverPending = false;
    }
  }

  _stopHover() {
    // Stop and drop: pause, revoke the blob, remove the <video> on render.
    // The generation bump also invalidates an in-flight hover load.
    this._hoverGeneration++;
    this.shadowRoot?.querySelector("video.hover-video")?.pause();
    if (this.hoverVideo) {
      URL.revokeObjectURL(this.hoverVideo);
      this.hoverVideo = null;
    }
  }

  willUpdate(changed) {
    if (changed.has("asset")) {
      this._loadThumb();
    }
  }

  _formatUpdated() {
    if (!this.asset?.updated_at) return "";
    const date = new Date(this.asset.updated_at);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleDateString();
  }

  _renderThumb() {
    const kind = previewMediaKind(this.asset);
    if (kind === "video") {
      if (this.hoverVideo) {
        return html`
          <video class="hover-video" src=${this.hoverVideo} muted loop
            playsinline></video>
        `;
      }
      if (this.frame) {
        return html`<img src=${this.frame} alt=${this.asset.display_name} />`;
      }
      return this._thumbPlaceholder();
    }
    if (this.thumb) {
      return html`<img src=${this.thumb} alt=${this.asset.display_name} />`;
    }
    return this._thumbPlaceholder();
  }

  render() {
    const a = this.asset;
    if (!a) return null;
    const badge = formatDurationBadge(a.duration_seconds);

    return html`
      <div class="card" @click=${this._click}
        @mouseenter=${this._onMouseEnter} @mouseleave=${this._onMouseLeave}>
        <div class="thumb">
          ${this._renderThumb()}
          ${badge ? html`<span class="duration-badge">${badge}</span>` : ""}
        </div>
        <div class="card-content">
          <div class="card-title">${a.display_name}</div>
          <div class="card-slug">@${a.unique_slug}</div>
          <div class="chips">
            <span class="chip">${a.asset_type}</span>
            <span class="chip">${a.library_scope}</span>
            <span class="chip status-${a.status}">${a.status}</span>
          </div>
          ${this._formatUpdated()
            ? html`<div class="card-updated">Updated ${this._formatUpdated()}</div>`
            : ""}
        </div>
      </div>
    `;
  }

  _thumbPlaceholder() {
    return html`
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
        stroke-width="1.5">
        <path
          d="M4 5a1 1 0 011-1h14a1 1 0 011 1v14a1 1 0 01-1 1H5a1 1 0 01-1-1V5zm4-1v3m8-3v3M4 9h16M9 21v-3m6 3v-3" />
      </svg>
    `;
  }

  _click() {
    this.dispatchEvent(
      new CustomEvent("navigate", {
        detail: this.asset.id,
        bubbles: true,
      }),
    );
  }
}

customElements.define("asset-card", AssetCard);

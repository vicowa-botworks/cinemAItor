import { describe, it } from "jsr:@std/testing/bdd";
import { assertEquals } from "jsr:@std/assert";
import { formatDurationBadge, previewMediaKind, previewVersionId } from "../src/asset-preview.js";

describe("previewMediaKind", () => {
  it("routes on the preview MIME type first", () => {
    assertEquals(
      previewMediaKind({ preview_mime_type: "video/mp4", asset_type: "image" }),
      "video",
    );
    assertEquals(
      previewMediaKind({ preview_mime_type: "image/png", asset_type: "video" }),
      "image",
    );
    assertEquals(previewMediaKind({ preview_mime_type: "audio/mpeg" }), "other");
    assertEquals(
      previewMediaKind({ preview_mime_type: "application/octet-stream" }),
      "other",
    );
  });

  it("falls back to the asset type when the MIME is unknown", () => {
    assertEquals(previewMediaKind({ asset_type: "video" }), "video");
    assertEquals(previewMediaKind({ asset_type: "image" }), "image");
    assertEquals(previewMediaKind({ asset_type: "audio" }), "other");
    assertEquals(previewMediaKind({ asset_type: "model_3d" }), "other");
    assertEquals(previewMediaKind({}), "other");
    assertEquals(previewMediaKind(null), "other");
  });

  it("treats an empty MIME as unknown", () => {
    assertEquals(previewMediaKind({ preview_mime_type: "", asset_type: "video" }), "video");
  });
});

describe("previewVersionId", () => {
  it("prefers the preview version over the active one", () => {
    assertEquals(
      previewVersionId({ preview_version_id: "v-preview", active_version_id: "v-active" }),
      "v-preview",
    );
  });

  it("falls back to the active version, then null", () => {
    assertEquals(
      previewVersionId({ preview_version_id: null, active_version_id: "v-active" }),
      "v-active",
    );
    assertEquals(previewVersionId({ active_version_id: "v-active" }), "v-active");
    assertEquals(previewVersionId({}), null);
    assertEquals(previewVersionId(null), null);
  });
});

describe("formatDurationBadge", () => {
  it("formats sub-hour durations as m:ss", () => {
    assertEquals(formatDurationBadge(5), "0:05");
    assertEquals(formatDurationBadge(65), "1:05");
    assertEquals(formatDurationBadge(754), "12:34");
    assertEquals(formatDurationBadge(3599), "59:59");
  });

  it("formats hour-plus durations as h:mm:ss", () => {
    assertEquals(formatDurationBadge(3600), "1:00:00");
    assertEquals(formatDurationBadge(3725), "1:02:05");
  });

  it("truncates fractional seconds", () => {
    assertEquals(formatDurationBadge(12.9), "0:12");
    assertEquals(formatDurationBadge(61.5), "1:01");
  });

  it("hides the badge for unknown durations — never a wrong value", () => {
    assertEquals(formatDurationBadge(null), "");
    assertEquals(formatDurationBadge(undefined), "");
    assertEquals(formatDurationBadge(0), "");
    assertEquals(formatDurationBadge(-3), "");
    assertEquals(formatDurationBadge(Number.NaN), "");
    assertEquals(formatDurationBadge(Number.POSITIVE_INFINITY), "");
    assertEquals(formatDurationBadge("12"), "");
  });
});

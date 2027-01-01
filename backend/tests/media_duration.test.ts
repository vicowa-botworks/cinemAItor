// Unit tests for the video-duration metadata helpers (issue #241).
// Pure functions only — no database, no app data. The probe path itself is
// covered end-to-end in tests/asset_duration_api.test.ts.
import { describe, it } from "@std/testing/bdd";
import { assertEquals } from "@std/assert";
import {
  captureVideoDuration,
  isVideoMimeType,
  parseVideoDurationSeconds,
  withVideoDurationSeconds,
} from "../src/services/media_duration.ts";

// loadConfig() requires JWT_SECRET; the negative capture probes touch it.
Deno.env.set("JWT_SECRET", "test-jwt-secret-for-ci-only");

describe("media_duration", () => {
  describe("isVideoMimeType", () => {
    it("accepts video/* case-insensitively", () => {
      assertEquals(isVideoMimeType("video/mp4"), true);
      assertEquals(isVideoMimeType("video/webm"), true);
      assertEquals(isVideoMimeType("VIDEO/quicktime"), true);
    });

    it("rejects everything else, including null", () => {
      assertEquals(isVideoMimeType("image/png"), false);
      assertEquals(isVideoMimeType("audio/mpeg"), false);
      assertEquals(isVideoMimeType(null), false);
      assertEquals(isVideoMimeType(undefined), false);
    });
  });

  describe("parseVideoDurationSeconds", () => {
    it("reads the persisted duration", () => {
      assertEquals(
        parseVideoDurationSeconds(
          JSON.stringify({ video: { duration_seconds: 12.5 } }),
        ),
        12.5,
      );
    });

    it("keeps other metadata blocks untouched", () => {
      const json = JSON.stringify({
        job_id: "job-1",
        audio: { duration_seconds: 3 },
        video: { duration_seconds: 7 },
      });
      assertEquals(parseVideoDurationSeconds(json), 7);
    });

    it("returns null for missing, non-positive, or malformed values", () => {
      assertEquals(parseVideoDurationSeconds(null), null);
      assertEquals(parseVideoDurationSeconds(""), null);
      assertEquals(parseVideoDurationSeconds("{}"), null);
      assertEquals(
        parseVideoDurationSeconds(JSON.stringify({ video: {} })),
        null,
      );
      assertEquals(
        parseVideoDurationSeconds(
          JSON.stringify({ video: { duration_seconds: 0 } }),
        ),
        null,
      );
      assertEquals(
        parseVideoDurationSeconds(
          JSON.stringify({ video: { duration_seconds: -1 } }),
        ),
        null,
      );
      assertEquals(
        parseVideoDurationSeconds(
          JSON.stringify({ video: { duration_seconds: "12" } }),
        ),
        null,
      );
      assertEquals(parseVideoDurationSeconds("not json"), null);
      assertEquals(parseVideoDurationSeconds("[1,2]"), null);
    });
  });

  describe("withVideoDurationSeconds", () => {
    it("starts a fresh object from null metadata", () => {
      assertEquals(
        withVideoDurationSeconds(null, 3),
        JSON.stringify({ video: { duration_seconds: 3 } }),
      );
      assertEquals(
        withVideoDurationSeconds(undefined, 3),
        JSON.stringify({ video: { duration_seconds: 3 } }),
      );
    });

    it("preserves existing keys alongside the video block", () => {
      const out = withVideoDurationSeconds(
        JSON.stringify({ job_id: "job-9", candidate_index: 2 }),
        4.5,
      );
      assertEquals(
        out,
        JSON.stringify({
          job_id: "job-9",
          candidate_index: 2,
          video: { duration_seconds: 4.5 },
        }),
      );
    });

    it("overwrites a stale duration but keeps other video keys", () => {
      const out = withVideoDurationSeconds(
        JSON.stringify({ video: { duration_seconds: 1, codec: "h264" } }),
        9,
      );
      assertEquals(
        out,
        JSON.stringify({
          video: { duration_seconds: 9, codec: "h264" },
        }),
      );
    });

    it("leaves the input unchanged for unknown durations", () => {
      const json = JSON.stringify({ job_id: "x" });
      assertEquals(withVideoDurationSeconds(json, null), json);
      assertEquals(withVideoDurationSeconds(null, null), null);
      assertEquals(withVideoDurationSeconds(json, 0), json);
      assertEquals(withVideoDurationSeconds(json, -2), json);
      assertEquals(withVideoDurationSeconds(json, Number.NaN), json);
    });

    it("replaces unparseable or array metadata instead of dropping the duration", () => {
      assertEquals(
        withVideoDurationSeconds("{oops", 2),
        JSON.stringify({ video: { duration_seconds: 2 } }),
      );
      assertEquals(
        withVideoDurationSeconds("[1,2]", 2),
        JSON.stringify({ video: { duration_seconds: 2 } }),
      );
    });

    it("round-trips through the parser", () => {
      const merged = withVideoDurationSeconds(
        JSON.stringify({ job_id: "job-1" }),
        6.25,
      );
      assertEquals(parseVideoDurationSeconds(merged), 6.25);
    });
  });

  describe("captureVideoDuration", () => {
    it("never probes non-video MIME types", async () => {
      // Even a path that exists and would probe fine stays untouched.
      assertEquals(await captureVideoDuration("/etc/hostname", "image/png"), null);
      assertEquals(await captureVideoDuration("/etc/hostname", null), null);
    });

    it("returns null for a missing file (unknown, never zero)", async () => {
      assertEquals(
        await captureVideoDuration("/nonexistent/clip.mp4", "video/mp4"),
        null,
      );
    });
  });
});

// Real-engine coverage for the derived-media cache (issue #221, D-0033):
// the mock suite pins FFMPEG_PATH to a nonexistent binary, so the production
// derivation path — the one that runs on any host with ffmpeg — had zero
// tests (hermesvicowa re-review 2026-12-22T16:00:06Z: the invalid pad
// filter reached the branch exactly this way, and the suite only passed on
// hosts without ffmpeg — measured: 6 of 10 mock steps failed on this one).
// These tests exercise the real engine when ffmpeg is present and are
// ignored when it is not; the CI job "Derivation (real ffmpeg)" installs
// ffmpeg so the ignored path runs there and real-engine regressions go red.
import { assertEquals, assertRejects } from "@std/assert";
import { deriveMediaFile } from "../src/services/derived_media.ts";
import { isFfmpegAvailable } from "../src/services/media_proxy.ts";

// loadConfig() requires JWT_SECRET; these tests touch no database and no app
// data — only the ffmpeg engine and temp files.
Deno.env.set("JWT_SECRET", "test-jwt-secret-for-ci-only");

const hasFfmpeg = await isFfmpegAvailable();
const ignore = !hasFfmpeg;

function runFixture(args: string[]): void {
  const { success, stderr } = new Deno.Command("ffmpeg", {
    args,
    stdout: "null",
    stderr: "piped",
  }).outputSync();
  if (!success) {
    throw new Error(
      `ffmpeg fixture failed: ${new TextDecoder().decode(stderr).slice(-400)}`,
    );
  }
}

Deno.test({
  name: "real engine: image derivation produces the exact WxH through the pad filter",
  ignore,
  fn: async () => {
    const dir = Deno.makeTempDirSync({ prefix: "derived_real_" });
    try {
      const src = `${dir}/src.png`;
      runFixture([
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=320x240:rate=1",
        "-frames:v",
        "1",
        src,
      ]);
      const derived = await deriveMediaFile(src, "image:64x64");
      assertEquals(derived.engine, "ffmpeg");
      assertEquals(derived.ext, "png");
      // IHDR: 8-byte signature, then length, "IHDR", width (BE at 16),
      // height (BE at 20). Read as manual big-endian bytes: DataView's
      // constructor rejects the Uint8Array buffer under deno 2.9 types.
      const bytes = Deno.readFileSync(derived.path);
      const width = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19];
      const height = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23];
      assertEquals(width, 64);
      assertEquals(height, 64);
      await Deno.remove(derived.path).catch(() => {});
    } finally {
      Deno.removeSync(dir, { recursive: true });
    }
  },
});

Deno.test({
  name: "real engine: video remux keeps an MP4-compatible source, container ftyp",
  ignore,
  fn: async () => {
    const dir = Deno.makeTempDirSync({ prefix: "derived_real_" });
    try {
      const src = `${dir}/src.mp4`;
      runFixture([
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=320x240:rate=10",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=0.4",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        src,
      ]);
      const derived = await deriveMediaFile(src, "video:mp4");
      assertEquals(derived.engine, "ffmpeg");
      assertEquals(derived.ext, "mp4");
      const head = new Uint8Array(Deno.readFileSync(derived.path)).slice(4, 8);
      assertEquals(new TextDecoder().decode(head), "ftyp");
      await Deno.remove(derived.path).catch(() => {});
    } finally {
      Deno.removeSync(dir, { recursive: true });
    }
  },
});

Deno.test({
  name: "real engine: codec pre-check keeps a VP9/Opus webm on the source file",
  ignore,
  fn: async () => {
    const dir = Deno.makeTempDirSync({ prefix: "derived_real_" });
    try {
      const src = `${dir}/src.webm`;
      runFixture([
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=320x240:rate=10",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=0.4",
        "-c:v",
        "libvpx-vp9",
        "-b:v",
        "100k",
        "-c:a",
        "libopus",
        "-shortest",
        src,
      ]);
      await assertRejects(
        () => deriveMediaFile(src, "video:mp4"),
        Error,
        "pre-check",
      );
    } finally {
      Deno.removeSync(dir, { recursive: true });
    }
  },
});

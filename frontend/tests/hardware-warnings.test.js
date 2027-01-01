import { describe, it } from "jsr:@std/testing/bdd";
import { assertEquals } from "jsr:@std/assert";
import { formatHardwareWarning } from "../src/hardware-warnings.js";

describe("formatHardwareWarning", () => {
  it("renders a requirement warning as model name and text", () => {
    assertEquals(
      formatHardwareWarning({
        model_id: "9e828e0f-cce7-4c0b-b8f8-ff1b092816f2",
        model_name: "FLUX.2-dev Q4_K_M GGUF",
        warning: "Requires 71000 MB VRAM but no GPU was detected",
      }),
      "FLUX.2-dev Q4_K_M GGUF: Requires 71000 MB VRAM but no GPU was detected",
    );
    assertEquals(
      formatHardwareWarning({
        model_id: "minimax_h3_api",
        model_name: "MiniMax-H3 (litellm API)",
        warning: "Missing dependency: llama-server",
      }),
      "MiniMax-H3 (litellm API): Missing dependency: llama-server",
    );
  });

  it("degrades to the warning text when the model name is missing", () => {
    assertEquals(
      formatHardwareWarning({ warning: "Requires 4096 MB RAM but only 2048 MB detected" }),
      "Requires 4096 MB RAM but only 2048 MB detected",
    );
  });

  it("degrades to the model name when the warning text is missing", () => {
    assertEquals(formatHardwareWarning({ model_name: "Big Model" }), "Big Model");
  });

  it("passes a bare string through unchanged", () => {
    assertEquals(formatHardwareWarning("Requires 8192 MB VRAM"), "Requires 8192 MB VRAM");
    assertEquals(formatHardwareWarning(""), "");
  });

  it("refuses malformed input instead of stringifying it", () => {
    assertEquals(formatHardwareWarning(null), "");
    assertEquals(formatHardwareWarning(undefined), "");
    assertEquals(formatHardwareWarning({}), "");
    assertEquals(formatHardwareWarning(42), "");
    assertEquals(formatHardwareWarning({ model_name: 7, warning: 8 }), "");
  });
});

/**
 * hardware-warnings — pure formatting for the requirement warnings of
 * GET /api/v1/models/hardware. The backend reports each warning as a
 * `RequirementWarning` object (`{model_id, model_name, warning}`, see
 * backend/src/services/hardware.ts); this module renders them for display.
 * DOM-free; unit-tested.
 */

/**
 * Render one requirement warning as "model name: warning text" (the ⚠ glyph
 * belongs to the template). A bare string passes through unchanged; a
 * partial object keeps whichever field is present. Malformed input renders
 * as an empty string — never `String(object)`, whose "[object Object]" lines
 * are the defect this module exists to prevent (issue #242).
 */
export function formatHardwareWarning(warning) {
  if (typeof warning === "string") return warning;
  const name = typeof warning?.model_name === "string" ? warning.model_name : "";
  const text = typeof warning?.warning === "string" ? warning.warning : "";
  if (name !== "" && text !== "") return `${name}: ${text}`;
  if (text !== "") return text;
  return name;
}

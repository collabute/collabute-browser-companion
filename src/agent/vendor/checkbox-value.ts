// Copied from collabute-desktop (scripts/sync-desktop-agent.mjs). Edit there, then sync.
// One reading of checkbox answers for the fill review (renderer) and the
// executor (main), so "yes" means the same thing on both sides.

const TRUE_VALUES = /^(true|yes|y|on|1|checked)$/i;
const FALSE_VALUES = /^(false|no|n|off|0|unchecked|)$/i;

/** true/false for a recognized answer, null when it isn't a yes/no value. */
export function parseCheckboxValue(value: string): boolean | null {
  const text = value.trim();
  if (TRUE_VALUES.test(text)) return true;
  if (FALSE_VALUES.test(text)) return false;
  return null;
}

/** Canonical "true"/"false"; unrecognized answers read as unchecked. */
export function normalizeCheckboxValue(value: string): "true" | "false" {
  return parseCheckboxValue(value) ? "true" : "false";
}

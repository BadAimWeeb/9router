export const DISPLAY_NAME_MAX_LENGTH = 128;

// Empty labels reset to the provider-supplied/default name. Control characters
// are rejected before trimming so a label cannot hide them at either edge.
export function normalizeDisplayName(value) {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== "string") {
    return { ok: false, error: "Display name must be a string or null" };
  }
  if (/\p{Cc}/u.test(value)) {
    return { ok: false, error: "Display name cannot contain control characters" };
  }
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > DISPLAY_NAME_MAX_LENGTH) {
    return { ok: false, error: `Display name must be ${DISPLAY_NAME_MAX_LENGTH} characters or fewer` };
  }
  return { ok: true, value: trimmed };
}

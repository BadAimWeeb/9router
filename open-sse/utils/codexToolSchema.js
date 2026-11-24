// Codex-specific tool JSON Schema compatibility.
//
// `https://chatgpt.com/backend-api/codex/responses` rejects certain valid JSON
// Schema keywords/patterns:
// - `pattern` values using Unicode property escapes (`\p{...}` / `\P{...}`),
//   which fail Codex's regex engine with 400 Invalid schema ... is not a 'regex'
// - `pattern` values using lookahead or lookbehind (#6040)
// - `uniqueItems`, which Codex's schema validator rejects
//
// The request is deterministically malformed for this provider, so every
// account fails identically and the combo pays a full failover before landing
// somewhere that accepts it (#3922).
//
// Scope guardrail (#3667): this is NOT a global schema sanitizer. Providers
// that support these constraints keep them untouched — the strip runs only on
// the Codex dispatch path, removing only the unsupported constraints above.
// Everything else in the schema (including
// valid patterns, `default`/`enum` data, and map keys) passes through unchanged.

// `\p{...}` / `\P{...}` with an odd number of preceding backslashes — an even
// count means the backslash itself is escaped, so `\\p{Cc}` is a literal "p".
const UNICODE_PROPERTY_ESCAPE = /(^|[^\\])(\\\\)*\\[pP]\{/;

export function hasUnicodePropertyEscape(pattern) {
  return typeof pattern === "string" && UNICODE_PROPERTY_ESCAPE.test(pattern);
}

function hasLookaround(pattern) {
  if (typeof pattern !== "string") return false;
  let inCharacterClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "\\") {
      i++;
    } else if (inCharacterClass) {
      if (char === "]") inCharacterClass = false;
    } else if (char === "[") {
      inCharacterClass = true;
    } else if (char === "(" && /^\(\?<?[=!]/.test(pattern.slice(i, i + 4))) {
      return true;
    }
  }
  return false;
}

// Only schema-bearing keywords recurse: annotations and literal values are data.
const SCHEMA_MAPS = new Set(["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies"]);
const SCHEMA_CHILDREN = new Set([
  "items", "prefixItems", "additionalItems", "contains", "additionalProperties",
  "unevaluatedItems", "unevaluatedProperties", "propertyNames", "allOf", "anyOf",
  "oneOf", "not", "if", "then", "else", "contentSchema",
]);

// Copy only changed paths, retaining identity (and avoiding copies) on a no-op.
function stripNode(node, stats, schemaMap = false) {
  if (Array.isArray(node)) {
    let next;
    for (let i = 0; i < node.length; i++) {
      const cleaned = stripNode(node[i], stats);
      if (cleaned !== node[i]) {
        next ??= node.slice();
        next[i] = cleaned;
      }
    }
    return next ?? node;
  }
  if (!node || typeof node !== "object") return node;

  let next;
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (!schemaMap && ((key === "pattern" && (hasUnicodePropertyEscape(value) || hasLookaround(value))) || key === "uniqueItems")) {
      stats.removed++;
      next ??= { ...node };
      delete next[key];
      continue;
    }
    const cleaned = schemaMap || SCHEMA_CHILDREN.has(key)
      ? stripNode(value, stats)
      : SCHEMA_MAPS.has(key) ? stripNode(value, stats, true) : value;
    if (cleaned !== value) {
      next ??= { ...node };
      Object.defineProperty(next, key, { value: cleaned, enumerable: true, configurable: true, writable: true });
    }
  }
  return next ?? node;
}

// Remove the unsupported constraints Codex's validator rejects while preserving
// schema maps and data.
// Returns the same reference when the schema is already compatible.
export function stripCodexUnsupportedPatterns(schema, stats = { removed: 0 }) {
  return stripNode(schema, stats);
}

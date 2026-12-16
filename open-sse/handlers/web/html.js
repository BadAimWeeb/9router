const ENTITIES = Object.freeze({
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘",
  ldquo: "“", rdquo: "”", middot: "·", bull: "•", copy: "©",
  reg: "®", trade: "™", euro: "€", pound: "£", yen: "¥",
  deg: "°", laquo: "«", raquo: "»",
});

/** Decode the HTML entities emitted by the supported result pages. */
export function decodeEntities(value) {
  if (typeof value !== "string") return "";
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z][a-z\d]+);/gi, (entity, body) => {
    if (body[0] === "#") {
      const hex = body[1].toLowerCase() === "x";
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return entity;
      return String.fromCodePoint(code);
    }
    return ENTITIES[body.toLowerCase()] ?? entity;
  });
}

/** Strip markup and collapse whitespace in a result title or snippet. */
export function textContent(value) {
  if (typeof value !== "string") return "";
  return decodeEntities(value
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\b[^>]*>/gi, " ")
    .replace(/<\/(?:p|div|li|ul|ol|h[1-6]|tr|td|th|section|article|header|footer|nav|blockquote|table)\s*>/gi, " ")
    .replace(/<[^>]*>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

/** Read one attribute from an opening tag's attribute string. */
export function attribute(attrs, name) {
  if (typeof attrs !== "string") return undefined;
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attrs);
  if (!match) return undefined;
  return decodeEntities(match[1] ?? match[2] ?? match[3] ?? "");
}

/** Whether an opening tag's class attribute contains the exact class token. */
export function hasClass(attrs, name) {
  const value = attribute(attrs, "class");
  return typeof value === "string" && value.split(/\s+/).includes(name);
}

/** Find the first element of `tag` carrying the exact class token. */
export function findTag(html, tag, className) {
  if (typeof html !== "string") return undefined;
  const pattern = new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)<\\/${tag}>`, "gi");
  for (const match of html.matchAll(pattern)) {
    if (hasClass(match[1], className)) return { attrs: match[1], html: match[2] };
  }
  return undefined;
}

/** Normalize an absolute http(s) URL, rejecting credentials and other schemes. */
export function httpUrl(value) {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value.trim());
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

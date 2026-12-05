function splitPath(key) {
  const parts = [];
  let part = "";
  for (let i = 0; i < key.length; i++) {
    const char = key[i];
    if (char === "\\" && i + 1 < key.length && (key[i + 1] === "." || key[i + 1] === "\\")) {
      part += key[++i];
    } else if (char === ".") {
      parts.push(part);
      part = "";
    } else {
      part += char;
    }
  }
  parts.push(part);
  return parts;
}

// Copy only traversed containers; never mutate the request or configured values.
export function mergeCustomBody(body, customBody) {
  if (!customBody || typeof customBody !== "object" || Array.isArray(customBody)) return body;
  const result = { ...body };
  for (const [key, value] of Object.entries(customBody)) {
    const path = splitPath(key);
    let target = result;
    for (let i = 0; i < path.length - 1; i++) {
      const segment = path[i];
      const current = Object.hasOwn(target, segment) ? target[segment] : undefined;
      const child = Array.isArray(current) ? current.slice() : current && typeof current === "object" ? { ...current } : {};
      Object.defineProperty(target, segment, { value: child, enumerable: true, writable: true, configurable: true });
      target = child;
    }
    Object.defineProperty(target, path[path.length - 1], { value, enumerable: true, writable: true, configurable: true });
  }
  return result;
}

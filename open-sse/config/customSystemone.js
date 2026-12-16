export const CUSTOM_SYSTEMONE_PREFIX = "custom-systemone-";

// A node stores the API root, not a host that always implies /v1. Preserve
// custom version paths and accept a pasted full decision endpoint too.
export function systemoneApiRoot(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value.trim()) || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash) return null;
  const path = url.pathname.replace(/\/+$/, "").replace(/\/systemone$/, "");
  return url.origin + path;
}

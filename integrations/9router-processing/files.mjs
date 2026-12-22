import { lstat, mkdir, mkdtemp, open, readFile, realpath, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";

const FILE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MIME = {
  ".mp3": "audio/mpeg", ".mpga": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac",
  ".flac": "audio/flac", ".ogg": "audio/ogg", ".opus": "audio/opus", ".webm": "video/webm",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".mkv": "video/x-matroska",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
  ".pdf": "application/pdf", ".txt": "text/plain", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export const text = value => ({ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) });

export async function createFiles({ manifest = process.env.NINEROUTER_PROCESSING_FILES,
  outputDir = process.env.NINEROUTER_PROCESSING_OUTPUT_DIR || join(homedir(), ".9router", "processing") } = {}) {
  const entries = new Map();
  if (manifest) {
    let config;
    try { config = JSON.parse(await readFile(manifest, "utf8")); }
    catch { throw new Error("Cannot read the processing file manifest as JSON."); }
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("The file manifest must map IDs to local paths.");
    for (const [id, path] of Object.entries(config)) {
      if (!FILE_ID.test(id) || typeof path !== "string" || !path) throw new Error("Invalid file manifest entry.");
      const local = await realpath(resolve(dirname(resolve(manifest)), path)).catch(() => null);
      if (!local || !(await lstat(local)).isFile()) throw new Error(`Registered file ${id} is not a regular file.`);
      entries.set(id, local);
    }
  }
  let directory;
  let sequence = 0;
  return {
    list: () => [...entries].map(([id, path]) => ({ id, mimeType: MIME[extname(path).toLowerCase()] || "application/octet-stream" })),
    async get(id) {
      const path = entries.get(id);
      if (!path || !await lstat(path).then(stat => stat.isFile(), () => false)) throw new Error("Unknown or unavailable file ID. Call list_files for registered files.");
      return path;
    },
    async upload(id, signal, limit = 25 * 1024 * 1024) {
      const path = await this.get(id);
      const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
        .catch(() => { throw new Error("Cannot open the registered file."); });
      try {
        const stat = await file.stat();
        if (!stat.isFile() || !stat.size || stat.size > limit) throw new Error("The registered file is empty or exceeds the upload size limit.");
        const data = Buffer.allocUnsafe(stat.size);
        for (let offset = 0; offset < data.length;) {
          signal?.throwIfAborted();
          const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
          if (!bytesRead) throw new Error("The registered file changed during upload.");
          offset += bytesRead;
        }
        return new File([data], basename(path), { type: MIME[extname(path).toLowerCase()] || "application/octet-stream" });
      } finally { await file.close(); }
    },
    async save(bytes, mimeType, signal) {
      // Only the MIME allowlist determines file extensions; callers never supply a path.
      const extension = Object.keys(MIME).find(ext => MIME[ext] === mimeType);
      if (!extension) throw new Error("Unsupported generated media format.");
      signal?.throwIfAborted();
      directory ??= mkdir(resolve(outputDir), { recursive: true, mode: 0o700 })
        .then(() => mkdtemp(join(resolve(outputDir), "session-")));
      const dir = await directory;
      let id;
      do { id = `output-${++sequence}`; } while (entries.has(id));
      const path = join(dir, id + extension);
      await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
      entries.set(id, path);
      return { file_id: id, path, mimeType, bytes: bytes.byteLength };
    },
  };
}

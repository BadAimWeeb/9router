import { readFile } from "node:fs/promises";
import path from "node:path";

const files = new Set(["omp.js", "pi.js", "quotas.js", "compaction.js"]);

export async function GET(request, { params }) {
  const { file } = await params;
  if (!files.has(file)) return new Response(null, { status: 404 });
  const source = await readFile(path.join(process.cwd(), "integrations/9router-usage", file));
  return new Response(source, { headers: {
    "Content-Type": "text/javascript; charset=utf-8",
    "Content-Disposition": `attachment; filename="${file}"`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-cache",
  } });
}

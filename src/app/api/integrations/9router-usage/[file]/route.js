import { readFile } from "node:fs/promises";
import path from "node:path";

const files = new Map([
  ...["omp.js", "pi.js", "quotas.js", "compaction.js"].map(file => [file, `9router-usage/${file}`]),
  ...["omp.mjs", "files.mjs", "gateway.mjs"].map(file => [file, `9router-processing/${file}`]),
  ["index.js", "omp.js"],
]);

export async function GET(request, { params }) {
  const { file } = await params;
  if (!files.has(file)) return new Response(null, { status: 404 });
  const source = await readFile(path.join(process.cwd(), "integrations", files.get(file)));
  return new Response(source, { headers: {
    "Content-Type": "text/javascript; charset=utf-8",
    "Content-Disposition": `attachment; filename="${file}"`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-cache",
  } });
}

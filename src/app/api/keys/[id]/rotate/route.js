import { NextResponse } from "next/server";
import { withDashboardAuth } from "@/dashboardGuard";
import { rotateApiKey } from "@/lib/db/repos/apiKeysRepo.js";

export const POST = withDashboardAuth(async (request, { params }) => {
  const { id } = await params;
  const body = await request.json().catch(() => null);
  if (typeof body?.version !== "string" || !/^[a-f0-9]{64}$/.test(body.version)) {
    return NextResponse.json({ error: "Current key version required" }, { status: 400 });
  }
  try {
    const result = await rotateApiKey(id, body.version);
    if (!result) return NextResponse.json({ error: "Key not found" }, { status: 404 });
    if (result.conflict) {
      return NextResponse.json({ error: "Key already changed. Refresh the key list before rotating again." }, { status: 409 });
    }
    return NextResponse.json(result);
  } catch {
    return NextResponse.json({ error: "Could not rotate API key" }, { status: 500 });
  }
});

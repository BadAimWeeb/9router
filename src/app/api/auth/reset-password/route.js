import { NextResponse } from "next/server";
import { updateSettings } from "@/lib/localDb";
import { dashboardPrincipal, isLocalRequest } from "@/dashboardGuard";

// Reset dashboard password to default by clearing the stored hash.
export async function POST(request) {
  if (!isLocalRequest(request) || !(await dashboardPrincipal(request))) {
    return NextResponse.json({ error: "Local authentication required" }, { status: 403 });
  }
  try {
    await updateSettings({ password: null });
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

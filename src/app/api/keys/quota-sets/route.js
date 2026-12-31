import { withDashboardAuth } from "@/dashboardGuard";
import { NextResponse } from "next/server";
import { assignQuotaSet, deleteQuotaSet, getQuotaSets, saveQuotaSet } from "@/lib/db/repos/quotaSetsRepo.js";

export const dynamic = "force-dynamic";

function failure(error, status = 400) {
  return NextResponse.json({ error }, { status });
}

async function respond(operation, status = 200) {
  try {
    const result = await operation();
    if (result.error) return failure(result.error, result.status);
    return NextResponse.json(result, { status });
  } catch (error) {
    console.error("Quota set operation failed:", error);
    return failure("Quota set operation failed", 500);
  }
}

async function write(request, operation, status) {
  let input;
  try {
    input = await request.json();
  } catch {
    return failure("Invalid JSON body");
  }
  return respond(() => operation(input), status);
}

export const GET = withDashboardAuth(async () => {
  return respond(async () => ({ sets: await getQuotaSets() }));
});

export const POST = withDashboardAuth(async (request) => {
  return write(request, (input) => saveQuotaSet(input, "create"), 201);
});

export const PUT = withDashboardAuth(async (request) => {
  return write(request, (input) => saveQuotaSet(input, "update"));
});

export const PATCH = withDashboardAuth(async (request) => {
  return write(request, assignQuotaSet);
});

export const DELETE = withDashboardAuth(async (request) => {
  const ids = new URL(request.url).searchParams.getAll("id");
  if (ids.length !== 1) return failure("Expected one quota set id");
  return respond(() => deleteQuotaSet(ids[0]));
});

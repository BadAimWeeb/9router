import { withDashboardAuth } from "@/dashboardGuard";
import { NextResponse } from "next/server";
import { getComboById, updateCombo, deleteCombo } from "@/lib/localDb";
import { resetComboRotation } from "open-sse/services/combo.js";
import { normalizeDisplayName } from "@/lib/displayName";

// GET /api/combos/[id] - Get combo by ID
export const GET = withDashboardAuth(async (request, { params }) => {
  try {
    const { id } = await params;
    const combo = await getComboById(id);
    
    if (!combo) {
      return NextResponse.json({ error: "Combo not found" }, { status: 404 });
    }
    
    return NextResponse.json(combo);
  } catch (error) {
    console.log("Error fetching combo:", error);
    return NextResponse.json({ error: "Failed to fetch combo" }, { status: 500 });
  }
});

// PUT /api/combos/[id] - Update combo
export const PUT = withDashboardAuth(async (request, { params }) => {
  try {
    const { id } = await params;
    const body = await request.json();
    
    const prev = await getComboById(id);
    if (!prev) {
      return NextResponse.json({ error: "Combo not found" }, { status: 404 });
    }
    // Existing clients may echo the routing name, but can never change it.
    if (Object.hasOwn(body, "name") && body.name !== prev.name) {
      return NextResponse.json({ error: "Combo routing name cannot be changed" }, { status: 400 });
    }
    if (Object.hasOwn(body, "displayName")) {
      const normalized = normalizeDisplayName(body.displayName);
      if (!normalized.ok) return NextResponse.json({ error: normalized.error }, { status: 400 });
      body.displayName = normalized.value;
    }
    const combo = await updateCombo(id, body);
    
    if (!combo) {
      return NextResponse.json({ error: "Combo not found" }, { status: 404 });
    }

    // Display labels do not affect routing, but model/strategy updates do.
    resetComboRotation(prev.name);

    return NextResponse.json(combo);
  } catch (error) {
    console.log("Error updating combo:", error);
    return NextResponse.json({ error: "Failed to update combo" }, { status: 500 });
  }
});

// DELETE /api/combos/[id] - Delete combo
export const DELETE = withDashboardAuth(async (request, { params }) => {
  try {
    const { id } = await params;
    const prev = await getComboById(id);
    const success = await deleteCombo(id);
    
    if (!success) {
      return NextResponse.json({ error: "Combo not found" }, { status: 404 });
    }

    if (prev?.name) resetComboRotation(prev.name);
    
    return NextResponse.json({ success: true });
  } catch (error) {
    console.log("Error deleting combo:", error);
    return NextResponse.json({ error: "Failed to delete combo" }, { status: 500 });
  }
});

// Applies only to new dashboard requests, not watchdog recovery.
export function isTunnelCreationDisabled() {
  return process.env.DISABLE_TUNNEL_CREATION === "true";
}

export function tunnelCreationDenied() {
  return Response.json({ error: "Tunnel and Tailscale creation is disabled by server configuration." }, { status: 403 });
}

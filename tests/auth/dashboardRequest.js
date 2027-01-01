import { randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import { afterAll } from "vitest";

// Sign without importing the app database before each suite selects its DATA_DIR.
const previousSecret = process.env.JWT_SECRET;
process.env.JWT_SECRET = randomUUID();
const token = await new SignJWT({ authenticated: true })
  .setProtectedHeader({ alg: "HS256" })
  .setIssuedAt()
  .setExpirationTime("1h")
  .sign(new TextEncoder().encode(process.env.JWT_SECRET));

afterAll(() => {
  if (previousSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = previousSecret;
});

export function dashboardRequest(url, init) {
  const request = new Request(url, init);
  request.headers.set("cookie", `auth_token=${token}`);
  return request;
}

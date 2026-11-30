import test from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { loadMockedModule } from "./helpers/module-harness";

type AuthServer = typeof import("../src/lib/auth-server");
type AuthRoute = typeof import("../src/app/api/auth/route");
const owner = "92ff3609-3cee-48e5-a8ae-1a6ac63f7a8c";
const other = "cf202fb0-4eaf-4aad-937b-f049f64b59ed";

function isolatedAuthRoute(authenticatedUserId: string | null) {
  let deletedSessions = 0;
  let requiredUsers = 0;
  const compare = (...values: unknown[]) => values;
  const orm = { eq: compare, gt: compare, and: compare, sql: compare };
  const schema = {
    users: { id: "users.id", email: "users.email", isDemo: "users.is_demo" },
    sessions: { token: "sessions.token", userId: "sessions.user_id", expiresAt: "sessions.expires_at" },
    authAttempts: {},
  };
  const query = {
    from: () => query,
    innerJoin: () => query,
    where: async () => authenticatedUserId
      ? [{ id: authenticatedUserId, email: "synthetic@example.com", isDemo: false }]
      : [],
  };
  const authServer = loadMockedModule<AuthServer>("src/lib/auth-server.ts", {
    "node:crypto": crypto,
    "node:util": { promisify },
    "next/headers": {
      cookies: async () => ({ get: () => ({ value: "synthetic-session-token" }) }),
    },
    "drizzle-orm": orm,
    "@supabase/supabase-js": { createClient() { throw new Error("unexpected cloud connection"); } },
    "@/db": { db: { select: () => query } },
    "@/db/schema": schema,
  }, { process: { env: {} }, Buffer, Response });
  const route = loadMockedModule<AuthRoute>("src/app/api/auth/route.ts", {
    "drizzle-orm": orm,
    zod: { z },
    "@/db": { db: {} },
    "@/db/schema": schema,
    "@/lib/auth-server": {
      ...authServer,
      async requireUser(request: Request) {
        requiredUsers++;
        return authServer.requireUser(request);
      },
      async destroySession() { deletedSessions++; },
    },
    "@/lib/demo": { async createDemo() { throw new Error("unexpected demo creation"); } },
  }, { process: { env: {} }, Response });
  return { route, calls: () => ({ deletedSessions, requiredUsers }) };
}

function logoutRequest(expectedUserId?: string) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (expectedUserId !== undefined) headers.set("x-ledger-user", expectedUserId);
  return new Request("http://local.test/api/auth", {
    method: "POST", headers, body: JSON.stringify({ action: "logout" }),
  });
}

test("logout rejects a previous account's expected identity before destroying the current session", async () => {
  const harness = isolatedAuthRoute(other);
  const response = await harness.route.POST(logoutRequest(owner));
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /登录状态已变化/);
  assert.deepEqual(harness.calls(), { deletedSessions: 0, requiredUsers: 1 });
});

test("logout accepts a matching expected identity with case-insensitive headers", async () => {
  const harness = isolatedAuthRoute(owner);
  const response = await harness.route.POST(logoutRequest(owner));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  assert.deepEqual(harness.calls(), { deletedSessions: 1, requiredUsers: 1 });
});

test("logout with an expected identity rejects an expired session", async () => {
  const harness = isolatedAuthRoute(null);
  const response = await harness.route.POST(logoutRequest(owner));
  assert.equal(response.status, 401);
  assert.deepEqual(harness.calls(), { deletedSessions: 0, requiredUsers: 1 });
});

test("legacy logout without an expected identity remains compatible", async () => {
  const harness = isolatedAuthRoute(owner);
  const response = await harness.route.POST(logoutRequest());
  assert.equal(response.status, 200);
  assert.deepEqual(harness.calls(), { deletedSessions: 1, requiredUsers: 0 });
});

test("legacy anonymous logout remains idempotent", async () => {
  const harness = isolatedAuthRoute(null);
  const response = await harness.route.POST(logoutRequest());
  assert.equal(response.status, 200);
  assert.deepEqual(harness.calls(), { deletedSessions: 1, requiredUsers: 0 });
});

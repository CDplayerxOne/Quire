// @vitest-environment node
import { memoryAdapter, type MemoryDB } from "better-auth/adapters/memory";
import { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createAuth, getAuth, type AuthEnv } from "./auth";

// Real Better Auth with the in-memory adapter: requests are handled in process,
// so nothing here touches the network or needs Google credentials.
const BASE_URL = "http://localhost:3000";

const env: AuthEnv = {
  BETTER_AUTH_SECRET: "test-secret-that-is-long-enough-for-better-auth",
  BETTER_AUTH_URL: BASE_URL,
  GOOGLE_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "test-client-secret",
};

function emptyDb(): MemoryDB {
  return { auth_user: [], auth_session: [], auth_account: [], auth_verification: [] };
}

function post(path: string, body: unknown): Request {
  return new Request(`${BASE_URL}/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE_URL },
    body: JSON.stringify(body),
  });
}

describe("createAuth", () => {
  it("answers the health check", async () => {
    const auth = createAuth({ database: memoryAdapter(emptyDb()), env });
    const response = await auth.handler(new Request(`${BASE_URL}/api/auth/ok`));
    expect(response.status).toBe(200);
  });

  it("starts Google sign-in with our client id and callback", async () => {
    const auth = createAuth({ database: memoryAdapter(emptyDb()), env });
    const response = await auth.handler(
      post("/sign-in/social", { provider: "google", callbackURL: "/dashboard" }),
    );
    expect(response.status).toBe(200);
    const { url } = (await response.json()) as { url: string };
    const google = new URL(url);
    expect(google.origin).toBe("https://accounts.google.com");
    expect(google.searchParams.get("client_id")).toBe(env.GOOGLE_CLIENT_ID);
    expect(google.searchParams.get("redirect_uri")).toBe(
      `${BASE_URL}/api/auth/callback/google`,
    );
    expect(google.searchParams.get("prompt")).toBe("select_account");
  });

  it("keeps its records in auth_* tables", async () => {
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });
    await auth.handler(post("/sign-in/social", { provider: "google", callbackURL: "/" }));
    // The OAuth state is the first thing written; it must not go to a bare "verification".
    expect(db.auth_verification).toHaveLength(1);
    expect(Object.keys(db).sort()).toEqual(
      ["auth_account", "auth_session", "auth_user", "auth_verification"],
    );
  });

  it("sends a failed Google callback back to sign-in with the error", async () => {
    // An expired or forged state fails before any request to Google is made.
    const auth = createAuth({ database: memoryAdapter(emptyDb()), env });
    const response = await auth.handler(
      new Request(`${BASE_URL}/api/auth/callback/google?code=c&state=unknown`),
    );
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location") ?? "", BASE_URL);
    expect(location.origin).toBe(BASE_URL);
    expect(location.pathname).toBe("/sign-in");
    expect(location.searchParams.get("error")).toBeTruthy();
  });

  it("refuses email and password sign-up", async () => {
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });
    const response = await auth.handler(
      post("/sign-up/email", {
        email: "someone@example.com",
        password: "a-long-enough-password",
        name: "Someone",
      }),
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(db.auth_user).toHaveLength(0);
  });

  it.each(Object.keys(env) as (keyof AuthEnv)[])(
    "names %s when it's missing",
    (name) => {
      const partial: AuthEnv = { ...env, [name]: undefined };
      expect(() => createAuth({ database: memoryAdapter(emptyDb()), env: partial })).toThrow(
        new RegExp(`Set ${name}`),
      );
    },
  );
});

describe("getAuth", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("names DATABASE_URL when it's missing, only once it's called", () => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    vi.stubEnv("DATABASE_URL", "");
    expect(() => getAuth()).toThrow(/Set DATABASE_URL/);
  });

  it("names a missing auth variable", () => {
    vi.stubEnv("DATABASE_URL", "postgresql+psycopg://u:p@localhost:5432/quire");
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "");
    expect(() => getAuth()).toThrow(/Set GOOGLE_CLIENT_SECRET/);
  });

  it("creates the instance once", () => {
    vi.stubEnv("DATABASE_URL", "postgresql+psycopg://u:p@localhost:5432/quire");
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    // A pg Pool connects on first query, so creating it opens no connection.
    expect(getAuth()).toBe(getAuth());
  });

  it("keeps one database pool when the module is loaded again, as a dev reload does", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql+psycopg://u:p@localhost:5432/quire");
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const first = (await import("./auth")).getAuth().options.database;
    vi.resetModules();
    const second = (await import("./auth")).getAuth().options.database;
    expect(second).toBeInstanceOf(Pool);
    expect(second).toBe(first);
  });
});

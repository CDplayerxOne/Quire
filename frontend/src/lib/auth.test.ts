// @vitest-environment node
import { memoryAdapter, type MemoryDB } from "better-auth/adapters/memory";
import { makeSignature } from "better-auth/crypto";
import { createLocalJWKSet, decodeJwt, jwtVerify, type JSONWebKeySet } from "jose";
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
  return {
    auth_user: [],
    auth_session: [],
    auth_account: [],
    auth_verification: [],
    auth_jwks: [],
  };
}

function post(path: string, body: unknown): Request {
  return new Request(`${BASE_URL}/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE_URL },
    body: JSON.stringify(body),
  });
}

type Auth = ReturnType<typeof createAuth>;

/**
 * Creates a user and a session straight in the memory adapter, then the signed
 * session cookie a browser would send, so no Google round trip is needed.
 */
async function signIn(auth: Auth, db: MemoryDB) {
  const ctx = await auth.$context;
  const user = await ctx.internalAdapter.createUser({
    email: "ada@example.com",
    name: "Ada Lovelace",
    emailVerified: true,
  }, { method: "test" });
  const session = await ctx.internalAdapter.createSession(user.id, false);
  expect(db.auth_session).toHaveLength(1);
  const signed = `${session.token}.${await makeSignature(session.token, ctx.secret)}`;
  const headers = new Headers({
    cookie: `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(signed)}`,
  });
  return { headers, user };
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
      ["auth_account", "auth_jwks", "auth_session", "auth_user", "auth_verification"],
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

  it("publishes an Ed25519 signing key at /api/auth/jwks", async () => {
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });
    const response = await auth.handler(new Request(`${BASE_URL}/api/auth/jwks`));
    expect(response.status).toBe(200);
    const { keys } = (await response.json()) as JSONWebKeySet;
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ kty: "OKP", crv: "Ed25519", alg: "EdDSA" });
    expect(keys[0].kid).toEqual(expect.any(String));
    expect(keys[0]).not.toHaveProperty("d");
    expect(db.auth_jwks).toHaveLength(1);
  });

  it("issues API tokens the backend can verify against the JWKS", async () => {
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });
    const { headers, user } = await signIn(auth, db);

    const { token } = await auth.api.getToken({ headers });
    const jwksResponse = await auth.handler(new Request(`${BASE_URL}/api/auth/jwks`));
    const jwks = createLocalJWKSet((await jwksResponse.json()) as JSONWebKeySet);
    const { payload, protectedHeader } = await jwtVerify(token, jwks, {
      issuer: BASE_URL,
      audience: "quire-api",
      algorithms: ["EdDSA"],
    });

    expect(protectedHeader.kid).toEqual(expect.any(String));
    expect(payload.sub).toBe(user.id);
    expect(payload.email).toBe("ada@example.com");
    expect(payload.name).toBe("Ada Lovelace");
    expect(payload.aud).toBe("quire-api");
    expect(payload.exp).toEqual(expect.any(Number));
    expect(payload.iat).toEqual(expect.any(Number));
    expect(payload.exp! - payload.iat!).toBeLessThanOrEqual(15 * 60);
    expect(payload.exp! * 1000).toBeLessThanOrEqual(Date.now() + 15 * 60 * 1000);
  });

  it("uses BETTER_AUTH_URL without a trailing slash as the issuer, as the backend does", async () => {
    const db = emptyDb();
    const auth = createAuth({
      database: memoryAdapter(db),
      env: { ...env, BETTER_AUTH_URL: `${BASE_URL}/` },
    });
    const { headers } = await signIn(auth, db);
    const { token } = await auth.api.getToken({ headers });
    expect(decodeJwt(token).iss).toBe(BASE_URL);
  });

  it("stores the signing key's private half encrypted", async () => {
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });
    await auth.handler(new Request(`${BASE_URL}/api/auth/jwks`));
    const [row] = db.auth_jwks as { privateKey: string }[];
    // An unencrypted key is the JWK itself, with its private "d" member.
    expect(row.privateKey).not.toContain('"d"');
    expect(row.privateKey).not.toContain('"kty"');
  });

  it("refuses a token without a live session", async () => {
    const auth = createAuth({ database: memoryAdapter(emptyDb()), env });
    const headers = new Headers({ cookie: "better-auth.session_token=unknown.sig" });
    await expect(auth.api.getToken({ headers })).rejects.toMatchObject({
      status: "UNAUTHORIZED",
    });
  });

  it("signs a token only when one is asked for, not on every session read", async () => {
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });
    const { headers } = await signIn(auth, db);
    const response = await auth.handler(
      new Request(`${BASE_URL}/api/auth/get-session`, { headers }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("set-auth-jwt")).toBeNull();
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

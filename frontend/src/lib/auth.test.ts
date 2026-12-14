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

function cookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";", 1)[0])
    .join("; ");
}

function signUpBody(overrides: Record<string, unknown> = {}) {
  return {
    username: "Ada_L",
    email: "ada@example.com",
    password: "correct horse battery",
    name: "Ada_L",
    ...overrides,
  };
}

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
    expect(payload.emailVerified).toBe(true);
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

describe("password sign-in", () => {
  it("creates a user with a username and signs them in", async () => {
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });
    const response = await auth.handler(post("/sign-up/email", signUpBody()));

    expect(response.status).toBe(200);
    // Usernames are stored lowercase; the typed form is kept for display.
    expect(db.auth_user).toEqual([
      expect.objectContaining({
        email: "ada@example.com",
        username: "ada_l",
        displayUsername: "Ada_L",
        emailVerified: false,
      }),
    ]);
    expect(db.auth_account).toEqual([
      expect.objectContaining({ providerId: "credential", password: expect.any(String) }),
    ]);
    expect(cookieHeader(response)).toMatch(/session_token=/);
  });

  it.each([
    ["username", "/sign-in/username", { username: "ADA_L" }],
    ["email", "/sign-in/email", { email: "Ada@Example.com" }],
  ])("signs in by %s", async (_, path, identifier) => {
    const auth = createAuth({ database: memoryAdapter(emptyDb()), env });
    await auth.handler(post("/sign-up/email", signUpBody()));

    const response = await auth.handler(
      post(path, { ...identifier, password: "correct horse battery" }),
    );

    expect(response.status).toBe(200);
    expect(cookieHeader(response)).toMatch(/session_token=/);
  });

  it.each([
    ["/sign-in/username", { username: "ada_l" }],
    ["/sign-in/email", { email: "ada@example.com" }],
    ["/sign-in/username", { username: "nobody" }],
  ])("refuses a wrong password or unknown user at %s", async (path, identifier) => {
    const auth = createAuth({ database: memoryAdapter(emptyDb()), env });
    await auth.handler(post("/sign-up/email", signUpBody()));

    const response = await auth.handler(post(path, { ...identifier, password: "wrong password" }));

    expect(response.status).toBe(401);
    expect(cookieHeader(response)).not.toMatch(/session_token=/);
  });

  it("refuses a username that's taken, whatever its case", async () => {
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });
    await auth.handler(post("/sign-up/email", signUpBody()));

    const response = await auth.handler(
      post("/sign-up/email", signUpBody({ username: "ADA_l", email: "other@example.com" })),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "USERNAME_IS_ALREADY_TAKEN" });
    expect(db.auth_user).toHaveLength(1);
  });

  it.each([
    ["is too short", { password: "seven77" }, "PASSWORD_TOO_SHORT"],
    ["is too long", { password: "x".repeat(129) }, "PASSWORD_TOO_LONG"],
  ])("refuses a password that %s", async (_, overrides, code) => {
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });
    const response = await auth.handler(post("/sign-up/email", signUpBody(overrides)));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code });
    expect(db.auth_user).toHaveLength(0);
  });

  it.each([
    ["is too short", "ab", "USERNAME_TOO_SHORT"],
    ["is too long", "a".repeat(31), "USERNAME_TOO_LONG"],
    ["has a space", "ada l", "INVALID_USERNAME"],
    ["has an @", "ada@l", "INVALID_USERNAME"],
  ])("refuses a username that %s", async (_, username, code) => {
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });
    const response = await auth.handler(post("/sign-up/email", signUpBody({ username })));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code });
    expect(db.auth_user).toHaveLength(0);
  });

  it("puts emailVerified false in API tokens for password accounts", async () => {
    const auth = createAuth({ database: memoryAdapter(emptyDb()), env });
    const signUp = await auth.handler(post("/sign-up/email", signUpBody()));
    const headers = new Headers({ cookie: cookieHeader(signUp) });

    const { token } = await auth.api.getToken({ headers });

    expect(decodeJwt(token)).toMatchObject({ email: "ada@example.com", emailVerified: false });
  });

  it("won't let a sign-up mark its own email verified", async () => {
    // The backend trusts emailVerified when it links legacy rows by email.
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });

    await auth.handler(post("/sign-up/email", signUpBody({ emailVerified: true })));

    expect(db.auth_user).toEqual([expect.objectContaining({ emailVerified: false })]);
  });

  it("requires a username to create an account", async () => {
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });
    const withoutUsername: Record<string, unknown> = signUpBody();
    delete withoutUsername.username;

    const response = await auth.handler(post("/sign-up/email", withoutUsername));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "INVALID_USERNAME" });
    expect(db.auth_user).toHaveLength(0);
  });

  it("keeps the display username to the username's own letters", async () => {
    // Otherwise "eve" could show up as "Grace".
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });

    const response = await auth.handler(
      post("/sign-up/email", signUpBody({ username: "eve", displayUsername: "Grace" })),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "INVALID_DISPLAY_USERNAME" });
    expect(db.auth_user).toHaveLength(0);
  });

  it("keeps the display username in step when the username changes", async () => {
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });
    const signUp = await auth.handler(post("/sign-up/email", signUpBody()));
    const cookie = cookieHeader(signUp);
    const update = (body: unknown) => {
      const request = post("/update-user", body);
      request.headers.set("cookie", cookie);
      return auth.handler(request);
    };

    expect((await update({ username: "Ada_Byron" })).status).toBe(200);
    expect(db.auth_user).toEqual([
      expect.objectContaining({ username: "ada_byron", displayUsername: "Ada_Byron" }),
    ]);

    const renamed = await update({ displayUsername: "Grace" });
    expect(renamed.status).toBe(400);
    expect(await renamed.json()).toMatchObject({ code: "INVALID_DISPLAY_USERNAME" });
    expect(db.auth_user).toEqual([expect.objectContaining({ displayUsername: "Ada_Byron" })]);
  });
});

describe("account linking", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** An unsigned ID token: Better Auth reads Google's profile from it after the code exchange. */
  function googleIdToken(claims: Record<string, unknown>): string {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    return `${encode({ alg: "RS256", typ: "JWT" })}.${encode(claims)}.signature`;
  }

  /**
   * Runs a whole Google sign-in for `email`. Only Google's token endpoint is
   * stubbed; the state, cookies and callback go through Better Auth as usual.
   */
  async function signInWithGoogle(auth: Auth, email: string) {
    const start = await auth.handler(
      post("/sign-in/social", {
        provider: "google",
        callbackURL: "/dashboard",
        errorCallbackURL: "/sign-in",
      }),
    );
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state") ?? "";
    const idToken = googleIdToken({
      iss: "https://accounts.google.com",
      aud: env.GOOGLE_CLIENT_ID,
      sub: "google-subject-1",
      email,
      email_verified: true,
      name: "Google Person",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const target = input instanceof Request ? input.url : String(input);
        if (!target.startsWith("https://oauth2.googleapis.com/token")) {
          throw new Error(`Unexpected request to ${target}`);
        }
        return Response.json({
          access_token: "google-access-token",
          id_token: idToken,
          token_type: "Bearer",
          expires_in: 3600,
          scope: "openid email profile",
        });
      }),
    );
    return auth.handler(
      new Request(
        `${BASE_URL}/api/auth/callback/google?code=google-code&state=${encodeURIComponent(state)}`,
        { headers: { cookie: cookieHeader(start) } },
      ),
    );
  }

  it("signs a new Google user in, as a control for the tests below", async () => {
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });

    const response = await signInWithGoogle(auth, "grace@example.com");

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/dashboard");
    expect(db.auth_user).toEqual([
      expect.objectContaining({ email: "grace@example.com", emailVerified: true }),
    ]);
  });

  it("won't join a Google sign-in to a password account with the same unverified email", async () => {
    // Someone signs up with another person's address. When that person signs in
    // with Google, they must not land in (or be merged into) that account.
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });
    await auth.handler(post("/sign-up/email", signUpBody({ email: "grace@example.com" })));
    const [squatter] = db.auth_user as { id: string }[];
    const sessionsBefore = db.auth_session.length;

    const response = await signInWithGoogle(auth, "grace@example.com");

    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location") ?? "", BASE_URL);
    expect(location.pathname).toBe("/sign-in");
    expect(location.searchParams.get("error")).toBe("account_not_linked");
    expect(db.auth_account).toEqual([
      expect.objectContaining({ userId: squatter.id, providerId: "credential" }),
    ]);
    expect(db.auth_user).toEqual([expect.objectContaining({ emailVerified: false })]);
    expect(db.auth_session).toHaveLength(sessionsBefore);
  });

  it("won't add a password to a Google account with the same email", async () => {
    const db = emptyDb();
    const auth = createAuth({ database: memoryAdapter(db), env });
    await signInWithGoogle(auth, "grace@example.com");

    const response = await auth.handler(
      post("/sign-up/email", signUpBody({ email: "grace@example.com" })),
    );

    expect(response.status).toBe(422);
    expect(db.auth_user).toHaveLength(1);
    expect(db.auth_account).toEqual([expect.objectContaining({ providerId: "google" })]);
    const signIn = await auth.handler(
      post("/sign-in/email", { email: "grace@example.com", password: "correct horse battery" }),
    );
    expect(signIn.status).toBe(401);
  });

  it("links only when both emails are verified, and never by provider name alone", async () => {
    const auth = createAuth({ database: memoryAdapter(emptyDb()), env });
    expect(auth.options.account?.accountLinking).toEqual({
      enabled: true,
      requireLocalEmailVerified: true,
      trustedProviders: [],
      allowDifferentEmails: false,
      updateUserInfoOnLink: false,
    });
  });
});

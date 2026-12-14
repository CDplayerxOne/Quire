import "server-only";

import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { jwt } from "better-auth/plugins/jwt";
import { USERNAME_ERROR_CODES, username } from "better-auth/plugins/username";
import { Pool } from "pg";

import { toPgConnectionString } from "./db-url";

const AUTH_ENV_NAMES = [
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_URL",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
] as const;

export type AuthEnv = Record<(typeof AUTH_ENV_NAMES)[number], string | undefined>;

export interface CreateAuthOptions {
  database: BetterAuthOptions["database"];
  env: AuthEnv;
}

function required(env: AuthEnv, name: keyof AuthEnv): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Set ${name} to use sign-in. See frontend/README.md.`);
  return value;
}

/** The `aud` claim of API tokens. The backend accepts only this audience. */
export const API_TOKEN_AUDIENCE = "quire-api";

/**
 * The username plugin leaves the username optional at sign-up and takes any
 * displayUsername. Quire requires a username and keeps displayUsername to the
 * username's own letters (only the case may differ), so nobody can show up
 * under someone else's name. Runs before the plugin's own checks.
 */
const usernameRules = createAuthMiddleware(async (ctx) => {
  if (ctx.path !== "/sign-up/email" && ctx.path !== "/update-user") return;
  const body: Record<string, unknown> = ctx.body ?? {};
  const name = body.username;
  if (ctx.path === "/sign-up/email" && typeof name !== "string") {
    throw APIError.from("BAD_REQUEST", USERNAME_ERROR_CODES.INVALID_USERNAME);
  }
  if (body.displayUsername === undefined) {
    // A new username brings its display form with it.
    if (typeof name === "string") body.displayUsername = name;
    return;
  }
  if (
    typeof name !== "string" ||
    typeof body.displayUsername !== "string" ||
    body.displayUsername.toLowerCase() !== name.toLowerCase()
  ) {
    throw APIError.from("BAD_REQUEST", USERNAME_ERROR_CODES.INVALID_DISPLAY_USERNAME);
  }
});

/** Builds a Better Auth instance. Tests pass the memory adapter; the app uses getAuth(). */
export function createAuth({ database, env }: CreateAuthOptions) {
  // Better Auth drops a trailing slash from its base URL; the issuer must match
  // it, since the backend compares iss with BETTER_AUTH_URL the same way.
  const baseURL = required(env, "BETTER_AUTH_URL").replace(/\/+$/, "");
  return betterAuth({
    baseURL,
    secret: required(env, "BETTER_AUTH_SECRET"),
    database,
    // Google, or a username or email with a password (SPEC §9). There's no
    // email service yet, so addresses aren't verified and there's no reset.
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
      autoSignIn: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
    },
    socialProviders: {
      google: {
        clientId: required(env, "GOOGLE_CLIENT_ID"),
        clientSecret: required(env, "GOOGLE_CLIENT_SECRET"),
        prompt: "select_account",
      },
    },
    // A callback that fails before its own errorCallbackURL is known (an expired
    // or missing state) lands on sign-in, which explains it, not Better Auth's page.
    onAPIError: { errorURL: "/sign-in" },
    hooks: { before: usernameRules },
    // A password account's email is unverified, so anyone could sign up with
    // someone else's address. Linking by email therefore needs both sides
    // verified: Google's email_verified claim and the existing user's own flag.
    // Trusting a provider by name would skip the first check, so none is.
    account: {
      modelName: "auth_account",
      accountLinking: {
        enabled: true,
        requireLocalEmailVerified: true,
        trustedProviders: [],
        allowDifferentEmails: false,
        updateUserInfoOnLink: false,
      },
    },
    // The backend already owns a `user` table, so Better Auth's tables get a prefix.
    user: { modelName: "auth_user" },
    session: { modelName: "auth_session" },
    verification: { modelName: "auth_verification" },
    plugins: [
      // Sign-up takes a username (3 to 30 letters, digits, "_" or "."), stored
      // lowercase with the typed form kept as displayUsername. Sign-in takes the
      // username or the email. Adds username and displayUsername to auth_user.
      username(),
      // Short-lived tokens for the FastAPI backend, which verifies them against
      // the public keys at /api/auth/jwks. Keep this contract in step with the
      // backend's token verification.
      jwt({
        jwks: { keyPairConfig: { alg: "EdDSA", crv: "Ed25519" } },
        jwt: {
          issuer: baseURL,
          audience: API_TOKEN_AUDIENCE,
          expirationTime: "15m",
          // sub is the user id (Better Auth's default subject).
          // The backend links legacy rows by email only when emailVerified is true.
          definePayload: ({ user }) => ({
            email: user.email,
            emailVerified: user.emailVerified,
            name: user.name,
          }),
        },
        schema: { jwks: { modelName: "auth_jwks" } },
        // Tokens come from /api/auth/token or getApiToken(), not from every
        // session read, so a page render doesn't sign a JWT it won't use.
        disableSettingJwtHeader: true,
      }),
      // nextCookies must stay last so it sees cookies set by the plugins before it.
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

let instance: Auth | undefined;

// Dev reloads evaluate this module again, and each copy would open its own pool
// and leave the old one's connections behind. The pool lives on globalThis so
// every copy shares it.
const poolHolder = globalThis as typeof globalThis & {
  quireAuthPool?: { connectionString: string; pool: Pool };
};

function sharedPool(connectionString: string): Pool {
  const held = poolHolder.quireAuthPool;
  if (held?.connectionString === connectionString) return held.pool;
  const pool = new Pool({ connectionString });
  poolHolder.quireAuthPool = { connectionString, pool };
  return pool;
}

/**
 * The app's Better Auth instance, created on first use. Nothing runs at import,
 * so `next build` and the e2e tests work without any auth environment variables.
 */
export function getAuth(): Auth {
  if (!instance) {
    const connectionString = toPgConnectionString(process.env.DATABASE_URL);
    const env = Object.fromEntries(
      AUTH_ENV_NAMES.map((name) => [name, process.env[name]]),
    ) as AuthEnv;
    instance = createAuth({ database: sharedPool(connectionString), env });
  }
  return instance;
}

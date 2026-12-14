import "server-only";

import { betterAuth, type BetterAuthOptions } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { jwt } from "better-auth/plugins/jwt";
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

/** Builds a Better Auth instance. Tests pass the memory adapter; the app uses getAuth(). */
export function createAuth({ database, env }: CreateAuthOptions) {
  // Better Auth drops a trailing slash from its base URL; the issuer must match
  // it, since the backend compares iss with BETTER_AUTH_URL the same way.
  const baseURL = required(env, "BETTER_AUTH_URL").replace(/\/+$/, "");
  return betterAuth({
    baseURL,
    secret: required(env, "BETTER_AUTH_SECRET"),
    database,
    // Google is the only way in (SPEC §9).
    emailAndPassword: { enabled: false },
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
    // The backend already owns a `user` table, so Better Auth's tables get a prefix.
    user: { modelName: "auth_user" },
    session: { modelName: "auth_session" },
    account: { modelName: "auth_account" },
    verification: { modelName: "auth_verification" },
    plugins: [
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
          definePayload: ({ user }) => ({ email: user.email, name: user.name }),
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

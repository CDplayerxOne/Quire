import "server-only";

import { betterAuth, type BetterAuthOptions } from "better-auth";
import { nextCookies } from "better-auth/next-js";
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

/** Builds a Better Auth instance. Tests pass the memory adapter; the app uses getAuth(). */
export function createAuth({ database, env }: CreateAuthOptions) {
  return betterAuth({
    baseURL: required(env, "BETTER_AUTH_URL"),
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
    // nextCookies must stay last so it sees cookies set by the plugins before it.
    plugins: [nextCookies()],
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

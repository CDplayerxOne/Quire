import "server-only";

import { getSessionCookie } from "better-auth/cookies";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { getAuth, type Auth } from "./auth";
import { safeCallbackURL } from "./safe-redirect";

export type Session = NonNullable<Awaited<ReturnType<Auth["api"]["getSession"]>>>;

/**
 * The signed-in user's session, or null. With no session cookie it returns
 * early, so signed-out pages never need the database or auth configuration.
 */
export async function getSession(): Promise<Session | null> {
  const requestHeaders = await headers();
  if (!getSessionCookie(requestHeaders)) return null;
  return getAuth().api.getSession({ headers: requestHeaders });
}

/** Like getSession, but sends signed-out visitors to sign-in and back to `next` after. */
export async function requireSession(next: string): Promise<Session> {
  const session = await getSession();
  if (!session) {
    redirect(`/sign-in?callbackURL=${encodeURIComponent(safeCallbackURL(next))}`);
  }
  return session;
}

/** What Better Auth's client returns as `error` when a request is refused. */
export interface AuthError {
  status: number;
  code?: string;
}

export const TOO_MANY_TRIES = "Too many tries. Wait a minute, then try again.";

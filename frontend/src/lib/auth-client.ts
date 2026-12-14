import { createAuthClient } from "better-auth/react";

// Same origin as the app: the client calls /api/auth on whatever host served the page.
export const authClient = createAuthClient();

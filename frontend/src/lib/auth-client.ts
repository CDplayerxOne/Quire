import { jwtClient, usernameClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

// Same origin as the app: the client calls /api/auth on whatever host served the page.
export const authClient = createAuthClient({ plugins: [jwtClient(), usernameClient()] });

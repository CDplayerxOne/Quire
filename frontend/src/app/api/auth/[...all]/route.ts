import { toNextJsHandler } from "better-auth/next-js";

import { getAuth } from "@/lib/auth";

// The auth instance is looked up per request, so building the app needs no auth env.
export const { GET, POST, PATCH, PUT, DELETE } = toNextJsHandler((request) =>
  getAuth().handler(request),
);

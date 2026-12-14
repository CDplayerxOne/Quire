import type { Metadata } from "next";

import { SignInScreen } from "@/components/auth/SignInScreen";
import { safeCallbackURL } from "@/lib/safe-redirect";

export const metadata: Metadata = {
  title: "Sign in · Quire",
};

type SearchParams = Record<string, string | string[] | undefined>;

// A repeated parameter is ambiguous, so it counts as missing.
function single(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const mode = single(params.mode) === "sign-up" ? "sign-up" : "sign-in";
  return <SignInScreen mode={mode} callbackURL={safeCallbackURL(single(params.callbackURL))} />;
}

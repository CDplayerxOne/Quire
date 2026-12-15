import type { Metadata } from "next";

import { SignInScreen, type SignInMode } from "@/components/auth/SignInScreen";
import { safeCallbackURL } from "@/lib/safe-redirect";

type SearchParams = Record<string, string | string[] | undefined>;

interface Props {
  searchParams: Promise<SearchParams>;
}

// A repeated parameter is ambiguous, so it counts as missing.
function single(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function modeOf(params: SearchParams): SignInMode {
  return single(params.mode) === "sign-up" ? "sign-up" : "sign-in";
}

// Each mode has its own title, which Next.js's route announcer reads out when
// the person switches between them.
export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const mode = modeOf(await searchParams);
  return { title: mode === "sign-up" ? "Create an account · Quire" : "Sign in · Quire" };
}

export default async function SignInPage({ searchParams }: Props) {
  const params = await searchParams;
  return (
    <SignInScreen
      mode={modeOf(params)}
      callbackURL={safeCallbackURL(single(params.callbackURL))}
      callbackError={single(params.error)}
    />
  );
}

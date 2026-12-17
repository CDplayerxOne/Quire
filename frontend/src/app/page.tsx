import Link from "next/link";

import { SignOutButton } from "@/components/auth/SignOutButton";
import { Logo } from "@/components/brand/Logo";
import { buttonVariants } from "@/components/ui/button";
import { getSession } from "@/lib/session";

// A placeholder until the Docs and Stacks screens land.
export default async function Home() {
  const session = await getSession();

  return (
    <main className="flex min-h-dvh items-center justify-center bg-ground px-6 py-12">
      <div className="flex w-full max-w-sm flex-col gap-8">
        <div className="flex items-center gap-2">
          <Logo size={32} />
          <span
            aria-hidden="true"
            className="text-2xl font-semibold tracking-[-0.03em] text-fg font-stretch-85%"
          >
            quire
          </span>
        </div>
        <div className="flex flex-col gap-2">
          <h1 className="text-3xl font-semibold tracking-[-0.02em] text-fg">
            Quire is being rebuilt.
          </h1>
          {session && (
            <p className="text-sm text-muted">Signed in as {session.user.name}.</p>
          )}
        </div>
        {session ? (
          <div className="flex flex-col gap-3">
            <Link href="/docs" className={buttonVariants({ size: "lg" })}>
              Open docs
            </Link>
            <Link href="/settings" className={buttonVariants({ variant: "secondary", size: "lg" })}>
              Settings
            </Link>
            <SignOutButton />
          </div>
        ) : (
          <Link href="/sign-in" className={buttonVariants({ size: "lg" })}>
            Sign in
          </Link>
        )}
      </div>
    </main>
  );
}

import Link from "next/link";

/** A link back to sign-in that returns to `next` afterwards. */
export function SignInAgain({ next }: { next: string }) {
  return (
    <Link
      href={`/sign-in?callbackURL=${encodeURIComponent(next)}`}
      className="font-medium text-fg underline underline-offset-4"
    >
      Sign in again
    </Link>
  );
}

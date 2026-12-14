// Backslashes and control characters let browsers read "/\evil.example" or
// "/\tevil" as another host, so any of them rejects the value.
const UNSAFE_CHARACTER = /[\\\u0000-\u001f\u007f]/;

/**
 * Returns `value` if it's a path on this site, otherwise "/". Use it on every
 * callbackURL taken from a query string, so sign-in can't redirect elsewhere.
 */
export function safeCallbackURL(value: string | null | undefined): string {
  if (!value) return "/";
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  if (UNSAFE_CHARACTER.test(value)) return "/";
  return value;
}

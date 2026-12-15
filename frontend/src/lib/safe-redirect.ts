// Backslashes and control characters let browsers read "/\evil.example" or
// "/\tevil" as another host, so any of them rejects the value.
const UNSAFE_CHARACTER = /[\\\u0000-\u001f\u007f-\u009f]/;
// "%2F" and "%5C" become "/" and "\" wherever the path is decoded before a
// redirect. Better Auth refuses them in a callback's path too.
const ENCODED_SEPARATOR = /%2f|%5c/i;
const PARSE_ORIGIN = "https://quire.invalid";

/**
 * Returns `value` if it's a path on this site, otherwise "/". Use it on every
 * callbackURL taken from a query string, so sign-in can't redirect elsewhere.
 */
export function safeCallbackURL(value: string | null | undefined): string {
  if (!value) return "/";
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  if (UNSAFE_CHARACTER.test(value)) return "/";
  const path = value.split(/[?#]/, 1)[0];
  if (ENCODED_SEPARATOR.test(path)) return "/";
  try {
    if (new URL(value, PARSE_ORIGIN).origin !== PARSE_ORIGIN) return "/";
  } catch {
    return "/";
  }
  return value;
}

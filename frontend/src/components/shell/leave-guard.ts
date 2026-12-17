/** What the browser's confirm asks when a link would drop unsaved edits. */
export const LEAVE_MESSAGE = "You have unsaved changes. Leave this doc without saving them?";

/** True when it's fine to leave the page; may ask the person first. */
export type CanLeave = () => boolean;

/**
 * Asks before leaving only when something is unsaved. The browser's own confirm:
 * it's synchronous, which a link's onNavigate needs, and accessible as it is.
 */
export function confirmLeave(unsaved: boolean): boolean {
  return !unsaved || window.confirm(LEAVE_MESSAGE);
}

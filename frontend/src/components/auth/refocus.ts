/**
 * Moves focus to `element`, so screen readers read it with its description.
 *
 * If it already has focus (Enter submitted the form from that field), focusing
 * it again does nothing and nothing is read. Blurring it first makes the move a
 * real one. Field errors aren't live regions (DESIGN.md, Text fields), so this
 * focus move is what reads them.
 */
export function refocus(element: HTMLElement | null) {
  if (!element) return;
  if (element === document.activeElement) element.blur();
  element.focus();
}

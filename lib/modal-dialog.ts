export const MODAL_FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/** Where Tab should land inside a modal dialog. `null` leaves native tab order alone. */
export function modalFocusMove(input: {
  count: number;
  index: number;
  shift: boolean;
}): number | null {
  if (input.count <= 0) return null;
  if (input.index < 0) return input.shift ? input.count - 1 : 0;
  if (input.shift && input.index === 0) return input.count - 1;
  if (!input.shift && input.index === input.count - 1) return 0;
  return null;
}

/** Returns true when focus wrapped so the caller should preventDefault(). */
export function focusModalTab(
  items: readonly { focus(): void }[],
  index: number,
  shift: boolean,
): boolean {
  const move = modalFocusMove({ count: items.length, index, shift });
  if (move === null) return false;
  items[move]?.focus();
  return true;
}

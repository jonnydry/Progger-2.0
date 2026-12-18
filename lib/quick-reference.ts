export type ReadingPanel = 'strings' | 'theory' | null;

export type QuickTriggerVisibilityInput = {
  page: string;
  heroRect: { bottom: number; height: number } | null;
  headerBottom: number;
  locked: boolean;
};

/**
 * Show the compact header reference trigger only on Explore once the hero
 * selection bar has scrolled beneath the sticky header. While the trigger is
 * focused or its switcher dialog is open (`locked`), keep it mounted so
 * closing a tall panel cannot clamp scroll and drop focus.
 */
export function shouldShowQuickTrigger({
  page,
  heroRect,
  headerBottom,
  locked,
}: QuickTriggerVisibilityInput): boolean {
  if (page !== 'explore') return false;
  if (locked) return true;
  if (!heroRect || heroRect.height <= 0) return false;
  return heroRect.bottom <= headerBottom;
}

/**
 * Keep the two below-neck reading panels (`strings` and `theory`) mutually
 * exclusive without accidentally clearing a newly opened panel when the
 * previously open sibling emits its closing toggle event.
 */
export function nextReadingPanel(
  current: ReadingPanel,
  target: Exclude<ReadingPanel, null>,
  open: boolean,
): ReadingPanel {
  if (open) return target;
  return current === target ? null : current;
}

export function countOpenWorkspacePanels(state: {
  overviewOpen: boolean;
  phrasesOpen: boolean;
  readingPanel: ReadingPanel;
}): number {
  return (
    (state.overviewOpen ? 1 : 0) +
    (state.phrasesOpen ? 1 : 0) +
    (state.readingPanel !== null ? 1 : 0)
  );
}

/** Preserve unusual enharmonic roots at the front of the picker without mutating ROOTS. */
export function quickRootOptions(
  currentRoot: string,
  roots: readonly string[],
): string[] {
  return roots.includes(currentRoot) ? [...roots] : [currentRoot, ...roots];
}

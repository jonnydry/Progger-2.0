import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ROOTS } from '../lib/music.ts';
import {
  countOpenWorkspacePanels,
  nextReadingPanel,
  quickRootOptions,
  shouldShowQuickTrigger,
} from '../lib/quick-reference.ts';

void test('quick trigger only appears on Explore once the selection bar scrolls beneath the header', () => {
  assert.equal(
    shouldShowQuickTrigger({
      page: 'explore',
      heroRect: { bottom: 160, height: 76 },
      headerBottom: 76,
      locked: false,
    }),
    false,
  );
  assert.equal(
    shouldShowQuickTrigger({
      page: 'explore',
      heroRect: { bottom: 76, height: 76 },
      headerBottom: 76,
      locked: false,
    }),
    true,
  );
  assert.equal(
    shouldShowQuickTrigger({
      page: 'explore',
      heroRect: { bottom: -40, height: 76 },
      headerBottom: 112,
      locked: false,
    }),
    true,
  );
});

void test('quick trigger stays hidden on Match and ignores zero-height hidden Explore rects', () => {
  assert.equal(
    shouldShowQuickTrigger({
      page: 'match',
      heroRect: { bottom: 0, height: 0 },
      headerBottom: 76,
      locked: false,
    }),
    false,
  );
  assert.equal(
    shouldShowQuickTrigger({
      page: 'match',
      heroRect: { bottom: -20, height: 76 },
      headerBottom: 76,
      locked: true,
    }),
    false,
  );
  assert.equal(
    shouldShowQuickTrigger({
      page: 'explore',
      heroRect: { bottom: 0, height: 0 },
      headerBottom: 76,
      locked: false,
    }),
    false,
  );
});

void test('quick trigger stays mounted while locked on Explore even if panel collapse clamps scroll upward', () => {
  assert.equal(
    shouldShowQuickTrigger({
      page: 'explore',
      heroRect: { bottom: 420, height: 76 },
      headerBottom: 76,
      locked: true,
    }),
    true,
  );
});

void test('reading panel coordination keeps strings and theory mutually exclusive without stale close races', () => {
  assert.equal(nextReadingPanel(null, 'strings', true), 'strings');
  assert.equal(nextReadingPanel('strings', 'theory', true), 'theory');
  // The closing toggle event from the displaced sibling must not clear the newly opened panel.
  assert.equal(nextReadingPanel('theory', 'strings', false), 'theory');
  assert.equal(nextReadingPanel('theory', 'theory', false), null);
  assert.equal(nextReadingPanel('strings', 'strings', false), null);
});

void test('workspace panel counter tallies every open secondary block', () => {
  assert.equal(
    countOpenWorkspacePanels({
      overviewOpen: false,
      phrasesOpen: false,
      readingPanel: null,
    }),
    0,
  );
  assert.equal(
    countOpenWorkspacePanels({
      overviewOpen: true,
      phrasesOpen: true,
      readingPanel: 'theory',
    }),
    3,
  );
  assert.equal(
    countOpenWorkspacePanels({
      overviewOpen: false,
      phrasesOpen: true,
      readingPanel: 'strings',
    }),
    2,
  );
});

void test('quickRootOptions preserves unusual enharmonic roots without mutating ROOTS', () => {
  const snapshot = [...ROOTS];
  assert.deepEqual(quickRootOptions('A', ROOTS), snapshot);
  const withEnharmonic = quickRootOptions('Cb', ROOTS);
  assert.equal(withEnharmonic[0], 'Cb');
  assert.equal(withEnharmonic.length, snapshot.length + 1);
  assert.deepEqual(ROOTS, snapshot);
});

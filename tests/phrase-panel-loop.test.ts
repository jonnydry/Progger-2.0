import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gotoApp, openPhrases } from './app-page.ts';
import { launchNamed } from './browser-launch.ts';
import { acquireDevServer } from './dev-server.ts';
import {
  playLooping,
  restartFlags,
  watchRestart,
} from './phrase-panel-helpers.ts';

/**
 * Loop off during a pass must call finishPass and return. Falling
 * through to start() sets "Starting…" and puts the playhead back on
 * bar 1, so this fails if that handoff is removed.
 */
void test('turning Loop off mid-pass keeps the running pass', async (t) => {
  const browser = await launchNamed('chromium', t);
  const server = await acquireDevServer();
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  try {
    await gotoApp(page, server.origin);
    await openPhrases(page, { openFolds: true });
    await page
      .locator('button[aria-pressed="true"]', { hasText: '2 bars' })
      .waitFor();
    const tempo = await page
      .locator('label.phrase-tempo:not(.phrase-swing) input')
      .inputValue();
    assert.equal(tempo, '96');

    await playLooping(page, { minLeft: 12, maxLeft: 80 });
    await watchRestart(page);

    const turnedOffAt = Date.now();
    await page.locator('.phrase-action', { hasText: 'Loop' }).click();

    const landed = await page
      .waitForFunction(
        () => {
          const head = document.querySelector<HTMLElement>(
            '[data-phrase-playhead]:not([hidden])',
          );
          return head?.dataset.phrasePlayhead === 'land';
        },
        undefined,
        { timeout: 3500 },
      )
      .then(() => true)
      .catch(() => false);
    const flags = await restartFlags(page);
    assert.equal(
      flags.restarted,
      false,
      'Loop off restarted playback from bar 1',
    );
    assert.equal(
      flags.sawStarting,
      false,
      `Loop off restarted playback (${flags.status})`,
    );
    assert.equal(
      landed,
      true,
      'the running pass did not reach its closing note',
    );
    assert.match(flags.status, /Playing this phrase\./);

    const remaining = 5000 - (Date.now() - turnedOffAt);
    await page
      .locator('#phrase-seed-help', {
        hasText: 'Same seed replays this phrase.',
      })
      .waitFor({ timeout: Math.max(500, remaining) });
  } finally {
    await page.close();
    await browser.close();
    await server.release();
  }
});

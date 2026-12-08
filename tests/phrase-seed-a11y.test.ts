import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Browser, CDPSession, Page } from 'playwright';
import { gotoApp, openPhrases } from './app-page.ts';
import { launchNamed } from './browser-launch.ts';
import { acquireDevServer } from './dev-server.ts';

type AxNode = {
  ignored?: boolean;
  role?: { value?: string };
  name?: { value?: string };
  description?: { value?: string };
};

const SEED_HINT = 'Same seed replays this phrase.';

void test(
  'seed disclosure exposes one browse-mode hint and keeps a stable accessible description while playing',
  { timeout: 60_000 },
  async (t) => {
    let browser: Browser | undefined;
    let page: Page | undefined;
    let cdp: CDPSession | undefined;
    let server: Awaited<ReturnType<typeof acquireDevServer>> | undefined;
    try {
      browser = await launchNamed('chromium', t);
      server = await acquireDevServer();
      page = await browser.newPage({
        viewport: { width: 1280, height: 900 },
        deviceScaleFactor: 1,
      });
      await gotoApp(page, server.origin);
      await openPhrases(page, { openFolds: true });

      const seedFold = page.locator('details.deck-seed');
      if ((await seedFold.getAttribute('open')) === null) {
        await seedFold.locator('> summary').click();
      }
      await page.locator('#phrase-seed').waitFor({ state: 'visible' });

      cdp = await page.context().newCDPSession(page);

      const snapshotSeedA11y = async () => {
        const { nodes } = (await cdp!.send('Accessibility.getFullAXTree')) as {
          nodes: AxNode[];
        };
        const visibleHintNodes = nodes.filter(
          (node) =>
            !node.ignored &&
            node.role?.value === 'StaticText' &&
            node.name?.value === SEED_HINT,
        );
        const seedTextboxes = nodes.filter(
          (node) =>
            !node.ignored &&
            node.role?.value === 'textbox' &&
            node.name?.value === 'Seed',
        );
        assert.equal(
          seedTextboxes.length,
          1,
          'expected exactly one accessible Seed textbox node',
        );
        return {
          visibleHintCount: visibleHintNodes.length,
          seedDescription: seedTextboxes[0]?.description?.value ?? null,
        };
      };

      // Idle with Seed expanded: browse mode hears the hint once (from
      // #phrase-seed-help), and the Seed input still gets the description from
      // the hidden #phrase-seed-note target.
      const idle = await snapshotSeedA11y();
      assert.equal(
        idle.visibleHintCount,
        1,
        'expected exactly one unignored StaticText node for the seed hint when Seed is open',
      );
      assert.equal(idle.seedDescription, SEED_HINT);

      // While looping, #phrase-seed-help changes to live playback status, yet
      // #phrase-seed retains its static accessible description.
      await page.locator('.deck-key-loop').click();
      await page.locator('.deck-key-play').click();
      await page
        .locator('#phrase-seed-help', { hasText: 'Looping this phrase.' })
        .waitFor({ timeout: 15_000 });

      const playing = await snapshotSeedA11y();
      assert.equal(playing.visibleHintCount, 0);
      assert.equal(playing.seedDescription, SEED_HINT);

      await page.locator('.deck-key-play').click();
    } finally {
      await cdp?.detach().catch(() => {});
      await page?.close().catch(() => {});
      await browser?.close().catch(() => {});
      await server?.release();
    }
  },
);

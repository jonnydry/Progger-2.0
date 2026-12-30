import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Browser, Page } from 'playwright';
import { gotoApp, selectOption } from './app-page.ts';
import { launchNamed } from './browser-launch.ts';
import { acquireDevServer } from './dev-server.ts';

void test(
  'closing a MusicSelect never steals focus back after another control or menu takes focus',
  { timeout: 60_000 },
  async (t) => {
    let browser: Browser | undefined;
    let page: Page | undefined;
    let server: Awaited<ReturnType<typeof acquireDevServer>> | undefined;
    try {
      browser = await launchNamed('chromium', t);
      server = await acquireDevServer();
      page = await browser.newPage({
        viewport: { width: 1280, height: 900 },
        deviceScaleFactor: 1,
      });
      await gotoApp(page, server.origin, { waitUntil: 'networkidle' });

      // 1. Standalone close still returns focus to the combobox trigger for
      // both Select (selection + Escape) and searchable Combobox (Escape).
      await page
        .getByRole('group', { name: 'Fretboard view' })
        .getByRole('button', { name: 'Connected forms', exact: true })
        .click();
      await page.locator('.connection-caption').waitFor({ state: 'visible' });

      const activeForm = page.getByRole('combobox', {
        name: 'Active form starting fret on low E',
      });
      await selectOption(
        activeForm,
        page.getByRole('option', { name: /^Open ·/ }),
      );
      await page.waitForFunction(
        () =>
          document.activeElement?.getAttribute('aria-label') ===
          'Active form starting fret on low E',
        undefined,
        { timeout: 2_000 },
      );

      await activeForm.click();
      await page
        .getByRole('option', { name: /^Open ·/ })
        .waitFor({ state: 'visible' });
      await page.keyboard.press('Escape');
      await page.waitForFunction(
        () =>
          document.activeElement?.getAttribute('aria-label') ===
          'Active form starting fret on low E',
        undefined,
        { timeout: 2_000 },
      );

      const scaleTrigger = page.locator('#explore-type');
      await scaleTrigger.click();
      const scaleSearch = page.getByRole('combobox', { name: 'Search scale' });
      await scaleSearch.waitFor({ state: 'visible' });
      await page.keyboard.press('Escape');
      await scaleSearch.waitFor({ state: 'hidden' });
      await page.waitForFunction(
        () => document.activeElement?.id === 'explore-type',
        undefined,
        { timeout: 2_000 },
      );

      // 2. Back-to-back menu switches (Active form -> Whole-neck overview ->
      // Jump to fret) must not let the closing popup's exit transition
      // yank focus back and close the newly opened menu via focusOut.
      const overviewButton = page.getByRole('button', {
        name: 'Whole-neck overview',
      });
      const jump = page.getByRole('combobox', { name: 'Jump to fret' });

      for (let cycle = 0; cycle < 8; cycle += 1) {
        if ((await overviewButton.getAttribute('aria-expanded')) === 'true') {
          await overviewButton.click();
        }

        await activeForm.click();
        await page.getByRole('option', { name: /^Open ·/ }).click();

        // Start watching for focus theft only after another control actually
        // takes focus, so a slow runner that finishes the 100ms exit before
        // overviewButton is clicked does not produce a false failure.
        await page.evaluate(() => {
          const view = window as Window & {
            __stolenTo?: string[];
            __stopFocusWatch?: () => void;
          };
          view.__stolenTo = [];
          let sawOtherFocus = false;
          const handler = (event: FocusEvent) => {
            const target = event.target as HTMLElement | null;
            const label = target?.getAttribute('aria-label') ?? '';
            if (label === 'Active form starting fret on low E') {
              if (sawOtherFocus) view.__stolenTo?.push(label);
            } else if (
              target &&
              target !== document.body &&
              target !== document.documentElement
            ) {
              sawOtherFocus = true;
            }
          };
          document.addEventListener('focusin', handler, true);
          view.__stopFocusWatch = () =>
            document.removeEventListener('focusin', handler, true);
        });

        await overviewButton.click();
        await page
          .locator('.overview-map[role="slider"]')
          .waitFor({ state: 'visible' });
        await jump.click();
        // Playwright's click returns before React commits the open state.
        // Jump's aria-expanded can still be false for more than 160ms, so a
        // fixed sleep races the open instead of checking that the menu stays
        // open. Wait until Jump is actually expanded, then wait until Active
        // form's exit has finished, and only then assert Jump stayed open.
        await page.waitForFunction(
          () =>
            document
              .querySelector('[aria-label="Jump to fret"]')
              ?.getAttribute('aria-expanded') === 'true',
        );
        await page.waitForFunction(() => {
          const form = document.querySelector(
            '[aria-label="Active form starting fret on low E"]',
          );
          if (form?.getAttribute('aria-expanded') !== 'false') return false;
          return ![
            ...document.querySelectorAll('[data-slot="select-content"]'),
          ].some((popup) => {
            if (popup.hasAttribute('data-open')) return false;
            const positioner = popup.parentElement;
            return (
              popup.hasAttribute('data-ending-style') ||
              (popup.hasAttribute('data-closed') && !positioner?.hidden)
            );
          });
        });
        assert.equal(
          await jump.getAttribute('aria-expanded'),
          'true',
          `cycle ${cycle}: Jump to fret closed unexpectedly while Active form exited`,
        );
        const stolen: string[] = await page.evaluate(() => {
          const view = window as Window & {
            __stolenTo?: string[];
            __stopFocusWatch?: () => void;
          };
          view.__stopFocusWatch?.();
          return view.__stolenTo ?? [];
        });
        assert.deepEqual(
          stolen,
          [],
          `cycle ${cycle}: Active form stole focus after Jump to fret opened`,
        );
        await page.getByRole('option', { name: 'Open', exact: true }).click();
        await page
          .getByRole('option', { name: 'Open', exact: true })
          .waitFor({ state: 'hidden' });
      }

      // 3. Rapid switch from Select (#explore-root) directly into searchable
      // Combobox (#explore-type) without waiting for #explore-root's exit
      // animation keeps #explore-type open and focused without stealing focus.
      const rootTrigger = page.locator('#explore-root');
      await rootTrigger.click();
      await page.getByRole('option', { name: 'E', exact: true }).click();
      await page.evaluate(() => {
        const view = window as Window & {
          __stolenRoot?: string[];
          __stopRootWatch?: () => void;
        };
        view.__stolenRoot = [];
        let sawOtherFocus = false;
        const handler = (event: FocusEvent) => {
          const target = event.target as HTMLElement | null;
          if (target?.id === 'explore-root') {
            if (sawOtherFocus) view.__stolenRoot?.push(target.id);
          } else if (
            target &&
            target !== document.body &&
            target !== document.documentElement
          ) {
            sawOtherFocus = true;
          }
        };
        document.addEventListener('focusin', handler, true);
        view.__stopRootWatch = () =>
          document.removeEventListener('focusin', handler, true);
      });

      await scaleTrigger.click();
      await scaleSearch.waitFor({ state: 'visible' });
      await page.waitForTimeout(160);
      assert.equal(
        await scaleSearch.isVisible(),
        true,
        'Search scale combobox closed while #explore-root exited',
      );
      const stolenRoot: string[] = await page.evaluate(() => {
        const view = window as Window & {
          __stolenRoot?: string[];
          __stopRootWatch?: () => void;
        };
        view.__stopRootWatch?.();
        return view.__stolenRoot ?? [];
      });
      assert.deepEqual(
        stolenRoot,
        [],
        '#explore-root stole focus back while Search scale was open',
      );
      await scaleSearch.fill('mixolydian');
      await page
        .getByRole('option', { name: 'Mixolydian', exact: true })
        .click();
      await scaleSearch.waitFor({ state: 'hidden' });
      assert.match(await scaleTrigger.innerText(), /Mixolydian/);
    } finally {
      await page?.close();
      await browser?.close();
      await server?.release();
    }
  },
);

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Browser } from 'playwright';
import { gotoApp } from './app-page.ts';
import { launchNamed } from './browser-launch.ts';
import { acquireDevServer } from './dev-server.ts';
import { openTray } from './open-tray.ts';

void test(
  'modal dialogs toggle sibling inert, trap Tab, obey Escape in inputs, and honor opener focus suppression',
  { timeout: 120_000 },
  async (t) => {
    const browser: Browser = await launchNamed('chromium', t);
    const server = await acquireDevServer();
    t.after(async () => {
      await browser.close();
      await server.release();
    });
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 1,
    });
    await gotoApp(page, `${server.origin}/`);

    const siblingInertState = (portalSelector: string) =>
      page.evaluate((selector) => {
        const portal = document.querySelector(selector);
        const siblings = [...document.body.children].filter(
          (node): node is HTMLElement =>
            node instanceof HTMLElement && node !== portal,
        );
        return {
          portalInert: portal?.hasAttribute('inert') ?? false,
          inertSiblings: siblings.filter((node) => node.hasAttribute('inert'))
            .length,
          totalSiblings: siblings.length,
        };
      }, portalSelector);

    // PracticeTray marks non-portal body children inert and cleans them up on Escape.
    await openTray(page);
    const trayOpenInert = await siblingInertState('.practice-tray-root');
    assert.equal(trayOpenInert.portalInert, false);
    assert.ok(trayOpenInert.totalSiblings > 0);
    assert.equal(trayOpenInert.inertSiblings, trayOpenInert.totalSiblings);
    await page.keyboard.press('Escape');
    await page.locator('#practice-tray').waitFor({ state: 'detached' });
    const trayClosedInert = await siblingInertState('.practice-tray-root');
    assert.equal(trayClosedInert.inertSiblings, 0);

    // QuickReferenceDialog marks body siblings inert, wraps Shift+Tab from first control to last,
    // closes on Escape from #quick-ref-search, and restores focus to .header-context-trigger without jumping scroll.
    await page.evaluate(() => window.scrollTo(0, 950));
    await page.locator('.header-context-trigger').waitFor({ state: 'visible' });
    const scrollBefore = await page.evaluate(() => window.scrollY);
    await page.locator('.header-context-trigger').click();
    await page.locator('#quick-reference-dialog').waitFor({ state: 'visible' });

    const quickOpenInert = await siblingInertState('.quick-ref-root');
    assert.equal(quickOpenInert.portalInert, false);
    assert.ok(quickOpenInert.totalSiblings > 0);
    assert.equal(quickOpenInert.inertSiblings, quickOpenInert.totalSiblings);

    const wrappedToLast = await page.evaluate(() => {
      const dialog = document.getElementById('quick-reference-dialog');
      const close = dialog?.querySelector<HTMLElement>('.quick-ref-close');
      close?.focus();
      return document.activeElement === close;
    });
    assert.equal(wrappedToLast, true);
    await page.keyboard.press('Shift+Tab');
    const landedInFooter = await page.evaluate(() => {
      const dialog = document.getElementById('quick-reference-dialog');
      const footer = dialog?.querySelector('.quick-ref-foot');
      return Boolean(footer && footer.contains(document.activeElement));
    });
    assert.equal(landedInFooter, true);

    await page.locator('#quick-ref-search').focus();
    await page.keyboard.press('Escape');
    await page
      .locator('#quick-reference-dialog')
      .waitFor({ state: 'detached' });
    const afterEscape = await page.evaluate(() => ({
      activeClass: document.activeElement?.className ?? '',
      scrollY: window.scrollY,
      inertCount: [...document.body.children].filter(
        (node) => node instanceof HTMLElement && node.hasAttribute('inert'),
      ).length,
    }));
    assert.match(afterEscape.activeClass, /header-context-trigger/);
    assert.ok(Math.abs(afterEscape.scrollY - scrollBefore) <= 4);
    assert.equal(afterEscape.inertCount, 0);

    // Clicking Top suppresses opener focus restoration and lands focus on #main-content at scrollY 0.
    await page.locator('.header-context-trigger').click();
    await page.locator('#quick-reference-dialog').waitFor({ state: 'visible' });
    await page
      .locator('#quick-reference-dialog .quick-ref-foot button', {
        hasText: 'Top',
      })
      .click();
    await page
      .locator('#quick-reference-dialog')
      .waitFor({ state: 'detached' });
    await page.waitForFunction(
      () =>
        document.activeElement?.id === 'main-content' && window.scrollY === 0,
    );

    await page.close();
  },
);

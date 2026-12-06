import type { Page } from 'playwright';
import { waitForHydrated } from './app-page.ts';

/**
 * Open the stash after React hydration has attached handlers, then wait for
 * the lazy `#practice-tray` chunk to become visible.
 */
export async function openTray(page: Page) {
  await waitForHydrated(page);
  const button = page.locator('.tray-open');
  await button.waitFor();
  if ((await button.getAttribute('aria-expanded')) !== 'true') {
    await button.click();
  }
  await page.locator('#practice-tray').waitFor({ state: 'visible' });
}

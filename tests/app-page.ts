import type { Locator, Page } from 'playwright';

/**
 * Wait until the client root (`app/page.tsx`) has hydrated and attached event
 * handlers. `domcontentloaded` and `networkidle` both settle before React
 * finishes hydrating SSR controls on a busy runner.
 */
export async function waitForHydrated(page: Page): Promise<void> {
  await page.waitForFunction(
    () => document.documentElement.dataset.hydrated === 'true',
  );
}

/** Navigate to a Progger app URL and wait for React hydration to commit. */
export async function gotoApp(
  page: Page,
  url: string,
  options?: Parameters<Page['goto']>[1],
): Promise<void> {
  await page.goto(url, { waitUntil: 'domcontentloaded', ...options });
  await waitForHydrated(page);
}

/** Reload the current Progger page and wait for React hydration to commit. */
export async function reloadApp(
  page: Page,
  options?: Parameters<Page['reload']>[0],
): Promise<void> {
  await page.reload({ waitUntil: 'domcontentloaded', ...options });
  await waitForHydrated(page);
}

/** Open the Phrases studio after hydration and wait for the panel to mount. */
export async function openPhrases(
  page: Page,
  options?: { openFolds?: boolean; waitForSave?: boolean },
): Promise<void> {
  await waitForHydrated(page);
  const button = page.locator('.phrase-open');
  await button.waitFor();
  if ((await button.getAttribute('aria-expanded')) !== 'true') {
    await button.click();
  }
  await page.locator('.phrase-panel').waitFor({ state: 'visible' });
  await page.locator('.deck-key-play').waitFor();
  if (options?.openFolds) {
    for (const selector of ['.deck-build', '.deck-feel']) {
      const fold = page.locator(selector);
      if ((await fold.getAttribute('open')) === null) {
        await fold.locator('> summary').click();
      }
    }
  }
  if (options?.waitForSave) {
    await page.getByRole('button', { name: 'Save to stash' }).waitFor();
    await page.waitForFunction(() => {
      const saveButton = [...document.querySelectorAll('button')].find((node) =>
        node.textContent?.includes('Save to stash'),
      );
      return saveButton instanceof HTMLButtonElement && !saveButton.disabled;
    });
  }
}

/**
 * Open a MusicSelect combobox, wait for its option to become visible, choose
 * it, and wait for the popup option to hide. Waits on real DOM/ARIA readiness
 * signals with no retry loop.
 */
export async function selectOption(
  trigger: Locator,
  option: Locator,
  options?: { timeout?: number },
): Promise<void> {
  const timeout = options?.timeout;
  await trigger.waitFor({ state: 'visible', timeout });
  await trigger.scrollIntoViewIfNeeded({ timeout });
  if ((await trigger.getAttribute('aria-expanded', { timeout })) !== 'true') {
    await trigger.click({ timeout });
  }
  await option.waitFor({ state: 'visible', timeout });
  await option.click({ timeout });
  await option.waitFor({ state: 'hidden', timeout });
}

/**
 * Open a searchable MusicSelect combobox, filter by query, select the matching
 * option, and wait for the search input to hide.
 */
export async function searchOption(
  trigger: Locator,
  input: Locator,
  query: string,
  option: Locator,
  options?: { timeout?: number },
): Promise<string> {
  const timeout = options?.timeout;
  await trigger.waitFor({ state: 'visible', timeout });
  await trigger.scrollIntoViewIfNeeded({ timeout });
  if ((await trigger.getAttribute('aria-expanded', { timeout })) !== 'true') {
    await trigger.click({ timeout });
  }
  await input.waitFor({ state: 'visible', timeout });
  await input.fill(query, { timeout });
  await option.waitFor({ state: 'visible', timeout });
  const label = (
    await option.locator('span').first().innerText({ timeout })
  ).trim();
  await option.click({ timeout });
  await input.waitFor({ state: 'hidden', timeout });
  return label;
}

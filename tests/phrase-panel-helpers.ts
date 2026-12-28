import type { Page } from 'playwright';
import { searchOption, selectOption } from './app-page.ts';

export const MENU_STEP_MS = 5_000;

export async function watchRestart(page: Page) {
  await page.evaluate(() => {
    const view = window as Window & {
      __phraseSawStarting?: boolean;
      __phraseRestarted?: boolean;
      __phraseRestartCleanup?: () => void;
    };
    view.__phraseRestartCleanup?.();
    view.__phraseSawStarting = false;
    view.__phraseRestarted = false;
    const status = document.querySelector('#phrase-seed-help');
    const note = () => {
      if (status?.textContent?.includes('Starting')) {
        view.__phraseSawStarting = true;
      }
    };
    note();
    let observer: MutationObserver | null = null;
    if (status) {
      observer = new MutationObserver(note);
      observer.observe(status, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }
    let stopped = false;
    let rafId = 0;
    const sample = () => {
      if (stopped) return;
      const head = document.querySelector<HTMLElement>(
        '[data-phrase-playhead]:not([hidden])',
      );
      const left = Number.parseFloat(head?.style.left ?? '');
      if (head?.dataset.phrasePlayhead === '1' && left < 25) {
        view.__phraseRestarted = true;
      }
      rafId = requestAnimationFrame(sample);
    };
    rafId = requestAnimationFrame(sample);
    view.__phraseRestartCleanup = () => {
      stopped = true;
      cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  });
}

export async function restartFlags(page: Page) {
  return page.evaluate(() => {
    const view = window as Window & {
      __phraseSawStarting?: boolean;
      __phraseRestarted?: boolean;
    };
    return {
      sawStarting: view.__phraseSawStarting === true,
      restarted: view.__phraseRestarted === true,
      status: document.querySelector('#phrase-seed-help')?.textContent ?? '',
    };
  });
}

export async function playLooping(
  page: Page,
  options?: { bpm?: number; minLeft?: number; maxLeft?: number },
) {
  const minLeft = options?.minLeft ?? 2;
  const maxLeft = options?.maxLeft ?? 30;
  await page
    .locator('button[aria-pressed="true"]', { hasText: '2 bars' })
    .waitFor();
  if (options?.bpm !== undefined) {
    const tempoInput = page.locator(
      'label.phrase-tempo:not(.phrase-swing) input',
    );
    await tempoInput.fill(String(options.bpm));
    await page
      .locator('label.phrase-tempo:not(.phrase-swing) output', {
        hasText: `${options.bpm} BPM`,
      })
      .waitFor({ timeout: MENU_STEP_MS });
  }
  await page.locator('.phrase-action', { hasText: 'Loop' }).click();
  await page
    .locator('.phrase-action[aria-pressed="true"]', { hasText: 'Loop' })
    .waitFor();
  await page.locator('.phrase-action', { hasText: 'Play' }).click();
  await page
    .locator('#phrase-seed-help', { hasText: 'Looping this phrase.' })
    .waitFor({ timeout: 15000 });
  // Catch bar 2 early by default so hold tests have generous headroom before
  // bar 3's handoff, while keeping the timeout long enough to catch pass 2 on
  // contended runners even at slower tempos.
  await page.waitForFunction(
    ({ min, max }) => {
      const head = document.querySelector<HTMLElement>(
        '[data-phrase-playhead]:not([hidden])',
      );
      if (head?.dataset.phrasePlayhead !== '2') return false;
      const left = Number.parseFloat(head.style.left);
      return left > min && left < max;
    },
    { min: minLeft, max: maxLeft },
    { timeout: 16000 },
  );
}

/** What the screen is describing: the spoken note list follows the frame. */
export async function phraseNotes(page: Page) {
  return page.locator('.phrase-panel ol.sr-only li').allTextContents();
}

export async function seedOf(page: Page) {
  return page.locator('.phrase-seed input').inputValue();
}

/** Wait for the seed control to leave `before`, instead of trusting one read. */
export async function seedChangedFrom(page: Page, before: string) {
  await page.waitForFunction(
    (previous) => {
      const input =
        document.querySelector<HTMLInputElement>('.phrase-seed input');
      return input !== null && input.value !== '' && input.value !== previous;
    },
    before,
    { timeout: MENU_STEP_MS },
  );
  return seedOf(page);
}

export async function controlShows(page: Page, id: string, expected: string) {
  await page.waitForFunction(
    ({ controlId, label }) => {
      const text = document.getElementById(controlId)?.innerText ?? '';
      return text.replace(/\s+/g, ' ').trim().includes(label);
    },
    { controlId: id, label: expected },
    { timeout: MENU_STEP_MS },
  );
}

export async function chooseRoot(page: Page, name: string) {
  await selectOption(
    page.locator('#explore-root'),
    page.getByRole('option', { name, exact: true }),
    { timeout: MENU_STEP_MS },
  );
  await controlShows(page, 'explore-root', name);
}

export async function chooseSearch(
  page: Page,
  searchLabel: string,
  query: string,
  optionName: string | RegExp,
) {
  const label = await searchOption(
    page.locator('#explore-type'),
    page.getByRole('combobox', { name: searchLabel }),
    query,
    page.getByRole('option', {
      name: optionName,
      exact: typeof optionName === 'string',
    }),
    { timeout: MENU_STEP_MS },
  );
  await controlShows(page, 'explore-type', label);
}

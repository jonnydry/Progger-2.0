import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Browser } from 'playwright';
import { gotoApp } from './app-page.ts';
import { launchNamed } from './browser-launch.ts';
import { acquireDevServer } from './dev-server.ts';

void test(
  'scroll-revealed quick reference switcher works across desktop, tablet, and phone widths without growing the header',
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
    await gotoApp(page, `${server.origin}/`, { waitUntil: 'networkidle' });

    for (const [width, height] of [
      [1280, 900],
      [1161, 900],
      [1024, 900],
      [901, 900],
      [768, 900],
      [390, 844],
      [320, 568],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForFunction(
        () => !document.querySelector('.header-context-trigger'),
      );
      const headerHeightAtTop = await page.evaluate(
        () =>
          document.querySelector('.site-header')!.getBoundingClientRect()
            .height,
      );

      await page.evaluate(() => window.scrollTo(0, 900));
      await page.locator('.header-context-trigger').waitFor({
        state: 'visible',
      });

      const scrolledMetrics = await page.evaluate(() => {
        const header = document
          .querySelector('.site-header')!
          .getBoundingClientRect();
        const trigger = document
          .querySelector('.header-context-trigger')!
          .getBoundingClientRect();
        const matchLink = document
          .querySelector('.site-header nav a[href="#match"]')!
          .getBoundingClientRect();
        return {
          headerHeight: header.height,
          triggerTop: trigger.top,
          triggerBottom: trigger.bottom,
          triggerRight: trigger.right,
          triggerHeight: trigger.height,
          headerRight: header.right,
          headerBottom: header.bottom,
          matchVisible: matchLink.width > 0 && matchLink.height > 0,
          overlapsMatch:
            trigger.left < matchLink.right - 0.5 &&
            trigger.right > matchLink.left + 0.5 &&
            trigger.top < matchLink.bottom - 0.5 &&
            trigger.bottom > matchLink.top + 0.5,
          sideScroll:
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        };
      });

      assert.ok(
        Math.abs(scrolledMetrics.headerHeight - headerHeightAtTop) <= 1,
        `${width}px header grew from ${headerHeightAtTop} to ${scrolledMetrics.headerHeight}`,
      );
      assert.ok(
        scrolledMetrics.triggerHeight >= 44,
        `${width}px trigger height ${scrolledMetrics.triggerHeight} < 44`,
      );
      assert.ok(
        scrolledMetrics.triggerRight <= scrolledMetrics.headerRight + 1,
        `${width}px trigger overflows header right`,
      );
      assert.ok(
        scrolledMetrics.triggerBottom <= scrolledMetrics.headerBottom + 1,
        `${width}px trigger overflows header bottom`,
      );
      assert.equal(
        scrolledMetrics.matchVisible,
        true,
        `${width}px Match chords link stayed visible`,
      );
      assert.equal(
        scrolledMetrics.overlapsMatch,
        false,
        `${width}px trigger overlapped Match chords link`,
      );
      assert.ok(
        scrolledMetrics.sideScroll <= 0,
        `${width}px horizontal overflow ${scrolledMetrics.sideScroll}px`,
      );
    }

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => window.scrollTo(0, 950));
    await page.locator('.header-context-trigger').waitFor({ state: 'visible' });
    const scrollBeforeSwitch = await page.evaluate(() => window.scrollY);

    await page.locator('.header-context-trigger').click();
    await page.locator('#quick-reference-dialog').waitFor({ state: 'visible' });

    // 1-tap root switch keeps dialog open and updates heading + live note strip.
    await page
      .locator('#quick-reference-dialog .quick-ref-root-grid button', {
        hasText: /^F♯$/,
      })
      .click();
    await page.waitForFunction(() =>
      document
        .querySelector('h1')
        ?.textContent?.includes('F♯ Dorian guitar reference'),
    );
    const liveTitle = await page
      .locator('#quick-reference-title')
      .textContent();
    assert.match(liveTitle ?? '', /F♯\s+Dorian/);

    // Pressing Enter in an untouched empty filter box never overwrites the active scale.
    await page.locator('#quick-ref-search').focus();
    await page.locator('#quick-ref-search').press('Enter');
    await page.locator('#quick-reference-dialog').waitFor({ state: 'visible' });
    const headingAfterEmptyEnter = await page.locator('h1').textContent();
    assert.match(headingAfterEmptyEnter ?? '', /F♯ Dorian guitar reference/);

    // ArrowDown scrolls the highlighted option visibly inside .quick-ref-list
    // and maintains the WAI-ARIA 1.2 combobox -> listbox -> option contract.
    await page.locator('#quick-ref-search').fill('minor');
    for (let step = 0; step < 6; step += 1) {
      await page.locator('#quick-ref-search').press('ArrowDown');
    }
    const comboboxContract = await page.evaluate(() => {
      const input = document.getElementById('quick-ref-search');
      const controlsId = input?.getAttribute('aria-controls') ?? '';
      const activeId = input?.getAttribute('aria-activedescendant') ?? '';
      const list = controlsId ? document.getElementById(controlsId) : null;
      const active = activeId ? document.getElementById(activeId) : null;
      const pressedInsideList = list?.querySelector('[aria-pressed]') ?? null;
      if (!list || !active) {
        return {
          listRole: list?.getAttribute('role') ?? null,
          activeRole: active?.getAttribute('role') ?? null,
          activeInsideList: false,
          activeSelectedAttr: active?.getAttribute('aria-selected') ?? null,
          activeTabIndex: active?.getAttribute('tabindex') ?? null,
          hasPressedInsideList: Boolean(pressedInsideList),
          highlightedVisible: false,
        };
      }
      const lr = list.getBoundingClientRect();
      const ar = active.getBoundingClientRect();
      return {
        listRole: list.getAttribute('role'),
        activeRole: active.getAttribute('role'),
        activeInsideList: list.contains(active),
        activeSelectedAttr: active.getAttribute('aria-selected'),
        activeTabIndex: active.getAttribute('tabindex'),
        hasPressedInsideList: Boolean(pressedInsideList),
        highlightedVisible: ar.top >= lr.top - 1 && ar.bottom <= lr.bottom + 1,
      };
    });
    assert.equal(comboboxContract.listRole, 'listbox');
    assert.equal(comboboxContract.activeRole, 'option');
    assert.equal(comboboxContract.activeInsideList, true);
    assert.equal(comboboxContract.activeSelectedAttr, 'false');
    assert.equal(comboboxContract.activeTabIndex, '-1');
    assert.equal(comboboxContract.hasPressedInsideList, false);
    assert.equal(
      comboboxContract.highlightedVisible,
      true,
      'ArrowDown should scroll highlighted option into view inside .quick-ref-list',
    );

    // Zero-match filter collapses aria-expanded and keeps empty copy outside role="listbox".
    await page.locator('#quick-ref-search').fill('zzzz-no-match');
    const emptyCombobox = await page.evaluate(() => {
      const input = document.getElementById('quick-ref-search');
      return {
        expanded: input?.getAttribute('aria-expanded') ?? null,
        controls: input?.getAttribute('aria-controls') ?? null,
        listboxCount: document.querySelectorAll(
          '#quick-reference-dialog [role="listbox"]',
        ).length,
      };
    });
    assert.equal(emptyCombobox.expanded, 'false');
    assert.equal(emptyCombobox.controls, null);
    assert.equal(emptyCombobox.listboxCount, 0);

    // Clear filter keeps keyboard focus on #quick-ref-search and exposes exactly one selected option.
    await page.locator('.quick-ref-clear').click();
    const afterClear = await page.evaluate(() => {
      const list = document.getElementById('quick-ref-options-list');
      const selected = [
        ...(list?.querySelectorAll('[role="option"][aria-selected="true"]') ??
          []),
      ];
      return {
        focusedId: document.activeElement?.id ?? '',
        selectedIds: selected.map((node) => node.id),
      };
    });
    assert.equal(afterClear.focusedId, 'quick-ref-search');
    assert.deepEqual(afterClear.selectedIds, ['quick-ref-opt-dorian']);

    // Tabbing out of #quick-ref-search skips tabIndex=-1 listbox options and lands in the footer,
    // and Shift+Tab returns straight to #quick-ref-search.
    await page.keyboard.press('Tab');
    const tabbedToFooter = await page.evaluate(() => {
      const footer = document.querySelector(
        '#quick-reference-dialog .quick-ref-foot',
      );
      return Boolean(footer && footer.contains(document.activeElement));
    });
    assert.equal(tabbedToFooter, true);
    await page.keyboard.press('Shift+Tab');
    assert.equal(
      await page.evaluate(() => document.activeElement?.id ?? ''),
      'quick-ref-search',
    );

    // Alias search filters scales and pressing Enter applies + closes in place without jumping scroll.
    await page.locator('#quick-ref-search').fill('Aeolian');
    await page.locator('#quick-ref-search').press('Enter');
    await page.locator('#quick-reference-dialog').waitFor({
      state: 'detached',
    });
    await page.waitForFunction(() =>
      document
        .querySelector('h1')
        ?.textContent?.includes('F♯ Natural minor guitar reference'),
    );
    const scrollAfterSwitch = await page.evaluate(() => window.scrollY);
    assert.ok(
      Math.abs(scrollAfterSwitch - scrollBeforeSwitch) <= 4,
      `switching scale yanked scroll from ${scrollBeforeSwitch} to ${scrollAfterSwitch}`,
    );

    // Switching to Chords via Quick Switcher switches in place and filters chord symbols.
    await page.locator('.header-context-trigger').click();
    await page.locator('#quick-reference-dialog').waitFor({ state: 'visible' });
    await page
      .locator('#quick-reference-dialog .quick-ref-mode button', {
        hasText: 'Chords',
      })
      .click();
    await page.locator('#quick-ref-search').fill('m7b5');
    await page.locator('#quick-ref-search').press('Enter');
    await page.locator('#quick-reference-dialog').waitFor({
      state: 'detached',
    });
    await page.waitForFunction(() =>
      document
        .querySelector('h1')
        ?.textContent?.includes('C Half-diminished guitar reference'),
    );

    // Navigating to Match hides the Explore quick trigger.
    await page.getByRole('link', { name: 'Match chords' }).click();
    await page.waitForFunction(
      () => !document.querySelector('.header-context-trigger'),
    );

    // From Match chords, enter a progression into Explore and switch target chord from Quick Reference.
    await page.locator('.chord-entry textarea').fill('Dm7 G7 Cmaj7');
    await page.locator('.match-card .show-neck').first().click();
    await page.locator('.chord-targets').waitFor({ state: 'visible' });
    await page.evaluate(() => window.scrollTo(0, 1100));
    await page.locator('.header-context-trigger').waitFor({ state: 'visible' });

    // Even with a long scale + chord symbol, 901px and 1161px headers never overflow horizontally.
    for (const edgeWidth of [901, 1161] as const) {
      await page.setViewportSize({ width: edgeWidth, height: 900 });
      await page.evaluate(() => window.scrollTo(0, 1100));
      await page
        .locator('.header-context-trigger')
        .waitFor({ state: 'visible' });
      const overflow = await page.evaluate(() => ({
        header:
          document.querySelector('.site-header')!.scrollWidth -
          document.querySelector('.site-header')!.clientWidth,
        doc:
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      }));
      assert.ok(
        overflow.header <= 1 && overflow.doc <= 0,
        `${edgeWidth}px overflow header=${overflow.header} doc=${overflow.doc}`,
      );
    }

    // On short phone viewports (320x568 and landscape 667x375), .quick-ref-list keeps full usable height.
    for (const [w, h] of [
      [320, 568],
      [667, 375],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.evaluate(() => window.scrollTo(0, 1100));
      await page
        .locator('.header-context-trigger')
        .waitFor({ state: 'visible' });
      await page.locator('.header-context-trigger').click();
      await page
        .locator('#quick-reference-dialog')
        .waitFor({ state: 'visible' });
      const listHeight = await page
        .locator('#quick-ref-options-list')
        .evaluate((el) => el.getBoundingClientRect().height);
      assert.ok(
        listHeight >= 160,
        `${w}x${h} .quick-ref-list collapsed to ${listHeight}px`,
      );
      await page.keyboard.press('Escape');
      await page.locator('#quick-reference-dialog').waitFor({
        state: 'detached',
      });
    }

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => window.scrollTo(0, 1100));
    await page.locator('.header-context-trigger').click();
    await page.locator('#quick-reference-dialog').waitFor({ state: 'visible' });
    const chordTargetButtons = page.locator(
      '#quick-reference-dialog .quick-ref-context-row button[aria-pressed]',
    );
    assert.ok((await chordTargetButtons.count()) >= 2);
    await chordTargetButtons.nth(1).click();
    assert.equal(
      await chordTargetButtons.nth(1).getAttribute('aria-pressed'),
      'true',
    );
    await page.keyboard.press('Escape');
    await page.locator('#quick-reference-dialog').waitFor({
      state: 'detached',
    });

    await page.close();
  },
);

void test(
  'decluttering keeps reading panels mutually exclusive, moves view width to Display, and collapses open panels cleanly',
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
    await gotoApp(page, `${server.origin}/`, { waitUntil: 'networkidle' });

    // Connection controls now keep only Active form + Overlap (View width lives in Display popover).
    const connectionLabels = await page
      .locator('.connection-controls > label')
      .count();
    assert.equal(connectionLabels, 2);

    await page.locator('.neck-display-trigger').click();
    await page.locator('.neck-width-options').waitFor({ state: 'visible' });
    const wideButton = page.locator('.neck-width-options button', {
      hasText: 'Wide',
    });
    await wideButton.click();
    assert.equal(await wideButton.getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Escape');

    // Open overview, phrases, and string reference.
    await page.locator('.overview-toggle').click();
    await page.locator('.neck-overview').waitFor({ state: 'visible' });
    await page.locator('.phrase-open').click();
    await page.locator('#phrase-practice').waitFor({ state: 'visible' });
    await page.locator('.string-reference > summary').click();
    await page.waitForFunction(() =>
      document.querySelector('.string-reference')?.hasAttribute('open'),
    );

    // Opening Chords & scale notes closes string-reference without jumping the summary away.
    const theorySummary = page.locator('.theory-details > summary');
    await theorySummary.scrollIntoViewIfNeeded();
    const beforeTop = await theorySummary.evaluate(
      (el) => el.getBoundingClientRect().top,
    );
    await theorySummary.click();
    await page.waitForFunction(
      () =>
        document.querySelector('.theory-details')?.hasAttribute('open') &&
        !document.querySelector('.string-reference')?.hasAttribute('open'),
    );
    const afterTop = await theorySummary.evaluate(
      (el) => el.getBoundingClientRect().top,
    );
    assert.ok(
      Math.abs(afterTop - beforeTop) <= 8,
      `theory summary jumped from ${beforeTop}px to ${afterTop}px`,
    );

    // Quick Reference Dialog offers 1-tap Collapse open (3) and closes Overview, Phrases, and Theory.
    await page.locator('.header-context-trigger').click();
    await page.locator('#quick-reference-dialog').waitFor({ state: 'visible' });
    await page.locator('.quick-ref-collapse').click();
    await page.locator('#quick-reference-dialog').waitFor({
      state: 'detached',
    });
    await page.waitForFunction(
      () =>
        !document.querySelector('.neck-overview') &&
        !document.querySelector('#phrase-practice') &&
        !document.querySelector('.theory-details')?.hasAttribute('open'),
    );

    // Clicking .workspace-tools Collapse open transfers focus to .practice-toggle instead of dropping to body.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('.overview-toggle').click();
    await page.locator('.phrase-open').click();
    await page.locator('.collapse-panels-button').waitFor({ state: 'visible' });
    await page.locator('.collapse-panels-button').click();
    const activeClassAfterWorkspaceCollapse = await page.evaluate(
      () => document.activeElement?.className ?? '',
    );
    assert.match(activeClassAfterWorkspaceCollapse, /practice-toggle/);

    // Returning to scale from a chord opened inside theory-details restores theory-details and focus
    // even if string-reference was opened on Chords.
    await page.locator('.theory-details > summary').click();
    await page.locator('#scale-chord-0').click();
    await page.locator('#return-to-scale').waitFor({ state: 'visible' });
    await page.locator('.string-reference > summary').click();
    await page.locator('#return-to-scale').click();
    await page.waitForFunction(
      () =>
        document.querySelector('.theory-details')?.hasAttribute('open') &&
        document.activeElement?.id === 'scale-chord-0',
    );

    await page.close();
  },
);

void test(
  'Quick Reference preserves the Chords & scale notes return point across switching back to Scales & modes',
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
    await gotoApp(page, `${server.origin}/`, { waitUntil: 'networkidle' });

    async function jumpFromScaleChord() {
      await page.locator('#scale-chord-2').click();
      await page.waitForFunction(
        () => document.activeElement?.id === 'return-to-scale',
      );
    }

    async function openQuickRefScrolled() {
      await page.evaluate(() => window.scrollTo(0, 950));
      await page.locator('.header-context-trigger').waitFor({
        state: 'visible',
      });
      await page.locator('.header-context-trigger').click();
      await page.locator('#quick-reference-dialog').waitFor({
        state: 'visible',
      });
    }

    // Open "Chords & scale notes", scroll to a non-zero offset, and jump to a chord.
    await page.locator('.theory-details > summary').click();
    await page.locator('#scale-chord-2').scrollIntoViewIfNeeded();
    const savedScroll = await page.evaluate(() => window.scrollY);
    assert.ok(
      savedScroll > 100,
      `expected scrolled position before jumping from theory-details, got ${savedScroll}`,
    );
    await jumpFromScaleChord();

    // Open string-reference on Chords so returnToScale must reopen theory-details,
    // then switch to "Scales & modes" (including a same-root no-op) and back to
    // "Chords" inside Quick Reference — the saved return point must survive.
    await page.locator('.string-reference > summary').click();
    await openQuickRefScrolled();
    await page
      .locator('#quick-reference-dialog .quick-ref-mode button', {
        hasText: 'Scales & modes',
      })
      .click();
    await page.waitForFunction(() =>
      document
        .querySelector('h1')
        ?.textContent?.includes('A Dorian guitar reference'),
    );
    await page
      .locator('#quick-reference-dialog .quick-ref-root-grid button', {
        hasText: /^A$/,
      })
      .click();
    await page
      .locator('#quick-reference-dialog .quick-ref-mode button', {
        hasText: 'Chords',
      })
      .click();
    await page.keyboard.press('Escape');
    await page.locator('#quick-reference-dialog').waitFor({
      state: 'detached',
    });

    // Returning via #return-to-scale restores theory-details, #scale-chord-2 focus, and saved scroll.
    await page.locator('#return-to-scale').click();
    await page.waitForFunction(
      (expectedScroll) =>
        document.querySelector('.theory-details')?.hasAttribute('open') &&
        document.activeElement?.id === 'scale-chord-2' &&
        Math.abs(window.scrollY - expectedScroll) <= 6,
      savedScroll,
    );

    // The same return point also restores when returning via #scales-reference-tab.
    await jumpFromScaleChord();
    await page.locator('.string-reference > summary').click();
    await openQuickRefScrolled();
    await page
      .locator('#quick-reference-dialog .quick-ref-mode button', {
        hasText: 'Scales & modes',
      })
      .click();
    await page
      .locator('#quick-reference-dialog .quick-ref-mode button', {
        hasText: 'Chords',
      })
      .click();
    await page.keyboard.press('Escape');
    await page.locator('#quick-reference-dialog').waitFor({
      state: 'detached',
    });
    await page.locator('#scales-reference-tab').click();
    await page.waitForFunction(
      (expectedScroll) =>
        document.querySelector('.theory-details')?.hasAttribute('open') &&
        document.activeElement?.id === 'scale-chord-2' &&
        Math.abs(window.scrollY - expectedScroll) <= 6,
      savedScroll,
    );

    // Committing to "Scales & modes" by closing Quick Reference ends the chord preview
    // so a later unrelated Quick Reference switch to Chords keeps #scales-reference-tab parity.
    await jumpFromScaleChord();
    await page.locator('.string-reference > summary').click();
    await openQuickRefScrolled();
    await page
      .locator('#quick-reference-dialog .quick-ref-mode button', {
        hasText: 'Scales & modes',
      })
      .click();
    await page.keyboard.press('Escape');
    await page.locator('#quick-reference-dialog').waitFor({
      state: 'detached',
    });
    await openQuickRefScrolled();
    await page
      .locator('#quick-reference-dialog .quick-ref-mode button', {
        hasText: 'Chords',
      })
      .click();
    await page.keyboard.press('Escape');
    await page.locator('#quick-reference-dialog').waitFor({
      state: 'detached',
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('#scales-reference-tab').click();
    await page.waitForFunction(
      () =>
        document.activeElement?.id === 'scales-reference-tab' &&
        document.querySelector('.string-reference')?.hasAttribute('open') &&
        !document.querySelector('.theory-details')?.hasAttribute('open') &&
        window.scrollY < 100,
    );

    // Changing to a different root while on "Scales & modes" inside Quick Reference
    // invalidates the previous scale's return point instead of restoring stale focus/panel/scroll.
    await page.locator('.theory-details > summary').click();
    await page.locator('#scale-chord-2').scrollIntoViewIfNeeded();
    await jumpFromScaleChord();
    await page.locator('.string-reference > summary').click();
    await openQuickRefScrolled();
    await page
      .locator('#quick-reference-dialog .quick-ref-mode button', {
        hasText: 'Scales & modes',
      })
      .click();
    await page
      .locator('#quick-reference-dialog .quick-ref-root-grid button', {
        hasText: /^F♯$/,
      })
      .click();
    await page.waitForFunction(() =>
      document
        .querySelector('h1')
        ?.textContent?.includes('F♯ Dorian guitar reference'),
    );
    await page
      .locator('#quick-reference-dialog .quick-ref-mode button', {
        hasText: 'Chords',
      })
      .click();
    await page.keyboard.press('Escape');
    await page.locator('#quick-reference-dialog').waitFor({
      state: 'detached',
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('#return-to-scale').click();
    await page.waitForFunction(
      () =>
        document.activeElement?.id === 'scales-reference-tab' &&
        !document.querySelector('.theory-details')?.hasAttribute('open') &&
        window.scrollY < 100,
    );

    // Changing scale type while on "Scales & modes" also invalidates the return point.
    await page.locator('.theory-details > summary').click();
    await page.locator('#scale-chord-2').scrollIntoViewIfNeeded();
    await jumpFromScaleChord();
    await page.locator('.string-reference > summary').click();
    await openQuickRefScrolled();
    await page
      .locator('#quick-reference-dialog .quick-ref-mode button', {
        hasText: 'Scales & modes',
      })
      .click();
    await page.locator('#quick-ref-search').fill('Aeolian');
    await page.locator('#quick-ref-search').press('Enter');
    await page.locator('#quick-reference-dialog').waitFor({
      state: 'detached',
    });
    await page.waitForFunction(() =>
      document
        .querySelector('h1')
        ?.textContent?.includes('F♯ Natural minor guitar reference'),
    );
    await openQuickRefScrolled();
    await page
      .locator('#quick-reference-dialog .quick-ref-mode button', {
        hasText: 'Chords',
      })
      .click();
    await page.keyboard.press('Escape');
    await page.locator('#quick-reference-dialog').waitFor({
      state: 'detached',
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('#return-to-scale').click();
    await page.waitForFunction(
      () =>
        document.activeElement?.id === 'scales-reference-tab' &&
        !document.querySelector('.theory-details')?.hasAttribute('open') &&
        window.scrollY < 100,
    );

    await page.close();
  },
);

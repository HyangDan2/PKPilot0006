import { expect, test } from '@playwright/test';
import { installEngine, waitReady } from './util.js';

/* #10 A+B integration — checks that only exist once both branches meet:
   B's markup/icons + A's pause/resume/stop wiring. */

test.describe('A+B · phone portrait idle bar', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the three idle buttons carry three different icons (keymap != phone keyboard)', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await expect(page.locator('html')).toHaveAttribute('data-touch', 'on');

    const icons = await page.evaluate(() => [...document.querySelectorAll('.controls .bar-btn')]
      .filter((el) => el.offsetParent !== null)
      .map((el) => ({
        id: el.id,
        icon: el.querySelector('use') ? el.querySelector('use').getAttribute('href') : null,
      })));
    expect(icons.map((i) => i.id)).toEqual(['keymapBtn', 'padToggleBtn', 'softKbBtn']);
    expect(icons.every((i) => i.icon)).toBe(true);
    expect(new Set(icons.map((i) => i.icon)).size).toBe(3);
    await expect(page.locator('#keymapBtn use')).toHaveAttribute('href', '#i-sliders');
    await expect(page.locator('#softKbBtn use')).toHaveAttribute('href', '#i-kbd');
  });
});

test.describe('A+B · phone landscape mini bar', () => {
  test.use({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });

  test('mini pause keeps its SVG icon, toggles pause/resume and mini stop returns to idle', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await expect(page.locator('html')).toHaveAttribute('data-landscape', 'on');

    await page.click('#miniGames .mini-game[data-game="digger"]');
    await page.waitForFunction(() => window.__pkpilot.snapshot().session.state === 'running', null, { timeout: 30000 });
    await expect(page.locator('html')).toHaveAttribute('data-player', 'running');

    const miniPause = page.locator('#miniPauseBtn');
    const icon = miniPause.locator('use');
    await expect(miniPause).toBeVisible();
    await expect(icon).toHaveAttribute('href', '#i-pause');

    await miniPause.click();
    await expect(page.locator('html')).toHaveAttribute('data-player', 'paused');
    await expect(page.locator('#stateChip')).toHaveText('일시정지');
    await expect(page.locator('#stateChip')).toHaveAttribute('data-state', 'paused');
    await expect(icon).toHaveAttribute('href', '#i-play');
    await expect(miniPause).toHaveAttribute('aria-pressed', 'true');
    await expect(miniPause).toHaveAttribute('aria-label', '계속하기');

    await miniPause.click();
    await expect(page.locator('html')).toHaveAttribute('data-player', 'running');
    await expect(icon).toHaveAttribute('href', '#i-pause');
    await expect(miniPause).toHaveAttribute('aria-pressed', 'false');

    await page.click('#miniStopBtn');
    await expect(page.locator('html')).toHaveAttribute('data-player', 'idle');
    await expect(page.locator('#stateChip')).toHaveText('대기');
    await expect(miniPause).toBeHidden();
  });
});

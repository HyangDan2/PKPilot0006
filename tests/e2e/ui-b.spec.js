import { expect, test } from '@playwright/test';
import { bootGame, breakEngine, installEngine, waitReady } from './util.js';

/* Pickle B (#10) — UI / responsive / single state surface.
   Runs in the desktop project only; the phone describes set their own
   viewport + touch flags so the whole file is one pass on one host. */

const PHONE_PORTRAIT = { width: 390, height: 844 };
const PHONE_LANDSCAPE = { width: 844, height: 390 };

async function stateOf(page) {
  return page.evaluate(() => ({
    html: document.documentElement.dataset.player,
    body: document.body.dataset.playerState,
    screen: document.getElementById('screenShell').dataset.state,
    chip: document.getElementById('stateChip').textContent.trim(),
    overlayHidden: document.getElementById('screenOverlay').hidden,
  }));
}

test.describe('desktop 1440×900', () => {
  test('the screen owns the first viewport and the bar is one row', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);

    expect(await stateOf(page)).toEqual({ html: 'idle', body: 'idle', screen: 'idle', chip: '대기', overlayHidden: false });
    // the engine chip repeats the player state when ready; it stays quiet
    await expect(page.locator('#engineChip')).toBeHidden();

    const layout = await page.evaluate(() => {
      const screen = document.getElementById('screenShell').getBoundingClientRect();
      const bar = document.getElementById('controlBar').getBoundingClientRect();
      return {
        vh: window.innerHeight,
        screen: { top: screen.top, bottom: screen.bottom, width: screen.width, height: screen.height },
        bar: { top: bar.top, bottom: bar.bottom },
      };
    });
    expect(layout.screen.top).toBeLessThan(170);
    expect(layout.screen.height).toBeGreaterThanOrEqual(640); // was 594 at the base commit
    expect(layout.screen.width / layout.screen.height).toBeCloseTo(1.6, 2);
    expect(layout.bar.top).toBeGreaterThan(layout.screen.bottom);
    expect(layout.bar.bottom).toBeLessThanOrEqual(layout.vh + 1);

    // idle shows no dead controls: only 키 설정 in the bar
    for (const id of ['pauseBtn', 'restartBtn', 'stopBtn', 'muteBtn', 'volumeRange', 'fsBtn', 'mouseCaptureBtn']) {
      await expect(page.locator(`#${id}`)).toBeHidden();
    }
    await expect(page.locator('#keymapBtn')).toBeVisible();
  });

  test('state is written to every surface in one step, and the running bar is one row', async ({ page }) => {
    await installEngine(page, { init: { ciDelay: 600 } });
    await page.goto('/');
    await waitReady(page);

    await page.click('.game-card[data-game="digger"]');
    await page.waitForFunction(() => window.__pkpilot.snapshot().phase === 'booting', null, { timeout: 10000 });
    expect(await stateOf(page)).toEqual({ html: 'booting', body: 'booting', screen: 'booting', chip: '부팅 중', overlayHidden: false });
    await expect(page.locator('#cancelBtn')).toBeVisible();
    await expect(page.locator('#overlayProgress')).toBeVisible();

    await page.waitForFunction(() => window.__pkpilot.snapshot().session.state === 'running', null, { timeout: 30000 });
    expect(await stateOf(page)).toEqual({ html: 'running', body: 'running', screen: 'running', chip: '실행 중', overlayHidden: true });

    const row = await page.evaluate(() => {
      const items = [...document.querySelectorAll('.controls > *')].filter((el) => el.offsetParent !== null);
      const rects = items.map((el) => {
        const r = el.getBoundingClientRect();
        return { id: el.id || el.className, top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) };
      });
      return {
        ids: items.map((el) => el.id || el.className),
        tops: [...new Set(rects.map((r) => r.top))],
        bottoms: [...new Set(rects.map((r) => r.bottom))],
        minHeight: Math.min(...rects.map((r) => r.bottom - r.top)),
        overlaps: (() => {
          const hits = [];
          for (let i = 0; i < rects.length; i += 1) {
            for (let j = i + 1; j < rects.length; j += 1) {
              const a = rects[i];
              const b = rects[j];
              if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) hits.push(`${a.id}×${b.id}`);
            }
          }
          return hits;
        })(),
      };
    });
    expect(row.ids).toEqual(expect.arrayContaining(['pauseBtn', 'restartBtn', 'stopBtn', 'volume-group bar-state', 'fsBtn', 'mouseCaptureBtn', 'keymapBtn']));
    expect(row.tops).toHaveLength(1); // a single control row
    expect(row.bottoms).toHaveLength(1);
    expect(row.minHeight).toBeGreaterThanOrEqual(44);
    expect(row.overlaps).toEqual([]);
    await expect(page.locator('#restartBtn')).toBeEnabled();
    await expect(page.locator('#muteBtn')).toBeVisible();
    await expect(page.locator('#muteBtn')).toBeEnabled();
    // the state chip is the only place that repeats “실행 중”
    await expect(page.locator('#engineChip')).toBeHidden();
  });

  test('an error gives the reason, retry and a way back to idle', async ({ page }) => {
    await breakEngine(page, { mode: 'network' });
    await page.goto('/');
    await waitReady(page);
    await page.click('#playBtn');
    await expect(page.locator('#screenShell')).toHaveAttribute('data-state', 'error', { timeout: 15000 });

    expect(await stateOf(page)).toEqual({ html: 'error', body: 'error', screen: 'error', chip: '오류', overlayHidden: false });
    await expect(page.locator('#overlayTitle')).toContainText('실행 실패');
    await expect(page.locator('#overlaySub')).toContainText(/네트워크|불러오지/);
    await expect(page.locator('#engineChip')).toHaveAttribute('data-state', 'failed');
    await expect(page.locator('#engineChip')).toBeVisible();
    await expect(page.locator('#retryBtn')).toBeVisible();
    const close = page.locator('#cancelBtn');
    await expect(close).toBeVisible();
    await expect(close).toHaveText('닫기');

    await close.click();
    expect(await stateOf(page)).toEqual({ html: 'idle', body: 'idle', screen: 'idle', chip: '대기', overlayHidden: false });
    await expect(page.locator('#playBtn')).toBeVisible();
    await expect(page.locator('#retryBtn')).toBeHidden();
  });

  test('picking a game from the library brings the screen back into view', async ({ page }) => {
    await installEngine(page, { init: { ciDelay: 120 } });
    await page.goto('/');
    await waitReady(page);

    const screenBefore = await page.evaluate(() => {
      const card = document.querySelector('.game-card[data-game="digger"]');
      card.scrollIntoView({ block: 'center', behavior: 'instant' });
      return document.getElementById('screenShell').getBoundingClientRect().top;
    });
    expect(screenBefore).toBeLessThan(0); // scrolled down to the library

    await page.click('.game-card[data-game="digger"]');
    await page.waitForFunction(() => window.__pkpilot.snapshot().session.state === 'running', null, { timeout: 20000 });
    await page.waitForFunction(() => {
      const r = document.getElementById('screenShell').getBoundingClientRect();
      return r.top >= 0 && r.bottom <= window.innerHeight + 1;
    }, null, { timeout: 5000 });
    const inView = await page.evaluate(() => {
      const r = document.getElementById('screenShell').getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, vh: window.innerHeight };
    });
    expect(inView.top).toBeGreaterThanOrEqual(0);
    expect(inView.bottom).toBeLessThanOrEqual(inView.vh + 1);
  });
});

test.describe('phone portrait 390×844', () => {
  test.use({ viewport: PHONE_PORTRAIT, hasTouch: true, isMobile: true });

  test('screen is the hero on top, the bar and pad are 44 px targets, no overflow', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await expect(page.locator('html')).toHaveAttribute('data-touch', 'on');

    const idle = await page.evaluate(() => {
      const screen = document.getElementById('screenShell').getBoundingClientRect();
      const bar = document.getElementById('controlBar').getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        screenTop: Math.round(screen.top),
        screenHeight: Math.round(screen.height),
        barHeight: Math.round(bar.height),
      };
    });
    expect(idle.overflow).toBeLessThanOrEqual(1);
    expect(idle.screenTop).toBeLessThanOrEqual(120); // was 209 at the base commit
    expect(idle.barHeight).toBeLessThanOrEqual(120); // was 159 (three rows)

    const smallIdle = await page.evaluate(() => {
      const bad = [];
      for (const el of document.querySelectorAll('.bar-btn, .pad-key, #padMoreBtn, .disclosure > summary, .game-card')) {
        if (el.offsetParent === null) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 44 || r.height < 44) bad.push(`${el.id || el.className}: ${Math.round(r.width)}×${Math.round(r.height)}`);
      }
      return bad;
    });
    expect(smallIdle).toEqual([]);

    await bootGame(page, 'digger');
    const running = await page.evaluate(() => {
      const controls = [...document.querySelectorAll('.controls > *')].filter((el) => el.offsetParent !== null);
      const buttons = [...document.querySelectorAll('.controls .bar-btn')].filter((el) => el.offsetParent !== null);
      const rects = buttons.map((el) => {
        const r = el.getBoundingClientRect();
        return { id: el.id || el.className, l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height };
      });
      const hits = [];
      for (let i = 0; i < rects.length; i += 1) {
        for (let j = i + 1; j < rects.length; j += 1) {
          if (Math.min(rects[i].r, rects[j].r) - Math.max(rects[i].l, rects[j].l) > 1) hits.push(`${rects[i].id}×${rects[j].id}`);
        }
      }
      return {
        count: controls.length,
        ids: controls.map((el) => el.id || el.className),
        minW: Math.min(...rects.map((r) => r.w)),
        minH: Math.min(...rects.map((r) => r.h)),
        maxRight: Math.max(...rects.map((r) => r.r)),
        hits,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        padVisible: document.getElementById('pad').offsetParent !== null,
      };
    });
    expect(running.count).toBe(7); // pause restart stop [mute] keymap pad keyboard
    expect(running.ids).toEqual(expect.arrayContaining(['pauseBtn', 'restartBtn', 'stopBtn', 'volume-group bar-state', 'keymapBtn', 'padToggleBtn', 'softKbBtn']));
    await expect(page.locator('#muteBtn')).toBeVisible();
    expect(running.minW).toBeGreaterThanOrEqual(44);
    expect(running.minH).toBeGreaterThanOrEqual(44);
    expect(running.maxRight).toBeLessThanOrEqual(PHONE_PORTRAIT.width + 1);
    expect(running.hits).toEqual([]);
    expect(running.overflow).toBeLessThanOrEqual(1);
    expect(running.padVisible).toBe(true);
    expect(await stateOf(page)).toEqual({ html: 'running', body: 'running', screen: 'running', chip: '실행 중', overlayHidden: true });
  });

  test('soft keyboard hook folds the pad away and restores it', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await expect(page.locator('#pad')).toBeVisible();
    await page.evaluate(() => { document.documentElement.dataset.softkeyboard = 'on'; });
    await expect(page.locator('#pad')).toBeHidden();
    await expect(page.locator('.library')).toBeHidden();
    await page.evaluate(() => { document.documentElement.dataset.softkeyboard = 'off'; });
    await expect(page.locator('#pad')).toBeVisible();
    await expect(page.locator('.library')).toBeVisible();
  });
});

test.describe('phone landscape 844×390', () => {
  test.use({ viewport: PHONE_LANDSCAPE, hasTouch: true, isMobile: true });

  test('overlay card stays off the pad and the mini bar uses 44 px icon controls', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await expect(page.locator('html')).toHaveAttribute('data-landscape', 'on');
    await expect(page.locator('#miniBar')).toBeVisible();

    // idle: overlay card never covers a pad key
    const card = await page.evaluate(() => {
      const r = document.querySelector('.overlay-card').getBoundingClientRect();
      return { l: r.left, t: r.top, r: r.right, b: r.bottom };
    });
    const keyBoxes = await page.evaluate(() => [...document.querySelectorAll('#pad [data-pad-key]')]
      .filter((el) => el.offsetParent !== null)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { id: el.dataset.padKey, l: r.left, t: r.top, r: r.right, b: r.bottom };
      }));
    const covered = keyBoxes.filter((k) => Math.min(card.r, k.r) - Math.max(card.l, k.l) > 1 && Math.min(card.b, k.b) - Math.max(card.t, k.t) > 1);
    expect(covered).toEqual([]);

    // idle: pause/stop are state controls and stay out of the bar
    await expect(page.locator('#miniPauseBtn')).toBeHidden();
    await expect(page.locator('#miniStopBtn')).toBeHidden();
    // the mini bar controls all carry an accessible name
    const unnamed = await page.evaluate(() => {
      return [...document.querySelectorAll('#miniBar .mini-btn, #miniBar .mini-game')]
        .filter((el) => el.offsetParent !== null)
        .filter((el) => !(el.getAttribute('aria-label') || el.textContent || el.title || '').trim())
        .map((el) => el.id || el.className);
    });
    expect(unnamed).toEqual([]);

    await page.click('#miniGames .mini-game[data-game="digger"]');
    await page.waitForFunction(() => window.__pkpilot.snapshot().session.state === 'running', null, { timeout: 30000 });
    await expect(page.locator('html')).toHaveAttribute('data-player', 'running');

    const mini = await page.evaluate(() => {
      const nodes = [...document.querySelectorAll('.pad-key, .mini-btn, .mini-game, #padMoreBtn')]
        .filter((el) => el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden');
      const boxes = nodes.map((el) => {
        const r = el.getBoundingClientRect();
        return { id: el.id || el.dataset.padKey || el.textContent.trim().slice(0, 6), l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height };
      });
      const small = boxes.filter((b) => b.w < 44 || b.h < 44).map((b) => `${b.id} ${Math.round(b.w)}×${Math.round(b.h)}`);
      const hits = [];
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          if (Math.min(boxes[i].r, boxes[j].r) - Math.max(boxes[i].l, boxes[j].l) > 1 && Math.min(boxes[i].b, boxes[j].b) - Math.max(boxes[i].t, boxes[j].t) > 1) {
            hits.push(`${boxes[i].id}×${boxes[j].id}`);
          }
        }
      }
      return {
        small,
        hits,
        hasPause: !!document.querySelector('#miniPauseBtn')?.offsetParent,
        hasStop: !!document.querySelector('#miniStopBtn')?.offsetParent,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    expect(mini.small).toEqual([]);
    expect(mini.hits).toEqual([]);
    expect(mini.hasPause).toBe(true);
    expect(mini.hasStop).toBe(true);
    expect(mini.overflow).toBeLessThanOrEqual(1);
  });
});

test.describe('dark theme', () => {
  test('engine chip and state chip stay readable in dark mode', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await page.evaluate(() => window.HD2Theme.set('dark', { persist: false }));
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const chip = await page.evaluate(() => {
      const el = document.getElementById('stateChip');
      const cs = getComputedStyle(el);
      return { color: cs.color, bg: cs.backgroundColor };
    });
    expect(chip.color).not.toBe(chip.bg);
    // no horizontal overflow in dark either
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  });
});

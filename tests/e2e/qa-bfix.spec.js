import { expect, test } from '@playwright/test';
import { installEngine, waitReady } from './util.js';

/* Pickle B (#10) — Duet QA round 1 fixes (issuecomment-7997575258):
   m-3 short portrait viewport (Safari in a tab: 390×664) keeps the whole pad
       on screen without scrolling, every target ≥ 44 px, no horizontal overflow
   m-4 guidance toasts stop duplicating / covering the pause card and stop
       sitting over the game picture centre */

const SHORT_PORTRAIT = { width: 390, height: 664 };
const NORMAL_PORTRAIT = { width: 390, height: 844 };
const LANDSCAPE = { width: 844, height: 390 };
const SMALL_LANDSCAPE = { width: 750, height: 340 };

async function bootFromCard(page, id = 'digger') {
  await page.click(`.game-card[data-game="${id}"]`);
  await page.waitForFunction(
    (gameId) => {
      const snap = window.__pkpilot.snapshot();
      return snap.session.state === 'running' && snap.target === gameId;
    },
    id,
    { timeout: 30000 },
  );
}

async function bootFromMiniBar(page, id = 'digger') {
  await page.click(`#miniGames .mini-game[data-game="${id}"]`);
  await page.waitForFunction(
    (gameId) => {
      const snap = window.__pkpilot.snapshot();
      return snap.session.state === 'running' && snap.target === gameId;
    },
    id,
    { timeout: 30000 },
  );
}

/** Every touch pad control and the control bar must sit fully inside the
 *  viewport at the current scroll position, and no target may be < 44 px. */
async function padGeometry(page) {
  return page.evaluate(() => {
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height };
    };
    const visible = (el) => el.offsetParent !== null && getComputedStyle(el).display !== 'none';
    const pad = document.getElementById('pad');
    const padKeys = [...document.querySelectorAll('#pad [data-pad-key]')].filter(visible);
    const barBtns = [...document.querySelectorAll('#controlBar .bar-btn')].filter(visible);
    const more = document.getElementById('padMoreBtn');
    const targets = [...padKeys, ...(visible(more) ? [more] : []), ...barBtns];
    const small = [];
    const outside = [];
    for (const el of targets) {
      const b = box(el);
      const name = el.id || el.dataset.padKey;
      if (b.w < 44 || b.h < 44) small.push(`${name} ${Math.round(b.w)}×${Math.round(b.h)}`);
      if (b.b > vh + 0.5 || b.t < -0.5 || b.l < -0.5 || b.r > vw + 0.5) outside.push(`${name} ${Math.round(b.t)}–${Math.round(b.b)}`);
    }
    const pb = box(pad);
    return {
      vh,
      vw,
      padBottom: pb.b,
      padTop: pb.t,
      overflowX: document.documentElement.scrollWidth - vw,
      small,
      outside,
      keyCount: padKeys.length,
      barCount: barBtns.length,
    };
  });
}

test.describe('QA m-3 · portrait 390×664 (Safari visible viewport)', () => {
  test.use({ viewport: SHORT_PORTRAIT, hasTouch: true, isMobile: true });

  test('idle: whole pad, control bar and screen fit the first viewport without scrolling', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await expect(page.locator('#pad')).toBeVisible();

    const geo = await padGeometry(page);
    expect(geo.keyCount).toBe(10); // 4 d-pad + 6 action keys
    expect(geo.barCount).toBe(3); // idle: 키 설정 · 패드 · 키보드
    expect(geo.padBottom).toBeLessThanOrEqual(SHORT_PORTRAIT.height);
    expect(geo.outside).toEqual([]);
    expect(geo.small).toEqual([]);
    expect(geo.overflowX).toBeLessThanOrEqual(1);

    // the auto-scroll the app does while booting must not be needed to reach the pad
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    const screen = await page.evaluate(() => {
      const r = document.getElementById('screenShell').getBoundingClientRect();
      return { t: r.top, b: r.bottom, w: r.width, h: r.height };
    });
    expect(screen.t).toBeGreaterThanOrEqual(0);
    expect(screen.h).toBeGreaterThanOrEqual(180); // still the hero of the page
    expect(screen.w).toBeGreaterThanOrEqual(320); // keeps the full width
    expect(screen.w / screen.h).toBeLessThanOrEqual(1.61); // never taller than the 16:10 picture
  });

  test('running and paused: every pad key stays bottom ≤ 664 with ≥ 44 px and no overflow', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await bootFromCard(page, 'digger');
    await expect(page.locator('html')).toHaveAttribute('data-player', 'running');

    const running = await padGeometry(page);
    expect(running.keyCount).toBe(10);
    expect(running.barCount).toBe(7); // pause restart stop [mute] keymap pad keyboard
    expect(running.padBottom).toBeLessThanOrEqual(SHORT_PORTRAIT.height);
    expect(running.outside).toEqual([]);
    expect(running.small).toEqual([]);
    expect(running.overflowX).toBeLessThanOrEqual(1);

    // each individual pad key, including the bottom ▼ that used to be cut 7 px
    const lowest = await page.evaluate(() => Math.max(
      ...[...document.querySelectorAll('#pad [data-pad-key]')].map((el) => el.getBoundingClientRect().bottom),
    ));
    expect(lowest).toBeLessThanOrEqual(SHORT_PORTRAIT.height);

    await page.click('#pauseBtn');
    await expect(page.locator('html')).toHaveAttribute('data-player', 'paused');
    const paused = await padGeometry(page);
    expect(paused.padBottom).toBeLessThanOrEqual(SHORT_PORTRAIT.height);
    expect(paused.outside).toEqual([]);
    expect(paused.small).toEqual([]);
    expect(paused.overflowX).toBeLessThanOrEqual(1);
  });

  test('boot-complete toast docks over the header, not over the game screen, and fades fast', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await bootFromCard(page, 'digger');
    await expect(page.locator('#toast')).toHaveClass(/is-on/);

    const geo = await page.evaluate(() => {
      const toast = document.getElementById('toast');
      const t = toast.getBoundingClientRect();
      const s = document.getElementById('screenShell').getBoundingClientRect();
      const h = document.querySelector('.site-header').getBoundingClientRect();
      const hit = Math.min(t.right, s.right) - Math.max(t.left, s.left) > 1
        && Math.min(t.bottom, s.bottom) - Math.max(t.top, s.top) > 1;
      return {
        text: toast.textContent,
        toast: { t: t.top, b: t.bottom, l: t.left, r: t.right },
        screen: { t: s.top, b: s.bottom },
        headerBottom: h.bottom,
        overlapsScreen: hit,
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    // concise message: no trailing "바로 플레이하세요" sentence
    expect(geo.text).toMatch(/Digger 부팅 완료/);
    expect(geo.text).not.toContain('바로 플레이하세요');
    // sits inside the header strip, never on the picture
    expect(geo.overlapsScreen).toBe(false);
    expect(geo.toast.t).toBeGreaterThanOrEqual(0);
    expect(geo.toast.b).toBeLessThanOrEqual(geo.headerBottom + 1);
    expect(geo.overflowX).toBeLessThanOrEqual(1);

    // short-lived: gone within ~2 s
    await expect(page.locator('#toast')).not.toHaveClass(/is-on/, { timeout: 3000 });
  });

  test('paused: the pause card explains itself once — no duplicate toast', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await bootFromCard(page, 'digger');
    await expect(page.locator('#toast')).not.toHaveClass(/is-on/, { timeout: 4000 });

    await page.click('#pauseBtn');
    await expect(page.locator('#screenShell')).toHaveAttribute('data-state', 'paused');
    await expect(page.locator('#overlayTitle')).toContainText('일시정지');
    await expect(page.locator('#overlaySub')).toContainText('계속하기를 누르면 이어서 플레이합니다');
    await expect(page.locator('#toast')).not.toHaveClass(/is-on/);
    expect((await page.locator('#toast').textContent()).trim()).not.toContain('일시정지');
  });
});

test.describe('QA m-4 · landscape paused 844×390', () => {
  test.use({ viewport: LANDSCAPE, hasTouch: true, isMobile: true });

  test('pausing shows the card once with no overlapping or duplicated pause toast', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await bootFromMiniBar(page, 'digger');
    await expect(page.locator('#toast')).not.toHaveClass(/is-on/, { timeout: 4000 });

    await page.click('#miniPauseBtn');
    await expect(page.locator('html')).toHaveAttribute('data-player', 'paused');
    const geo = await page.evaluate(() => {
      const toast = document.getElementById('toast');
      const flag = document.getElementById('captureFlag');
      const card = document.querySelector('.overlay-card').getBoundingClientRect();
      const title = document.getElementById('overlayTitle').getBoundingClientRect();
      const t = toast.getBoundingClientRect();
      const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1
        && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
      const flagShown = flag.offsetParent !== null && !flag.hidden;
      return {
        title: document.getElementById('overlayTitle').textContent.trim(),
        sub: document.getElementById('overlaySub').textContent.trim(),
        toastOn: toast.classList.contains('is-on'),
        toastText: toast.textContent.trim(),
        overlapCard: overlap(t, card),
        overlapTitle: overlap(t, title),
        flagShown,
        flagOverlapsTitle: flagShown && overlap(flag.getBoundingClientRect(), title),
      };
    });
    expect(geo.title).toContain('일시정지');
    expect(geo.sub).toContain('계속하기를 누르면 이어서 플레이합니다');
    expect(geo.toastOn).toBe(false);
    expect(geo.toastText).not.toContain('계속하기를 누르면');
    // nothing else prints over the card title in landscape either
    expect(geo.flagOverlapsTitle).toBe(false);
  });

  test('a guidance toast (and the boot toast) docks at the bottom edge, clear of the card and every control', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);

    // boot toast (landscape): shown while playing — must not cover the screen centre
    await bootFromMiniBar(page, 'digger');
    await expect(page.locator('#toast')).toHaveClass(/is-on/);
    const boot = await page.evaluate(() => {
      const t = document.getElementById('toast').getBoundingClientRect();
      const cx = window.innerWidth / 2;
      const cy = window.innerHeight / 2;
      return {
        coversCentre: cx > t.left && cx < t.right && cy > t.top && cy < t.bottom,
        inside: t.top >= 0 && t.bottom <= window.innerHeight && t.left >= 0 && t.right <= window.innerWidth,
        text: document.getElementById('toast').textContent,
        bottom: t.bottom,
      };
    });
    expect(boot.text).toMatch(/Digger 부팅 완료/);
    expect(boot.text).not.toContain('바로 플레이하세요');
    expect(boot.coversCentre).toBe(false);
    expect(boot.inside).toBe(true);
    expect(boot.bottom).toBeGreaterThan(LANDSCAPE.height * 0.7); // bottom edge, not the centre

    await expect(page.locator('#toast')).not.toHaveClass(/is-on/, { timeout: 3000 });

    // pause, then a toast raised while the card is up must not cover the card either
    await page.click('#miniPauseBtn');
    await expect(page.locator('html')).toHaveAttribute('data-player', 'paused');
    await page.evaluate(() => window.__pkpilot.view.toast('겹침 확인용 안내 메시지', 'info', 6000));
    await expect(page.locator('#toast')).toHaveClass(/is-on/);

    const geo = await page.evaluate(() => {
      const t = document.getElementById('toast').getBoundingClientRect();
      const box = (el) => el.getBoundingClientRect();
      const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1
        && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
      const nodes = [
        ['overlayCard', document.querySelector('.overlay-card')],
        ['miniBar', document.getElementById('miniBar')],
        ['padMore', document.getElementById('padMoreBtn')],
        ...[...document.querySelectorAll('#pad [data-pad-key]')].filter((el) => el.offsetParent !== null).map((el) => [el.dataset.padKey, el]),
      ];
      const hits = nodes.filter(([, el]) => overlap(t, box(el))).map(([name]) => name);
      const cx = window.innerWidth / 2;
      const cy = window.innerHeight / 2;
      return {
        hits,
        coversCentre: cx > t.left && cx < t.right && cy > t.top && cy < t.bottom,
        inside: t.top >= 0 && t.bottom <= window.innerHeight && t.left >= 0 && t.right <= window.innerWidth,
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    expect(geo.hits).toEqual([]);
    expect(geo.coversCentre).toBe(false);
    expect(geo.inside).toBe(true);
    expect(geo.overflowX).toBeLessThanOrEqual(1);
  });
});

test.describe('QA m-4 · small landscape 750×340', () => {
  test.use({ viewport: SMALL_LANDSCAPE, hasTouch: true, isMobile: true });

  test('layout holds: pad, mini bar and card keep their targets and never collide with a toast', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await expect(page.locator('html')).toHaveAttribute('data-landscape', 'on');
    await expect(page.locator('#miniBar')).toBeVisible();

    await bootFromMiniBar(page, 'digger');
    await page.click('#miniPauseBtn');
    await expect(page.locator('html')).toHaveAttribute('data-player', 'paused');
    await expect(page.locator('#toast')).not.toHaveClass(/is-on/, { timeout: 4000 });

    await page.evaluate(() => window.__pkpilot.view.toast('일시정지 — 계속하기를 누르면 이어서 플레이합니다', 'info', 6000));
    await expect(page.locator('#toast')).toHaveClass(/is-on/);

    const geo = await page.evaluate(() => {
      const t = document.getElementById('toast').getBoundingClientRect();
      const box = (el) => el.getBoundingClientRect();
      const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1
        && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
      const controls = [
        ['overlayCard', document.querySelector('.overlay-card')],
        ['miniBar', document.getElementById('miniBar')],
        ['padMore', document.getElementById('padMoreBtn')],
        ...document.querySelectorAll('#miniBar .mini-btn, #miniBar .mini-game'),
        ...[...document.querySelectorAll('#pad [data-pad-key]')].filter((el) => el.offsetParent !== null),
      ].map((pair) => (Array.isArray(pair) ? pair : [pair.id || pair.className, pair]));
      const flag = document.getElementById('captureFlag');
      if (flag.offsetParent !== null && !flag.hidden) controls.push(['captureFlag', flag]);
      const hits = [];
      for (const [name, el] of controls) if (overlap(t, box(el))) hits.push(name);
      const small = [];
      for (const el of document.querySelectorAll('.pad-key, .mini-btn, .mini-game, #padMoreBtn')) {
        if (el.offsetParent === null) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 44 || r.height < 44) small.push(`${el.id || el.dataset.padKey || el.className} ${Math.round(r.width)}×${Math.round(r.height)}`);
      }
      const pad = box(document.getElementById('pad'));
      return {
        hits,
        small,
        inside: t.top >= 0 && t.bottom <= window.innerHeight && t.left >= 0 && t.right <= window.innerWidth,
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
        pad: { t: pad.top, b: pad.bottom },
        vh: window.innerHeight,
      };
    });
    expect(geo.hits).toEqual([]);
    expect(geo.small).toEqual([]);
    expect(geo.inside).toBe(true);
    expect(geo.overflowX).toBeLessThanOrEqual(1);
    expect(geo.pad.b).toBeLessThanOrEqual(geo.vh + 1);
  });
});

test.describe('QA m-3 · 390×844 regular portrait regression', () => {
  test.use({ viewport: NORMAL_PORTRAIT, hasTouch: true, isMobile: true });

  test('the regular portrait layout is unchanged: screen hero, pad visible, 44 px targets', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await expect(page.locator('#pad')).toBeVisible();

    const idle = await page.evaluate(() => {
      const s = document.getElementById('screenShell').getBoundingClientRect();
      const keys = [...document.querySelectorAll('#pad [data-pad-key]')].filter((el) => el.offsetParent !== null);
      const lowest = Math.max(...keys.map((el) => el.getBoundingClientRect().bottom));
      const small = keys.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width < 44 || r.height < 44;
      }).length;
      return { screenTop: s.top, screenH: s.height, lowest, small, overflowX: document.documentElement.scrollWidth - window.innerWidth };
    });
    expect(idle.screenTop).toBeLessThanOrEqual(120);
    expect(idle.screenH).toBeGreaterThanOrEqual(270);
    expect(idle.small).toBe(0);
    expect(idle.lowest).toBeLessThanOrEqual(NORMAL_PORTRAIT.height);
    expect(idle.overflowX).toBeLessThanOrEqual(1);
  });
});

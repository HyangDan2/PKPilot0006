import { expect, test } from '@playwright/test';
import { bootGame, installEngine, snapshot, stub, waitReady } from './util.js';

/* A — input / player behaviour (WO-PKP0006-DOSPLAYER-UX-0001).
   Everything here drives the real modules through the stub js-dos; the stub
   exposes the same CommandInterface methods the real 8.5.4 build does. */

test.describe('A · pause, resume and stop', () => {
  test('pauses with the capture gate closed, resumes without rebooting, and stops to idle', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await bootGame(page, 'digger');

    await page.keyboard.down('ArrowUp');
    expect((await snapshot(page)).input.held).toEqual(['ArrowUp']);

    expect(await page.evaluate(() => window.__pkpilot.pause())).toBe(true);
    let snap = await snapshot(page);
    expect(snap).toMatchObject({ phase: 'paused', paused: true });
    expect(snap.input.blocked).toBe(true);
    expect(snap.input.held).toEqual([]);
    expect(snap.session).toMatchObject({ state: 'running', paused: true });
    await expect(page.locator('#stateChip')).toHaveText('일시정지');
    await expect(page.locator('#screenShell')).toHaveAttribute('data-state', 'paused');
    await expect(page.locator('#captureFlag')).toBeVisible();
    await expect(page.locator('#playLabel')).toHaveText('계속하기');

    let events = await stub(page);
    expect(events.pauses).toBe(1);
    expect(events.keys).toContainEqual([265, false]); // the held arrow was lifted on pause

    // a key pressed while paused must not reach the emulator
    const before = events.keys.length;
    await page.keyboard.press('ArrowUp');
    expect((await stub(page)).keys.length).toBe(before);

    expect(await page.evaluate(() => window.__pkpilot.resume())).toBe(true);
    snap = await snapshot(page);
    expect(snap).toMatchObject({ phase: 'running', paused: false });
    expect(snap.input.blocked).toBe(false);
    expect(snap.session.paused).toBe(false);
    await expect(page.locator('#stateChip')).toHaveText('실행 중');
    await expect(page.locator('#screenOverlay')).toBeHidden();
    await expect(page.locator('#captureFlag')).toBeHidden();
    events = await stub(page);
    expect(events.resumes).toBe(1);
    expect(events.boots).toHaveLength(1); // resume never reboots

    // input works again straight after resume
    await page.keyboard.press('ArrowUp');
    expect((await stub(page)).keys.length).toBeGreaterThan(before);

    expect(await page.evaluate(() => window.__pkpilot.stopGame())).toBe(true);
    snap = await snapshot(page);
    expect(snap).toMatchObject({ phase: 'idle', paused: false, target: 'digger' });
    expect(snap.session.state).toBe('idle');
    expect(snap.input.blocked).toBe(false);
    await expect(page.locator('#stateChip')).toHaveText('대기');
    await expect(page.locator('#playBtn')).toBeVisible();
    await expect(page.locator('#dosStage canvas')).toHaveCount(0);
    expect((await stub(page)).stops).toBe(1);
  });

  test('stays paused after the tab is hidden and shown again (no silent resume, M-1)', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await bootGame(page, 'digger');

    expect(await page.evaluate(() => window.__pkpilot.pause())).toBe(true);
    let events = await stub(page);
    expect(events.pausedProps).toEqual([true]); // js-dos' own pause state is synced
    expect(events.pauses).toBe(1);
    expect(events.resumes).toBe(0);

    // document hidden → visible, exactly what js-dos' usePause effect watches
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    events = await stub(page);
    expect(events.pausedState).toBe(true);
    expect(events.resumes).toBe(0); // the round trip must not resume the game
    expect(events.pauses).toBeGreaterThanOrEqual(2);

    // the UI and the input gate stay paused, and no key leaks to the engine
    const snap = await snapshot(page);
    expect(snap).toMatchObject({ phase: 'paused', paused: true });
    expect(snap.input.blocked).toBe(true);
    const before = events.keys.length;
    const winBefore = events.windowKeys.length;
    await page.keyboard.press('ArrowUp');
    events = await stub(page);
    expect(events.keys.length).toBe(before);
    expect(events.windowKeys.length).toBe(winBefore);

    // the user's own resume still works after the round trip
    expect(await page.evaluate(() => window.__pkpilot.resume())).toBe(true);
    events = await stub(page);
    expect(events.pausedProps).toEqual([true, false]);
    expect(events.resumes).toBe(1);
    expect((await snapshot(page)).phase).toBe('running');
    await page.keyboard.press('ArrowUp');
    expect((await stub(page)).keys.length).toBeGreaterThan(before);
  });

  test('while paused the page keeps its keyboard and js-dos never sees a key (m-1)', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await bootGame(page, 'digger');
    expect(await page.evaluate(() => window.__pkpilot.pause())).toBe(true);

    // a document key listener receives keys while paused
    await page.evaluate(() => {
      window.__docKeys = [];
      document.addEventListener('keydown', (event) => window.__docKeys.push(event.code));
    });
    const before = await stub(page);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('q');
    expect(await page.evaluate(() => window.__docKeys)).toEqual(['ArrowUp', 'KeyQ']);
    let events = await stub(page);
    expect(events.keys.length).toBe(before.keys.length);       // input gate stays closed
    expect(events.windowKeys.length).toBe(before.windowKeys.length); // js-dos' window listener sees nothing

    // the file drop zone still opens the picker with Enter/Space while paused
    await page.evaluate(() => {
      window.__picks = 0;
      document.getElementById('fileInput').click = () => { window.__picks += 1; };
    });
    await page.focus('#dropZone');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    expect(await page.evaluate(() => window.__picks)).toBe(2);
    events = await stub(page);
    expect(events.windowKeys.length).toBe(before.windowKeys.length);

    // Esc closes the portal menu while paused
    await page.click('#portalMenuBtn');
    await expect(page.locator('#portalMenuDropdown')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#portalMenuDropdown')).toBeHidden();
    events = await stub(page);
    expect(events.windowKeys.length).toBe(before.windowKeys.length);
    expect((await snapshot(page)).phase).toBe('paused');
  });

  test('the overlay button resumes a paused game instead of rebooting it', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await bootGame(page, 'digger');
    await page.evaluate(() => window.__pkpilot.pause());
    await expect(page.locator('#stateChip')).toHaveText('일시정지');

    await page.click('#playBtn');
    await expect(page.locator('#stateChip')).toHaveText('실행 중');
    const snap = await snapshot(page);
    expect(snap).toMatchObject({ phase: 'running', paused: false });
    expect((await stub(page)).boots).toHaveLength(1);
    expect((await stub(page)).resumes).toBe(1);
  });

  test('restarting while paused boots a clean generation with the gate open again', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await bootGame(page, 'digger');
    const first = await snapshot(page);
    await page.evaluate(() => window.__pkpilot.pause());
    await expect(page.locator('#restartBtn')).toBeEnabled();

    await page.click('#restartBtn');
    await page.waitForFunction((generation) => {
      const snap = window.__pkpilot.snapshot();
      return snap.session.state === 'running' && snap.session.generation > generation;
    }, first.session.generation, { timeout: 20000 });

    const snap = await snapshot(page);
    expect(snap).toMatchObject({ phase: 'running', paused: false });
    expect(snap.input.blocked).toBe(false);
    expect(snap.session.paused).toBe(false);
    const events = await stub(page);
    expect(events.boots).toHaveLength(2);
    expect(events.stops).toBe(1);
    await expect(page.locator('#captureFlag')).toBeHidden();
  });

  test('opening the key settings while paused keeps keys away from the emulator', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await bootGame(page, 'digger');
    await page.evaluate(() => window.__pkpilot.pause());

    await page.click('#keymapBtn');
    const before = (await stub(page)).keys.length;
    await page.keyboard.press('ArrowUp');
    expect((await stub(page)).keys.length).toBe(before);
    await page.click('#keymapDone');
    // the pause gate is still closed after closing settings in a paused game
    expect((await snapshot(page)).input.blocked).toBe(true);
    await expect(page.locator('#stateChip')).toHaveText('일시정지');
  });

  test('a physical key repeat after blur resumes the hold instead of staying dead', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await bootGame(page, 'digger');

    await page.keyboard.down('ArrowUp');
    expect((await snapshot(page)).input.held).toEqual(['ArrowUp']);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    expect((await snapshot(page)).input.held).toEqual([]);

    await page.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', {
        code: 'ArrowUp', key: 'ArrowUp', repeat: true, bubbles: true, cancelable: true,
      }));
    });
    expect((await snapshot(page)).input.held).toEqual(['ArrowUp']);
    const keys = (await stub(page)).keys.filter(([code]) => code === 265);
    expect(keys).toEqual([[265, true], [265, false], [265, true]]);
    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowUp', key: 'ArrowUp', bubbles: true })));
    expect((await snapshot(page)).input.held).toEqual([]);
  });
});

test.describe('A · mouse capture (js-dos props.setMouseCapture)', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name === 'mobile', 'js-dos pointer capture is a desktop-pointer feature; touch is covered in A · touch pad');
  });
  test('is off by default, arms on request, disarms on Esc (pointer lock exit) and on stop', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await bootGame(page, 'doom');

    let snap = await snapshot(page);
    expect(snap.mouseCapture).toEqual({ armed: false, supported: true });
    expect((await stub(page)).mouseCaptures).toEqual([]);

    expect(await page.evaluate(() => window.__pkpilot.setMouseCapture(true))).toBe(true);
    snap = await snapshot(page);
    expect(snap.mouseCapture.armed).toBe(true);
    expect((await stub(page)).mouseCaptures).toEqual([true]);
    await expect(page.locator('#toast')).toContainText('마우스 캡처 켜짐');

    // simulate the lock being taken and then released by Esc
    await page.evaluate(() => {
      window.__lockEl = document.querySelector('#dosStage canvas');
      Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => window.__lockEl || null });
      document.dispatchEvent(new Event('pointerlockchange')); // locked
      window.__lockEl = null;
      document.dispatchEvent(new Event('pointerlockchange')); // Esc
    });
    snap = await snapshot(page);
    expect(snap.mouseCapture.armed).toBe(false);
    expect((await stub(page)).mouseCaptures).toEqual([true, false]);
    await expect(page.locator('#toast')).toContainText('마우스 캡처 해제');

    // arming again and stopping turns it off with the runtime
    await page.evaluate(() => window.__pkpilot.setMouseCapture(true));
    expect((await snapshot(page)).mouseCapture.armed).toBe(true);
    await page.evaluate(() => window.__pkpilot.stopGame());
    snap = await snapshot(page);
    expect(snap.mouseCapture.armed).toBe(false);
    expect((await stub(page)).mouseCaptures.at(-1)).toBe(false);
  });

  test('a new game never inherits the armed state', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await bootGame(page, 'doom');
    await page.evaluate(() => window.__pkpilot.setMouseCapture(true));
    await bootGame(page, 'digger');
    expect((await snapshot(page)).mouseCapture.armed).toBe(false);
    expect((await stub(page)).mouseCaptures).toEqual([true, false]);
  });
});

test.describe('A · optional control wiring (B markup contract)', () => {
  test('pauseBtn / stopBtn / mouseCaptureBtn work when the markup provides them', async ({ page }) => {
    await installEngine(page);
    await page.route((url) => url.pathname === '/' || url.pathname === '', async (route) => {
      const response = await route.fetch();
      const html = await response.text();
      // B's markup already provides these ids on the integrated page; only a
      // page without them gets the fallback buttons (never duplicate ids)
      const extra = '<div class="a-contract-controls">'
        + (html.includes('id="pauseBtn"') ? '' : '<button id="pauseBtn" type="button"><span id="pauseLabel">일시정지</span></button>')
        + (html.includes('id="stopBtn"') ? '' : '<button id="stopBtn" type="button">중지</button>')
        + (html.includes('id="mouseCaptureBtn"') ? '' : '<button id="mouseCaptureBtn" type="button">마우스 캡처</button>')
        + '</div>';
      await route.fulfill({ response, body: html.replace('</body>', `${extra}</body>`) });
    });
    await page.goto('/');
    await waitReady(page);
    await expect(page.locator('#pauseBtn')).toBeDisabled();
    await expect(page.locator('#stopBtn')).toBeDisabled();
    await expect(page.locator('#mouseCaptureBtn')).toBeDisabled();

    await bootGame(page, 'digger');
    await expect(page.locator('#pauseBtn')).toBeEnabled();
    await expect(page.locator('#stopBtn')).toBeEnabled();
    const supported = (await page.locator('#mouseCaptureBtn').getAttribute('data-supported')) === 'true';
    if (supported) await expect(page.locator('#mouseCaptureBtn')).toBeEnabled();
    else await expect(page.locator('#mouseCaptureBtn')).toBeDisabled();

    await page.click('#pauseBtn');
    await expect(page.locator('#stateChip')).toHaveText('일시정지');
    await expect(page.locator('#pauseBtn')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#pauseLabel')).toHaveText('계속');
    await page.click('#pauseBtn');
    await expect(page.locator('#stateChip')).toHaveText('실행 중');
    await expect(page.locator('#pauseBtn')).toHaveAttribute('aria-pressed', 'false');

    if (supported) {
      await page.click('#mouseCaptureBtn');
      await expect(page.locator('#mouseCaptureBtn')).toHaveAttribute('aria-pressed', 'true');
      expect((await snapshot(page)).mouseCapture.armed).toBe(true);
    }

    await page.click('#stopBtn');
    await expect(page.locator('#stateChip')).toHaveText('대기');
    await expect(page.locator('#stopBtn')).toBeDisabled();
    await expect(page.locator('#mouseCaptureBtn')).toBeDisabled();
  });
});

test.describe('A · touch pad', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test('multi-touch direction + action, finger slide across the d-pad, cancel and re-press', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await bootGame(page, 'digger');
    await expect(page.locator('#pad')).toHaveAttribute('data-profile', 'arrows');

    const box = async (selector) => {
      const b = await page.locator(selector).boundingBox();
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    const up = await box('#pad .pad-key[data-code="ArrowUp"]');
    const left = await box('#pad .pad-key[data-code="ArrowLeft"]');
    const fire = await box('#pad .pad-key[data-code="ControlLeft"]');
    const right = await box('#pad .pad-key[data-code="ArrowRight"]');
    const padBox = await page.locator('#pad').boundingBox();

    const padDown = (selector, pointerId, p) => page.locator(selector).dispatchEvent('pointerdown', {
      pointerId, pointerType: 'touch', isPrimary: true, button: 0, cancelable: true,
      clientX: p.x, clientY: p.y, bubbles: true,
    });
    const padMove = (pointerId, p) => page.locator('#pad').dispatchEvent('pointermove', {
      pointerId, pointerType: 'touch', cancelable: true, clientX: p.x, clientY: p.y, bubbles: true,
    });
    const padUp = (type, pointerId) => page.locator('#pad').dispatchEvent(type, {
      pointerId, pointerType: 'touch', cancelable: true, bubbles: true,
    });

    // finger 1 lands on ▲, finger 2 lands on C (Ctrl) → both held
    await padDown('#pad .pad-key[data-code="ArrowUp"]', 11, up);
    await padDown('#pad .pad-key[data-code="ControlLeft"]', 12, fire);
    let snap = await snapshot(page);
    expect(snap.input.sources.ArrowUp).toEqual(['pad:0']);
    expect(snap.input.sources.ControlLeft).toEqual(['pad:6']);
    expect(snap.pad.pointers).toBe(2);

    // finger 1 slides onto ◀ and then across the gap to ▶
    await padMove(11, left);
    snap = await snapshot(page);
    expect(snap.input.sources.ArrowLeft).toEqual(['pad:1']);
    expect(snap.input.sources.ControlLeft).toEqual(['pad:6']);
    await padMove(11, right);
    snap = await snapshot(page);
    expect(snap.input.sources.ArrowRight).toEqual(['pad:2']);
    expect(snap.input.sources.ArrowLeft).toBeUndefined();

    // lifting finger 1 keeps finger 2's fire held
    await padUp('pointerup', 11);
    snap = await snapshot(page);
    expect(snap.input.sources.ArrowRight).toBeUndefined();
    expect(snap.input.sources.ControlLeft).toEqual(['pad:6']);
    await padUp('pointerup', 12);
    snap = await snapshot(page);
    expect(snap.input.held).toEqual([]);
    expect(snap.pad.pointers).toBe(0);

    // pointercancel releases, and the same pointer id can press again
    await padDown('#pad .pad-key[data-code="ArrowDown"]', 13, { x: padBox.x + 10, y: padBox.y + 10 });
    expect((await snapshot(page)).input.held).toContain('ArrowDown');
    await padUp('pointercancel', 13);
    expect((await snapshot(page)).input.held).toEqual([]);
    await padDown('#pad .pad-key[data-code="ArrowDown"]', 13, { x: padBox.x + 10, y: padBox.y + 10 });
    expect((await snapshot(page)).input.held).toContain('ArrowDown');
    await padUp('pointerup', 13);
    expect((await snapshot(page)).input.held).toEqual([]);

    // the emulator saw press/release pairs for every key
    const keys = (await stub(page)).keys;
    for (const code of [265, 263, 262, 341, 264]) {
      const downs = keys.filter(([c, d]) => c === code && d).length;
      const ups = keys.filter(([c, d]) => c === code && !d).length;
      expect(downs).toBeGreaterThan(0);
      expect(downs).toBe(ups);
    }
  });

  test('the DOOM profile is exposed on the pad and winning a game switch resets held pad keys', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await bootGame(page, 'doom');
    await expect(page.locator('#pad')).toHaveAttribute('data-profile', 'doom');

    const c = page.locator('#pad .pad-key[data-code="ControlLeft"]');
    await c.dispatchEvent('pointerdown', { pointerId: 21, pointerType: 'touch', button: 0, cancelable: true, bubbles: true });
    // switch games while the finger is still down: the old generation lifts it
    await page.evaluate(() => window.__pkpilot.boot(window.__pkpilot.games.find((g) => g.id === 'digger')));
    await page.waitForFunction(() => {
      const snap = window.__pkpilot.snapshot();
      return snap.session.state === 'running' && snap.target === 'digger';
    }, null, { timeout: 20000 });
    const snap = await snapshot(page);
    expect(snap.input.held).toEqual([]);
    expect(snap.pad).toMatchObject({ profile: 'arrows', pointers: 0 });
    await expect(c).not.toHaveClass(/is-down/);
  });

  test('touch devices cannot arm mouse capture', async ({ page }) => {
    await installEngine(page);
    await page.goto('/');
    await waitReady(page);
    await bootGame(page, 'doom');
    expect((await snapshot(page)).mouseCapture).toEqual({ armed: false, supported: false });
    expect(await page.evaluate(() => window.__pkpilot.setMouseCapture(true))).toBe(false);
    await expect(page.locator('#toast')).toContainText('터치 기기에서는 마우스 캡처를 쓸 수 없습니다');
    expect((await stub(page)).mouseCaptures).toEqual([]);
  });
});

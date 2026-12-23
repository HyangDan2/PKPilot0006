import { describe, expect, it } from 'vitest';
import { DosRuntime } from '../../src/core/dos-runtime.js';
import { makeClock } from './helpers.js';

function makeMount({ canvas = true } = {}) {
  const mount = {
    children: [],
    querySelector(selector) {
      if (selector !== 'canvas') return null;
      return mount.canvas || null;
    },
    appendChild(node) {
      node.parentNode = mount;
      mount.children.push(node);
      return node;
    },
    removeChild(node) {
      mount.children = mount.children.filter((child) => child !== node);
      node.parentNode = null;
      if (mount.canvas === node) mount.canvas = null;
      return node;
    },
    replaceChildren() {
      mount.children = [];
      mount.canvas = null;
    },
  };
  if (canvas) {
    mount.canvas = { width: 640, height: 400, parentNode: mount };
    mount.children.push(mount.canvas);
  }
  return mount;
}

function makeDos({ autoCi = true, ciDelay = null } = {}) {
  const calls = { boots: [], stops: 0, volume: [] };
  const runtimeHooks = {};
  const Dos = (target, options) => {
    calls.boots.push({ target, options });
    const props = {
      stop: async () => { calls.stops += 1; },
      setVolume: (value) => { calls.volume.push(value); },
    };
    if (autoCi && ciDelay === null) {
      options.onEvent('emu-ready');
      options.onEvent('ci-ready', { sendKeyEvent: () => {} });
    } else if (ciDelay !== null) {
      setTimeout(() => options.onEvent('ci-ready', { sendKeyEvent: () => {} }), ciDelay);
    }
    return props;
  };
  return { Dos, calls, runtimeHooks };
}

function makeRuntime({ Dos, mount, clock, ciTime = 1000, frameTime = 1000 }) {
  const runtime = new DosRuntime({
    generation: 7,
    mount,
    Dos,

    options: { pathPrefix: 'https://example.test/emulators/' },
    bootTimeoutMs: ciTime,
    frameTimeoutMs: frameTime,
    pollMs: 50,
    timers: { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
    now: () => clock.now(),
    requestFrame: (fn) => { fn(); },
  });
  return runtime;
}

describe('DosRuntime readiness', () => {
  it('needs the CommandInterface, not just a canvas', async () => {
    const clock = makeClock();
    const mount = makeMount();
    const { Dos } = makeDos({ autoCi: false });
    const runtime = makeRuntime({ Dos, mount, clock, ciTime: 500 });
    const pending = runtime.start({ url: 'https://example.test/a.jsdos' });
    await clock.advance(600);
    await expect(pending).rejects.toMatchObject({ code: 'boot-timeout' });
    expect(runtime.state).toBe('failed');
    expect(runtime.error.code).toBe('boot-timeout');
  });

  it('becomes running when ci-ready arrives and the canvas has painted', async () => {
    const clock = makeClock();
    const mount = makeMount();
    const { Dos, calls } = makeDos();
    const runtime = makeRuntime({ Dos, mount, clock });
    await runtime.start({ url: 'https://example.test/a.jsdos' });
    expect(runtime.state).toBe('running');
    expect(runtime.ci).toBeTruthy();
    expect(calls.boots).toHaveLength(1);
    expect(calls.boots[0].options.pathPrefix).toBe('https://example.test/emulators/');
    expect(calls.boots[0].options.onEvent).toBeTypeOf('function');
  });

  it('fails when the CommandInterface appears but no canvas is produced', async () => {
    const clock = makeClock();
    const mount = makeMount({ canvas: false });
    const { Dos } = makeDos();
    const runtime = makeRuntime({ Dos, mount, clock, frameTime: 400 });
    const pending = runtime.start({ url: 'https://example.test/a.jsdos' });
    await clock.advance(500);
    await expect(pending).rejects.toMatchObject({ code: 'canvas-timeout' });
  });

  it('fails clearly when js-dos hands back no instance', async () => {
    const clock = makeClock();
    const runtime = makeRuntime({ Dos: () => null, mount: makeMount(), clock });
    await expect(runtime.start({ url: 'x.jsdos' })).rejects.toMatchObject({ code: 'no-instance' });
    expect(runtime.state).toBe('failed');
  });

  it('applies the requested volume once running', async () => {
    const clock = makeClock();
    const { Dos, calls } = makeDos();
    const runtime = makeRuntime({ Dos, mount: makeMount(), clock });
    runtime.setVolume(0.3);
    expect(calls.volume).toEqual([]); // nothing to send before the instance exists
    await runtime.start({ url: 'x.jsdos' });
    expect(calls.volume).toContain(0.3);
  });
});

describe('DosRuntime teardown', () => {
  it('stops the instance once, empties the mount and drops late events', async () => {
    const clock = makeClock();
    const mount = makeMount();
    let onEvent = null;
    const Dos = (target, options) => {
      onEvent = options.onEvent;
      options.onEvent('ci-ready', { sendKeyEvent: () => {} });
      return { stop: async () => { Dos.stops += 1; }, setVolume: () => {} };
    };
    Dos.stops = 0;
    const runtime = makeRuntime({ Dos, mount, clock });
    await runtime.start({ url: 'x.jsdos' });
    const result = await runtime.stop('switch');
    expect(result.already).toBe(false);
    expect(Dos.stops).toBe(1);
    expect(mount.canvas).toBe(null);
    expect(clock.pending).toBe(0);

    const before = runtime.events.length;
    onEvent('ci-ready', { sendKeyEvent: () => {} }); // a stray event from the old game
    expect(runtime.ci).toBe(null);
    expect(runtime.events.length).toBe(before + 1);
    expect(runtime.events.at(-1).type).toBe('event-dropped');

    const again = await runtime.stop('switch');
    expect(again.already).toBe(true);
    expect(Dos.stops).toBe(1);
  });

  it('cancels a pending boot when stopped mid-flight', async () => {
    const clock = makeClock();
    const { Dos } = makeDos({ autoCi: false, ciDelay: 3000 });
    const runtime = makeRuntime({ Dos, mount: makeMount(), clock, ciTime: 10000 });
    const pending = runtime.start({ url: 'x.jsdos' });
    await clock.advance(100);
    await runtime.stop('cancel');
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    expect(runtime.state).toBe('stopped');
    expect(clock.pending).toBe(0);
  });

  it('rejects a second start on the same runtime', async () => {
    const clock = makeClock();
    const { Dos } = makeDos();
    const runtime = makeRuntime({ Dos, mount: makeMount(), clock });
    await runtime.start({ url: 'x.jsdos' });
    await expect(runtime.start({ url: 'y.jsdos' })).rejects.toMatchObject({ code: 'state' });
  });
});

describe('DosRuntime teardown snapshot', () => {
  it('removes only the nodes it mounted, never a later generation’s canvas', async () => {
    const clock = makeClock();
    const mount = makeMount();
    const { Dos, calls } = makeDos();
    const first = makeRuntime({ Dos, mount, clock });
    await first.start({ url: 'a.jsdos' });
    const oldCanvas = mount.canvas;

    // the next generation mounts into the same stage before the stop resolves
    const newCanvas = { width: 320, height: 200, parentNode: null };
    mount.appendChild(newCanvas);
    await first.stop('replaced');

    expect(mount.children).toContain(newCanvas);
    expect(mount.children).not.toContain(oldCanvas);
    expect(calls.stops).toBe(1);
  });

  it('shares one teardown between concurrent stop calls', async () => {
    const clock = makeClock();
    const mount = makeMount();
    let stops = 0;
    const Dos = (target, options) => {
      options.onEvent('ci-ready', { sendKeyEvent: () => {} });
      return {
        stop: async () => { stops += 1; await new Promise((resolve) => setTimeout(resolve, 5)); },
        setVolume: () => {},
      };
    };
    const runtime = makeRuntime({ Dos, mount, clock });
    await runtime.start({ url: 'a.jsdos' });
    const [one, two] = await Promise.all([runtime.stop('one'), runtime.stop('two')]);
    expect(stops).toBe(1);
    expect(one.already).toBe(false);
    expect(two.already).toBe(true); // a second stop joins the first, never repeats it
  });
});

describe('DosRuntime pause and mouse capture (js-dos 8.5.4 API)', () => {
  function makeRichDos({ ciPause = true, propsPause = true, mouseProp = true } = {}) {
    const calls = { pause: 0, resume: 0, setPaused: [], mouse: [] };
    const Dos = (target, options) => {
      const ci = { sendKeyEvent: () => {} };
      if (ciPause) {
        ci.pause = () => { calls.pause += 1; };
        ci.resume = () => { calls.resume += 1; };
      }
      options.onEvent('ci-ready', ci);
      const props = { stop: async () => {}, setVolume: () => {} };
      if (propsPause) props.setPaused = (value) => { calls.setPaused.push(value); };
      if (mouseProp) props.setMouseCapture = (value) => { calls.mouse.push(value); };
      return props;
    };
    return { Dos, calls };
  }

  it('pauses and resumes through js-dos’ official props.setPaused first', async () => {
    const clock = makeClock();
    const { Dos, calls } = makeRichDos();
    const runtime = makeRuntime({ Dos, mount: makeMount(), clock });
    expect(runtime.pause()).toBe(false); // nothing running yet
    await runtime.start({ url: 'a.jsdos' });
    expect(runtime.paused).toBe(false);
    expect(runtime.pause()).toBe(true);
    expect(runtime.pause()).toBe(true); // idempotent, no duplicate call
    expect(runtime.paused).toBe(true);
    expect(calls.setPaused).toEqual([true]);
    expect(calls.pause).toBe(0); // the state prop drives ci.pause() inside js-dos
    expect(runtime.resume()).toBe(true);
    expect(runtime.paused).toBe(false);
    expect(calls.setPaused).toEqual([true, false]);
    expect(calls.resume).toBe(0);
    await runtime.stop('test');
    expect(runtime.paused).toBe(false);
    expect(runtime.pause()).toBe(false);
  });

  it('falls back to CommandInterface.pause/resume when props.setPaused is missing', async () => {
    const clock = makeClock();
    const { Dos, calls } = makeRichDos({ ciPause: true, propsPause: false });
    const runtime = makeRuntime({ Dos, mount: makeMount(), clock });
    await runtime.start({ url: 'a.jsdos' });
    expect(runtime.pause()).toBe(true);
    expect(runtime.resume()).toBe(true);
    expect(calls.pause).toBe(1);
    expect(calls.resume).toBe(1);
  });

  it('reports false when this build supports neither pause path', async () => {
    const clock = makeClock();
    const { Dos } = makeRichDos({ ciPause: false, propsPause: false });
    const runtime = makeRuntime({ Dos, mount: makeMount(), clock });
    await runtime.start({ url: 'a.jsdos' });
    expect(runtime.pause()).toBe(false);
    expect(runtime.paused).toBe(false);
  });

  it('arms and disarms js-dos mouse capture only when the prop exists', async () => {
    const clock = makeClock();
    const { Dos, calls } = makeRichDos();
    const runtime = makeRuntime({ Dos, mount: makeMount(), clock });
    await runtime.start({ url: 'a.jsdos' });
    expect(runtime.setMouseCapture(true)).toBe(true);
    expect(runtime.mouseCapture).toBe(true);
    expect(runtime.setMouseCapture(false)).toBe(true);
    expect(runtime.mouseCapture).toBe(false);
    expect(calls.mouse).toEqual([true, false]);

    await runtime.stop('test');
    expect(runtime.setMouseCapture(true)).toBe(false); // stopped: no prop left

    const plain = makeRichDos({ mouseProp: false });
    const withoutProp = makeRuntime({ Dos: plain.Dos, mount: makeMount(), clock: makeClock() });
    await withoutProp.start({ url: 'b.jsdos' });
    expect(withoutProp.setMouseCapture(true)).toBe(false);
    expect(withoutProp.mouseCapture).toBe(false);
  });
});

describe('DosRuntime pause stays in sync through tab switches (M-1)', () => {
  /* Mirrors js-dos 8.5.4: props.setPaused() writes the store's `paused`, and its
     usePause effect calls ci.pause()/ci.resume() from
     [paused, documentHidden, runInBackground, ci] — so a hidden→visible round
     trip re-runs the decision. (dos-runtime.tsx usePause) */
  function makeJsDos({ runInBackground = false } = {}) {
    const calls = { pause: 0, resume: 0, setPaused: [], stop: 0 };
    const listeners = new Set();
    const doc = {
      hidden: false,
      addEventListener(type, fn) { if (type === 'visibilitychange') listeners.add(fn); },
      removeEventListener(type, fn) { if (type === 'visibilitychange') listeners.delete(fn); },
      setHidden(value) {
        this.hidden = !!value;
        for (const fn of Array.from(listeners)) fn();
      },
    };
    let ci = null;
    let stopped = false;
    const store = { paused: false };
    const decide = () => {
      if (!ci || stopped) return;
      if (store.paused || (doc.hidden && !runInBackground)) calls.pause += 1;
      else calls.resume += 1;
    };
    const Dos = (target, options) => {
      ci = {
        sendKeyEvent: () => {},
        pause: () => { calls.pause += 1; },
        resume: () => { calls.resume += 1; },
      };
      doc.addEventListener('visibilitychange', decide);
      options.onEvent('ci-ready', ci);
      return {
        stop: async () => {
          calls.stop += 1;
          stopped = true;
          doc.removeEventListener('visibilitychange', decide);
        },
        setVolume: () => {},
        setPaused: (value) => {
          calls.setPaused.push(value);
          store.paused = !!value;
          decide();
        },
      };
    };
    return { Dos, calls, doc, store };
  }

  it('keeps the game paused after a document hidden→visible round trip (resume 0)', async () => {
    const clock = makeClock();
    const { Dos, calls, doc, store } = makeJsDos();
    const runtime = makeRuntime({ Dos, mount: makeMount(), clock });
    await runtime.start({ url: 'a.jsdos' });

    expect(runtime.pause()).toBe(true);
    expect(calls.setPaused).toEqual([true]); // js-dos' own state, not only ci.pause()
    expect(calls.pause).toBe(1);
    expect(calls.resume).toBe(0);

    doc.setHidden(true);  // tab hidden
    doc.setHidden(false); // tab visible again: js-dos re-runs its pause decision
    expect(store.paused).toBe(true);
    expect(calls.resume).toBe(0); // must not resume behind the pause overlay
    expect(calls.pause).toBeGreaterThanOrEqual(2);
    expect(runtime.paused).toBe(true);

    // the user's resume still goes through the same state prop
    expect(runtime.resume()).toBe(true);
    expect(calls.setPaused).toEqual([true, false]);
    expect(calls.resume).toBe(1);
    expect(runtime.paused).toBe(false);
  });

  it('leaves the normal background-tab behaviour alone while playing', async () => {
    const clock = makeClock();
    const { Dos, calls, doc, store } = makeJsDos();
    const runtime = makeRuntime({ Dos, mount: makeMount(), clock });
    await runtime.start({ url: 'a.jsdos' });

    doc.setHidden(true);
    expect(calls.pause).toBe(1);
    doc.setHidden(false);
    expect(calls.resume).toBe(1); // not paused by the user: js-dos resumes as usual
    expect(store.paused).toBe(false);
    expect(runtime.paused).toBe(false);
  });

  it('stop while paused clears the state without resuming, and a restart starts unpaused', async () => {
    const clock = makeClock();
    const engine = makeJsDos();
    const runtime = makeRuntime({ Dos: engine.Dos, mount: makeMount(), clock });
    await runtime.start({ url: 'a.jsdos' });
    expect(runtime.pause()).toBe(true);

    const result = await runtime.stop('user-stop');
    expect(result.already).toBe(false);
    expect(runtime.paused).toBe(false);
    expect(engine.calls.resume).toBe(0); // teardown never flips the prop back to running
    expect(engine.calls.setPaused).toEqual([true]);

    // returning to the tab after the stop must not touch the old instance
    engine.doc.setHidden(true);
    engine.doc.setHidden(false);
    expect(engine.calls.resume).toBe(0);

    // restart = fresh instance with a fresh js-dos state
    const next = makeJsDos();
    const restarted = makeRuntime({ Dos: next.Dos, mount: makeMount(), clock });
    await restarted.start({ url: 'a.jsdos' });
    expect(restarted.paused).toBe(false);
    expect(next.store.paused).toBe(false);
    expect(next.calls.setPaused).toEqual([]);
  });
});

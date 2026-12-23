import { describe, expect, it } from 'vitest';
import { TouchPad } from '../../src/input/gamepad.js';
import { InputManager } from '../../src/input/input-manager.js';
import { makeClock } from './helpers.js';

function rect(left, top, width, height) {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

function makeButton(padKey, code, box) {
  const listeners = new Map();
  const attrs = {};
  const classes = new Set();
  const captured = [];
  const button = {
    dataset: { padKey, code },
    classes,
    attrs,
    captured,
    parentNode: null,
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
    },
    setAttribute(name, value) { attrs[name] = String(value); },
    getAttribute(name) { return attrs[name] ?? null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    fire(type, event = {}) {
      for (const fn of Array.from(listeners.get(type) || [])) fn(event);
    },
    listenerCount(type) { return (listeners.get(type) || new Set()).size; },
    setPointerCapture(id) { captured.push(id); },
    closest(selector) { return selector === '[data-pad-key]' ? button : null; },
    getBoundingClientRect: () => box,
  };
  return button;
}

/* A 150 × 150 d-pad plus one action key to its right. */
function makePad() {
  const dpadBox = rect(0, 0, 150, 150);
  const up = makeButton('up', 'ArrowUp', rect(52, 0, 46, 46));
  const left = makeButton('left', 'ArrowLeft', rect(0, 52, 46, 46));
  const right = makeButton('right', 'ArrowRight', rect(104, 52, 46, 46));
  const down = makeButton('down', 'ArrowDown', rect(52, 104, 46, 46));
  const fire = makeButton('c', 'ControlLeft', rect(220, 52, 60, 60));
  const buttons = [up, left, right, down, fire];
  for (const button of buttons) button.parentNode = null;

  const rootListeners = new Map();
  const root = {
    querySelectorAll: (selector) => (selector === '[data-pad-key]' ? buttons : []),
    querySelector: (selector) => (selector === '.dpad' ? { getBoundingClientRect: () => dpadBox } : null),
    addEventListener(type, fn) {
      if (!rootListeners.has(type)) rootListeners.set(type, new Set());
      rootListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { rootListeners.get(type)?.delete(fn); },
    fire(type, event = {}) {
      for (const fn of Array.from(rootListeners.get(type) || [])) fn(event);
    },
    listenerCount(type) { return (rootListeners.get(type) || new Set()).size; },
  };

  const docListeners = new Map();
  const winListeners = new Map();
  const makeBus = (map) => ({
    map,
    addEventListener(type, fn) {
      if (!map.has(type)) map.set(type, new Set());
      map.get(type).add(fn);
    },
    removeEventListener(type, fn) { map.get(type)?.delete(fn); },
    fire(type, event = {}) {
      for (const fn of Array.from(map.get(type) || [])) fn(event);
    },
  });
  const doc = { hidden: false, ...makeBus(docListeners) };
  const win = makeBus(winListeners);
  return { root, doc, win, up, left, right, down, fire, buttons };
}

function makePadHarness({ ready = true, codesFor = null } = {}) {
  const pad = makePad();
  const sent = [];
  const manager = new InputManager({ send: (code, down) => sent.push([code, down]) });
  const notices = [];
  const activity = [];
  const clock = makeClock();
  let isReady = ready;
  const touch = new TouchPad({
    root: pad.root,
    manager,
    getCodes: codesFor || ((button) => [button.dataset.code]),
    isReady: () => isReady,
    onNotReady: (button) => notices.push(button.dataset.padKey),
    onActivity: (codes, down) => activity.push([codes.join('+'), down]),
    doc: pad.doc,
    win: pad.win,
    timers: { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
  }).attach();
  return {
    pad, touch, manager, sent, notices, activity, clock,
    setReady: (value) => { isReady = value; },
  };
}

function down(button, pointerId, point = {}) {
  const event = {
    pointerId,
    pointerType: 'touch',
    button: 0,
    cancelable: true,
    preventDefault() {},
    ...point,
  };
  button.fire('pointerdown', event);
}

function move(root, pointerId, x, y) {
  root.fire('pointermove', {
    pointerId,
    clientX: x,
    clientY: y,
    cancelable: true,
    preventDefault() {},
  });
}

function up(root, pointerId, type = 'pointerup') {
  root.fire(type, { pointerId, cancelable: true, preventDefault() {} });
}

describe('TouchPad multi-touch', () => {
  it('holds a direction and an action for two fingers at once and lifts them independently', () => {
    const { pad, touch, manager, sent } = makePadHarness();
    down(pad.up, 1);
    down(pad.fire, 2);
    expect(manager.sourcesOf('ArrowUp')).toEqual(['pad:0']);
    expect(manager.sourcesOf('ControlLeft')).toEqual(['pad:4']);
    expect(pad.up.classes.has('is-down')).toBe(true);
    expect(pad.fire.classes.has('is-down')).toBe(true);

    up(pad.root, 1);
    expect(manager.isHeld('ArrowUp')).toBe(false);
    expect(manager.isHeld('ControlLeft')).toBe(true); // the other finger is still down
    expect(touch.activePointers).toBe(1);

    up(pad.root, 2);
    expect(manager.heldCodes()).toEqual([]);
    expect(touch.activePointers).toBe(0);
    expect(sent.filter(([, isDown]) => isDown)).toHaveLength(2);
    expect(sent.filter(([, isDown]) => !isDown)).toHaveLength(2);
  });

  it('ignores a second finger on a button that is already held', () => {
    const { pad, touch, manager } = makePadHarness();
    down(pad.up, 1);
    down(pad.up, 2);
    expect(touch.activePointers).toBe(1);
    up(pad.root, 1);
    expect(manager.isHeld('ArrowUp')).toBe(false);
  });

  it('releases a finger on pointercancel', () => {
    const { pad, manager } = makePadHarness();
    down(pad.right, 7);
    expect(manager.isHeld('ArrowRight')).toBe(true);
    up(pad.root, 7, 'pointercancel');
    expect(manager.isHeld('ArrowRight')).toBe(false);
    expect(pad.right.classes.has('is-down')).toBe(false);
  });
});

describe('TouchPad finger slide', () => {
  it('follows the finger across the d-pad, including the gaps between buttons', () => {
    const { pad, manager, sent } = makePadHarness();
    down(pad.up, 3, { clientX: 75, clientY: 20 });
    expect(manager.sourcesOf('ArrowUp')).toEqual(['pad:0']);

    // slide onto the left arrow's box
    move(pad.root, 3, 23, 75);
    expect(manager.isHeld('ArrowUp')).toBe(false);
    expect(manager.isHeld('ArrowLeft')).toBe(true);
    expect(pad.left.classes.has('is-down')).toBe(true);

    // the gap in the middle: still inside the d-pad, so the hold follows geometry
    move(pad.root, 3, 125, 75);
    expect(manager.isHeld('ArrowLeft')).toBe(false);
    expect(manager.isHeld('ArrowRight')).toBe(true);

    up(pad.root, 3);
    expect(manager.heldCodes()).toEqual([]);
    expect(sent.filter(([, d]) => d)).toHaveLength(3);
    expect(sent.filter(([, d]) => !d)).toHaveLength(3);
  });

  it('hands the hold over to an action key when the finger slides onto it', () => {
    const { pad, manager } = makePadHarness();
    down(pad.right, 4, { clientX: 125, clientY: 75 });
    move(pad.root, 4, 250, 80); // inside the C button (220..280 × 52..112)
    expect(manager.isHeld('ArrowRight')).toBe(false);
    expect(manager.isHeld('ControlLeft')).toBe(true);
    expect(pad.fire.classes.has('is-down')).toBe(true);
    expect(pad.right.classes.has('is-down')).toBe(false);
    up(pad.root, 4);
    expect(manager.heldCodes()).toEqual([]);
  });

  it('keeps the last direction when the thumb drifts off the pad until it lifts', () => {
    const { pad, manager } = makePadHarness();
    down(pad.down, 5, { clientX: 75, clientY: 125 });
    move(pad.root, 5, 900, 900);
    expect(manager.isHeld('ArrowDown')).toBe(true);
    up(pad.root, 5);
    expect(manager.isHeld('ArrowDown')).toBe(false);
  });

  it('resolves DOOM profile codes for the pad', () => {
    const doom = (button) => (button.dataset.padKey === 'up' ? ['KeyW', 'ArrowUp'] : [button.dataset.code]);
    const { pad, manager } = makePadHarness({ codesFor: doom });
    down(pad.up, 6);
    expect(manager.sourcesOf('KeyW')).toEqual(['pad:0']);
    expect(manager.sourcesOf('ArrowUp')).toEqual(['pad:0']);
    up(pad.root, 6);
    expect(manager.heldCodes()).toEqual([]);
  });
});

describe('TouchPad safety releases', () => {
  it('visibilitychange(hidden), window blur and pagehide release every finger and allow a new press after', () => {
    const { pad, touch, manager } = makePadHarness();
    down(pad.up, 1);
    down(pad.fire, 2);
    pad.doc.hidden = true;
    pad.doc.fire('visibilitychange');
    expect(manager.heldCodes()).toEqual([]);
    expect(touch.activePointers).toBe(0);
    expect(pad.up.classes.has('is-down')).toBe(false);

    // the same pointer ids must work again after the reset
    down(pad.up, 1);
    expect(manager.isHeld('ArrowUp')).toBe(true);
    pad.win.fire('blur');
    expect(manager.heldCodes()).toEqual([]);

    down(pad.up, 1);
    pad.win.fire('pagehide');
    expect(manager.heldCodes()).toEqual([]);
  });

  it('stays quiet while the capture gate is closed (pause / settings)', () => {
    const { pad, touch, manager, notices, sent } = makePadHarness();
    manager.block('paused');
    down(pad.up, 1);
    expect(manager.heldCodes()).toEqual([]);
    expect(touch.activePointers).toBe(0);
    expect(notices).toEqual([]); // not "start a game first"
    expect(sent).toEqual([]);
  });

  it('explains itself when a pad key is pressed before a game runs', () => {
    const { pad, notices } = makePadHarness({ ready: false });
    down(pad.up, 1);
    expect(notices).toEqual(['up']);
  });
});

describe('TouchPad keyboard activation', () => {
  it('taps for 90 ms with a tracked timer and releases on detach', async () => {
    const { pad, touch, manager, clock } = makePadHarness();
    pad.up.fire('click', { detail: 0 });
    expect(manager.sourcesOf('ArrowUp')).toEqual(['padkey:0']);
    expect(pad.up.classes.has('is-down')).toBe(true);
    await clock.advance(100);
    expect(manager.isHeld('ArrowUp')).toBe(false);
    expect(pad.up.classes.has('is-down')).toBe(false);

    pad.fire.fire('click', { detail: 0 });
    expect(manager.isHeld('ControlLeft')).toBe(true);
    touch.detach();
    expect(manager.isHeld('ControlLeft')).toBe(false);
    expect(pad.fire.listenerCount('click')).toBe(0);
    expect(pad.root.listenerCount('pointermove')).toBe(0);
  });
});

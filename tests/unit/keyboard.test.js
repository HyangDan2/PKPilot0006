import { describe, expect, it } from 'vitest';
import { KeyboardInput } from '../../src/input/keyboard.js';
import { InputManager } from '../../src/input/input-manager.js';

/* A tiny DOM: a node knows which selectors it answers to, and closest() walks
   up the parent chain. Enough to prove the capture policy without jsdom. */
function node(tokens = [], parent = null) {
  const el = {
    tokens,
    parentNode: parent,
    closest(selector) {
      const wanted = selector.split(',').map((part) => part.trim());
      let current = el;
      while (current) {
        if (current.tokens && current.tokens.some((token) => wanted.includes(token))) return current;
        current = current.parentNode;
      }
      return null;
    },
  };
  return el;
}

const STORE = {
  resolvePhysical(code) {
    if (code === 'KeyJ' || code === 'KeyZ') return { actionId: 'fire', slot: 0, send: 'ControlLeft' };
    if (code === 'ArrowUp') return { actionId: 'forward', slot: 1, send: 'ArrowUp' };
    if (code === 'Space') return { actionId: 'use', slot: 2, send: 'Space' };
    if (code === 'Enter') return { actionId: 'enter', slot: 2, send: 'Enter' };
    if (code === 'KeyW') return { actionId: 'forward', slot: 0, send: 'forward' };
    return null;
  },
};

function makeKeyboard({ capturing = true, wasd = true } = {}) {
  const sent = [];
  const manager = new InputManager({ send: (code, down) => sent.push([code, down]), tapHoldMs: 1, gapMs: 1 });
  let running = capturing;
  const keyboard = new KeyboardInput({
    manager,
    store: STORE,
    getProfile: () => 'arrows',
    isWasdEnabled: () => wasd,
    isCapturing: () => running,
  });
  return { keyboard, manager, sent, setRunning: (value) => { running = value; } };
}

function key(type, code, target, extra = {}) {
  const event = {
    type,
    code,
    key: code,
    target,
    cancelable: true,
    defaultPrevented: false,
    repeat: false,
    preventDefault() { event.defaultPrevented = true; },
    stopPropagation() {},
    ...extra,
  };
  return event;
}

describe('KeyboardInput source ids', () => {
  it('gives every physical key its own source id', () => {
    const { keyboard, manager } = makeKeyboard();
    const body = node();
    keyboard.onDown(key('keydown', 'KeyJ', body));
    keyboard.onDown(key('keydown', 'KeyZ', body));
    expect(manager.sourcesOf('ControlLeft').sort()).toEqual(['kbd:KeyJ', 'kbd:KeyZ']);

    keyboard.onUp(key('keyup', 'KeyJ', body));
    expect(manager.isHeld('ControlLeft')).toBe(true); // Z still holds it
    keyboard.onUp(key('keyup', 'KeyZ', body));
    expect(manager.isHeld('ControlLeft')).toBe(false);
  });

  it('lifts its own key even when the keyup lands in a text field', () => {
    const { keyboard, manager } = makeKeyboard();
    const body = node();
    const field = node(['input']);
    keyboard.onDown(key('keydown', 'KeyJ', body));
    const up = key('keyup', 'KeyJ', field);
    expect(keyboard.onUp(up)).toBe(true);
    expect(manager.isHeld('ControlLeft')).toBe(false);
  });

  it('does not swallow a keyup it never pressed', () => {
    const { keyboard } = makeKeyboard();
    const field = node(['input']);
    const up = key('keyup', 'KeyJ', field);
    expect(keyboard.onUp(up)).toBe(false);
    expect(up.defaultPrevented).toBe(false);
  });
});

describe('KeyboardInput capture policy', () => {
  it('never touches the keyboard before a game runs', () => {
    const { keyboard, sent, setRunning } = makeKeyboard({ capturing: false });
    const body = node();
    for (const code of ['Space', 'ArrowUp', 'KeyJ', 'Enter']) {
      const event = key('keydown', code, body);
      expect(keyboard.onDown(event)).toBe(false);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(sent).toEqual([]);
    setRunning(true);
  });

  it('captures game keys while a game runs', () => {
    const { keyboard, sent } = makeKeyboard();
    const event = key('keydown', 'ArrowUp', node());
    expect(keyboard.onDown(event)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(sent).toEqual([['ArrowUp', true]]);
  });

  it('lets a focused button keep Space and Enter, but not the game keys', () => {
    const { keyboard, sent } = makeKeyboard();
    const controls = node(['.control-bar']);
    const button = node(['button'], controls);

    const space = key('keydown', 'Space', button);
    expect(keyboard.onDown(space)).toBe(false);
    expect(space.defaultPrevented).toBe(false);

    const enter = key('keydown', 'Enter', button);
    expect(keyboard.onDown(enter)).toBe(false);

    const arrow = key('keydown', 'ArrowUp', button);
    expect(keyboard.onDown(arrow)).toBe(true); // movement still reaches DOS
    expect(sent).toEqual([['ArrowUp', true]]);
  });

  it('lets a text field, a dialog and a menu own every key', () => {
    const { keyboard, sent } = makeKeyboard();
    const field = node(['input']);
    const dialog = node(['dialog']);
    const menu = node(['[role="menu"]']);
    for (const target of [field, dialog, menu]) {
      const event = key('keydown', 'ArrowUp', target);
      expect(keyboard.onDown(event)).toBe(false);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(sent).toEqual([]);
  });

  it('stays quiet while the capture gate is closed, and blocks js-dos only on document bubble', () => {
    const { keyboard, manager, sent } = makeKeyboard();
    manager.block('settings');
    let stopped = false;
    const event = key('keydown', 'ArrowUp', node(), { stopPropagation: () => { stopped = true; } });
    expect(keyboard.onDown(event)).toBe(false);
    expect(sent).toEqual([]);
    expect(manager.stats.blockedPresses).toBe(0); // nothing even reached the manager
    expect(event.defaultPrevented).toBe(false);   // the page default still runs
    // window capture must NOT stop the event: document listeners and the
    // focused element keep their keys while paused / in settings
    expect(stopped).toBe(false);
    expect(keyboard.onBubble(event)).toBe(true);  // document guard stops it before js-dos' window listener
    expect(stopped).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  });

  it('keeps a control’s key away from the emulator listener but not from the page', () => {
    const { keyboard } = makeKeyboard();
    const button = node(['button']);
    let stopped = false;
    const event = key('keydown', 'Space', button, { stopPropagation: () => { stopped = true; } });
    expect(keyboard.onDown(event)).toBe(false);
    expect(event.defaultPrevented).toBe(false); // the button still activates
    expect(stopped).toBe(false);                 // the target's own handler runs first
    expect(keyboard.onBubble(event)).toBe(true);
    expect(stopped).toBe(true);                  // js-dos never sees it
  });

  it('lets an unbound key through to js-dos’ own listener while a game runs', () => {
    const { keyboard } = makeKeyboard();
    let stopped = false;
    const event = key('keydown', 'KeyQ', node(), { stopPropagation: () => { stopped = true; } });
    expect(keyboard.onDown(event)).toBe(false); // not in the map: js-dos types it itself
    expect(keyboard.onBubble(event)).toBe(false);
    expect(stopped).toBe(false);
  });

  it('keeps an unbound key away from js-dos while the gate is closed', () => {
    const { keyboard, manager } = makeKeyboard();
    manager.block('paused');
    let stopped = false;
    const down = key('keydown', 'KeyQ', node(), { stopPropagation: () => { stopped = true; } });
    expect(keyboard.onDown(down)).toBe(false);
    expect(keyboard.onBubble(down)).toBe(true);
    expect(stopped).toBe(true);
    let upStopped = false;
    const up = key('keyup', 'KeyQ', node(), { stopPropagation: () => { upStopped = true; } });
    expect(keyboard.onUp(up)).toBe(false);
    expect(keyboard.onBubble(up)).toBe(true);
    expect(upStopped).toBe(true);
  });

  it('stops a stray keyup before js-dos when this key never pressed it', () => {
    const { keyboard } = makeKeyboard();
    const body = node();
    let stopped = false;
    const up = key('keyup', 'ArrowUp', body, { stopPropagation: () => { stopped = true; } });
    expect(keyboard.onUp(up)).toBe(false);
    expect(stopped).toBe(false);
    expect(keyboard.onBubble(up)).toBe(true);
    expect(stopped).toBe(true);
  });

  it('binds the document bubble guard on attach and removes it on detach', () => {
    const listeners = [];
    const doc = {
      addEventListener: (type, fn, capture) => listeners.push([type, fn, !!capture]),
      removeEventListener: (type, fn) => {
        const i = listeners.findIndex(([t, f]) => t === type && f === fn);
        if (i >= 0) listeners.splice(i, 1);
      },
    };
    const target = { addEventListener: () => {}, removeEventListener: () => {} };
    const manager = new InputManager({ send: () => {} });
    const keyboard = new KeyboardInput({ manager, store: STORE, doc, target });
    keyboard.attach();
    const bubble = listeners.filter(([type, , capture]) => (type === 'keydown' || type === 'keyup') && !capture);
    expect(bubble).toHaveLength(2);
    expect(bubble.every(([, fn]) => fn === keyboard.onBubble)).toBe(true);
    expect(listeners.some(([type, , capture]) => type === 'visibilitychange' && !capture)).toBe(true);
    keyboard.detach();
    expect(listeners).toHaveLength(0);
  });

  it('ignores auto-repeat for a held key', () => {
    const { keyboard, sent } = makeKeyboard();
    const body = node();
    keyboard.onDown(key('keydown', 'ArrowUp', body));
    const repeated = key('keydown', 'ArrowUp', body, { repeat: true });
    expect(keyboard.onDown(repeated)).toBe(false);
    expect(sent).toEqual([['ArrowUp', true]]);
  });

  it('takes an auto-repeat as a fresh press after blur released the hold', () => {
    const { keyboard, manager, sent } = makeKeyboard();
    const body = node();
    keyboard.onDown(key('keydown', 'ArrowUp', body));
    // window blur (alt-tab / OS overlay) lifts every key the player still holds
    keyboard.onBlur();
    expect(manager.isHeld('ArrowUp')).toBe(false);

    // the OS keeps sending repeats for the key that is still physically down
    const repeated = key('keydown', 'ArrowUp', body, { repeat: true });
    expect(keyboard.onDown(repeated)).toBe(true);
    expect(manager.isHeld('ArrowUp')).toBe(true);
    expect(sent).toEqual([['ArrowUp', true], ['ArrowUp', false], ['ArrowUp', true]]);

    // a second repeat now that the key is held again is still dropped
    expect(keyboard.onDown(key('keydown', 'ArrowUp', body, { repeat: true }))).toBe(false);
  });

  it('hands every key to the key settings dialog while it is binding a key', () => {
    const sent = [];
    const manager = new InputManager({ send: (code, down) => sent.push([code, down]) });
    let listening = true;
    const keyboard = new KeyboardInput({
      manager,
      store: STORE,
      getProfile: () => 'arrows',
      isWasdEnabled: () => true,
      isCapturing: () => true,
      isListening: () => listening,
    });
    manager.block('settings');
    const button = node(['button'], node(['dialog']));
    let stopped = false;
    const event = key('keydown', 'ArrowUp', button, { stopPropagation: () => { stopped = true; } });
    expect(keyboard.onDown(event)).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(stopped).toBe(false); // the dialog's own capture listener must still get it
    expect(sent).toEqual([]);

    listening = false; // dialog is open but not waiting for a key
    const other = key('keydown', 'ArrowUp', node(), { stopPropagation: () => { stopped = true; } });
    expect(keyboard.onDown(other)).toBe(false);
    expect(stopped).toBe(false); // page handlers still get it
    expect(keyboard.onBubble(other)).toBe(true);
    expect(stopped).toBe(true);  // blocked gate still keeps the emulator listener out
  });
});
